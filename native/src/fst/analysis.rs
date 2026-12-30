// SPDX-License-Identifier: MPL-2.0

//! Streaming reductions over digital FST columns. The native reader decodes
//! each physical handle once per pass, including when several bits are used.

use super::{bit_string, Fst, FstFilter, FstSignalHandle, FstSignalValue, ReadSignalsError};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fmt::Write;

const MAX_CHANGES: usize = 1_000_000;
const MAX_TIMELINE_BYTES: usize = 64 * 1024 * 1024;
const TICK_DIGITS: usize = 16;

#[derive(Deserialize)]
pub struct Analysis {
    start: String,
    end: String,
    columns: Vec<Column>,
    #[serde(flatten)]
    operation: Operation,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Operation {
    Clock {
        clock: Column,
        edge: Edge,
        limit: usize,
    },
    Activity,
    Timelines,
    Edges {
        clock: Column,
    },
}

#[derive(Deserialize)]
struct Column {
    id: String,
    // Offset from the right of the stored value, independent of RTL range direction.
    offset: usize,
    width: usize,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Edge {
    Rising,
    Falling,
    Both,
}

struct Projection {
    index: usize,
    range: std::ops::Range<usize>,
}

impl Fst {
    pub fn analyze(&mut self, request: Analysis) -> Result<Value, String> {
        let start = request.start.parse::<u64>().map_err(|_| "Invalid start")?;
        let end = request.end.parse::<u64>().map_err(|_| "Invalid end")?;
        let columns = &request.columns;
        if columns.len() > 4096
            || end < start
            || columns.iter().any(|c| !(1..=65536).contains(&c.width))
            || columns.iter().map(|c| c.width).sum::<usize>() > 8 * 1024 * 1024
        {
            return Err("Invalid FST column query".into());
        }
        match request.operation {
            Operation::Clock { clock, edge, limit } => {
                let bytes = columns.iter().map(|c| c.width + 8).sum::<usize>() + 32;
                if clock.width != 1 || limit == 0 || limit > 16 * 1024 * 1024 / bytes {
                    return Err("Invalid FST clock or sample budget".into());
                }
                let mut ticks = Vec::with_capacity(limit.min(4096));
                let total = self.edges(&clock, edge, start, end, |_, tick| {
                    if ticks.len() < limit {
                        ticks.push(tick);
                    }
                })?;
                if total > limit && limit > 1 {
                    ticks.clear();
                    let step = (total - 1) as f64 / (limit - 1) as f64;
                    let scanned = self.edges(&clock, edge, start, end, |index, tick| {
                        if index == (ticks.len() as f64 * step).round_ties_even() as usize {
                            ticks.push(tick);
                        }
                    })?;
                    if scanned != total || ticks.len() != limit {
                        return Err("FST clock changed during sampling".into());
                    }
                }
                let mut values = vec![Vec::new(); columns.len()];
                let mut held = vec![Vec::<u8>::new(); columns.len()];
                if let Some(&last) = ticks.last() {
                    self.scan(columns, start, last, |index, tick, bits, _| {
                        let row = &mut values[index];
                        while row.len() < ticks.len() && ticks[row.len()] < tick {
                            row.push(sample(&held[index]));
                        }
                        held[index].clear();
                        held[index].extend_from_slice(bits);
                    })?;
                    for (row, bits) in values.iter_mut().zip(&held) {
                        row.resize(ticks.len(), sample(bits));
                    }
                }
                Ok(json!({
                    "kind":"clock", "total": total,
                    "ticks": ticks.iter().map(u64::to_string).collect::<Vec<_>>(),
                    "columns": values,
                }))
            }
            Operation::Activity => {
                let mut stats = vec![Activity::default(); columns.len()];
                self.scan(columns, start, end, |index, tick, bits, seed| {
                    stats[index].update(tick, bits, start, seed);
                })?;
                let rows: Vec<Value> = stats.into_iter().map(|row| row.finish(end)).collect();
                Ok(json!({ "kind": "activity", "columns": rows }))
            }
            Operation::Timelines => {
                // A fixed width clock column and a flat vector of bits avoid
                // allocating a JSON object for each edge in a long history.
                let mut rows = vec![Timeline::default(); columns.len()];
                let mut budget = MAX_TIMELINE_BYTES;
                let mut omitted = None;
                self.scan(columns, start, end, |index, tick, bits, seed| {
                    if omitted.is_none() && !rows[index].push(tick, bits, seed, &mut budget) {
                        omitted = Some(tick);
                    }
                })?;
                let columns: Vec<_> = rows
                    .into_iter()
                    .map(|row| json!({"ticks": row.ticks, "bits": row.bits}))
                    .collect();
                Ok(json!({"kind": "timelines", "columns": columns,
                    "truncatedAt": omitted.map(|t| t.to_string())}))
            }
            Operation::Edges { clock } => {
                if clock.width != 1 || !columns.is_empty() {
                    return Err("Expected a single digital clock".into());
                }
                let mut ticks = String::new();
                let mut omitted = None;
                self.edges(&clock, Edge::Rising, start, end, |_, tick| {
                    if ticks.len() < MAX_TIMELINE_BYTES {
                        write!(ticks, "{tick:016x}").unwrap();
                    } else {
                        omitted.get_or_insert(tick);
                    }
                })?;
                Ok(json!({"kind": "edges", "ticks": ticks,
                    "truncatedAt": omitted.map(|t| t.to_string())}))
            }
        }
    }

    fn scan(
        &mut self,
        columns: &[Column],
        start: u64,
        end: u64,
        mut visit: impl FnMut(usize, u64, &[u8], bool),
    ) -> Result<(), String> {
        let mut groups: HashMap<usize, Vec<Projection>> = HashMap::new();
        for (index, column) in columns.iter().enumerate() {
            let id = column
                .id
                .parse::<usize>()
                .map_err(|_| "Invalid FST handle")?;
            let width = self
                .widths
                .get(&id)
                .copied()
                .flatten()
                .ok_or("Expected a digital FST handle")?;
            let right = width
                .checked_sub(column.offset)
                .ok_or("Invalid FST slice offset")?;
            let left = right
                .checked_sub(column.width)
                .ok_or("Invalid FST slice width")?;
            groups.entry(id).or_default().push(Projection {
                index,
                range: left..right,
            });
        }
        if groups.is_empty() || end < self.start || start > self.end {
            return Ok(());
        }
        // The opening value is distinct from an edge. Reuse the normal reader's
        // search for a seed that may live in a much earlier section.
        let ids: Vec<_> = groups.keys().copied().collect();
        let names: Vec<_> = ids.iter().map(usize::to_string).collect();
        let mut initial = Vec::new();
        if start > self.start {
            // The general reader bounds each seed request to 64 handles.
            // Scan the subsequent interval once for the entire projection.
            for chunk in names.chunks(64) {
                let handles = chunk.iter().map(String::as_str).collect::<Vec<_>>();
                initial.extend(self.query(&handles, start - 1, start - 1, 1)?);
            }
        }
        for (index, id) in ids.iter().enumerate() {
            let seed = initial.get_mut(index).and_then(|(events, _)| events.pop());
            if let Some(bits) = seed
                .as_ref()
                .map(|(_, v)| v)
                .or_else(|| self.initial_parameters.get(&names[index]))
            {
                for part in &groups[id] {
                    let bits = bits
                        .as_bytes()
                        .get(part.range.clone())
                        .ok_or("Invalid FST seed width")?;
                    visit(part.index, start, bits, true);
                }
            }
        }
        let filter = FstFilter::new(
            start,
            end,
            ids.into_iter().map(FstSignalHandle::from_index).collect(),
        );
        self.reader
            .read_signals(&filter, |tick, handle, value| {
                if tick < start || tick > end {
                    return Ok(());
                }
                let FstSignalValue::String(bits) = value else {
                    return Err("Unexpected real sample in digital FST scan");
                };
                for part in &groups[&handle.get_index()] {
                    let bits = bits
                        .get(part.range.clone())
                        .ok_or("Invalid FST sample width")?;
                    visit(part.index, tick, bits, false);
                }
                Ok(())
            })
            .map_err(|error| match error {
                ReadSignalsError::ReadError(error) => error.to_string(),
                ReadSignalsError::CallbackError(message) => message.to_owned(),
            })
    }

    fn edges(
        &mut self,
        clock: &Column,
        edge: Edge,
        start: u64,
        end: u64,
        mut visit: impl FnMut(usize, u64),
    ) -> Result<usize, String> {
        let mut total = 0;
        let mut previous = b'x';
        let mut stable = |tick, bit| {
            let rising = previous == b'0' && bit == b'1';
            let falling = previous == b'1' && bit == b'0';
            previous = bit;
            let selected = match edge {
                Edge::Rising => rising,
                Edge::Falling => falling,
                Edge::Both => rising || falling,
            };
            if tick > start && selected {
                visit(total, tick);
                total += 1;
            }
        };
        let mut pending = None;
        self.scan(
            std::slice::from_ref(clock),
            start,
            end,
            |_, tick, bits, _| {
                if let Some((time, bit)) = pending.replace((tick, bits[0])) {
                    if time != tick {
                        stable(time, bit);
                    }
                }
            },
        )?;
        if let Some((time, bit)) = pending {
            stable(time, bit);
        }
        Ok(total)
    }
}

fn sample(bits: &[u8]) -> Option<String> {
    (!bits.is_empty()).then(|| bit_string(bits))
}

#[derive(Clone, Default)]
struct Timeline {
    ticks: String,
    bits: String,
    last: Option<u64>,
    seen: usize,
}

impl Timeline {
    fn push(&mut self, tick: u64, bits: &[u8], seed: bool, budget: &mut usize) -> bool {
        // Limit physical writes before coalescing a bit selection. Seeds
        // come from outside the window and do not spend a write.
        if !seed {
            if self.seen >= MAX_CHANGES {
                return false;
            }
            self.seen += 1;
        }
        if self.last == Some(tick) {
            self.bits.truncate(self.bits.len() - bits.len());
        } else {
            if self.bits.as_bytes().ends_with(bits) {
                return true;
            }
            let bytes = TICK_DIGITS + bits.len();
            if bytes > *budget {
                return false;
            }
            *budget -= bytes;
            write!(self.ticks, "{tick:016x}").unwrap();
            self.last = Some(tick);
        }
        self.bits.push_str(&bit_string(bits));
        true
    }
}

#[derive(Clone, Default)]
struct Activity {
    initial: String,
    held: Vec<u8>,
    since: u64,
    x: u64,
    z: u64,
    first: Option<u64>,
    last: Option<u64>,
    toggles: usize,
    seen: usize,
}

impl Activity {
    fn hold(&mut self, tick: u64) {
        let duration = tick - self.since;
        if self.held.contains(&b'x') || self.held.contains(&b'X') {
            self.x += duration;
        }
        if self.held.contains(&b'z') || self.held.contains(&b'Z') {
            self.z += duration;
        }
        self.since = tick;
    }

    fn update(&mut self, tick: u64, bits: &[u8], start: u64, seed: bool) {
        if self.seen >= MAX_CHANGES {
            return;
        }
        if !seed {
            self.seen += 1;
        }
        if tick == start {
            self.initial = bit_string(bits);
            self.since = tick;
        } else if self.held != bits {
            self.hold(tick);
            self.toggles += 1;
            self.first.get_or_insert(tick);
            self.last = Some(tick);
        } else {
            return;
        }
        self.held.clear();
        self.held.extend_from_slice(bits);
    }

    fn finish(mut self, end: u64) -> Value {
        self.hold(end);
        json!({
            "first": self.first.map(|t| t.to_string()), "last": self.last.map(|t| t.to_string()),
            "x": self.x.to_string(), "z": self.z.to_string(), "toggles": self.toggles,
            "initial": self.initial, "final": bit_string(&self.held), "truncated": self.seen >= MAX_CHANGES,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timeline_preserves_large_ticks_and_stable_four_state_values() {
        let mut row = Timeline::default();
        let mut budget = 2 * (TICK_DIGITS + 2);
        let start = (1 << 53) + 1;
        assert!(row.push(start, b"00", true, &mut budget));
        assert!(row.push(start, b"xz", false, &mut budget));
        assert!(row.push(start + 1, b"xz", false, &mut budget));
        assert!(row.push(u64::MAX - 1, b"10", false, &mut budget));
        assert!(!row.push(u64::MAX, b"00", false, &mut budget));
        assert_eq!(row.ticks, "0020000000000001fffffffffffffffe");
        assert_eq!(row.bits, "xz10");
        assert_eq!(budget, 0);
    }
}
