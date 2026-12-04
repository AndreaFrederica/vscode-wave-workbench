// SPDX-License-Identifier: MPL-2.0

use super::events::{AssertionAttempt, AssertionCheckpoint, ASSERTION_GROUP_ROWS};
use serde::{Deserialize, Serialize};

const BLOCK_LIMIT: usize = 8192;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Index {
    pub(super) kind: String,
    pub(super) scale: String,
    pub(super) blocks: Vec<Block>,
    pub(super) identity: String,
    pub(super) paths: Vec<String>,
    checksum: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Block {
    pub(super) path: String,
    pub(super) source: usize,
    pub(super) checkpoint: AssertionCheckpoint,
    pub(super) skip: usize,
    pub(super) count: usize,
    pub(super) first_record: u64,
    #[serde(with = "decimal")]
    pub(super) min_start: u64,
    #[serde(with = "decimal")]
    pub(super) max_start: u64,
    digest: String,
}

fn digest(rows: &[AssertionAttempt]) -> String {
    let mut hash = blake3::Hasher::new();
    for row in rows {
        hash.update(&row.start.to_le_bytes());
        hash.update(&row.end.to_le_bytes());
        hash.update(&row.status.to_le_bytes());
    }
    hash.finalize().to_hex().to_string()
}

impl Block {
    pub(super) fn new(
        path: &str,
        source: usize,
        checkpoint: AssertionCheckpoint,
        skip: usize,
        first_record: u64,
        rows: &[AssertionAttempt],
    ) -> Self {
        Self {
            path: path.to_owned(),
            source,
            checkpoint,
            skip,
            count: rows.len(),
            first_record,
            min_start: rows.iter().map(|row| row.start).min().unwrap(),
            max_start: rows.iter().map(|row| row.start).max().unwrap(),
            digest: digest(rows),
        }
    }

    pub(super) fn matches(&self, rows: &[AssertionAttempt]) -> bool {
        self.digest == digest(rows)
    }
}

const KIND: &str = "independent-v2";

impl Index {
    fn checksum(&self) -> String {
        let bytes = serde_json::to_vec(&(&self.identity, &self.paths, &self.blocks)).unwrap();
        blake3::hash(&bytes).to_hex().to_string()
    }

    pub(super) fn new(
        scale: String,
        identity: String,
        paths: Vec<String>,
        blocks: Vec<Block>,
    ) -> Self {
        let mut index = Self {
            kind: KIND.to_owned(),
            scale,
            identity,
            paths,
            blocks,
            checksum: String::new(),
        };
        index.checksum = index.checksum();
        index
    }

    pub(super) fn valid(
        &self,
        scale: &str,
        identity: &str,
        paths: &[String],
        sources: usize,
    ) -> bool {
        self.kind == KIND
            && self.scale == scale
            && self.identity == identity
            && self.paths == paths
            && self.blocks.len() <= BLOCK_LIMIT
            && self.checksum == self.checksum()
            && self.blocks.iter().all(|block| {
                block.source < sources
                    && (1..=ASSERTION_GROUP_ROWS).contains(&block.count)
                    && block.skip <= ASSERTION_GROUP_ROWS - block.count
                    && block.first_record > 0
                    && block.first_record.checked_add(block.count as u64).is_some()
                    && block.min_start <= block.max_start
            })
            && self
                .blocks
                .windows(2)
                .all(|pair| pair[0].first_record + pair[0].count as u64 <= pair[1].first_record)
    }
}

#[derive(Default)]
pub(super) struct Builder {
    pub(super) blocks: Vec<Block>,
    bytes: usize,
}

impl Builder {
    pub(super) fn push(&mut self, block: Block) -> bool {
        self.bytes += block.path.len() + 384;
        if self.blocks.len() == BLOCK_LIMIT || self.bytes > 1024 * 1024 {
            return false;
        }
        self.blocks.push(block);
        true
    }
}

pub(super) mod decimal {
    use serde::{de::Error, Deserialize, Deserializer, Serializer};

    pub(in crate::independent::fsdb) fn serialize<S: Serializer>(
        value: &u64,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        serializer.collect_str(value)
    }

    pub(in crate::independent::fsdb) fn deserialize<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<u64, D::Error> {
        String::deserialize(deserializer)?
            .parse()
            .map_err(D::Error::custom)
    }
}
