// SPDX-License-Identifier: MPL-2.0

use super::{
    header::{Header, HEADER_SIZE},
    reader::{invalid, read_u32, read_u64},
};
use serde::Serialize;
use std::{io, ops::Range};

const MAX_BLOCK: usize = 64 * 1024 * 1024;

#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Block {
    pub offset: u64,
    pub stored_bytes: u32,
    pub table_offset: u64,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub signal_word: u64,
    pub id_offset: u64,
    pub scopes: Vec<Block>,
    pub variables: Vec<Block>,
    pub auxiliary: Vec<Block>,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeWindow {
    pub anchor: u64,
    pub end_low: u32,
    pub value_page_base: u32,
    pub values: Vec<Block>,
    pub indexes: Vec<Block>,
}

pub(super) struct Directory {
    pub(super) dictionary_decoded_bytes: u32,
    pub(super) dictionary_stored_bytes: u32,
    pub(super) dictionary_blocks: Vec<Block>,
    pub(super) dictionary_extensions: Range<u64>,
    pub(super) window_extensions: Range<u64>,
    pub(super) has_transactions: bool,
    pub(super) transaction_blocks: [Vec<Block>; 3],
    pub(super) snapshots: Vec<Snapshot>,
    pub(super) windows: Vec<TimeWindow>,
}

impl Directory {
    pub(super) fn parse(bytes: &[u8], header: &Header) -> io::Result<Self> {
        let (base, windows, dictionary) = (header.directory, header.windows, header.dictionary);
        let mut snapshot_reader = TableReader::new(&bytes[..(windows - base) as usize], base, base);
        let mut snapshots = Vec::new();
        let mut id_offset = 0;
        while snapshot_reader.remaining.first() == Some(&0xf0) {
            if snapshots.len() >= 100_000 {
                return Err(invalid("FSDB declaration snapshot count exceeds bounds"));
            }
            snapshot_reader.bytes(1)?;
            let signal_word = snapshot_reader.u64()?;
            if signal_word > (1 << 32) - id_offset {
                return Err(invalid("FSDB declaration snapshot ID range exceeds bounds"));
            }
            snapshots.push(Snapshot {
                signal_word,
                id_offset,
                scopes: snapshot_reader.table(4)?,
                variables: snapshot_reader.table(4)?,
                auxiliary: snapshot_reader.table(4)?,
            });
            id_offset += signal_word;
        }
        let transactions = !snapshot_reader.finished();
        let transaction_blocks = if transactions {
            snapshot_reader.transaction_tables(header.transaction_declarations, header.transaction_records)?
        } else {
            Default::default()
        };

        let window_end = if dictionary == 0 { header.templates } else { dictionary };
        let mut window_reader = TableReader::new(
            &bytes[(windows - base) as usize..(window_end - base) as usize],
            windows,
            base,
        );
        let mut windows_data = Vec::new();
        for _ in 0..header.window_count {
            let header = window_reader.bytes(22)?;
            if !matches!(read_u32(header, 0), 0x0f | 0x10f) || header[4] != 0 || header[17] != 0 {
                return Err(invalid("unrecognized FSDB time-window flags"));
            }
            let window = TimeWindow {
                anchor: read_u64(header, 5),
                end_low: read_u32(header, 13),
                value_page_base: read_u32(header, 18),
                values: window_reader.table(2)?,
                indexes: window_reader.table(2)?,
            };
            if window.indexes.is_empty() {
                return Err(invalid("FSDB time window has no index blocks"));
            }
            windows_data.push(window);
        }
        if dictionary == 0 {
            if transactions {
                return Err(invalid("Unsupported FSDB transaction directory without a time dictionary"));
            }
            return Ok(Self {
                dictionary_decoded_bytes: 0,
                dictionary_stored_bytes: 0,
                dictionary_blocks: Vec::new(),
                dictionary_extensions: header.templates..header.graph,
                window_extensions: window_reader.position()..window_end,
                has_transactions: false,
                transaction_blocks,
                snapshots,
                windows: windows_data,
            });
        }
        let mut dictionary_reader =
            TableReader::new(&bytes[(dictionary - base) as usize..], dictionary, base);
        let decoded_bytes = dictionary_reader.u32()?;
        let stored_bytes = dictionary_reader.u32()?;
        if !(1..=MAX_BLOCK as u32).contains(&decoded_bytes)
            || !(2..=MAX_BLOCK as u32).contains(&stored_bytes)
        {
            return Err(invalid("FSDB dictionary length exceeds budget"));
        }
        let mut dictionary_blocks = vec![Block {
            offset: dictionary_reader.position(),
            stored_bytes,
            table_offset: dictionary + 4,
        }];
        dictionary_reader.bytes(stored_bytes as usize)?;
        loop {
            let table_offset = dictionary_reader.position();
            let size = dictionary_reader.u32()?;
            if size == 0 {
                break;
            }
            if !(2..=MAX_BLOCK as u32).contains(&size)
                || dictionary_blocks.len() >= (decoded_bytes as usize).div_ceil(1 << 20)
            {
                return Err(invalid("invalid FSDB directory trailer block"));
            }
            let offset = dictionary_reader.position();
            dictionary_reader.bytes(size as usize)?;
            dictionary_blocks.push(Block { offset, stored_bytes: size, table_offset });
        }
        let extensions = dictionary_reader.position();
        let dictionary_extensions = if transactions {
            if extensions != header.transaction_declarations ||
                !(extensions < header.transaction_sources && header.transaction_sources <= header.graph)
            {
                return Err(invalid("FSDB transaction and template boundaries do not match"));
            }
            if header.templates == 0 {
                header.transaction_sources..header.transaction_sources
            } else if (extensions + 1..header.transaction_sources).contains(&header.templates) {
                header.templates..header.transaction_sources
            } else {
                return Err(invalid("FSDB transaction and template boundaries do not match"));
            }
        } else {
            extensions..header.graph
        };
        Ok(Self {
            dictionary_decoded_bytes: decoded_bytes,
            dictionary_stored_bytes: stored_bytes,
            dictionary_blocks,
            dictionary_extensions,
            window_extensions: window_reader.position()..dictionary,
            has_transactions: transactions,
            transaction_blocks,
            snapshots,
            windows: windows_data,
        })
    }
}

struct TableReader<'a> {
    remaining: &'a [u8],
    position: u64,
    data_limit: u64,
}

impl<'a> TableReader<'a> {
    fn new(remaining: &'a [u8], position: u64, data_limit: u64) -> Self {
        Self {
            remaining,
            position,
            data_limit,
        }
    }

    fn position(&self) -> u64 {
        self.position
    }

    fn finished(&self) -> bool {
        self.remaining.is_empty()
    }

    fn bytes(&mut self, count: usize) -> io::Result<&'a [u8]> {
        if count > self.remaining.len() {
            return Err(invalid("truncated FSDB directory field"));
        }
        let (prefix, rest) = self.remaining.split_at(count);
        self.remaining = rest;
        self.position += count as u64;
        Ok(prefix)
    }

    fn u32(&mut self) -> io::Result<u32> {
        Ok(read_u32(self.bytes(4)?, 0))
    }

    fn u64(&mut self) -> io::Result<u64> {
        Ok(read_u64(self.bytes(8)?, 0))
    }

    fn table(&mut self, count_width: usize) -> io::Result<Vec<Block>> {
        let count = if count_width == 4 {
            self.u32()? as usize
        } else {
            u16::from_le_bytes(self.bytes(2)?.try_into().unwrap()) as usize
        };
        if count > 1_000_000 || count > self.remaining.len() / 12 {
            return Err(invalid("FSDB block-table count exceeds bounds"));
        }
        let mut blocks = Vec::with_capacity(count);
        for _ in 0..count {
            let table_offset = self.position();
            let offset = self.u64()?;
            let stored_bytes = self.u32()?;
            if !(HEADER_SIZE as u64..self.data_limit).contains(&offset)
                || !(2..=MAX_BLOCK as u32).contains(&stored_bytes)
                || u64::from(stored_bytes) > self.data_limit - offset
            {
                return Err(invalid("FSDB indexed block exceeds data region"));
            }
            blocks.push(Block {
                offset,
                stored_bytes,
                table_offset,
            });
        }
        Ok(blocks)
    }

    fn transaction_tables(&mut self, base: u64, limit: u64) -> io::Result<[Vec<Block>; 3]> {
        if self.bytes(1)? != [0xff] {
            return Err(invalid("unrecognized FSDB declaration snapshot"));
        }
        self.u64()?;
        // The transaction trailer uses offsets relative to its own data.
        // Its descriptors do not contribute waveform declarations or signal IDs.
        let mut groups: [Vec<Block>; 3] = Default::default();
        for group in &mut groups {
            let count = self.u32()? as usize;
            if count > 1_000_000 || count > self.remaining.len() / 12 {
                return Err(invalid("FSDB transaction table count exceeds bounds"));
            }
            for _ in 0..count {
                let table_offset = self.position();
                let relative = self.u64()?;
                let size = self.u32()?;
                if !(2..=MAX_BLOCK as u32).contains(&size) {
                    return Err(invalid("invalid FSDB transaction block size"));
                }
                let offset = relative.checked_sub(8).and_then(|value| base.checked_add(value))
                    .ok_or_else(|| invalid("FSDB transaction block offset exceeds bounds"))?;
                group.push(Block { offset, stored_bytes: size, table_offset });
            }
        }
        let mut blocks: Vec<_> = groups.iter().flatten().collect();
        blocks.sort_unstable_by_key(|block| block.offset);
        let mut end = base;
        for block in blocks {
            if block.offset != end || block.offset >= limit || u64::from(block.stored_bytes) > limit - block.offset {
                return Err(invalid("FSDB transaction block range exceeds bounds"));
            }
            end += u64::from(block.stored_bytes);
        }
        if !self.finished() || end != limit {
            return Err(invalid("unrecognized FSDB declaration trailer"));
        }
        Ok(groups)
    }
}
