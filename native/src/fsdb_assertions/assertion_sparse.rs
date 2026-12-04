// SPDX-License-Identifier: MPL-2.0

use super::{record_attempt, record_scale, Recording};
use serde::{Deserialize, Serialize};
use std::ffi::{c_char, c_void, CStr, CString};

const BLOCK_TARGET: u32 = 256;
const BLOCK_LIMIT: u32 = 4096;
const INDEX_BLOCK_LIMIT: usize = 8192;

extern "C" {
    fn wave_fsdb_assertion_metadata(
        handle: *mut c_void,
        scale: extern "C" fn(*mut c_void, *const c_char),
        user: *mut c_void,
        complete: *mut i32,
    ) -> i32;
    fn wave_fsdb_assertion_block(
        handle: *mut c_void,
        path: *const c_char,
        first_end: u64,
        rows: u32,
        emit: extern "C" fn(*mut c_void, *const c_char, *const c_char, u64, u64) -> i32,
        user: *mut c_void,
    ) -> i32;
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Index {
    pub(super) scale: String,
    blocks: Vec<Block>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Block {
    path: String,
    first_record: u64,
    rows: u32,
    #[serde(with = "tick")]
    first_end: u64,
    #[serde(with = "tick")]
    last_end: u64,
    #[serde(with = "tick")]
    min_start: u64,
    #[serde(with = "tick")]
    max_start: u64,
    digest: String,
}

mod tick {
    use serde::{de::Error, Deserialize, Deserializer, Serializer};

    pub(super) fn serialize<S: Serializer>(value: &u64, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(value)
    }

    pub(super) fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u64, D::Error> {
        let value = String::deserialize(deserializer)?;
        value.parse().map_err(D::Error::custom)
    }
}

fn hash_row(hash: &mut blake3::Hasher, status: &CStr, start: u64, end: u64) {
    hash.update(&start.to_le_bytes());
    hash.update(&end.to_le_bytes());
    hash.update(status.to_bytes_with_nul());
}

#[derive(Default)]
pub(super) struct Builder {
    blocks: Vec<Block>,
    current: Option<(Block, blake3::Hasher)>,
    estimated_bytes: usize,
}

impl Builder {
    pub(super) fn collect(
        &mut self,
        record: u64,
        path: &CStr,
        status: &CStr,
        start: u64,
        end: u64,
    ) -> bool {
        let Ok(path) = path.to_str() else {
            return false;
        };
        if self
            .current
            .as_ref()
            .is_some_and(|(block, _)| block.path == path && block.last_end > end)
        {
            return false;
        }
        let new_block = self.current.as_ref().is_none_or(|(block, _)| {
            block.path != path
                || block.first_record + u64::from(block.rows) != record
                || (block.rows >= BLOCK_TARGET && block.last_end != end)
        });
        if new_block {
            self.flush();
            self.estimated_bytes += path.len() + 256;
            if self.blocks.len() == INDEX_BLOCK_LIMIT
                || self.estimated_bytes > 1024 * 1024
                || path.len() > 4096
            {
                return false;
            }
            self.current = Some((
                Block {
                    path: path.to_owned(),
                    first_record: record,
                    rows: 0,
                    first_end: end,
                    last_end: end,
                    min_start: start,
                    max_start: start,
                    digest: String::new(),
                },
                blake3::Hasher::new(),
            ));
        }
        let (block, hash) = self.current.as_mut().unwrap();
        if block.rows == BLOCK_LIMIT {
            return false;
        }
        block.rows += 1;
        block.last_end = end;
        block.min_start = block.min_start.min(start);
        block.max_start = block.max_start.max(start);
        hash_row(hash, status, start, end);
        true
    }

    fn flush(&mut self) {
        if let Some((mut block, hash)) = self.current.take() {
            block.digest = hash.finalize().to_hex().to_string();
            self.blocks.push(block);
        }
    }

    pub(super) fn finish(mut self, scale: String) -> Index {
        self.flush();
        Index {
            scale,
            blocks: self.blocks,
        }
    }
}

#[derive(Default)]
struct ReadBlock {
    attempts: Vec<(CString, u64, u64)>,
    hash: blake3::Hasher,
}

extern "C" fn collect(
    user: *mut c_void,
    _path: *const c_char,
    status: *const c_char,
    start: u64,
    end: u64,
) -> i32 {
    let block = unsafe { &mut *user.cast::<ReadBlock>() };
    let status = unsafe { CStr::from_ptr(status) };
    hash_row(&mut block.hash, status, start, end);
    block.attempts.push((status.to_owned(), start, end));
    1
}

pub(super) fn read(handle: *mut c_void, recording: &mut Recording, index: Index) -> Option<u64> {
    let mut complete = 0;
    let valid = unsafe {
        wave_fsdb_assertion_metadata(
            handle,
            record_scale,
            (recording as *mut Recording).cast(),
            &mut complete,
        )
    };
    if valid == 0
        || complete == 0
        || recording.scale != index.scale
        || index.blocks.len() > INDEX_BLOCK_LIMIT
    {
        return None;
    }
    let tick_fs = recording.scale_fs?;
    let window = recording.window.as_ref()?;
    let (first, last, paths) = (window.first, window.last, window.paths.clone());
    let mut previous = 0;
    let mut visited = 0;
    for block in index.blocks {
        let path = CString::new(block.path).ok()?;
        if block.first_record <= previous
            || !(1..=BLOCK_LIMIT).contains(&block.rows)
            || block.first_end > block.last_end
            || block.min_start > block.max_start
            || path.as_bytes().len() > 4096
            || (!paths.is_empty() && !paths.contains(&path))
            || block.digest.len() != 64
        {
            return None;
        }
        previous = block.first_record.checked_add(u64::from(block.rows) - 1)?;
        let in_fs = |tick| {
            u128::from(tick)
                .checked_mul(tick_fs)
                .and_then(|value| i128::try_from(value).ok())
        };
        if first.is_some_and(|first| in_fs(block.max_start).is_some_and(|end| end < first))
            || last.is_some_and(|last| in_fs(block.min_start).is_some_and(|start| start > last))
        {
            continue;
        }
        let mut data = ReadBlock::default();
        let ok = unsafe {
            wave_fsdb_assertion_block(
                handle,
                path.as_ptr(),
                block.first_end,
                block.rows,
                collect,
                (&mut data as *mut ReadBlock).cast(),
            )
        };
        if ok == 0
            || data.attempts.len() != block.rows as usize
            || data.hash.finalize().to_hex().as_str() != block.digest
        {
            return None;
        }
        visited += u64::from(block.rows);
        recording.visited = block.first_record - 1;
        for (status, start, end) in data.attempts {
            if record_attempt(
                (recording as *mut Recording).cast(),
                path.as_ptr(),
                status.as_ptr(),
                start,
                end,
            ) == 0
            {
                return Some(visited);
            }
        }
    }
    Some(visited)
}
