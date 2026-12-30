// SPDX-License-Identifier: MPL-2.0

use crate::vcd::{Events, Signal};
use fst_reader::{
    FstFilter, FstHierarchyEntry, FstReader, FstSignalHandle, FstSignalValue, FstVarType,
    ReadSignalsError, ReaderError,
};
use std::{collections::HashMap, fs::File, io::BufReader, path::Path};

mod analysis;
mod frame;
pub use analysis::Analysis;

pub struct Fst {
    reader: FstReader<BufReader<File>>,
    widths: HashMap<usize, Option<usize>>,
    pub signals: Vec<Signal>,
    pub scopes: Vec<FstScope>,
    // Indexed by declaration, not by handle. Aliases can have different port directions.
    pub declarations: Vec<(u8, u8)>,
    pub declaration_names: HashMap<usize, String>,
    pub initial_parameters: HashMap<String, String>,
    pub parameter_warning: Option<String>,
    pub start: u64,
    pub end: u64,
    pub scale: String,
}

#[derive(serde::Serialize)]
pub struct FstScope {
    path: String,
    kind: u8,
    component: String,
}

impl Fst {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, String> {
        let path = path.as_ref();
        let input = || {
            File::open(path)
                .map(BufReader::new)
                .map_err(|e| e.to_string())
        };
        let mut reader = match FstReader::open(input()?) {
            Ok(reader) => reader,
            Err(ReaderError::MissingGeometry() | ReaderError::MissingHierarchy()) => {
                let mut sidecar = path.as_os_str().to_owned();
                sidecar.push(".hier");
                let hierarchy = File::open(sidecar)
                    .map_err(|e| format!("Cannot read external FST hierarchy (.hier): {e}"))?;
                FstReader::open_incomplete(input()?, BufReader::new(hierarchy))
                    .map_err(|e| e.to_string())?
            }
            Err(error) => return Err(error.to_string()),
        };
        let header = reader.get_header();
        let exponent = i32::from(header.timescale_exponent);
        let (unit, unit_exponent) = [
            ("s", 0),
            ("ms", -3),
            ("us", -6),
            ("ns", -9),
            ("ps", -12),
            ("fs", -15),
        ]
        .into_iter()
        .find(|&(_, unit_exponent)| exponent >= unit_exponent)
        .unwrap_or(("fs", -15));
        let scale = format!("{}{}", 10f64.powi(exponent - unit_exponent), unit);
        let mut signals = Vec::new();
        let mut scopes = Vec::new();
        let mut hierarchy = Vec::new();
        let mut declarations = Vec::new();
        let mut declaration_names = HashMap::new();
        let mut scope = String::new();
        let mut widths = HashMap::new();
        let mut parameters = frame::Parameters::default();
        reader
            .read_hierarchy(|entry| match entry {
                FstHierarchyEntry::Scope {
                    name,
                    tpe,
                    component,
                } => {
                    scopes.push(scope.len());
                    if !scope.is_empty() {
                        scope.push('.');
                    }
                    scope.push_str(&name);
                    hierarchy.push(FstScope {
                        path: scope.clone(),
                        kind: tpe as u8,
                        component,
                    });
                }
                FstHierarchyEntry::UpScope => {
                    if let Some(length) = scopes.pop() {
                        scope.truncate(length);
                    }
                }
                FstHierarchyEntry::Var {
                    handle,
                    name,
                    length,
                    tpe,
                    direction,
                    is_alias,
                } => {
                    if !is_alias {
                        parameters.declare(tpe, length);
                    }
                    declarations.push((tpe as u8, direction as u8));
                    let real = tpe.is_real();
                    let supported = real
                        || (!matches!(tpe, FstVarType::GenericString | FstVarType::Port)
                            && (1..=65536).contains(&length));
                    if supported {
                        widths.insert(handle.get_index(), (!real).then_some(length as usize));
                    }
                    let name = if let Some((base, range)) = name.rsplit_once(" [") {
                        let normalized = format!("{base}[{range}");
                        declaration_names.insert(signals.len(), name);
                        normalized
                    } else {
                        name
                    };
                    signals.push(Signal {
                        id: handle.get_index().to_string(),
                        scope: scope.clone(),
                        name,
                        width: length.max(1),
                        supported,
                        text: false,
                        object_reference: false,
                        real,
                        vhdl_std_logic: false,
                        vhdl_aggregates: None,
                        unit: None,
                    });
                }
                _ => {}
            })
            .map_err(|e| e.to_string())?;
        let (initial_parameters, parameter_warning) = match parameters.read(input()?) {
            Ok(values) => (values, None),
            Err(error) => (
                HashMap::new(),
                Some(format!("FST parameter snapshot unavailable: {error}")),
            ),
        };
        Ok(Self {
            reader,
            signals,
            scopes: hierarchy,
            declarations,
            declaration_names,
            initial_parameters,
            parameter_warning,
            widths,
            start: header.start_time,
            end: header.end_time,
            scale,
        })
    }

    pub fn query(
        &mut self,
        ids: &[&str],
        start: u64,
        end: u64,
        limit: usize,
    ) -> Result<Vec<(Events, bool)>, String> {
        self.query_with_order(ids, start, end, limit, false)
    }

    pub fn query_with_order(
        &mut self,
        ids: &[&str],
        start: u64,
        end: u64,
        limit: usize,
        preserve_same_tick: bool,
    ) -> Result<Vec<(Events, bool)>, String> {
        if ids.len() > 64 || end < start || !(1..=100000).contains(&limit) {
            return Err("Invalid FST query bounds".into());
        }
        let mut positions = HashMap::new();
        let mut handles = Vec::with_capacity(ids.len());
        let mut output = Vec::new();
        let mut event_bytes = 0usize;
        for id in ids {
            let index: u32 = id.parse().map_err(|_| "Invalid FST signal ID")?;
            if index == u32::MAX {
                return Err("Invalid FST signal ID".into());
            }
            let handle = FstSignalHandle::from_index(index as usize);
            let width = *self
                .widths
                .get(&handle.get_index())
                .ok_or("Unknown or unsupported FST signal")?;
            if !positions.contains_key(&handle.get_index()) {
                positions.insert(handle.get_index(), (output.len(), width));
                output.push((Events::new(), false));
                event_bytes += width.unwrap_or(32) + 32;
            }
            handles.push(handle);
        }
        if handles.is_empty() {
            return Ok(Vec::new());
        }
        // Each response is bounded both by the requested event count and by the
        // maximum size of one event from every queried signal.
        let limit = limit.min((16 * 1024 * 1024 / event_bytes).max(1));
        let filter = FstFilter::new(
            start,
            end,
            positions
                .keys()
                .copied()
                .map(FstSignalHandle::from_index)
                .collect(),
        );
        let mut remaining = output.len();
        let decoded = self.reader.read_signals(&filter, |tick, signal, value| {
            let (index, width) = positions[&signal.get_index()];
            let (events, truncated) = &mut output[index];
            if *truncated {
                return Ok(());
            }
            let replace = events.last().is_some_and(|(last, _)| {
                if preserve_same_tick {
                    tick < start
                } else {
                    tick <= start || *last == tick
                }
            });
            if !replace && events.len() == limit {
                *truncated = true;
                remaining -= 1;
                return if remaining == 0 { Err("") } else { Ok(()) };
            }
            let value = sample_string(value, width)?;
            if replace {
                *events.last_mut().unwrap() = (tick, value);
            } else {
                events.push((tick, value));
            }
            Ok(())
        });
        match decoded {
            Ok(()) | Err(ReadSignalsError::CallbackError("")) => {}
            Err(ReadSignalsError::CallbackError(error)) => return Err(error.into()),
            Err(ReadSignalsError::ReadError(error)) => return Err(error.to_string()),
        }
        // A section may begin with changes to other signals. In that case the
        // reader can skip its frame and emit no seed for a held signal. Search
        // backwards only for handles without an initial value in this read.
        let mut missing: Vec<_> = positions
            .iter()
            .filter_map(|(&handle, &(index, _))| {
                (!output[index].0.first().is_some_and(|(tick, _)| {
                    *tick < start || (!preserve_same_tick && *tick == start)
                }))
                .then_some(handle)
            })
            .collect();
        let mut seeds = HashMap::new();
        let mut bound = if preserve_same_tick {
            start.saturating_sub(1).min(self.end)
        } else {
            start.min(self.end)
        };
        let mut span = (end - start).max(256);
        while !missing.is_empty() && start > self.start && bound >= self.start {
            let previous = bound.saturating_sub(span).max(self.start);
            let filter = FstFilter::new(
                previous,
                bound,
                missing
                    .iter()
                    .copied()
                    .map(FstSignalHandle::from_index)
                    .collect(),
            );
            self.reader
                .read_signals(&filter, |tick, handle, value| {
                    let sample = sample_string(value, positions[&handle.get_index()].1)?;
                    seeds.insert(handle.get_index(), (tick, sample));
                    Ok::<_, &str>(())
                })
                .map_err(|error| match error {
                    ReadSignalsError::ReadError(error) => error.to_string(),
                    ReadSignalsError::CallbackError(error) => error.into(),
                })?;
            missing.retain(|handle| !seeds.contains_key(handle));
            if previous == self.start {
                break;
            }
            span = span.saturating_mul(4);
            bound = previous;
        }
        for (handle, seed) in seeds {
            let (events, truncated) = &mut output[positions[&handle].0];
            if events.len() == limit {
                events.pop();
                *truncated = true;
            }
            events.insert(0, seed);
        }
        if handles.len() == output.len() {
            Ok(output)
        } else {
            Ok(handles
                .iter()
                .map(|id| output[positions[&id.get_index()].0].clone())
                .collect())
        }
    }
}

fn sample_string(value: FstSignalValue, width: Option<usize>) -> Result<String, &'static str> {
    match (value, width) {
        (FstSignalValue::Real(value), None) => Ok(format!("{value:e}")),
        (FstSignalValue::String(bits), Some(width)) if bits.len() == width => Ok(bit_string(bits)),
        _ => Err("FST sample does not match its signal declaration"),
    }
}

fn bit_string(bits: &[u8]) -> String {
    bits.iter()
        .map(|bit| match bit.to_ascii_lowercase() {
            b'0' => '0',
            b'1' => '1',
            b'z' => 'z',
            _ => 'x',
        })
        .collect()
}
