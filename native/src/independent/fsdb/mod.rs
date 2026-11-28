// SPDX-License-Identifier: MPL-2.0

mod connections;
mod declarations;
mod events;
mod plain;
mod templates;

use super::{
    bytes::invalid,
    codec::{Codec, Compression, MAX_BLOCK},
};
use crate::fsdb_container::Container;
pub use declarations::Declaration;
pub use events::Events;
use std::collections::{HashMap, HashSet};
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
    real_signals: HashSet<u32>,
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
        let real_signals: HashSet<_> = declarations.iter().chain(&hidden)
            .filter(|row| row.real)
            .map(|row| row.native_id)
            .collect();
        let mut widths = HashMap::new();
        for row in declarations.iter().chain(&hidden) {
            let entry = widths
                .entry(row.native_id)
                .or_insert((row.width as usize, row.supported && !row.real));
            if entry.0 != row.width as usize {
                return Err(invalid("FSDB aliases of the same ID have different widths"));
            }
            if row.real != real_signals.contains(&row.native_id) {
                return Err(invalid("FSDB aliases of the same ID have different encodings"));
            }
            entry.1 &= row.supported && !row.real;
        }
        for row in &mut declarations {
            if !row.real {
                row.supported = widths[&row.native_id].1;
            }
        }
        let events = events::EventReader::open(&mut file)?;
        Ok(Self {
            file,
            declarations,
            widths,
            real_signals,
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
        for (tick, value) in events[first..].iter().take_while(|event| event.0 <= end) {
            visit(*tick, value);
        }
        Ok(())
    }

    pub fn sample(&mut self, id: u32, tick: u64) -> io::Result<Option<String>> {
        let events = self.stable_events(id, tick, tick, Some(tick))?;
        let end = events.partition_point(|event| event.0 <= tick);
        Ok(events[..end].last().map(|(_, value)| value.clone()))
    }

    fn stable_events(
        &mut self,
        id: u32,
        start: u64,
        end: u64,
        sample_tick: Option<u64>,
    ) -> io::Result<Arc<Events>> {
        let &(width, supported) = self
            .widths
            .get(&id)
            .ok_or_else(|| invalid("Unknown FSDB signal ID"))?;
        let real = self.real_signals.contains(&id);
        if !supported && !real {
            return Err(invalid("Unsupported FSDB signal encoding"));
        }
        if self.events.indexed(id) {
            let encoding = if real { events::Encoding::Real } else { events::Encoding::Digital(width) };
            Ok(Arc::new(self.events.events(&mut self.file, id, encoding, start, end)?))
        } else if real {
            Err(invalid("FSDB real signal has no indexed samples"))
        } else {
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
    }

    pub fn query_ordered(
        &mut self,
        id: u32,
        start: u64,
        end: u64,
        limit: usize,
    ) -> io::Result<(Events, bool, Option<Vec<u32>>)> {
        if !self.file.container.has_event_sequence && !self.file.container.has_glitches {
            let (events, truncated) = self.query(id, start, end, limit)?;
            return Ok((events, truncated, None));
        }
        if start > end || !(1..=100_000).contains(&limit) {
            return Err(invalid("Invalid FSDB query bounds"));
        }
        let &(width, supported) = self
            .widths
            .get(&id)
            .ok_or_else(|| invalid("Unknown FSDB signal ID"))?;
        let encoding = if self.real_signals.contains(&id) {
            events::Encoding::Real
        } else if supported {
            events::Encoding::Digital(width)
        } else {
            return Err(invalid("Unsupported FSDB signal encoding"));
        };
        if !self.events.indexed(id) {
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
}
