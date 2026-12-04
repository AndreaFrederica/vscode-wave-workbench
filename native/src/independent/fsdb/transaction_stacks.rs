// SPDX-License-Identifier: MPL-2.0

use super::{
    super::{
        bytes::{invalid, Cursor, Input},
        codec::{Compression, MAX_BLOCK},
    },
    FileReader,
};
use serde_json::{json, Value};
use std::io;

const PAGE_SIZE: usize = 1 << 16;
const FRAME_LIMIT: usize = 128;
// Each frame can contain two eight-byte fields and their packed width codes.
const MAX_STACK_BYTES: usize = 4 + u8::MAX as usize * 16 + 128;

struct Page {
    offset: u64,
    size: usize,
    bytes: Option<Vec<u8>>,
}

#[derive(Default)]
pub(super) struct TransactionStacks {
    files: Vec<String>,
    pages: Vec<Page>,
    decoded_bytes: usize,
}

impl TransactionStacks {
    pub(super) fn open(file: &mut FileReader) -> io::Result<Self> {
        let header = file.read(0x4c8, 16)?;
        let mut header = Cursor::new(&header);
        let directory = header.uint(8)?;
        let data = header.uint(8)?;
        let graph = file.container.graph_offset;
        if directory == 0 && data == 0 {
            return Ok(Self::default());
        }
        if directory < 0x900
            || directory > data
            || data > graph
            || data - directory > MAX_BLOCK as u64
        {
            return Err(invalid("Invalid FSDB transaction source directory bounds"));
        }
        let directory = file.read(directory, (data - directory) as usize)?;
        let mut input = Cursor::new(&directory);
        if input.uint(4)? != input.remaining().len() as u64 {
            return Err(invalid("Invalid FSDB transaction source directory length"));
        }

        let mut stacks = Self::default();
        let mut data_end = data;
        while !input.remaining().is_empty() {
            let file_table_size = input.uint(4)? as usize;
            if file_table_size != 0 {
                let size = file_table_size
                    .checked_sub(4)
                    .ok_or_else(|| invalid("Invalid FSDB transaction file table length"))?;
                let mut names = Cursor::new(input.take(size)?);
                let count = names.uint(4)? as usize;
                if count > 100_000 - stacks.files.len() {
                    return Err(invalid("Too many FSDB transaction source files"));
                }
                for _ in 0..count {
                    stacks.files.push(names.string()?);
                }
                if !names.remaining().is_empty() {
                    return Err(invalid("Unexpected bytes in FSDB transaction file table"));
                }
            }
            let page_table_size = input.uint(4)? as usize;
            if page_table_size == 0 {
                continue;
            }
            let mut pages = Cursor::new(input.take(page_table_size)?);
            let count = pages.uint(4)? as usize;
            if count > 100_000 - stacks.pages.len() {
                return Err(invalid("Too many FSDB transaction stack pages"));
            }
            let mut flags = 0;
            for index in 0..count {
                if index % 2 == 0 {
                    flags = pages.byte()?;
                }
                let offset = pages.uint(1 << (flags & 3))?;
                let size = pages.uint(1 << ((flags >> 2) & 3))?;
                flags >>= 4;
                let offset = offset
                    .checked_sub(8)
                    .and_then(|offset| data.checked_add(offset))
                    .filter(|offset| *offset >= data_end && *offset < graph)
                    .ok_or_else(|| invalid("Invalid FSDB transaction stack page offset"))?;
                if size < 2 || size > MAX_BLOCK as u64 || size > graph - offset {
                    return Err(invalid("Invalid FSDB transaction stack page size"));
                }
                data_end = offset + size;
                stacks.pages.push(Page {
                    offset,
                    size: size as usize,
                    bytes: None,
                });
            }
            pages.uint(4)?;
            if !pages.remaining().is_empty() {
                return Err(invalid(
                    "Unexpected bytes in FSDB transaction stack page table",
                ));
            }
        }
        Ok(stacks)
    }

    fn load(&mut self, file: &mut FileReader, index: usize) -> io::Result<()> {
        let page = self
            .pages
            .get_mut(index)
            .ok_or_else(|| invalid("FSDB transaction stack page is missing"))?;
        if page.bytes.is_none() {
            let bytes = file.block_at(page.offset, page.size as u32, Compression::Lzo1x)?;
            self.decoded_bytes += bytes.len();
            if bytes.len() > PAGE_SIZE || self.decoded_bytes > MAX_BLOCK {
                return Err(invalid("FSDB transaction stack pages exceed bounds"));
            }
            page.bytes = Some(bytes);
        }
        Ok(())
    }

    pub(super) fn frames(
        &mut self,
        file: &mut FileReader,
        address: u64,
        truncated: &mut bool,
    ) -> io::Result<Value> {
        let page = usize::try_from(address >> 16)
            .map_err(|_| invalid("Invalid FSDB transaction stack address"))?;
        let position = (address & 0xffff) as usize;
        self.load(file, page)?;
        let bytes = self.pages[page].bytes.as_deref().unwrap();
        let tail = bytes
            .get(position..)
            .filter(|tail| !tail.is_empty())
            .ok_or_else(|| invalid("FSDB transaction stack offset is outside its page"))?;
        let decoded = self.decode(tail, truncated);
        if decoded
            .as_ref()
            .err()
            .is_some_and(|e| e.kind() == io::ErrorKind::UnexpectedEof)
            && bytes.len() == PAGE_SIZE
            && tail.len() < MAX_STACK_BYTES
        {
            let mut joined = tail.to_vec();
            self.load(file, page + 1)?;
            let next = self.pages[page + 1].bytes.as_deref().unwrap();
            joined.extend_from_slice(&next[..next.len().min(MAX_STACK_BYTES - joined.len())]);
            return self.decode(&joined, truncated);
        }
        decoded
    }

    fn decode(&self, bytes: &[u8], truncated: &mut bool) -> io::Result<Value> {
        let mut input = Cursor::new(bytes);
        let count = input.byte()? as usize;
        if input.uint(3)? != 0 {
            return Err(invalid("Unsupported FSDB transaction stack header"));
        }
        let files = frame_fields(&mut input, count)?;
        let lines = frame_fields(&mut input, count)?;
        let mut frames = Vec::with_capacity(count.min(FRAME_LIMIT));
        for (index, (file, line)) in files.into_iter().zip(lines).take(FRAME_LIMIT).enumerate() {
            let path = self
                .files
                .get(file as usize)
                .filter(|path| !path.is_empty())
                .ok_or_else(|| invalid("Unknown FSDB transaction stack source file"))?;
            let line = u32::try_from(line)
                .ok()
                .filter(|&line| line != 0)
                .ok_or_else(|| invalid("Invalid FSDB transaction stack source line"))?;
            frames.push(json!({ "index": index, "file": path, "line": line }));
        }
        *truncated |= count > FRAME_LIMIT;
        Ok(Value::Array(frames))
    }
}

fn frame_fields(input: &mut Cursor<'_>, count: usize) -> io::Result<Vec<u64>> {
    let mut values = Vec::with_capacity(count);
    while values.len() < count {
        let mut flags = input.byte()?;
        for _ in 0..(count - values.len()).min(4) {
            values.push(input.uint(1 << (flags & 3))?);
            flags >>= 2;
        }
    }
    Ok(values)
}
