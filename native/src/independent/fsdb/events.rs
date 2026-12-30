// SPDX-License-Identifier: MPL-2.0

use super::{
    super::{
        bytes::{invalid, Cursor, Input},
        codec::{Compression, MAX_BLOCK},
    },
    FileReader,
};
use std::{
    collections::{HashSet, VecDeque},
    io,
    sync::Arc,
};
use serde::{Deserialize, Serialize};

pub type Events = Vec<(u64, String)>;
const PAGE: usize = 65536;
const STATES: &[u8; 4] = b"01xz";
const STD_LOGIC: &[u8; 9] = b"UX01ZWLH-";

#[derive(Default)]
pub(super) struct EventBlock {
    pub(super) events: Events,
    pub(super) sequence: Vec<u32>,
    pub(super) derive_from: Option<u64>,
}

struct Dictionary {
    mode: usize,
    deltas: Vec<u64>,
}

fn dictionaries(bytes: &[u8]) -> io::Result<Vec<Dictionary>> {
    let mut input = Cursor::new(bytes);
    let mut dictionaries = Vec::new();
    while !input.remaining().is_empty() {
        input.expect(0xfe)?;
        let count = input.uint(4)? as usize;
        let mode = input.byte()? as usize;
        if !(1..=1_000_000).contains(&count) || !matches!(mode, 4 | 8) {
            return Err(invalid("Invalid FSDB time dictionary header"));
        }
        let mut deltas = Vec::with_capacity(count);
        let mut seen = HashSet::new();
        while deltas.len() < count {
            let widths = input.byte()?;
            let group_count = (count - deltas.len()).min(4);
            for i in 0..group_count {
                let size = 1 << ((widths >> (i * 2)) & 3);
                if size > mode {
                    return Err(invalid("FSDB delta exceeds time dictionary width"));
                }
                let delta = timestamp(&mut input, size)?;
                if !seen.insert(delta) {
                    return Err(invalid("Duplicate FSDB time dictionary entry"));
                }
                deltas.push(delta);
            }
            if u16::from(widths) >> (group_count * 2) != 0 {
                return Err(invalid("Nonzero unused time dictionary width bits"));
            }
        }
        if deltas[0] != 0 {
            return Err(invalid("Missing zero entry in FSDB time dictionary"));
        }
        dictionaries.push(Dictionary { mode, deltas });
    }
    Ok(dictionaries)
}

pub(super) fn timestamp(input: &mut impl Input, size: usize) -> io::Result<u64> {
    let time = input.uint(size)?;
    // The file stores the high word first for full-width timestamps.
    Ok(if size == 8 {
        time.rotate_left(32)
    } else {
        time
    })
}

fn delta(input: &mut impl Input, deltas: &[u64], width: usize) -> io::Result<u64> {
    let index = input.uint(width)? as usize;
    deltas
        .get(index)
        .copied()
        .ok_or_else(|| invalid("FSDB time delta index out of bounds"))
}

struct Packet {
    block: EventBlock,
    max_delta: u64,
    time: u64,
    states: u8,
    count: usize,
}

impl Packet {
    fn new(count: usize, ordered: bool) -> Self {
        Self {
            block: EventBlock {
                events: Vec::with_capacity(count),
                sequence: Vec::with_capacity(if ordered { count } else { 0 }),
                derive_from: None,
            },
            max_delta: 0,
            time: 0,
            states: 0,
            count,
        }
    }

    fn push(&mut self, value: String, delta: u64, state_flags: u8) -> io::Result<()> {
        if self.block.events.len() >= self.count {
            return Err(invalid(
                "FSDB value packet exceeds its declared event count",
            ));
        }
        self.time = self
            .time
            .checked_add(delta)
            .ok_or_else(|| invalid("FSDB timestamp overflow"))?;
        if !self.block.events.is_empty() {
            self.max_delta = self.max_delta.max(delta);
        }
        self.states |= state_flags;
        self.block.events.push((self.time, value));
        Ok(())
    }

    fn finish(self, states: u8) -> io::Result<(EventBlock, u64)> {
        if self.block.events.len() != self.count || self.states != states {
            return Err(invalid(
                "FSDB packet event count or four-state flags disagree with record",
            ));
        }
        Ok((self.block, self.max_delta))
    }
}

fn event_opcode(raw: u8, ordered: bool) -> (u8, Option<usize>) {
    if ordered && raw != 0xc1 {
        (raw & 0x3f, Some(1 << (raw >> 6)))
    } else {
        (raw, None)
    }
}

fn read_sequence(input: &mut impl Input, packet: &mut Packet, width: Option<usize>) -> io::Result<()> {
    if let Some(width) = width {
        let sequence = u32::try_from(input.uint(width)?)
            .map_err(|_| invalid("FSDB event sequence exceeds u32"))?;
        packet.block.sequence.push(sequence);
    }
    Ok(())
}

#[derive(Clone, Copy)]
struct EventFormat {
    sequence: bool,
    glitches: bool,
    class_member: bool,
}

impl EventFormat {
    fn read_value_metadata(
        self, input: &mut impl Input, packet: &mut Packet, sequence_width: Option<usize>,
    ) -> io::Result<()> {
        read_sequence(input, packet, sequence_width)?;
        if self.class_member {
            input.expect(0)?;
        }
        Ok(())
    }
}

fn scalar_packet(
    input: &mut impl Input,
    deltas: &[u64],
    count: usize,
    states: u8,
    format: EventFormat,
    std_logic: bool,
) -> io::Result<(EventBlock, u64)> {
    let mut packet = Packet::new(count, format.sequence);
    let mut history = [(0, 0); 2];
    let binary_low = if std_logic { 3 } else { 1 };
    let binary_high = binary_low + 1;
    loop {
        let (opcode, sequence_width) = event_opcode(input.byte()?, format.sequence);
        let state = opcode & 15;
        if opcode == 0xc1 {
            return packet.finish(states);
        }
        if matches!(opcode, 0x40..=0x50 | 0x60) {
            let repeat = match opcode {
                0x40 => input.uint(1)?,
                0x50 => input.uint(2)?,
                0x60 => input.uint(4)?,
                _ => u64::from((opcode & 15) - 1),
            };
            if repeat == 0
                || packet.block.events.len() < 2
                || ((history[0].0, history[1].0) != (binary_low, binary_high)
                    && (history[0].0, history[1].0) != (binary_high, binary_low))
            {
                return Err(invalid(
                    "FSDB clock run requires alternating binary history",
                ));
            }
            let pattern = history;
            for i in 0..repeat as usize {
                let (state, delay) = pattern[i & 1];
                push_scalar(&mut packet, &mut history, state, delay, std_logic)?;
            }
            continue;
        }
        if !(1..=if std_logic { 9 } else { 4 }).contains(&state) {
            return Err(invalid(format!(
                "Unrecognized FSDB scalar operation {opcode:#x}"
            )));
        }
        let delay = match opcode >> 4 {
            0..=2 => delta(input, deltas, 1 << (opcode >> 4))?,
            3 if format.glitches || packet.block.events.is_empty() => 0,
            _ => {
                return Err(invalid(format!(
                    "Unrecognized FSDB scalar operation {opcode:#x}"
                )))
            }
        };
        push_scalar(&mut packet, &mut history, state, delay, std_logic)?;
        read_sequence(input, &mut packet, sequence_width)?;
    }
}

fn push_scalar(
    packet: &mut Packet,
    history: &mut [(u8, u64); 2],
    state: u8,
    delta: u64,
    std_logic: bool,
) -> io::Result<()> {
    let states = if std_logic { STD_LOGIC.as_slice() } else { STATES };
    let value = states[state as usize - 1];
    packet.push(char::from(value).to_string(), delta, logic_state_flags(value))?;
    *history = [history[1], (state, delta)];
    Ok(())
}

fn logic_state_flags(value: u8) -> u8 {
    match value {
        b'x' | b'U' | b'X' | b'W' | b'-' => 8,
        b'z' | b'Z' => 16,
        _ => 0,
    }
}

fn vector_packet(
    input: &mut impl Input,
    deltas: &[u64],
    count: usize,
    states: u8,
    width: usize,
    format: EventFormat,
    std_logic: bool,
) -> io::Result<(EventBlock, u64)> {
    let encoding = input.uint(2)?;
    if !(if std_logic { encoding == 6 } else { matches!(encoding, 4 | 0x0a | 0x0b | 0x19 | 0x1a) })
        || input.uint(4)? != width as u64 {
        return Err(invalid("FSDB vector width or encoding mismatch"));
    }
    let byte_packed = matches!(encoding, 0x0b | 0x1a);
    let xor = matches!(encoding, 0x19 | 0x1a);
    let plane_bytes = if std_logic {
        0
    } else if byte_packed {
        width.div_ceil(8)
    } else {
        width.div_ceil(32) * 4
    };
    let mut packet = Packet::new(count, format.sequence);
    let mut previous_value = vec![0; plane_bytes];
    let mut previous_mask = vec![0; plane_bytes];
    let mut value = vec![0; plane_bytes];
    let mut mask = vec![0; plane_bytes];
    loop {
        let (opcode, sequence_width) = event_opcode(input.byte()?, format.sequence);
        let delay = match opcode {
            0xc1 => return packet.finish(states),
            0x30 | 0x38
                if (format.glitches || packet.block.events.is_empty())
                    && (opcode == 0x30 || !matches!(encoding, 4 | 6)) => 0,
            0 | 0x10 | 0x20 => delta(input, deltas, 1 << (opcode >> 4))?,
            8 | 0x18 | 0x28 if !matches!(encoding, 4 | 6) => delta(input, deltas, 1 << (opcode >> 4))?,
            _ => {
                return Err(invalid(format!(
                    "Unrecognized FSDB vector operation {opcode:#x}"
                )))
            }
        };
        format.read_value_metadata(input, &mut packet, sequence_width)?;
        if std_logic {
            let packed = input.take(width.div_ceil(2))?;
            let mut bits = String::with_capacity(width);
            let mut flags = 0;
            for bit in 0..width {
                let code = (packed[bit / 2] >> (4 * (bit % 2))) & 15;
                let state = *STD_LOGIC.get(usize::from(code))
                    .ok_or_else(|| invalid("Invalid FSDB VHDL vector state"))?;
                flags |= logic_state_flags(state);
                bits.push(char::from(state));
            }
            packet.push(bits, delay, flags)?;
            continue;
        }
        if encoding == 4 {
            let literal = input.take(width)?;
            let mut bits = String::with_capacity(width);
            let mut flags = 0;
            for state in literal {
                let byte = STATES
                    .get(*state as usize)
                    .ok_or_else(|| invalid("Invalid four-state literal"))?;
                bits.push(char::from(*byte));
                flags |= match state {
                    2 => 8,
                    3 => 16,
                    _ => 0,
                };
            }
            packet.push(bits, delay, flags)?;
            continue;
        }
        if opcode & 8 != 0 {
            value.copy_from_slice(input.take(plane_bytes)?);
            mask.fill(0);
        } else if byte_packed {
            value.copy_from_slice(input.take(plane_bytes)?);
            mask.copy_from_slice(input.take(plane_bytes)?);
        } else {
            for (m, v) in mask.chunks_exact_mut(4).zip(value.chunks_exact_mut(4)) {
                m.copy_from_slice(input.take(4)?);
                v.copy_from_slice(input.take(4)?);
            }
        }
        let mut flags = 0;
        for i in 0..plane_bytes {
            if xor {
                value[i] ^= previous_value[i];
                mask[i] ^= previous_mask[i];
                previous_value[i] = value[i];
                previous_mask[i] = mask[i];
            }
            // Presence flags cover physical padding as well as the declared bits.
            if value[i] & mask[i] != 0 {
                flags |= 8;
            }
            if !value[i] & mask[i] != 0 {
                flags |= 16;
            }
        }
        let bits: String = (0..width)
            .rev()
            .map(|bit| {
                let local = bit % 8;
                let index = ((mask[bit / 8] >> local & 1) << 1)
                    | ((value[bit / 8] >> local & 1) ^ (mask[bit / 8] >> local & 1));
                char::from(STATES[index as usize])
            })
            .collect();
        packet.push(bits, delay, flags)?;
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Encoding {
    Digital(usize),
    VhdlStdLogic(usize),
    Real,
    ClassNumeric { width: usize, real: bool },
    ClassText { reference: bool },
}

impl Encoding {
    pub(super) fn is_class_member(self) -> bool {
        matches!(self, Self::ClassNumeric { .. } | Self::ClassText { .. })
    }
}

pub(super) struct Symbols {
    bytes: Vec<u8>,
    starts: Vec<usize>,
}

impl Symbols {
    pub(super) fn open(file: &mut FileReader) -> io::Result<Self> {
        let address = Cursor::new(&file.read(0x420, 8)?).uint(8)?;
        let range = file.container.window_extensions.clone();
        if !range.contains(&address) || range.end - address < 12 {
            return Err(invalid("FSDB class symbol pointer lies outside the window extension"));
        }
        let stored_bytes = Cursor::new(&file.read(address + 8, 4)?).uint(4)? as u32;
        if u64::from(stored_bytes) > range.end - address - 12 {
            return Err(invalid("FSDB class symbol block exceeds the window extension"));
        }
        let bytes = file.block_at(address + 12, stored_bytes, Compression::Lzo1c)?;
        let mut starts = vec![0];
        for (index, &byte) in bytes.iter().enumerate() {
            if byte == 0 {
                if starts.len() >= 1_000_001 {
                    return Err(invalid("FSDB class symbol count exceeds budget"));
                }
                starts.push(index + 1);
            }
        }
        if starts.last() != Some(&bytes.len()) {
            return Err(invalid("Unterminated FSDB class symbol table"));
        }
        Ok(Self { bytes, starts })
    }

    pub(super) fn value(&self, id: u32) -> io::Result<&str> {
        let id = id as usize;
        if id >= self.starts.len() - 1 {
            return Err(invalid("FSDB class symbol ID is out of bounds"));
        }
        let (start, end) = (self.starts[id], self.starts[id + 1]);
        std::str::from_utf8(&self.bytes[start..end - 1])
            .map_err(|_| invalid("Invalid UTF-8 in FSDB class symbol"))
    }

    fn assertion_status(&self, id: u32) -> bool {
        matches!(self.value(id), Ok("success" | "nonvacuous-success" | "failure" | "match" |
            "no-match" | "incomplete" | "vacuous-success" | "vacuous-match" | "disabled" |
            "accepted" | "on" | "off" | "kill"))
    }
}

fn text_packet(
    input: &mut impl Input,
    deltas: &[u64],
    count: usize,
    states: u8,
    format: EventFormat,
    symbols: &Symbols,
    reference: bool,
) -> io::Result<(EventBlock, u64)> {
    if input.uint(2)? != 0x0222 || input.uint(4)? != 4 || states != 0 {
        return Err(invalid("Unrecognized FSDB class text packet header"));
    }
    let mut packet = Packet::new(count, format.sequence);
    let mut decoded_bytes = 0;
    loop {
        let (opcode, sequence_width) = event_opcode(input.byte()?, format.sequence);
        let delay = match opcode {
            0xc1 => return packet.finish(states),
            0x30 if format.glitches || packet.block.events.is_empty() => 0,
            0 | 0x10 | 0x20 => delta(input, deltas, 1 << (opcode >> 4))?,
            _ => return Err(invalid(format!("Unrecognized FSDB class text operation {opcode:#x}"))),
        };
        format.read_value_metadata(input, &mut packet, sequence_width)?;
        let index = input.uint(4)? as u32;
        let text = symbols.value(index)?;
        let value = if reference {
            text.to_owned()
        } else {
            serde_json::to_string(text).map_err(|error| invalid(error.to_string()))?
        };
        decoded_bytes += value.len();
        if decoded_bytes > MAX_BLOCK {
            return Err(invalid("FSDB class packet exceeds decoded text budget"));
        }
        packet.push(value, delay, 0)?;
    }
}

fn real_packet(
    input: &mut impl Input,
    deltas: &[u64],
    count: usize,
    states: u8,
    format: EventFormat,
) -> io::Result<(EventBlock, u64)> {
    if input.uint(2)? != 0x0304 || input.uint(4)? != 8 || states != 0 {
        return Err(invalid("Unrecognized FSDB real packet header"));
    }
    let mut packet = Packet::new(count, format.sequence);
    loop {
        let (opcode, sequence_width) = event_opcode(input.byte()?, format.sequence);
        let delay = match opcode {
            0xc1 => return packet.finish(states),
            0x30 if format.glitches || packet.block.events.is_empty() => 0,
            0 | 0x10 | 0x20 => delta(input, deltas, 1 << (opcode >> 4))?,
            _ => {
                return Err(invalid(format!(
                    "Unrecognized FSDB real operation {opcode:#x}"
                )))
            }
        };
        format.read_value_metadata(input, &mut packet, sequence_width)?;
        let bits = input.uint(8)?;
        let sample = f64::from_bits(bits);
        packet.push(format!("{sample:e}"), delay, 0)?;
    }
}

fn packet(
    input: &mut impl Input,
    deltas: &[u64],
    count: usize,
    states: u8,
    encoding: Encoding,
    format: EventFormat,
    symbols: Option<&Symbols>,
) -> io::Result<(EventBlock, u64)> {
    if encoding.is_class_member() {
        // Dynamic instance slots carry this tag before the value format.
        input.expect(0x28)?;
    }
    let width = match encoding {
        Encoding::Digital(1) | Encoding::VhdlStdLogic(1) => {
            input.expect(0)?;
            return scalar_packet(input, deltas, count, states, format, encoding == Encoding::VhdlStdLogic(1));
        }
        Encoding::Real | Encoding::ClassNumeric { real: true, .. } => {
            return real_packet(input, deltas, count, states, format);
        }
        Encoding::ClassText { reference } => {
            let symbols = symbols.ok_or_else(|| invalid("Missing FSDB class symbol table"))?;
            return text_packet(input, deltas, count, states, format, symbols, reference);
        }
        Encoding::Digital(width) | Encoding::VhdlStdLogic(width) |
        Encoding::ClassNumeric { width, real: false } => width,
    };
    if count.checked_mul(width).is_none_or(|size| size > MAX_BLOCK) {
        return Err(invalid("FSDB packet exceeds decoded bit budget"));
    }
    vector_packet(input, deltas, count, states, width, format, matches!(encoding, Encoding::VhdlStdLogic(_)))
}

#[derive(Clone, Copy)]
struct Location {
    address: u64,
    state_flags: u8,
}

fn locations(file: &mut FileReader) -> io::Result<Vec<Location>> {
    let start = Cursor::new(&file.read(0x410, 8)?).uint(8)?;
    if start < 0x900 {
        return Err(invalid("FSDB index-location pointer outside data region"));
    }
    let size = Cursor::new(&file.read(start, 8)?).uint(8)?;
    if !(12..=MAX_BLOCK as u64).contains(&size) || size > file.container.file_bytes - start {
        return Err(invalid("FSDB index-location section exceeds bounds"));
    }
    let packed = file.read(start + 8, size as usize - 8)?;
    let mut cursor = Cursor::new(&packed);
    let mut bytes = Vec::new();
    while !cursor.remaining().is_empty() {
        let length = cursor.uint(4)? as usize;
        let block = file
            .codec
            .fsdb(Compression::Lzo1c, cursor.take(length)?, None)?;
        if !cursor.remaining().is_empty() && block.len() != 1_048_572 {
            return Err(invalid("Unrecognized FSDB index-location block capacity"));
        }
        if bytes.len() + block.len() > MAX_BLOCK {
            return Err(invalid("FSDB index-location table exceeds bounds"));
        }
        bytes.extend(block);
    }
    if bytes.len() as u64 != (u64::from(file.container.header_max_id) + 1) * 9 {
        return Err(invalid(
            "FSDB index-location length disagrees with the header",
        ));
    }
    let mut cursor = Cursor::new(&bytes);
    let mut records = Vec::with_capacity(bytes.len() / 9);
    // VCS can set bit 2 for coincident assertion results and transactions,
    // independently of the digital glitch and event sequence header flags.
    const KNOWN_FLAGS: u8 = 7;
    while !cursor.remaining().is_empty() {
        let address = cursor.uint(8)?;
        let flags = cursor.byte()?;
        if flags & !KNOWN_FLAGS != 0 || records.is_empty() && address != 0 {
            return Err(invalid(
                "Invalid FSDB index-location flags or initial address",
            ));
        }
        records.push(Location {
            address,
            state_flags: (flags & 3) << 3,
        });
    }
    Ok(records)
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum PageKind {
    Index,
    Value,
}

struct PageCache {
    pages: VecDeque<((PageKind, usize, usize), Arc<[u8]>)>,
    used: usize,
}

impl PageCache {
    fn get(
        &mut self,
        file: &mut FileReader,
        kind: PageKind,
        window: usize,
        page: usize,
    ) -> io::Result<Arc<[u8]>> {
        let key = (kind, window, page);
        if let Some(index) = self.pages.iter().position(|(stored, _)| *stored == key) {
            let entry = self.pages.remove(index).unwrap();
            let bytes = entry.1.clone();
            self.pages.push_back(entry);
            return Ok(bytes);
        }
        let window_blocks = file
            .container
            .windows
            .get(window)
            .ok_or_else(|| invalid("FSDB page window out of bounds"))?;
        let (blocks, compression) = match kind {
            PageKind::Index => (&window_blocks.indexes, Compression::Lzo1x),
            PageKind::Value => (&window_blocks.values, Compression::ZlibLzo1c),
        };
        let block = blocks
            .get(page)
            .ok_or_else(|| invalid("FSDB record continues beyond its page table"))?;
        let bytes: Arc<[u8]> = file
            .block_at(block.offset, block.stored_bytes, compression)?
            .into();
        if bytes.is_empty()
            || bytes.len() > PAGE
            || kind == PageKind::Index && window == 0 && page == 0 && bytes[0] != 0x11
        {
            return Err(invalid("Invalid FSDB data page"));
        }
        while self.used + bytes.len() > 24 * 1024 * 1024 {
            self.used -= self.pages.pop_front().unwrap().1.len();
        }
        self.used += bytes.len();
        self.pages.push_back((key, bytes.clone()));
        Ok(bytes)
    }
}

struct PagedInput<'a> {
    file: &'a mut FileReader,
    cache: &'a mut PageCache,
    kind: PageKind,
    window: usize,
    page_index: usize,
    page: Arc<[u8]>,
    position: usize,
    total: usize,
    scratch: Vec<u8>,
}

impl<'a> PagedInput<'a> {
    fn new(
        file: &'a mut FileReader,
        cache: &'a mut PageCache,
        kind: PageKind,
        window: usize,
        page_index: usize,
        position: usize,
    ) -> io::Result<Self> {
        let page = cache.get(file, kind, window, page_index)?;
        if position >= page.len() {
            return Err(invalid("FSDB record points to the unmapped tail of a page"));
        }
        Ok(Self {
            file,
            cache,
            kind,
            window,
            page_index,
            page,
            position,
            total: 0,
            scratch: Vec::new(),
        })
    }
}

impl Input for PagedInput<'_> {
    fn take(&mut self, count: usize) -> io::Result<&[u8]> {
        self.total = self
            .total
            .checked_add(count)
            .filter(|&total| total <= MAX_BLOCK)
            .ok_or_else(|| invalid("FSDB record exceeds byte budget"))?;
        if count <= self.page.len() - self.position {
            let begin = self.position;
            self.position += count;
            return Ok(&self.page[begin..self.position]);
        }
        self.scratch.clear();
        while self.scratch.len() < count {
            let amount = (self.page.len() - self.position).min(count - self.scratch.len());
            self.scratch
                .extend_from_slice(&self.page[self.position..self.position + amount]);
            self.position += amount;
            if self.scratch.len() == count {
                break;
            }
            if self.kind == PageKind::Value && self.page.len() != PAGE {
                return Err(invalid("FSDB value record extends past a short page"));
            }
            self.page_index += 1;
            self.page = self
                .cache
                .get(self.file, self.kind, self.window, self.page_index)?;
            self.position = 0;
        }
        Ok(&self.scratch)
    }
}

pub(super) struct EventReader {
    table: Vec<Location>,
    dictionaries: Vec<Dictionary>,
    index_bases: Vec<usize>,
    cache: PageCache,
    symbols: Option<Symbols>,
}

// A zero-count inline record marks the tick when the connection program
// takes over. Its prefix can be stored immediately before it in the same
// window. Other backlinks must cross a window boundary.
fn connection_marker(flags: u64) -> bool {
    flags & !7 == 0xc0
}

fn index_record<'a>(
    file: &'a mut FileReader,
    cache: &'a mut PageCache,
    index_bases: &[usize],
    address: u64,
) -> io::Result<(PagedInput<'a>, usize, u64, u64)> {
    let page = (address >> 16) as usize;
    let window = index_window(index_bases, page)?;
    let mut input = PagedInput::new(
        file,
        cache,
        PageKind::Index,
        window,
        page - index_bases[window],
        (address & 0xffff) as usize,
    )?;
    let flags = input.uint(2)?;
    let backwards = input.uint(1 << (flags & 3))?;
    let previous = if backwards == 0 {
        0
    } else {
        address.checked_sub(backwards).ok_or_else(|| invalid("FSDB backward record link underflows"))?
    };
    if previous != 0 && !connection_marker(flags)
        && index_window(index_bases, (previous >> 16) as usize)? >= window
    {
        return Err(invalid("FSDB backlink does not refer to an earlier window"));
    }
    Ok((input, window, flags, previous))
}

struct ExternalRecord {
    value_page: usize,
    value_position: usize,
    count: usize,
    max_delta: u64,
    first: u64,
    last: u64,
    states: u8,
}

impl ExternalRecord {
    fn read(input: &mut PagedInput<'_>, window: usize, flags: u64, repeated_ticks: bool) -> io::Result<Self> {
        let known_flags = if repeated_ticks { 0x7fff } else { 0x3fff };
        if flags & !known_flags != 0 {
            return Err(invalid("Unrecognized FSDB external event record flags"));
        }
        let address = input.uint(1 << ((flags >> 2) & 3))?;
        let max_delta = timestamp(input, 1 << ((flags >> 4) & 3))?;
        let count = input.uint(1 << ((flags >> 6) & 3))?;
        let first = timestamp(input, 1 << ((flags >> 8) & 3))?;
        let last = timestamp(input, 1 << ((flags >> 10) & 3))?;
        if !(1..=1_000_000).contains(&count) || first > last {
            return Err(invalid("Invalid FSDB external event count or bounds"));
        }
        let pages = &input.file.container.windows[window];
        let value_page = (address >> 16).checked_sub(u64::from(pages.value_page_base))
            .ok_or_else(|| invalid("FSDB value page precedes the window"))? as usize;
        if value_page >= pages.values.len() {
            return Err(invalid("FSDB value page lies outside the window"));
        }
        Ok(Self { value_page, value_position: (address & 0xffff) as usize, count: count as usize,
            max_delta, first, last, states: ((flags >> 9) & 0x18) as u8 })
    }

    fn values<'a>(&self, input: PagedInput<'a>, window: usize) -> io::Result<PagedInput<'a>> {
        PagedInput::new(input.file, input.cache, PageKind::Value, window, self.value_page, self.value_position)
    }

    fn check_times(&self, max_delta: u64, first: u64, last: u64) -> io::Result<()> {
        if (max_delta, first, last) != (self.max_delta, self.first, self.last) {
            return Err(invalid("FSDB event timestamps disagree with record metadata"));
        }
        Ok(())
    }
}

fn relation_packet(
    input: &mut impl Input,
    deltas: &[u64],
    record: &ExternalRecord,
    sequence: bool,
) -> io::Result<Vec<(u64, u64)>> {
    input.expect(0x25)?;
    let mut pairs = Vec::with_capacity(record.count);
    let (mut first, mut last, mut max_delta) = (0, 0u64, 0);
    for index in 0..record.count {
        let (opcode, sequence_width) = event_opcode(input.byte()?, sequence);
        if opcode >= 0x40 {
            return Err(invalid("Unrecognized FSDB transaction relation opcode"));
        }
        let time_width = opcode >> 4;
        let delay = if time_width == 3 { 0 } else { delta(input, deltas, 1 << time_width)? };
        if index == 0 {
            first = delay;
        } else {
            max_delta = max_delta.max(delay);
        }
        last = last.checked_add(delay).ok_or_else(|| invalid("FSDB relation timestamp overflow"))?;
        if let Some(width) = sequence_width {
            input.uint(width)?;
        }
        let source = input.uint(1 << ((opcode >> 2) & 3))?;
        let target = input.uint(1 << (opcode & 3))?;
        pairs.push((source, target));
    }
    input.expect(0xc1)?;
    record.check_times(max_delta, first, last)?;
    Ok(pairs)
}

#[derive(PartialEq, Eq)]
pub(super) struct AssertionAttempt {
    pub(super) start: u64,
    pub(super) end: u64,
    pub(super) status: u32,
}

pub(super) const ASSERTION_GROUP_ROWS: usize = 256;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AssertionCheckpoint {
    window: usize,
    address: usize,
    #[serde(with = "super::assertion_index::decimal")]
    previous_end: u64,
    #[serde(default)]
    status_first: bool,
}

pub(super) struct AssertionGroup {
    pub(super) checkpoint: AssertionCheckpoint,
    pub(super) attempts: Vec<AssertionAttempt>,
}

fn assertion_sample(
    input: &mut impl Input,
    deltas: &[u64],
    sequence: bool,
    previous_end: u64,
    status_first: bool,
) -> io::Result<AssertionAttempt> {
    let (opcode, sequence_width) = event_opcode(input.byte()?, sequence);
    if opcode >= 0x40 {
        return Err(invalid("Unrecognized FSDB assertion packet operation"));
    }
    let time_width = opcode >> 4;
    let delay = if time_width == 3 {
        0
    } else if deltas.is_empty() {
        // Switch-dump continuation files store the ending tick and later deltas directly.
        timestamp(input, 1 << time_width)?
    } else {
        delta(input, deltas, 1 << time_width)?
    };
    let end = previous_end.checked_add(delay).ok_or_else(|| invalid("FSDB assertion timestamp overflow"))?;
    if let Some(width) = sequence_width {
        input.uint(width)?;
    }
    let first_width = 1 << ((opcode >> 2) & 3);
    let second_width = 1 << (opcode & 3);
    let (duration, status) = if status_first {
        let status = input.uint(first_width)?;
        (timestamp(input, second_width)?, status)
    } else {
        (timestamp(input, first_width)?, input.uint(second_width)?)
    };
    let start = end.checked_sub(duration).ok_or_else(|| invalid("FSDB assertion starts before tick zero"))?;
    let status = u32::try_from(status)
        .map_err(|_| invalid("FSDB assertion status exceeds u32"))?;
    Ok(AssertionAttempt { start, end, status })
}

fn assertion_packet(
    input: &mut PagedInput<'_>,
    deltas: &[u64],
    record: &ExternalRecord,
    sequence: bool,
    status_first: bool,
) -> io::Result<Vec<AssertionGroup>> {
    if input.take(6)? != [0x1b, 3, 16, 0, 0, 0] || record.states != 0 {
        return Err(invalid("Unrecognized FSDB assertion packet header"));
    }
    let mut groups = Vec::with_capacity(record.count.div_ceil(ASSERTION_GROUP_ROWS));
    let (mut first, mut end, mut max_delta) = (None, 0u64, 0);
    for offset in (0..record.count).step_by(ASSERTION_GROUP_ROWS) {
        let checkpoint = AssertionCheckpoint {
            window: input.window, address: input.page_index * PAGE + input.position, previous_end: end, status_first,
        };
        let mut attempts = Vec::with_capacity((record.count - offset).min(ASSERTION_GROUP_ROWS));
        for _ in offset..(offset + ASSERTION_GROUP_ROWS).min(record.count) {
            let attempt = assertion_sample(input, deltas, sequence, end, status_first)?;
            if first.is_some() {
                max_delta = max_delta.max(attempt.end - end);
            } else {
                first = Some(attempt.end);
            }
            end = attempt.end;
            attempts.push(attempt);
        }
        groups.push(AssertionGroup { checkpoint, attempts });
    }
    input.expect(0xc1)?;
    record.check_times(max_delta, first.unwrap(), end)?;
    Ok(groups)
}

impl EventReader {
    pub(super) fn open(file: &mut FileReader, has_class_text: bool) -> io::Result<Self> {
        let mut remaining = file.container.dictionary_decoded_bytes as usize;
        let mut dictionary = Vec::with_capacity(remaining);
        for index in 0..file.container.dictionary_blocks.len() {
            let block = &file.container.dictionary_blocks[index];
            let expected = if index + 1 == file.container.dictionary_blocks.len() {
                remaining
            } else {
                1 << 20
            };
            let bytes = file.read(block.offset, block.stored_bytes as usize)?;
            dictionary.extend(file.codec.fsdb(Compression::Lzo1c, &bytes, Some(expected))?);
            remaining -= expected;
        }
        let dictionaries = if file.container.dictionary_offset == 0 {
            (0..file.container.windows.len())
                .map(|_| Dictionary { mode: 0, deltas: Vec::new() })
                .collect()
        } else {
            dictionaries(&dictionary)?
        };
        if dictionaries.len() != file.container.windows.len() {
            return Err(invalid("FSDB time dictionary/window count mismatch"));
        }
        let mut index_bases = vec![0usize];
        for window in &file.container.windows {
            index_bases.push(index_bases.last().unwrap() + window.indexes.len());
        }
        Ok(Self {
            table: locations(file)?,
            dictionaries,
            index_bases,
            symbols: has_class_text.then(|| Symbols::open(file)).transpose()?,
            cache: PageCache {
                pages: VecDeque::new(),
                used: 0,
            },
        })
    }

    fn record(
        &mut self,
        file: &mut FileReader,
        address: u64,
        encoding: Encoding,
        latest: u64,
    ) -> io::Result<(EventBlock, u64, u8)> {
        let (mut input, window, flags, previous) =
            index_record(file, &mut self.cache, &self.index_bases, address)?;
        let dictionary = &self.dictionaries[window];
        let format = EventFormat {
            sequence: input.file.container.has_event_sequence,
            glitches: input.file.container.has_glitches,
            class_member: encoding.is_class_member(),
        };
        if connection_marker(flags) {
            let size = if flags & 4 != 0 { 8 } else { 4 };
            let tick = timestamp(&mut input, size)?;
            if !matches!(encoding, Encoding::Digital(_)) || previous == 0
                || format.sequence || format.glitches || tick > input.file.container.end
            {
                return Err(invalid("Unsupported FSDB connection marker"));
            }
            let marker = EventBlock { derive_from: Some(tick), ..Default::default() };
            return Ok((marker, previous, 0));
        }
        if flags & 0xc0 == 0xc0 {
            let count = (flags >> 8) as usize;
            let states = (flags & 0x18) as u8;
            let wide = flags & 4 != 0;
            if !(1..=8).contains(&count)
                || !format.glitches && flags & 0x20 != 0
                || if wide {
                    dictionary.mode != 8
                        || previous == 0
                        || !matches!(encoding, Encoding::Digital(1) | Encoding::VhdlStdLogic(1) | Encoding::Real)
                } else {
                    dictionary.mode != 4
                }
            {
                return Err(invalid("Unrecognized FSDB inline event record"));
            }
            let (events, _) = packet(&mut input, &dictionary.deltas, count, states, encoding, format,
                self.symbols.as_ref())?;
            return Ok((events, previous, states));
        }
        let record = ExternalRecord::read(&mut input, window, flags, format.glitches)?;
        if record.first > latest {
            return Ok((EventBlock::default(), previous, record.states));
        }
        let mut values = record.values(input, window)?;
        let (events, actual_delta) = packet(
            &mut values,
            &dictionary.deltas,
            record.count,
            record.states,
            encoding,
            format,
            self.symbols.as_ref(),
        )?;
        record.check_times(actual_delta, events.events[0].0, events.events.last().unwrap().0)?;
        Ok((events, previous, record.states))
    }

    pub(super) fn read_relation_chain(
        &mut self,
        file: &mut FileReader,
        channel: u16,
        mut emit: impl FnMut(u64, u64),
    ) -> io::Result<()> {
        let sequence = file.container.has_event_sequence;
        let mut address = self.table.get(usize::from(channel))
            .ok_or_else(|| invalid("Unknown FSDB transaction relation channel"))?.address;
        while address != 0 {
            let (mut input, window, flags, previous) =
                index_record(file, &mut self.cache, &self.index_bases, address)?;
            if flags & 0xc0 == 0xc0 {
                return Err(invalid("Unsupported FSDB inline transaction relation record"));
            }
            let record = ExternalRecord::read(&mut input, window, flags, true)?;
            let mut values = record.values(input, window)?;
            for (source, target) in relation_packet(&mut values, &self.dictionaries[window].deltas, &record, sequence)? {
                emit(source, target);
            }
            address = previous;
        }
        Ok(())
    }

    pub(super) fn indexed(&self, signal: u32) -> bool {
        self.table
            .get(signal as usize)
            .is_some_and(|entry| entry.address != 0)
    }

    pub(super) fn read_assertion_chain(&mut self, file: &mut FileReader, signal: u32) -> io::Result<Vec<AssertionGroup>> {
        let sequence = file.container.has_event_sequence;
        let extended_status = file.read(0x8f7, 1)?[0] & 0xf0 == 0x10;
        if self.symbols.is_none() {
            self.symbols = Some(Symbols::open(file)?);
        }
        let symbols = self.symbols.as_ref().unwrap();
        // The option may appear without the extended status header marker.
        let status_option = (0..symbols.starts.len() - 1)
            .any(|id| matches!(symbols.value(id as u32), Ok("+fsdb+sva_status")));
        let mut address = self.table.get(signal as usize)
            .ok_or_else(|| invalid("Unknown FSDB assertion signal"))?.address;
        let mut segments = Vec::new();
        let mut count = 0;
        while address != 0 {
            let (mut input, window, flags, previous) =
                index_record(file, &mut self.cache, &self.index_bases, address)?;
            if flags & 0xc0 == 0xc0 {
                return Err(invalid("Unsupported FSDB inline assertion record"));
            }
            let record = ExternalRecord::read(&mut input, window, flags, true)?;
            count += record.count;
            if count > 1_000_000 {
                return Err(invalid("FSDB assertion exceeds decoded attempt budget"));
            }
            let deltas = &self.dictionaries[window].deltas;
            let segment = if extended_status || status_option {
                let mut decode = |status_first| {
                    let mut values = PagedInput::new(input.file, input.cache, PageKind::Value,
                        window, record.value_page, record.value_position)?;
                    let groups = assertion_packet(&mut values, deltas, &record, sequence, status_first)?;
                    if !groups.iter().flat_map(|group| &group.attempts).all(|row| symbols.assertion_status(row.status)) {
                        return Err(invalid("Unrecognized FSDB assertion status"));
                    }
                    Ok(groups)
                };
                if status_option {
                    decode(true)?
                } else {
                    match (decode(false), decode(true)) {
                        (Ok(groups), Err(_)) | (Err(_), Ok(groups)) => groups,
                        (Ok(groups), Ok(other)) if groups.iter().flat_map(|group| &group.attempts)
                            .eq(other.iter().flat_map(|group| &group.attempts)) => groups,
                        (Ok(_), Ok(_)) => return Err(invalid("Ambiguous FSDB assertion status layout")),
                        (Err(error), Err(_)) => return Err(error),
                    }
                }
            } else {
                let mut values = record.values(input, window)?;
                assertion_packet(&mut values, deltas, &record, sequence, false)?
            };
            segments.push(segment);
            address = previous;
        }
        Ok(segments.into_iter().rev().flatten().collect())
    }

    pub(super) fn read_assertion_group(
        &mut self,
        file: &mut FileReader,
        checkpoint: AssertionCheckpoint,
        count: usize,
    ) -> io::Result<Vec<AssertionAttempt>> {
        if !(1..=ASSERTION_GROUP_ROWS).contains(&count) {
            return Err(invalid("Invalid FSDB assertion checkpoint count"));
        }
        let sequence = file.container.has_event_sequence;
        let deltas = &self.dictionaries.get(checkpoint.window)
            .ok_or_else(|| invalid("Invalid FSDB assertion checkpoint window"))?.deltas;
        let mut values = PagedInput::new(file, &mut self.cache, PageKind::Value, checkpoint.window,
            checkpoint.address / PAGE, checkpoint.address % PAGE)?;
        let mut end = checkpoint.previous_end;
        (0..count).map(|_| {
            let row = assertion_sample(&mut values, deltas, sequence, end, checkpoint.status_first)?;
            end = row.end;
            Ok(row)
        }).collect()
    }

    pub(super) fn events(
        &mut self,
        file: &mut FileReader,
        signal: u32,
        encoding: Encoding,
        start: u64,
        end: u64,
    ) -> io::Result<EventBlock> {
        let mut block = self.read_chain(file, signal, encoding, start, end, false)?;
        if file.container.has_glitches {
            let events = &mut block.events;
            events.reverse();
            events.dedup_by_key(|event| event.0);
            events.reverse();
        }
        Ok(block)
    }

    pub(super) fn read_chain(
        &mut self,
        file: &mut FileReader,
        signal: u32,
        encoding: Encoding,
        start: u64,
        end: u64,
        preserve_same_tick: bool,
    ) -> io::Result<EventBlock> {
        let location = *self
            .table
            .get(signal as usize)
            .ok_or_else(|| invalid("Unknown FSDB signal ID"))?;
        let mut address = location.address;
        let mut segments = Vec::new();
        let mut states = 0;
        let mut block = EventBlock::default();
        while address != 0 {
            let (segment, previous, flags) = self.record(file, address, encoding, end)?;
            if let Some(tick) = segment.derive_from {
                if address != location.address {
                    return Err(invalid("FSDB connection marker inside a physical event chain"));
                }
                if tick <= end {
                    block.derive_from = Some(tick);
                }
            }
            states |= flags;
            address = previous;
            if let Some(first) = segment.events.first() {
                let seeded = first.0 < start || !preserve_same_tick && first.0 == start;
                segments.push(segment);
                if seeded {
                    break;
                }
            }
        }
        if start == 0 && end == u64::MAX && states != location.state_flags {
            return Err(invalid(
                "FSDB event chain flags disagree with index-location table",
            ));
        }
        for segment in segments.into_iter().rev() {
            block.events.extend(segment.events);
            block.sequence.extend(segment.sequence);
        }
        if let Some(tick) = block.derive_from {
            if block.events.last().is_none_or(|event| event.0 >= tick) {
                return Err(invalid("FSDB connection marker conflicts with its physical prefix"));
            }
        }
        let ordered = file.container.has_glitches;
        if block.events.windows(2).any(|pair| {
            pair[0].0 > pair[1].0 || !ordered && pair[0].0 == pair[1].0
        }) {
            return Err(invalid("FSDB event chain time does not increase"));
        }
        Ok(block)
    }
}

fn index_window(bases: &[usize], page: usize) -> io::Result<usize> {
    if page >= *bases.last().unwrap() {
        return Err(invalid("FSDB index page is out of bounds"));
    }
    Ok(bases.partition_point(|&base| base <= page) - 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    const STABLE: EventFormat = EventFormat { sequence: false, glitches: false, class_member: false };
    const DELTA: EventFormat = EventFormat { sequence: true, glitches: true, class_member: false };

    #[test]
    fn real_value_packet_preserves_samples_and_checks_boundaries() {
        let mut bytes = vec![4, 3, 8, 0, 0, 0, 0x30];
        bytes.extend_from_slice(&(-0.125_f64).to_le_bytes());
        bytes.extend_from_slice(&[0, 1]);
        bytes.extend_from_slice(&(0.9_f64).to_le_bytes());
        bytes.push(0xc1);
        let (samples, largest_delta) =
            real_packet(&mut Cursor::new(&bytes), &[0, 14], 2, 0, STABLE).unwrap();
        assert_eq!(samples.events, [(0, "-1.25e-1".into()), (14, "9e-1".into())]);
        assert_eq!(largest_delta, 14);
        assert!(real_packet(&mut Cursor::new(&bytes), &[0], 2, 0, STABLE).is_err());
        assert!(real_packet(&mut Cursor::new(&bytes[..bytes.len() - 1]), &[0, 14], 2, 0, STABLE).is_err());
        assert!(real_packet(&mut Cursor::new(&bytes), &[0, 14], 1, 0, STABLE).is_err());
    }

    #[test]
    fn scalar_packet_preserves_same_tick_and_wide_sequences() {
        let bytes = [0x31, 2, 2, 1, 2, 0x71, 0, 1, 0xc1];
        let (block, largest_delta) =
            scalar_packet(&mut Cursor::new(&bytes), &[0, 5], 3, 0, DELTA, false).unwrap();
        assert_eq!(block.events, [(0, "0".into()), (5, "1".into()), (5, "0".into())]);
        assert_eq!(block.sequence, [2, 2, 256]);
        assert_eq!(largest_delta, 5);
    }

    #[test]
    fn vhdl_std_logic_packet_retains_all_nine_states() {
        let bytes = [0x31, 2, 1, 3, 1, 4, 1, 5, 1, 6, 1, 7, 1, 8, 1, 9, 1, 0xc1];
        let (block, _) = scalar_packet(&mut Cursor::new(&bytes), &[0, 5], 9, 24, STABLE, true).unwrap();
        let expected: Vec<_> = "UX01ZWLH-".chars().enumerate()
            .map(|(index, value)| (index as u64 * 5, value.to_string()))
            .collect();
        assert_eq!(block.events, expected);
        assert!(scalar_packet(&mut Cursor::new(&bytes), &[0, 5], 9, 0, STABLE, true).is_err());
    }

    #[test]
    fn vhdl_vector_packet_preserves_declaration_order_and_odd_width() {
        let bytes = [6, 0, 3, 0, 0, 0, 0x30, 0x20, 7, 0, 1, 0x43, 6, 0xc1];
        let (block, _) = vector_packet(&mut Cursor::new(&bytes), &[0, 5], 2, 24, 3, STABLE, true).unwrap();
        assert_eq!(block.events, [(0, "U0H".into()), (5, "1ZL".into())]);
        let mut invalid = bytes;
        invalid[8] = 9;
        assert!(vector_packet(&mut Cursor::new(&invalid), &[0, 5], 2, 24, 3, STABLE, true).is_err());
    }

    #[test]
    fn scalar_clock_run_accepts_a_four_byte_repeat_count() {
        let bytes = [0x31, 2, 1, 0x60, 0, 0, 1, 0, 0xc1];
        let (block, max_delta) =
            scalar_packet(&mut Cursor::new(&bytes), &[0, 5], 65_538, 0, STABLE, false).unwrap();
        assert_eq!(block.events.len(), 65_538);
        assert_eq!(block.events[65_537], (163_845, "1".into()));
        assert_eq!(max_delta, 5);
    }
}
