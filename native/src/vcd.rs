// SPDX-License-Identifier: MPL-2.0

use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fmt::Write as _,
    io::{Read, Write},
};

#[derive(Deserialize)]
pub struct LiveSample {
    pub tick: String,
    pub values: Vec<Option<String>>,
}

#[derive(Clone, PartialEq, Eq, Serialize)]
pub struct Signal {
    pub id: String,
    pub scope: String,
    pub name: String,
    pub width: u32,
    pub supported: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub real: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub text: bool,
    #[serde(rename = "objectReference", skip_serializing_if = "std::ops::Not::not")]
    pub object_reference: bool,
    #[serde(rename = "vhdlStdLogic", skip_serializing_if = "std::ops::Not::not")]
    pub vhdl_std_logic: bool,
    #[serde(rename = "vhdlAggregates", skip_serializing_if = "Option::is_none")]
    pub vhdl_aggregates: Option<Box<[String]>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
}
pub type Events = Vec<(u64, String)>;
#[derive(Default)]
pub struct Vcd {
    pub signals: Vec<Signal>,
    data: HashMap<String, Events>,
    pub end: u64,
    pub scale: String,
    pub end_of_slot_capture: bool,
    live_added: usize,
}
pub fn parse_vcd(text: &str) -> Result<Vcd, String> {
    let mut v = Vcd {
        scale: "1ns".into(),
        ..Vcd::default()
    };
    let mut tokens = text.split_whitespace();
    let mut scopes: Vec<String> = vec![];
    let mut time = 0;
    let mut count = 0;
    let mut text_encoding = false;
    let mut text_ids = HashSet::new();
    while let Some(t) = tokens.next() {
        if t.starts_with('$') {
            if matches!(
                t,
                "$dumpvars" | "$dumpall" | "$dumpon" | "$dumpoff" | "$end"
            ) {
                continue;
            }
            let mut args = vec![];
            let mut ended = false;
            for item in tokens.by_ref() {
                if item == "$end" {
                    ended = true;
                    break;
                }
                args.push(item);
            }
            if !ended {
                return Err("Unterminated VCD directive".into());
            }
            match t {
                "$scope" if args.len() >= 2 => scopes.push(args[1].into()),
                "$upscope" => {
                    scopes.pop();
                }
                "$timescale" => v.scale = args.join(""),
                "$comment" if args == ["wave-workbench-live-slot-samples"] => {
                    v.end_of_slot_capture = true;
                }
                "$comment" if args == ["wave-workbench-utf8-hex-strings"] => {
                    text_encoding = true;
                }
                "$var" if args.len() >= 4 => {
                    let width: u32 = args[1].parse().map_err(|_| "Invalid VCD width")?;
                    if width > 65536 || width == 0 {
                        return Err("Unsupported VCD width".into());
                    }
                    let id = args[2].to_string();
                    let text = text_encoding && args[0] == "string";
                    if text {
                        text_ids.insert(id.clone());
                    }
                    v.signals.push(Signal {
                        id: id.clone(),
                        scope: scopes.join("."),
                        name: args[3..].join(""),
                        width,
                        supported: args[0] != "string" || text,
                        real: matches!(args[0], "real" | "realtime" | "shortreal" | "wreal"),
                        text,
                        object_reference: false,
                        vhdl_std_logic: false,
                        vhdl_aggregates: None,
                        unit: None,
                    });
                    v.data.entry(id).or_default();
                    if v.signals.len() > 200_000 {
                        return Err("VCD signal limit exceeded".into());
                    }
                }
                _ => (),
            }
        } else if let Some(n) = t.strip_prefix('#') {
            let next = n.parse().map_err(|_| "Invalid VCD timestamp")?;
            if next < time {
                return Err("VCD timestamps must be monotonic".into());
            }
            time = next;
            v.end = time;
        } else {
            let (id, value) = if matches!(t.as_bytes()[0], b'b' | b'B' | b'r' | b'R' | b's' | b'S')
            {
                (
                    tokens.next().ok_or("Missing VCD identifier")?,
                    &t[1..],
                )
            } else if matches!(t.as_bytes()[0], b'0' | b'1' | b'x' | b'X' | b'z' | b'Z') {
                (&t[1..], &t[..1])
            } else {
                return Err(format!("Unsupported VCD token: {t}"));
            };
            if let Some(events) = v.data.get_mut(id) {
                let value = if text_ids.contains(id) {
                    if !t.starts_with('s') {
                        return Err("Invalid VCD text token".into());
                    }
                    decode_text(value)?
                } else {
                    value.to_lowercase()
                };
                events.push((time, value));
                count += 1;
                if count > 2_000_000 {
                    return Err("VCD transition limit exceeded (2 million)".into());
                }
            }
        }
    }
    if v.signals.is_empty() {
        return Err("No VCD signals found".into());
    }
    Ok(v)
}
const MAX_TEXT_BYTES: usize = 8192 * 6 + 2;

fn decode_text(value: &str) -> Result<String, String> {
    if value.len() > MAX_TEXT_BYTES * 2 || value.len() % 2 != 0 || !value.is_ascii() {
        return Err("Invalid VCD text encoding".into());
    }
    let bytes = (0..value.len())
        .step_by(2)
        .map(|offset| u8::from_str_radix(&value[offset..offset + 2], 16))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "Invalid VCD text encoding")?;
    String::from_utf8(bytes).map_err(|_| "Invalid VCD text UTF-8".into())
}
pub fn window(events: &[(u64, String)], start: u64, end: u64, limit: usize) -> (Events, bool) {
    let i = events.partition_point(|e| e.0 <= start).saturating_sub(1);
    let mut result = Events::new();
    let mut pending = events[i..]
        .iter()
        .take_while(|event| event.0 <= end)
        .peekable();
    while let Some(event) = pending.next() {
        if pending.peek().is_some_and(|next| next.0 == event.0) {
            continue;
        }
        if result.len() == limit {
            return (result, true);
        }
        result.push(event.clone());
    }
    (result, false)
}

impl Vcd {
    pub fn add_live_signal(&mut self, path: &str, width: u32, text: bool, real: bool) -> Result<usize, String> {
        let (scope, name) = path.rsplit_once('.').ok_or("Invalid live signal path")?;
        if scope.is_empty()
            || name.is_empty()
            || !(1..=65536).contains(&width)
            || (text || real) && width != 1
            || text && real
            || self.signals.len() >= 512
        {
            return Err("Invalid live signal width, path or channel count".into());
        }
        if self
            .signals
            .iter()
            .any(|signal| signal.scope == scope && signal.name == name)
        {
            return Err("The channel is already sampled".into());
        }
        let index = self.signals.len();
        let id = format!("live-{index}");
        self.signals.push(Signal {
            id: id.clone(),
            scope: scope.into(),
            name: name.into(),
            width,
            supported: true,
            real,
            text,
            object_reference: false,
            vhdl_std_logic: false,
            vhdl_aggregates: None,
            unit: None,
        });
        self.data.insert(id, Vec::new());
        self.live_added += 1;
        Ok(index)
    }

    pub fn append_live(
        &mut self,
        file: &mut std::fs::File,
        samples: Vec<LiveSample>,
    ) -> Result<bool, String> {
        let mut end = self.end;
        let mut delta: HashMap<String, Events> = HashMap::new();
        let mut text = String::new();
        for sample in samples {
            let tick: u64 = sample.tick.parse().map_err(|_| "Invalid live timestamp")?;
            if tick < end
                || tick > 9_007_199_254_740_991
                || sample.values.len() != self.signals.len()
            {
                return Err("Invalid live sample layout or timestamp".into());
            }
            if tick != end {
                text.push_str(&format!("#{tick}\n"));
            }
            for (index, (signal, value)) in self.signals.iter().zip(sample.values).enumerate() {
                let Some(value) = value else {
                    continue;
                };
                let valid = if signal.text {
                    value.len() <= MAX_TEXT_BYTES
                } else if signal.real {
                    value.len() <= 32 && value.parse::<f64>().is_ok()
                } else {
                    value.len() == signal.width as usize
                        && value.bytes().all(|c| matches!(c, b'0' | b'1' | b'x' | b'z'))
                };
                if !valid {
                    return Err("Invalid live signal value".into());
                }
                let events = delta.entry(signal.id.clone()).or_default();
                let last = events.last().or_else(|| self.data[&signal.id].last());
                if last.is_some_and(|(_, last)| last == &value) {
                    continue;
                }
                // A batch may revise the current slot. Retain its latest sample on normal queries.
                // A dynamic channel has no declaration in the backing VCD.
                if index < self.signals.len() - self.live_added {
                    if signal.text {
                        text.push('s');
                        for byte in value.bytes() {
                            write!(text, "{byte:02x}").unwrap();
                        }
                        writeln!(text, " {}", signal.id).unwrap();
                    } else if signal.real {
                        writeln!(text, "r{value} {}", signal.id).unwrap();
                    } else {
                        writeln!(text, "b{value} {}", signal.id).unwrap();
                    }
                }
                events.push((tick, value));
            }
            end = tick;
        }
        let changed = end != self.end || delta.values().any(|events| !events.is_empty());
        if !changed {
            return Ok(false);
        }
        let original_size = file.metadata().map_err(|error| error.to_string())?.len();
        if let Err(error) = file.write_all(text.as_bytes()) {
            file.set_len(original_size)
                .map_err(|rollback| format!("{error}; restoring the capture failed: {rollback}"))?;
            return Err(error.to_string());
        }
        for (id, events) in delta {
            self.data.get_mut(&id).unwrap().extend(events);
        }
        self.end = end;
        Ok(true)
    }

    pub fn open(path: impl AsRef<std::path::Path>) -> Result<Self, String> {
        let file = std::fs::File::open(path).map_err(|err| err.to_string())?;
        if file.metadata().map_err(|err| err.to_string())?.len() > 128 * 1024 * 1024 {
            return Err("VCD limit is 128 MiB; use native FSDB for large files".into());
        }
        let mut data = String::new();
        file.take(128 * 1024 * 1024 + 1)
            .read_to_string(&mut data)
            .map_err(|err| err.to_string())?;
        if data.len() > 128 * 1024 * 1024 {
            return Err("VCD limit is 128 MiB; use native FSDB for large files".into());
        }
        parse_vcd(&data)
    }

    pub fn query(
        &self,
        id: &str,
        start: u64,
        end: u64,
        limit: usize,
    ) -> Result<(Events, bool), String> {
        self.query_with_order(id, start, end, limit, false)
    }

    pub fn query_with_order(
        &self,
        id: &str,
        start: u64,
        end: u64,
        limit: usize,
        preserve_same_tick: bool,
    ) -> Result<(Events, bool), String> {
        if start > end || !(1..=100000).contains(&limit) {
            return Err("Invalid VCD query bounds".into());
        }
        let events = self.data.get(id).ok_or("Unknown signal")?;
        if !preserve_same_tick {
            return Ok(window(events, start, end, limit));
        }
        let first = events
            .partition_point(|event| event.0 < start)
            .saturating_sub(1);
        let last = events.partition_point(|event| event.0 <= end);
        let samples = &events[first..last];
        Ok((
            samples.iter().take(limit).cloned().collect(),
            samples.len() > limit,
        ))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn aliases_vectors_and_same_time() {
        let v=parse_vcd("$timescale 10 ps $end $scope module top $end $var wire 1 ! clk $end $var wire 1 ! alias $end $var wire 8 # bus [7:0] $end $upscope $end $enddefinitions $end $dumpvars 0! bx # $end #5 1! 0! b101 # #10 1!").unwrap();
        assert_eq!(v.scale, "10ps");
        assert_eq!(v.signals.len(), 3);
        assert_eq!(v.signals[2].name, "bus[7:0]");
        assert_eq!(v.query("!", 5, 5, 10).unwrap().0, [(5, "0".into())]);
        assert_eq!(
            v.query_with_order("!", 5, 5, 10, true).unwrap(),
            (
                vec![(0, "0".into()), (5, "1".into()), (5, "0".into())],
                false
            )
        );
        assert_eq!(window(&v.data["!"], 6, 9, 10).0, vec![(5, "0".into())]);
        assert!(window(&v.data["!"], 0, 10, 1).1);
    }
    #[test]
    fn malformed_and_backward_time() {
        assert!(parse_vcd("$var wire 1 ! a").is_err());
        assert!(parse_vcd("#10 #9").is_err());
    }
    #[test]
    fn empty_and_before_first() {
        assert_eq!(window(&vec![], 0, 10, 1).0.len(), 0);
        assert_eq!(window(&vec![(5, "1".into())], 0, 3, 10).0.len(), 0);
    }
}
