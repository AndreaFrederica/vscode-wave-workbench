// SPDX-License-Identifier: MPL-2.0

mod assertion_index;
mod assertions;
mod connections;
mod declarations;
mod events;
mod plain;
mod templates;
mod transaction_stacks;
mod transactions;

use super::{
    bytes::invalid,
    codec::{Codec, Compression, MAX_BLOCK},
};
use crate::fsdb_container::Container;
pub use assertions::{read_assertion_expressions, read_assertions, AssertionSelection};
pub use declarations::{Declaration, HdlLanguage};
pub use events::Events;
pub use transactions::read_transactions;
use std::collections::HashMap;
use std::{
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    path::Path,
    sync::Arc,
};

pub struct FileReader {
    file: File,
    pub container: Container,
    codec: Codec,
}

impl FileReader {
    pub fn open(path: impl AsRef<Path>) -> io::Result<Self> {
        let mut file = File::open(path)?;
        let length = file.metadata()?.len();
        let container = Container::read(&mut file, length)?;
        let codec = Codec::open()?;
        Ok(Self {
            file,
            container,
            codec,
        })
    }

    fn read(&mut self, offset: u64, length: usize) -> io::Result<Vec<u8>> {
        if length > MAX_BLOCK
            || offset > self.container.file_bytes
            || length as u64 > self.container.file_bytes - offset
        {
            return Err(invalid("FSDB file range exceeds bounds"));
        }
        let mut bytes = vec![0; length];
        self.file.seek(SeekFrom::Start(offset))?;
        self.file.read_exact(&mut bytes)?;
        Ok(bytes)
    }

    fn block_at(
        &mut self,
        offset: u64,
        stored_bytes: u32,
        algorithm: Compression,
    ) -> io::Result<Vec<u8>> {
        let bytes = self.read(offset, stored_bytes as usize)?;
        self.codec.fsdb(algorithm, &bytes, None)
    }
}

pub struct Session {
    file: FileReader,
    pub declarations: Vec<Declaration>,
    widths: HashMap<u32, (usize, bool)>,
    encodings: HashMap<u32, events::Encoding>,
    events: events::EventReader,
    connections: Option<connections::Connections>,
}

impl Session {
    pub fn open(path: impl AsRef<Path>) -> io::Result<Self> {
        let mut file = FileReader::open(path)?;
        let block = file
            .container
            .snapshots
            .first()
            .and_then(|snapshot| snapshot.scopes.first())
            .ok_or_else(|| invalid("Missing FSDB scope declarations"))?;
        let first = file.block_at(block.offset, block.stored_bytes, Compression::Lzo1x)?;
        let (mut declarations, hidden) = if first.starts_with(&[0xfe, 0]) {
            (plain::declarations(&mut file)?, Vec::new())
        } else {
            declarations::declarations(&mut file)?
        };
        let mut widths = HashMap::new();
        let mut encodings = HashMap::new();
        for row in declarations.iter().chain(&hidden) {
            let width = row.width as usize;
            let encoding = match (row.class_member, row.text, row.real) {
                (true, true, _) => events::Encoding::ClassText { reference: row.object_reference },
                (true, false, real) => events::Encoding::ClassNumeric { width, real },
                (false, _, true) => events::Encoding::Real,
                (false, _, false) if row.std_logic => events::Encoding::VhdlStdLogic(width),
                (false, _, false) => events::Encoding::Digital(width),
            };
            let entry = widths
                .entry(row.native_id)
                .or_insert((width, row.supported && !row.real && !row.class_member));
            if entry.0 != width {
                return Err(invalid("FSDB aliases of the same ID have different widths"));
            }
            if *encodings.entry(row.native_id).or_insert(encoding) != encoding {
                return Err(invalid("FSDB aliases of the same ID have different encodings"));
            }
            entry.1 &= row.supported && !row.real && !row.class_member;
        }
        for row in &mut declarations {
            if !row.real && !row.class_member {
                row.supported = widths[&row.native_id].1;
            }
        }
        let events = events::EventReader::open(&mut file, declarations.iter().any(|row| row.text))?;
        Ok(Self {
            file,
            declarations,
            widths,
            encodings,
            events,
            connections: None,
        })
    }

    pub fn container(&self) -> &Container {
        &self.file.container
    }

    pub fn query(
        &mut self,
        id: u32,
        start: u64,
        end: u64,
        limit: usize,
    ) -> io::Result<(Events, bool)> {
        let mut block = self.query_with_logic(id, start, end, limit)?;
        if self.is_vhdl_logic(id) {
            project_std_logic(&mut block.0);
        }
        Ok(block)
    }

    pub fn is_vhdl_logic(&self, id: u32) -> bool {
        matches!(self.encodings.get(&id), Some(events::Encoding::VhdlStdLogic(_)))
    }

    pub fn query_with_logic(&mut self, id: u32, start: u64, end: u64, limit: usize) -> io::Result<(Events, bool)> {
        if start > end || !(1..=100_000).contains(&limit) {
            return Err(invalid("Invalid FSDB query bounds"));
        }
        let events = self.stable_events(id, start, end, None)?;
        Ok(crate::vcd::window(&events, start, end, limit))
    }

    pub fn scan_stable(
        &mut self,
        id: u32,
        start: u64,
        end: u64,
        mut visit: impl FnMut(u64, &str),
    ) -> io::Result<()> {
        if start > end {
            return Err(invalid("Invalid FSDB query bounds"));
        }
        let events = self.stable_events(id, start, end, None)?;
        let first = events.partition_point(|event| event.0 <= start).saturating_sub(1);
        let std_logic = self.is_vhdl_logic(id);
        for (tick, value) in events[first..].iter().take_while(|event| event.0 <= end) {
            if std_logic { visit(*tick, &project_std_logic_value(value)); }
            else { visit(*tick, value); }
        }
        Ok(())
    }

    pub fn sample(&mut self, id: u32, tick: u64) -> io::Result<Option<String>> {
        let events = self.stable_events(id, tick, tick, Some(tick))?;
        let end = events.partition_point(|event| event.0 <= tick);
        Ok(events[..end].last().map(|(_, value)| {
            if self.is_vhdl_logic(id) { project_std_logic_value(value) } else { value.clone() }
        }))
    }

    fn stable_events(
        &mut self,
        id: u32,
        start: u64,
        end: u64,
        sample_tick: Option<u64>,
    ) -> io::Result<Arc<Events>> {
        let encoding = self.encoding(id)?;
        if self.events.indexed(id) {
            let block = self.events.events(&mut self.file, id, encoding, start, end)?;
            if block.derive_from.is_none() {
                return Ok(Arc::new(block.events));
            }
        } else if encoding.is_class_member() {
            return Ok(Arc::new(Vec::new()));
        } else if encoding == events::Encoding::Real {
            return Err(invalid("FSDB real signal has no indexed samples"));
        } else if matches!(encoding, events::Encoding::VhdlStdLogic(_)) {
            return Err(invalid("FSDB VHDL std_logic has no indexed samples"));
        }
        if self.connections.is_none() {
            self.connections = Some(connections::Connections::open(&mut self.file)?);
        }
        self.connections.as_mut().unwrap().events(
            &mut self.file,
            &mut self.events,
            &self.widths,
            id,
            (start, end),
            sample_tick,
        )
    }

    pub fn query_ordered(
        &mut self,
        id: u32,
        start: u64,
        end: u64,
        limit: usize,
    ) -> io::Result<(Events, bool, Option<Vec<u32>>)> {
        let mut block = self.query_ordered_with_logic(id, start, end, limit)?;
        if self.is_vhdl_logic(id) {
            project_std_logic(&mut block.0);
        }
        Ok(block)
    }

    pub fn query_ordered_with_logic(
        &mut self, id: u32, start: u64, end: u64, limit: usize,
    ) -> io::Result<(Events, bool, Option<Vec<u32>>)> {
        if !self.file.container.has_event_sequence && !self.file.container.has_glitches {
            let (events, truncated) = self.query_with_logic(id, start, end, limit)?;
            return Ok((events, truncated, None));
        }
        if start > end || !(1..=100_000).contains(&limit) {
            return Err(invalid("Invalid FSDB query bounds"));
        }
        let encoding = self.encoding(id)?;
        if !self.events.indexed(id) {
            if matches!(encoding, events::Encoding::VhdlStdLogic(_)) {
                return Err(invalid("FSDB VHDL std_logic has no indexed samples"));
            }
            if encoding.is_class_member() {
                return Ok((Vec::new(), false, self.file.container.has_event_sequence.then(Vec::new)));
            }
            return Err(invalid("FSDB signal has no indexed ordered history"));
        }
        let block = self.events.read_chain(&mut self.file, id, encoding, start, end, true)?;
        let first = block.events.partition_point(|event| event.0 < start).saturating_sub(1);
        let last = block.events.partition_point(|event| event.0 <= end);
        let count = last - first;
        let range = first..first + count.min(limit);
        Ok((
            block.events[range.clone()].to_vec(),
            count > limit,
            self.file.container.has_event_sequence.then(|| block.sequence[range].to_vec()),
        ))
    }

    fn encoding(&self, id: u32) -> io::Result<events::Encoding> {
        let &encoding = self.encodings.get(&id).ok_or_else(|| invalid("Unknown FSDB signal ID"))?;
        let supported = match encoding {
            events::Encoding::Digital(_) | events::Encoding::VhdlStdLogic(_) => self.widths[&id].1,
            events::Encoding::ClassNumeric { width, real: false } => (1..=65536).contains(&width),
            _ => true,
        };
        if !supported {
            return Err(invalid("Unsupported FSDB signal encoding"));
        }
        Ok(encoding)
    }
}

fn project_std_logic_value(value: &str) -> String {
    value.chars().map(|bit| match bit {
        'L' => '0', 'H' => '1', 'Z' => 'z', 'U' | 'X' | 'W' | '-' => 'x', _ => bit,
    }).collect()
}

fn project_std_logic(events: &mut Events) {
    for (_, value) in events {
        *value = project_std_logic_value(value);
    }
}
