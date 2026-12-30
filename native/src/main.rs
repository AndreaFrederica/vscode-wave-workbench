// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

mod cache;
mod derived;
#[cfg(fsdb)]
mod fsdb_assertions;
#[cfg(fsdb)]
mod kdb;
mod overview;
#[cfg(all(target_os = "linux", target_arch = "x86_64", target_env = "gnu"))]
mod psfxl_samples;
#[cfg(all(target_os = "linux", target_arch = "x86_64", target_env = "gnu"))]
mod psfxl_srr;
#[cfg(all(target_os = "linux", target_arch = "x86_64", target_env = "gnu"))]
mod shm_psfxl;
mod spice_raw;
#[cfg(all(target_os = "linux", target_arch = "x86_64", target_env = "gnu"))]
mod vendor_wave;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    cell::RefCell,
    collections::HashMap,
    io::{self, BufRead, Write},
    sync::Arc,
};
use wavebench_reader::fst::Fst;
use wavebench_reader::independent::fsdb::HdlLanguage;
use wavebench_reader::vcd::{Events, Signal, Vcd};
#[cfg(fsdb)]
mod native {
    use super::*;
    use std::{
        ffi::{c_char, c_void, CStr, CString},
        ptr::NonNull,
    };
    extern "C" {
        fn wave_open(
            path: *const c_char,
            cb: extern "C" fn(*mut c_void, u32, *const c_char, *const c_char, u32, i32, i32, bool, *const *const c_char, usize),
            user: *mut c_void,
        ) -> *mut c_void;
        fn wave_close(p: *mut c_void);
        fn wave_scale(p: *mut c_void) -> *const c_char;
        fn wave_bound(p: *mut c_void, max: i32) -> u64;
        fn wave_has_sequence(p: *mut c_void) -> i32;
        fn wave_is_vhdl_logic(p: *mut c_void, id: u32) -> i32;
        fn wave_query(
            p: *mut c_void,
            id: u32,
            start: u64,
            end: u64,
            ordered: i32,
            include_sequence: i32,
            raw_logic: i32,
            cb: extern "C" fn(*mut c_void, u64, *const c_char, i64) -> i32,
            user: *mut c_void,
        ) -> i32;
        fn wave_kdb_error() -> *const c_char;
        fn wave_fsdb_object_signals(
            home: *const c_char,
            path: *const c_char,
            logs: *const c_char,
            emit: extern "C" fn(*mut c_void, *const c_char, u32, i32),
            user: *mut c_void,
        ) -> i32;
        fn wave_fsdb_object_query(
            home: *const c_char,
            path: *const c_char,
            logs: *const c_char,
            name: *const c_char,
            start: u64,
            end: u64,
            text: i32,
            ordered: i32,
            sequence: i32,
            emit: extern "C" fn(*mut c_void, u64, *const c_char, i64) -> i32,
            user: *mut c_void,
        ) -> i32;
    }
    extern "C" fn signal(
        user: *mut c_void,
        id: u32,
        scope: *const c_char,
        name: *const c_char,
        width: u32,
        supported: i32,
        language: i32,
        std_logic: bool,
        aggregates: *const *const c_char,
        aggregate_count: usize,
    ) {
        unsafe {
            let declarations = &mut *user.cast::<(Vec<Signal>, Vec<u8>)>();
            declarations.0.push(Signal {
                id: id.to_string(),
                scope: CStr::from_ptr(scope).to_string_lossy().into_owned(),
                name: CStr::from_ptr(name).to_string_lossy().into_owned(),
                width,
                supported: supported > 0,
                text: false,
                object_reference: supported == -1,
                real: supported == 2,
                vhdl_std_logic: std_logic,
                vhdl_aggregates: (aggregate_count > 0).then(|| {
                    std::slice::from_raw_parts(aggregates, aggregate_count).iter()
                        .map(|&path| CStr::from_ptr(path).to_string_lossy().into_owned())
                        .collect()
                }),
                unit: None,
            });
            declarations.1.push(language as u8);
        }
    }
    struct Collector {
        events: Events,
        sequence: Option<Vec<Option<u32>>>,
        limit: usize,
        text: bool,
    }
    extern "C" fn object_signal(user: *mut c_void, path: *const c_char, width: u32, encoding: i32) {
        let path = unsafe { CStr::from_ptr(path) }.to_string_lossy();
        let Some((scope, name)) = path.rsplit_once('.') else { return };
        let signals = unsafe { &mut *user.cast::<Vec<Signal>>() };
        signals.push(Signal {
            id: format!("object:{path}"),
            scope: scope.into(),
            name: name.into(),
            width,
            supported: true,
            real: encoding == 2,
            text: encoding == 1,
            object_reference: false,
            vhdl_std_logic: false,
            vhdl_aggregates: None,
            unit: None,
        });
    }
    extern "C" fn event(user: *mut c_void, time: u64, value: *const c_char, order: i64) -> i32 {
        unsafe {
            let c = &mut *(user as *mut Collector);
            if c.events.len() >= c.limit {
                return 0;
            }
            let value = CStr::from_ptr(value).to_string_lossy();
            let value = if c.text { json!(value).to_string() } else { value.into_owned() };
            c.events.push((time, value));
            if let Some(sequence) = &mut c.sequence {
                sequence.push(u32::try_from(order).ok());
            }
        }
        1
    }
    pub struct Fsdb {
        ptr: NonNull<c_void>,
        pub signals: Vec<Signal>,
        pub languages: Vec<u8>,
        pub start: u64,
        pub end: u64,
        pub scale: String,
        pub ordered: bool,
        pub event_sequence: bool,
        path: String,
        object_labels: HashMap<String, (bool, bool)>,
        pub object_warning: Option<String>,
    }
    impl Fsdb {
        pub fn open(path: &str) -> Result<Self, String> {
            let glitch_recording =
                wavebench_reader::fsdb_container::Container::glitch_recording(path).unwrap_or(false);
            let filename = CString::new(path).map_err(|_| "Invalid path")?;
            let mut declarations = (Vec::<Signal>::new(), Vec::<u8>::new());
            let ptr = NonNull::new(unsafe {
                wave_open(filename.as_ptr(), signal, (&mut declarations as *mut (Vec<Signal>, Vec<u8>)).cast())
            })
            .ok_or("FSDB Reader failed to open file; check SDK compatibility/licensing")?;
            let event_sequence = unsafe { wave_has_sequence(ptr.as_ptr()) != 0 };
            let mut result = Self {
                ptr,
                signals: declarations.0,
                languages: declarations.1,
                start: unsafe { wave_bound(ptr.as_ptr(), 0) },
                end: unsafe { wave_bound(ptr.as_ptr(), 1) },
                ordered: event_sequence || glitch_recording,
                event_sequence,
                scale: unsafe {
                    CStr::from_ptr(wave_scale(ptr.as_ptr()))
                        .to_string_lossy()
                        .into_owned()
                },
                path: path.into(),
                object_labels: HashMap::new(),
                object_warning: None,
            };
            if result.signals.iter().any(|signal| {
                signal.scope == "$object_root" || signal.scope.starts_with("$object_root.")
            }) {
                if let Err(error) = result.load_objects() {
                    result.object_warning = Some(error);
                }
            }
            Ok(result)
        }
        fn load_objects(&mut self) -> Result<(), String> {
            let (home, filename, _guard, logs) = fsdb_assertions::open_options(&self.path)?;
            let mut objects: Vec<Signal> = Vec::new();
            let result = unsafe {
                wave_fsdb_object_signals(home.as_ptr(), filename.as_ptr(), logs.as_ptr(),
                    object_signal, (&mut objects as *mut Vec<Signal>).cast())
            };
            if result < 0 {
                let detail = unsafe { CStr::from_ptr(wave_kdb_error()) }.to_string_lossy();
                return Err(format!("FSDB object members unavailable: {detail}"));
            }
            let reference_members: std::collections::HashSet<_> = self.signals.iter()
                .filter(|entry| entry.object_reference)
                .map(|entry| format!("{}.{}", entry.scope, entry.name))
                .collect();
            for mut entry in objects {
                if entry.text {
                    // NPI includes the instance in the path. FFR uses the class member path.
                    let class_scope = entry.scope.split('.').filter(|part| {
                        !part.rsplit_once('@').is_some_and(|(_, serial)|
                            !serial.is_empty() && serial.bytes().all(|byte| byte.is_ascii_digit()))
                    }).collect::<Vec<_>>().join(".");
                    entry.object_reference =
                        reference_members.contains(&format!("{class_scope}.{}", entry.name));
                }
                if self.object_labels.insert(entry.id.clone(), (entry.text, entry.object_reference)).is_none() {
                    self.signals.push(entry);
                }
            }
            if result > 0 {
                self.object_warning = Some("FSDB object member enumeration reached its limit.".into());
            }
            Ok(())
        }
        pub fn query(
            &self,
            id: &str,
            start: u64,
            end: u64,
            limit: usize,
            ordered: bool,
        ) -> Result<(Events, bool), String> {
            let (block, truncated) = self.collect(id, start, end, limit, ordered, false, false)?;
            Ok((block.events, truncated))
        }
        pub fn sequence_block(&self, id: &str, start: u64, end: u64, limit: usize) -> Result<Value, String> {
            self.logic_block(id, start, end, limit, true, true, false)
        }
        pub fn is_vhdl_logic(&self, id: &str) -> bool {
            id.parse().is_ok_and(|id| unsafe { wave_is_vhdl_logic(self.ptr.as_ptr(), id) != 0 })
        }
        pub fn logic_block(&self, id: &str, start: u64, end: u64, limit: usize,
            ordered: bool, sequence: bool, raw_logic: bool,
        ) -> Result<Value, String> {
            let (block, truncated) = self.collect(id, start, end, limit, ordered, sequence, raw_logic)?;
            let events: Vec<_> = block.events.iter().map(|(tick, value)| (tick.to_string(), value)).collect();
            let mut output = json!({"events":events,"truncated":truncated});
            if let Some(sequence) = block.sequence {
                output["eventSequence"] = json!(sequence);
            }
            Ok(output)
        }
        fn collect(
            &self,
            id: &str,
            start: u64,
            end: u64,
            limit: usize,
            ordered: bool,
            sequence: bool,
            raw_logic: bool,
        ) -> Result<(Collector, bool), String> {
            let mut c = Collector {
                events: vec![],
                sequence: sequence.then(Vec::new),
                limit,
                text: false,
            };
            let result = if let Some(&(text, object_reference)) = self.object_labels.get(id) {
                let (home, filename, _guard, logs) = fsdb_assertions::open_options(&self.path)?;
                let name = CString::new(&id["object:".len()..]).map_err(|_| "Invalid FSDB member name")?;
                c.text = text && !object_reference;
                unsafe {
                    wave_fsdb_object_query(home.as_ptr(), filename.as_ptr(), logs.as_ptr(), name.as_ptr(),
                        start, end, i32::from(text), i32::from(ordered), i32::from(sequence),
                        event, (&mut c as *mut Collector).cast())
                }
            } else {
                unsafe { wave_query(
                    self.ptr.as_ptr(),
                    id.parse().map_err(|_| "Invalid id")?,
                    start,
                    end,
                    i32::from(ordered),
                    i32::from(sequence),
                    i32::from(raw_logic),
                    event,
                    &mut c as *mut _ as *mut c_void,
                ) }
            };
            if result < 0 {
                return Err(format!(
                    "FSDB signal {id}: unsupported encoding or read failure ({result})"
                ));
            }
            Ok((c, result == 1))
        }
    }
    impl Drop for Fsdb {
        fn drop(&mut self) {
            unsafe { wave_close(self.ptr.as_ptr()) }
        }
    }
}
struct IndependentFsdb {
    session: std::cell::RefCell<wavebench_reader::independent::fsdb::Session>,
    signals: Vec<Signal>,
    object_ids: HashMap<String, u32>,
    start: u64,
    end: u64,
    scale: String,
    ordered: bool,
    event_sequence: bool,
}

impl IndependentFsdb {
    fn open(path: &str) -> Result<Self, String> {
        let session = wavebench_reader::independent::fsdb::Session::open(path)
            .map_err(|err| err.to_string())?;
        let mut object_ids = HashMap::new();
        let mut signals = Vec::with_capacity(session.declarations.len());
        for row in &session.declarations {
            let id = if row.class_member {
                let id = format!("object:{}.{}", row.scope, row.name);
                if object_ids.insert(id.clone(), row.native_id).is_some_and(|old| old != row.native_id) {
                    return Err(format!("Conflicting FSDB class member identity {id}"));
                }
                id
            } else {
                row.native_id.to_string()
            };
            signals.push(Signal {
                id,
                scope: row.scope.clone(),
                name: row.name.clone(),
                width: row.width,
                supported: row.supported,
                text: row.text,
                object_reference: row.object_reference,
                real: row.real,
                vhdl_std_logic: session.is_vhdl_logic(row.native_id),
                vhdl_aggregates: row.aggregates.clone(),
                unit: None,
            });
        }
        Ok(Self {
            signals,
            object_ids,
            start: session.container().start,
            end: session.container().end,
            scale: session.container().timescale.clone(),
            ordered: session.container().has_event_sequence || session.container().has_glitches,
            event_sequence: session.container().has_event_sequence,
            session: std::cell::RefCell::new(session),
        })
    }

    fn native_id(&self, id: &str) -> Result<u32, String> {
        if let Some(&native_id) = self.object_ids.get(id) {
            return Ok(native_id);
        }
        id.parse().map_err(|_| "Invalid FSDB signal ID".into())
    }

    fn ordered_query(
        &self,
        id: &str,
        start: u64,
        end: u64,
        limit: usize,
    ) -> Result<(Events, bool, Option<Vec<u32>>), String> {
        self.session
            .borrow_mut()
            .query_ordered(self.native_id(id)?, start, end, limit)
            .map_err(|error| error.to_string())
    }
}

enum Database {
    Shm(wavebench_reader::independent::shm::Shm),
    Raw(spice_raw::SpiceRaw),
    #[cfg(all(target_os = "linux", target_arch = "x86_64", target_env = "gnu"))]
    Vendor(vendor_wave::VendorWave),
    Vcd(Vcd),
    Fst(RefCell<Fst>, Vec<Signal>),
    IndependentFsdb(IndependentFsdb),
    #[cfg(fsdb)]
    Fsdb(native::Fsdb),
}
impl Database {
    fn signals(&self) -> &Vec<Signal> {
        match self {
            Self::Shm(v) => &v.signals,
            #[cfg(all(target_os = "linux", target_arch = "x86_64", target_env = "gnu"))]
            Self::Vendor(v) => &v.signals,
            Self::Raw(v) => &v.signals,
            Self::Vcd(v) => &v.signals,
            Self::Fst(_, signals) => signals,
            Self::IndependentFsdb(v) => &v.signals,
            #[cfg(fsdb)]
            Self::Fsdb(v) => &v.signals,
        }
    }
    fn open(path: &str, independent: bool, cadence_shm: bool) -> Result<Self, String> {
        let kind = std::path::Path::new(path)
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if kind == "wlf" {
            let converter = std::env::var_os("WAVE_WORKBENCH_WLF2VCD")
                .ok_or("Set waveWorkbench.wlf2vcdPath to the installed Questa converter")?;
            if !std::path::Path::new(&converter).is_absolute() {
                return Err("wlf2vcd must be configured with an absolute path".into());
            }
            let input = std::fs::canonicalize(path).map_err(|error| error.to_string())?;
            let temp = tempfile::tempdir().map_err(|error| error.to_string())?;
            let vcd = temp.path().join("trace.vcd");
            let status = std::process::Command::new(converter)
                .arg("-o")
                .arg(&vcd)
                .arg(&input)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .status()
                .map_err(|error| format!("Cannot run wlf2vcd: {error}"))?;
            if !status.success() {
                return Err(format!("wlf2vcd failed: {status}"));
            }
            return Vcd::open(vcd).map(Self::Vcd);
        }
        let is_psfxl_stub = kind == "tran"
            && [".psfxl", ".dat"]
                .iter()
                .any(|extension| std::path::Path::new(&format!("{path}{extension}")).is_file());
        let raw_psfxl = kind == "dat" && path.to_ascii_lowercase().ends_with(".tran.dat");
        if cadence_shm {
            #[cfg(all(target_os = "linux", target_arch = "x86_64", target_env = "gnu"))]
            {
                if matches!(kind.as_str(), "shm" | "dsn" | "trn") {
                    return vendor_wave::VendorWave::open(path, &kind).map(Self::Vendor);
                }
                if kind == "psfxl" || is_psfxl_stub || raw_psfxl {
                    return vendor_wave::VendorWave::open_psfxl(path).map(Self::Vendor);
                }
                return Err("Cadence waveform backend requires SHM or a PSFXL transient".into());
            }
            #[cfg(not(all(target_os = "linux", target_arch = "x86_64", target_env = "gnu")))]
            return Err("The Cadence SHM backend requires Linux x64".into());
        }
        if matches!(kind.as_str(), "shm" | "dsn" | "trn" | "psfxl") || is_psfxl_stub || raw_psfxl {
            let result = wavebench_reader::independent::shm::Shm::open(path);
            match result {
                Ok(wave) => return Ok(Self::Shm(wave)),
                Err(error) => {
                    #[cfg(all(target_os = "linux", target_arch = "x86_64", target_env = "gnu"))]
                    if !independent && matches!(kind.as_str(), "shm" | "dsn" | "trn") {
                        return vendor_wave::VendorWave::open(path, &kind)
                            .map(Self::Vendor)
                            .map_err(|fallback| {
                                format!("SST2/PSFXL: {error}; Cadence SDK: {fallback}")
                            });
                    }
                    return Err(error);
                }
            }
        }
        if kind == "sweep" {
            return spice_raw::SpiceRaw::open_psf_sweep(path).map(Self::Raw);
        }
        if matches!(
            kind.as_str(),
            "psfascii"
                | "tran"
                | "psfbin"
                | "psf"
                | "ac"
                | "dc"
                | "noise"
                | "info"
                | "pz"
                | "xf"
                | "stb"
                | "sparam"
                | "sp"
        ) {
            if matches!(kind.as_str(), "psfascii" | "tran") {
                if let Ok(raw) = spice_raw::SpiceRaw::open_psf(path) {
                    return Ok(Self::Raw(raw));
                }
            }
            return spice_raw::SpiceRaw::open_psf_analysis(path).map(Self::Raw);
        }
        if kind == "raw" {
            return spice_raw::SpiceRaw::open(path).map(Self::Raw);
        }
        if kind == "wdb" {
            #[cfg(all(target_os = "linux", target_arch = "x86_64", target_env = "gnu"))]
            return vendor_wave::VendorWave::open(path, &kind).map(Self::Vendor);
            #[cfg(not(all(target_os = "linux", target_arch = "x86_64", target_env = "gnu")))]
            return Err("WDB requires the Linux x64 SDK reader".into());
        }
        if path.to_lowercase().ends_with(".fst") {
            let mut reader = Fst::open(path)?;
            let signals = std::mem::take(&mut reader.signals);
            return Ok(Self::Fst(RefCell::new(reader), signals));
        }
        if matches!(kind.as_str(), "fsdb" | "vf") {
            if independent {
                if kind == "vf" {
                    return Err("Virtual FSDB requires the Verdi backend".into());
                }
                return IndependentFsdb::open(path).map(Self::IndependentFsdb);
            }
            #[cfg(fsdb)]
            {
                return native::Fsdb::open(path).map(Self::Fsdb);
            }
            #[cfg(not(fsdb))]
            {
                return Err("Rebuild with VERDI_HOME to enable native FSDB".into());
            }
        }
        Vcd::open(path).map(Self::Vcd)
    }
    fn meta(&self) -> Value {
        let (start, end, scale, backend) = match self {
            Self::Shm(v) => (v.start, v.end, v.scale.clone(), "rust-independent-shm"),
            #[cfg(all(target_os = "linux", target_arch = "x86_64", target_env = "gnu"))]
            Self::Vendor(v) => (v.start, v.end, v.scale.clone(), v.backend),
            Self::Raw(v) => (v.start, v.end, v.scale.clone(), v.backend),
            Self::Vcd(v) => (0, v.end, v.scale.clone(), "rust-vcd"),
            Self::Fst(reader, _) => {
                let reader = reader.borrow();
                (reader.start, reader.end, reader.scale.clone(), "rust-fst")
            }
            Self::IndependentFsdb(v) => (v.start, v.end, v.scale.clone(), "rust-independent-fsdb"),
            #[cfg(fsdb)]
            Self::Fsdb(v) => (v.start, v.end, v.scale.clone(), "native-fsdb"),
        };
        let mut result = json!({
            "signals": self.signals().iter().take(1500).collect::<Vec<_>>(),
            "total": self.signals().len(),
            "start": start.to_string(),
            "end": end.to_string(),
            "scale": scale,
            "axis": if scale.ends_with("Hz") { "frequency" } else { "time" },
            "backend": backend,
            "supportsOrderedHistory": match self {
                Self::Vcd(wave) => !wave.end_of_slot_capture,
                Self::Fst(_, _) | Self::Shm(_) => true,
                Self::IndependentFsdb(wave) => wave.ordered,
                #[cfg(fsdb)]
                Self::Fsdb(v) => v.ordered,
                _ => false,
            },
        });
        #[cfg(fsdb)]
        if matches!(self, Self::Fsdb(wave) if wave.event_sequence) {
            result["supportsEventSequence"] = json!(true);
        }
        if matches!(self, Self::IndependentFsdb(wave) if wave.event_sequence) {
            result["supportsEventSequence"] = json!(true);
        }
        if let Self::Raw(raw) = self {
            if let Some(axis) = &raw.sweep_axis {
                result["axis"] = json!("sweep");
                result["sweep"] = json!(axis);
            }
        }
        if let Self::Shm(wave) = self {
            if !wave.warnings.is_empty() {
                result["warnings"] = json!(wave.warnings);
            }
        }
        if let Self::Fst(reader, _) = self {
            result["supportsFstAnalysis"] = json!(true);
            if let Some(warning) = &reader.borrow().parameter_warning {
                result["warnings"] = json!([warning]);
            }
        }
        #[cfg(fsdb)]
        if let Self::Fsdb(wave) = self {
            if let Some(warning) = &wave.object_warning {
                result["warnings"] = json!([warning]);
            }
        }
        result
    }
    fn can_read_ordered(&self) -> bool {
        match self {
            Self::Vcd(_) | Self::Shm(_) => true,
            Self::IndependentFsdb(wave) => wave.ordered,
            #[cfg(fsdb)]
            Self::Fsdb(wave) => wave.ordered,
            _ => false,
        }
    }
    fn read(&self, id: &str, start: u64, end: u64, limit: usize) -> Result<(Events, bool), String> {
        match self {
            Self::Shm(v) => v.query(id, start, end, limit),
            #[cfg(all(target_os = "linux", target_arch = "x86_64", target_env = "gnu"))]
            Self::Vendor(v) => v.query(id, start, end, limit),
            Self::Raw(v) => v.query(id, start, end, limit),
            Self::Vcd(v) => v.query(id, start, end, limit),
            Self::Fst(reader, _) => Ok(reader
                .borrow_mut()
                .query(&[id], start, end, limit)?
                .remove(0)),
            #[cfg(fsdb)]
            Self::Fsdb(v) => v.query(id, start, end, limit, false),
            Self::IndependentFsdb(v) => v
                .session
                .borrow_mut()
                .query(
                    v.native_id(id)?,
                    start,
                    end,
                    limit,
                )
                .map_err(|err| err.to_string()),
        }
    }
}
struct Virtual {
    signal: Signal,
    definition: derived::Definition,
    depth: usize,
}
struct Store {
    virtuals: HashMap<String, Virtual>,
    database: Database,
    cache: cache::Cache,
    ids: HashMap<String, Vec<usize>>,
    search: Option<(String, bool, Vec<usize>)>,
    scope_search: Option<(String, bool, Vec<usize>)>,
    live_vcd: Option<std::fs::File>,
}
impl Store {
    fn new(database: Database, budget: usize) -> Self {
        let mut ids: HashMap<String, Vec<usize>> = HashMap::new();
        for (i, s) in database.signals().iter().enumerate() {
            ids.entry(s.id.clone()).or_default().push(i);
        }
        Self {
            database,
            ids,
            virtuals: HashMap::new(),
            cache: cache::Cache::new(budget),
            search: None,
            scope_search: None,
            live_vcd: None,
        }
    }
    fn cache_stats(&self) -> Value {
        #[allow(unused_mut)]
        let mut stats = json!(&self.cache.stats);
        if let Database::Shm(reader) = &self.database {
            if let Some(psfxl) = reader.cache_stats() {
                stats["psfxl"] = psfxl;
            }
        }
        #[cfg(all(target_os = "linux", target_arch = "x86_64", target_env = "gnu"))]
        if let Database::Vendor(reader) = &self.database {
            if let Some(psfxl) = reader.psfxl_cache_stats() {
                stats["psfxl"] = psfxl;
            }
        }
        stats
    }
    fn query(
        &mut self,
        ids: &[String],
        start: u64,
        end: u64,
        limit: usize,
        preserve_same_tick: bool,
        include_event_sequence: bool,
        sample_only: bool,
        raw_logic: bool,
    ) -> Result<Value, String> {
        if ids.len() > 64 || start > end || limit == 0 || limit > 100000 {
            return Err("Invalid query bounds (max 64 signals, 100000 events each)".into());
        }
        let mut output = serde_json::Map::new();
        if raw_logic {
            let ordered = preserve_same_tick && self.database.can_read_ordered();
            let mut projected = Vec::new();
            for id in ids {
                let block = match &self.database {
                    #[cfg(fsdb)]
                    Database::Fsdb(reader) if reader.is_vhdl_logic(id) => {
                        Some(reader.logic_block(id, start, end, limit, ordered,
                            ordered && include_event_sequence && reader.event_sequence, true)?)
                    }
                    Database::IndependentFsdb(reader) => {
                        let native_id = reader.native_id(id).ok();
                        let mut session = reader.session.borrow_mut();
                        if let Some(native_id) = native_id.filter(|&id| session.is_vhdl_logic(id)) {
                            let (events, truncated, sequence) = if ordered {
                                session.query_ordered_with_logic(native_id, start, end, limit)
                            } else {
                                session.query_with_logic(native_id, start, end, limit)
                                    .map(|(events, truncated)| (events, truncated, None))
                            }.map_err(|error| error.to_string())?;
                            let events: Vec<_> = events.into_iter().map(|(tick, value)| (tick.to_string(), value)).collect();
                            let mut block = json!({"events":events,"truncated":truncated});
                            if let Some(sequence) = sequence.filter(|_| include_event_sequence) {
                                block["eventSequence"] = json!(sequence);
                            }
                            Some(block)
                        } else { None }
                    }
                    _ => None,
                };
                if let Some(block) = block {
                    output.insert(id.clone(), block);
                    self.cache.stats.reads += 1;
                } else {
                    projected.push(id.clone());
                }
            }
            if !output.is_empty() {
                if !projected.is_empty() {
                    let rest = self.query(&projected, start, end, limit, preserve_same_tick,
                        include_event_sequence, sample_only, false)?;
                    output.extend(rest.as_object().expect("wave query returns a map").clone());
                }
                return Ok(Value::Object(output));
            }
        }
        if sample_only && start == end && !preserve_same_tick {
            if let Database::IndependentFsdb(reader) = &self.database {
                if !ids.iter().any(|id| self.virtuals.contains_key(id)) {
                    let mut session = reader.session.borrow_mut();
                    for id in ids {
                        let native_id = reader.native_id(id)?;
                        let value = session.sample(native_id, start).map_err(|error| error.to_string())?;
                        let events: Vec<_> = value.into_iter().map(|value| (start.to_string(), value)).collect();
                        output.insert(id.clone(), json!({"events": events, "truncated": false}));
                        self.cache.stats.reads += 1;
                    }
                    return Ok(Value::Object(output));
                }
            }
        }
        if include_event_sequence && preserve_same_tick {
            #[cfg(fsdb)]
            if let Database::Fsdb(reader) = &self.database {
                if reader.event_sequence && !ids.iter().any(|id| self.virtuals.contains_key(id)) {
                    for id in ids {
                        let signal = self.signal(id).ok_or("Unknown signal")?;
                        if !signal.supported {
                            return Err("Unsupported signal encoding".into());
                        }
                        output.insert(id.clone(), reader.sequence_block(id, start, end, limit)?);
                        self.cache.stats.reads += 1;
                    }
                    return Ok(Value::Object(output));
                }
            }
            if let Database::IndependentFsdb(reader) = &self.database {
                if reader.ordered && !ids.iter().any(|id| self.virtuals.contains_key(id)) {
                    for id in ids {
                        let (events, truncated, sequence) = reader.ordered_query(id, start, end, limit)?;
                        let events: Vec<_> =
                            events.iter().map(|(tick, value)| (tick.to_string(), value)).collect();
                        let mut block = json!({"events":events,"truncated":truncated});
                        if let Some(sequence) = sequence {
                            block["eventSequence"] = json!(sequence);
                        }
                        output.insert(id.clone(), block);
                        self.cache.stats.reads += 1;
                    }
                    return Ok(Value::Object(output));
                }
            }
        }
        let mut physical_blocks = HashMap::new();
        if let Database::Fst(reader, _) = &self.database {
            let mut missing = Vec::new();
            for id in ids {
                if self.virtuals.contains_key(id)
                    || physical_blocks.contains_key(id)
                    || missing.iter().any(|key: &cache::Key| key.signal == *id)
                {
                    continue;
                }
                let signal = self.signal(id).ok_or("Unknown signal")?;
                if !signal.supported {
                    return Err("Unsupported signal encoding".into());
                }
                let key = cache::Key {
                    signal: id.clone(),
                    start,
                    end,
                    limit,
                    ordered: preserve_same_tick,
                    real: signal.real,
                };
                if let Some(block) = self.cache.get(&key) {
                    physical_blocks.insert(id.clone(), block);
                } else {
                    missing.push(key);
                }
            }
            if !missing.is_empty() {
                let requests: Vec<_> = missing.iter().map(|key| key.signal.as_str()).collect();
                let decoded = reader.borrow_mut().query_with_order(
                    &requests,
                    start,
                    end,
                    limit,
                    preserve_same_tick,
                )?;
                self.cache.stats.reads += 1;
                for (key, (events, truncated)) in missing.into_iter().zip(decoded) {
                    let block = Arc::new(cache::Block { events, truncated });
                    physical_blocks.insert(key.signal.clone(), block.clone());
                    self.cache.insert(key, block);
                }
            }
        }
        for id in ids {
            let block = match physical_blocks.get(id) {
                Some(block) => block.clone(),
                None if preserve_same_tick
                    && !self.virtuals.contains_key(id)
                    && self.database.can_read_ordered() =>
                {
                    let signal = self.signal(id).ok_or("Unknown signal")?;
                    if !signal.supported {
                        return Err("Unsupported signal encoding".into());
                    }
                    let key = cache::Key {
                        signal: id.clone(),
                        start,
                        end,
                        limit,
                        ordered: true,
                        real: signal.real,
                    };
                    if let Some(block) = self.cache.get(&key) {
                        block
                    } else {
                        let (events, truncated) = match &self.database {
                            Database::Vcd(wave) => {
                                wave.query_with_order(id, start, end, limit, true)?
                            }
                            Database::Shm(wave) => {
                                wave.query_with_order(id, start, end, limit, true)?
                            }
                            Database::IndependentFsdb(wave) => {
                                let (events, truncated, _) = wave.ordered_query(id, start, end, limit)?;
                                (events, truncated)
                            }
                            #[cfg(fsdb)]
                            Database::Fsdb(wave) => wave.query(id, start, end, limit, true)?,
                            _ => unreachable!(),
                        };
                        self.cache.stats.reads += 1;
                        let block = Arc::new(cache::Block { events, truncated });
                        self.cache.insert(key, block.clone());
                        block
                    }
                }
                None => self.read_block(id, start, end, limit)?,
            };
            let mut result = json!({"events":block.events.iter().map(|(t,v)|(t.to_string(),v)).collect::<Vec<_>>(),"truncated":block.truncated});
            if let Database::Fst(reader, _) = &self.database {
                if block.events.first().is_none_or(|(tick, _)| *tick > start) {
                    if let Some(value) = reader.borrow().initial_parameters.get(id) {
                        result["initial"] = json!(value);
                    }
                }
            }
            output.insert(id.clone(), result);
        }
        Ok(Value::Object(output))
    }
    fn overview(&mut self, id: &str, start: u64, end: u64, bins: usize) -> Result<Value, String> {
        if start > end || !(1..=4096).contains(&bins) {
            return Err("Invalid waveform overview bounds".into());
        }
        let signal = self.signal(id).ok_or("Unknown signal")?;
        if !signal.supported {
            return Err("Unsupported signal encoding".into());
        }
        #[cfg(all(target_os = "linux", target_arch = "x86_64", target_env = "gnu"))]
        if let Database::Vendor(reader) = &self.database {
            if id.starts_with("psfxl:") {
                return reader.psfxl_overview(id, start, end, bins);
            }
        }
        if let Database::Shm(reader) = &self.database {
            if reader.has_analog(id) {
                let mut summary = if bins > 1 {
                    overview::Overview::with_real_samples(start, end, bins)
                } else {
                    overview::Overview::new(start, end, bins, true)
                };
                reader.scan_analog(id, start, end, |tick, value| {
                    summary.real(tick, value);
                    true
                })?;
                return Ok(summary.finish());
            }
        }
        let mut overview = overview::Overview::new(start, end, bins, signal.real);
        if let Database::IndependentFsdb(reader) = &self.database {
            if !self.virtuals.contains_key(id) {
                reader.session.borrow_mut().scan_stable(
                    reader.native_id(id)?,
                    start,
                    end,
                    |tick, value| overview.value(tick, value.to_owned()),
                ).map_err(|error| error.to_string())?;
                return Ok(overview.finish());
            }
        }
        let mut cursor = start;
        loop {
            let (events, truncated) = if self.virtuals.contains_key(id) {
                let block = self.read_block(id, cursor, end, 100_000)?;
                (block.events.clone(), block.truncated)
            } else {
                self.database.read(id, cursor, end, 100_000)?
            };
            let last = events.last().map(|event| event.0);
            for (tick, value) in events {
                if tick >= cursor || cursor == start {
                    overview.value(tick, value);
                }
            }
            if !truncated {
                return Ok(overview.finish());
            }
            cursor = last
                .filter(|&tick| tick >= cursor && tick < end)
                .ok_or("Waveform overview could not advance")?
                + 1;
        }
    }

    fn signal(&self, id: &str) -> Option<&Signal> {
        self.ids
            .get(id)
            .map(|i| &self.database.signals()[i[0]])
            .or_else(|| self.virtuals.get(id).map(|v| &v.signal))
    }
    fn define(&mut self, definition: derived::Definition, name: String) -> Result<Value, String> {
        let mut widths = vec![];
        let mut depth = 1;
        for input in &definition.inputs {
            let s = self.signal(&input.id).ok_or("Virtual input not found")?;
            let matches = |s: &Signal| {
                input.scope.as_ref().map(|v| v == &s.scope).unwrap_or(true)
                    && input.name.as_ref().map(|v| v == &s.name).unwrap_or(true)
            };
            let identity_ok = self
                .ids
                .get(&input.id)
                .map(|ids| ids.iter().any(|i| matches(&self.database.signals()[*i])))
                .unwrap_or_else(|| matches(s));
            if !identity_ok {
                return Err("Virtual source identity mismatch".into());
            }
            if !s.supported || s.real || s.text {
                return Err("Unsupported virtual operand".into());
            }
            if let Some(bit) = input.bit_offset {
                if bit >= s.width {
                    return Err("Virtual bit outside source width".into());
                }
            }
            widths.push(if input.bit_offset.is_some() {
                1
            } else {
                s.width
            });
            if let Some(v) = self.virtuals.get(&input.id) {
                depth = depth.max(v.depth + 1);
            }
        }
        if depth > 16 {
            return Err("Virtual expression nesting limit is 16".into());
        }
        let width = definition.width(&widths)?;
        let id = definition.id();
        if self.ids.contains_key(&id) {
            return Err("Virtual ID conflicts with a source signal".into());
        }
        if let Some(v) = self.virtuals.get(&id) {
            if v.definition != definition {
                return Err("Virtual definition hash collision".into());
            }
            return Ok(self.virtual_description(v));
        }
        if self.virtuals.len() >= 4096 {
            return Err("Maximum 4096 virtual definitions per waveform".into());
        }
        if definition.real == Some(true)
            && self
                .virtuals
                .values()
                .filter(|v| v.signal.real)
                .filter_map(|v| v.definition.samples.as_ref())
                .map(Vec::len)
                .sum::<usize>()
                + definition.samples.as_ref().map_or(0, Vec::len)
                > 131_072
        {
            return Err("Maximum 131072 derived real samples per waveform".into());
        }
        let signal = Signal {
            id: id.clone(),
            scope: "$virtual".into(),
            name: if name.is_empty() {
                format!("{}_{}", definition.op, &id[9..])
            } else {
                name
            },
            width,
            supported: true,
            text: false,
            object_reference: false,
            real: definition.real == Some(true),
            vhdl_std_logic: false,
            vhdl_aggregates: None,
            unit: None,
        };
        let v = Virtual {
            signal,
            definition,
            depth,
        };
        let result = self.virtual_description(&v);
        self.virtuals.insert(id, v);
        Ok(result)
    }
    fn virtual_description(&self, v: &Virtual) -> Value {
        let mut value = json!(v.signal);
        value["definition"] = json!(v.definition);
        value
    }
    fn read_block(
        &mut self,
        id: &str,
        start: u64,
        end: u64,
        limit: usize,
    ) -> Result<std::sync::Arc<cache::Block>, String> {
        let signal = self.signal(id).ok_or("Unknown signal")?;
        if !signal.supported {
            return Err("Unsupported signal encoding".into());
        }
        let key = cache::Key {
            signal: id.into(),
            start,
            end,
            limit,
            ordered: false,
            real: signal.real,
        };
        let virtual_signal = self.virtuals.get(id);
        let cached = if virtual_signal.is_some_and(|v| v.definition.linear == Some(true)) {
            self.cache.get_linear(&key)
        } else {
            self.cache.get(&key)
        };
        if let Some(block) = cached {
            return Ok(block);
        }
        let block = if let Some(v) = virtual_signal {
            let def = v.definition.clone();
            let widths: Vec<_> = def
                .inputs
                .iter()
                .map(|i| self.signal(&i.id).unwrap().width)
                .collect();
            let input_limit = limit.min(
                (16 * 1024 * 1024 / widths.iter().map(|w| *w as usize).sum::<usize>().max(1))
                    .max(1),
            );
            let mut blocks = vec![];
            let mut inputs = HashMap::new();
            for input in &def.inputs {
                let block = if let Some(b) = inputs.get(&input.id) {
                    std::sync::Arc::clone(b)
                } else {
                    let b = self.read_block(&input.id, start, end, input_limit)?;
                    inputs.insert(input.id.clone(), b.clone());
                    b
                };
                blocks.push(block);
            }
            derived::compute(&def, &widths, &blocks, start, end, limit)?
        } else {
            let (events, truncated) = self.database.read(id, start, end, limit)?;
            self.cache.stats.reads += 1;
            cache::Block { events, truncated }
        };
        let block = std::sync::Arc::new(block);
        self.cache.insert(key, block.clone());
        Ok(block)
    }
    fn match_names(&self, names: Vec<String>, scope: String) -> Result<Value, String> {
        use std::collections::HashSet;
        if names.len() > 20000 || names.iter().any(|s| s.len() > 4096) {
            return Err("Too many RTL identifiers".into());
        }
        let requested: HashSet<_> = names.iter().cloned().collect();
        let mut matches: HashMap<String, Vec<&Signal>> = HashMap::new();
        let mut truncated = false;
        let mut count = 0;
        let dotted = requested.iter().any(|n| n.contains('.'));
        let tails: HashSet<_> = requested
            .iter()
            .filter_map(|n| n.rsplit_once('.').map(|(_, v)| v))
            .collect();
        let prefix = scope.clone() + ".";
        for s in self.database.signals() {
            let mut base = s.name.trim_start_matches('\\');
            if base.ends_with(']') {
                if let Some(start) = base.rfind('[') {
                    if base[start..].contains(':') {
                        base = &base[..start];
                    }
                }
            }
            let leaf = base.rsplit_once('.').map_or(base, |(_, leaf)| leaf);
            if !requested.contains(base) && !tails.contains(leaf) {
                continue;
            }
            let plain_allowed = scope.is_empty() || s.scope == scope;
            let full = if dotted {
                Some(format!("{}.{}", s.scope, base))
            } else {
                None
            };
            let relative = if !scope.is_empty() {
                s.scope.strip_prefix(&prefix).map(|v| format!("{v}.{base}"))
            } else {
                None
            };
            let mut keys = vec![];
            if plain_allowed && requested.contains(base) {
                keys.push(base.to_string());
            }
            if let Some(full) = full {
                if requested.contains(&full) {
                    keys.push(full);
                }
            }
            if let Some(relative) = relative {
                if requested.contains(&relative) {
                    keys.push(relative);
                }
            }
            for name in keys {
                let rows = matches.entry(name).or_default();
                if rows.contains(&s) {
                    continue;
                }
                if rows.len() >= 200 || count >= 100000 {
                    truncated = true;
                    continue;
                }
                rows.push(s);
                count += 1;
            }
        }
        Ok(json!({"matches":matches,"truncated":truncated}))
    }
    fn scope_signals(&mut self, scope: String, offset: usize, limit: usize, include_vhdl_members: bool, declarations: bool) -> Value {
        if self
            .scope_search
            .as_ref()
            .map(|(s, include, _)| s != &scope || *include != include_vhdl_members)
            .unwrap_or(true)
        {
            let found = self
                .database
                .signals()
                .iter()
                .enumerate()
                .filter(|(_, s)| s.scope == scope || include_vhdl_members &&
                    s.vhdl_aggregates.as_ref().and_then(|paths| paths.first())
                        .and_then(|root| root.rsplit_once('.'))
                        .is_some_and(|(owner, _)| owner == scope))
                .map(|(i, _)| i)
                .collect();
            self.scope_search = Some((scope.clone(), include_vhdl_members, found));
        }
        let found = &self.scope_search.as_ref().unwrap().2;
        let page = found.iter().skip(offset).take(limit);
        let mut result = json!({"scope":scope,"offset":offset,"total":found.len(),"signals":page.clone().map(|&i|&self.database.signals()[i]).collect::<Vec<_>>()});
        if declarations {
            if let Database::Fst(reader, _) = &self.database {
                let fst = reader.borrow();
                result["declarations"] = json!(page.map(|&i| {
                    let (var_type, direction) = fst.declarations[i];
                    (var_type, direction, fst.declaration_names.get(&i))
                }).collect::<Vec<_>>());
            }
        }
        result
    }
    fn search(&mut self, query: String, offset: usize, limit: usize, starts_with: bool) -> Value {
        if self
            .search
            .as_ref()
            .map(|(q, prefix, _)| q != &query || *prefix != starts_with)
            .unwrap_or(true)
        {
            let found = self
                .database
                .signals()
                .iter()
                .enumerate()
                .filter(|(_, s)| {
                    if query.is_empty() {
                        true
                    } else if starts_with {
                        signal_name_starts_with(s, &query)
                    } else {
                        format!("{}.{}", s.scope, s.name).to_lowercase().contains(&query)
                    }
                })
                .map(|(i, _)| i)
                .collect();
            self.search = Some((query, starts_with, found));
        }
        let indices = &self.search.as_ref().unwrap().2;
        json!({"signals":indices.iter().skip(offset).take(limit).map(|&i|&self.database.signals()[i]).collect::<Vec<_>>(),"total":indices.len(),"offset":offset})
    }
}

fn signal_name_starts_with(signal: &Signal, query: &str) -> bool {
    if !query.is_ascii() || !signal.scope.is_ascii() || !signal.name.is_ascii() {
        return format!("{}.{}", signal.scope, signal.name)
            .trim_start_matches('.')
            .to_lowercase()
            .starts_with(query);
    }
    let mut name = signal.scope.bytes()
        .chain(std::iter::once(b'.'))
        .chain(signal.name.bytes())
        .skip_while(|&byte| byte == b'.');
    query.bytes().all(|byte| name.next().is_some_and(|part| part.eq_ignore_ascii_case(&byte)))
}
#[derive(Deserialize)]
struct Descriptor {
    id: String,
    scope: Option<String>,
    name: Option<String>,
}

#[derive(Deserialize)]
struct Request {
    id: Value,
    method: String,
    path: Option<String>,
    #[serde(rename = "cadenceShm")]
    cadence_shm: Option<bool>,
    #[serde(rename = "liveVcd")]
    live_vcd: Option<bool>,
    samples: Option<Vec<wavebench_reader::vcd::LiveSample>>,
    live_width: Option<u32>,
    live_text: Option<bool>,
    live_real: Option<bool>,
    signals: Option<Vec<String>>,
    start: Option<String>,
    end: Option<String>,
    limit: Option<usize>,
    bins: Option<usize>,
    #[serde(rename = "preserveSameTick")]
    preserve_same_tick: Option<bool>,
    #[serde(rename = "includeEventSequence")]
    include_event_sequence: Option<bool>,
    #[serde(rename = "sampleOnly")]
    sample_only: Option<bool>,
    #[serde(rename = "rawLogic")]
    raw_logic: Option<bool>,
    #[serde(rename = "includeVhdlMembers")]
    include_vhdl_members: Option<bool>,
    declarations: Option<bool>,
    analysis: Option<Value>,
    query: Option<String>,
    #[serde(rename = "startsWith")]
    starts_with: Option<bool>,
    offset: Option<usize>,
    descriptors: Option<Vec<Descriptor>>,
    bytes: Option<u64>,
    psfxl_bytes: Option<u64>,
    psfxl_memory_bytes: Option<u64>,
    definition: Option<derived::Definition>,
    name: Option<String>,
    names: Option<Vec<String>>,
    #[serde(rename = "transactionQuery")]
    transaction_query: Option<Value>,
    #[serde(rename = "assertionQuery")]
    assertion_query: Option<Value>,
    #[serde(rename = "assertionWindow")]
    assertion_window: Option<Value>,
    #[serde(rename = "assertionRecords")]
    assertion_records: Option<Vec<u64>>,
    #[serde(rename = "assertionSegments")]
    assertion_segments: Option<Value>,
    #[serde(rename = "keepAssertionCursor")]
    keep_assertion_cursor: Option<bool>,
}
fn run(
    r: Request,
    db: &mut Option<Store>,
    independent_kdb: Option<&mut Option<wavebench_reader::independent::kdb::Session>>,
    #[cfg(fsdb)] native_kdb: &mut kdb::NativeKdb,
    #[cfg(fsdb)] assertion_cursor: &mut Option<fsdb_assertions::AssertionCursor>,
) -> Result<Value, String> {
    let independent = independent_kdb.is_some();
    #[cfg(fsdb)]
    if r.method != "fsdbAssertions" {
        assertion_cursor.take();
    }
    match r.method.as_str() {
        method if independent && method.starts_with("kdb") => {
            let session = independent_kdb.unwrap();
            if method == "kdbOpen" {
                if session.is_some() {
                    return Err("KDB already attached".into());
                }
                let path = r.path.ok_or("Missing KDB directory")?;
                let opened = wavebench_reader::independent::kdb::Session::open(&path)
                    .map_err(|err| err.to_string())?;
                *session = Some(opened);
                return Ok(
                    json!({"attached":true, "backend":"rust-independent-kdb", "portLinks":true, "interfaceMembers":true, "genericInterfaceTypes":true, "packedStructs":true}),
                );
            }
            let query = if method == "kdbResolve" {
                r.query.ok_or("Missing KDB hierarchy")?
            } else {
                r.query.unwrap_or_default()
            };
            session
                .as_mut()
                .ok_or("No KDB attached")?
                .lookup(method, &query)
                .map_err(|err| err.to_string())
        }
        "fsdbAssertionExpressions" if independent => wavebench_reader::independent::fsdb::read_assertion_expressions(
            r.path.ok_or("Missing assertion FSDB path")?,
            &r.query.ok_or("Missing FSDB assertion path")?,
            r.limit.unwrap_or(10000),
            r.start.as_deref(),
            r.end.as_deref(),
        ).map_err(|error| error.to_string()),
        "fsdbAssertions" if independent => {
            use wavebench_reader::independent::fsdb::{read_assertions, AssertionSelection};
            read_assertions(r.path.ok_or("Missing assertion FSDB path")?, r.limit.unwrap_or(10000), AssertionSelection {
                offset: r.offset.unwrap_or_default(),
                exact: r.assertion_query,
                window: r.assertion_window,
                records: r.assertion_records,
                keep_cursor: r.keep_assertion_cursor.unwrap_or_default(),
                segments: r.assertion_segments,
            }).map_err(|error| error.to_string())
        }
        #[cfg(fsdb)]
        "fsdbAssertions" => fsdb_assertions::read(
            assertion_cursor,
            &r.path.ok_or("Missing assertion FSDB path")?,
            r.limit.unwrap_or(10000),
            r.offset.unwrap_or(0),
            r.assertion_query.map(serde_json::from_value).transpose().map_err(|error| error.to_string())?,
            r.assertion_window.map(serde_json::from_value).transpose().map_err(|error| error.to_string())?,
            r.assertion_records,
            r.keep_assertion_cursor.unwrap_or(false),
        ),
        "fsdbTransactions" if independent => wavebench_reader::independent::fsdb::read_transactions(
            r.path.ok_or("Missing transaction FSDB path")?,
            r.limit.unwrap_or(10000),
            r.transaction_query,
        ).map_err(|error| error.to_string()),
        #[cfg(fsdb)]
        "fsdbTransactions" => fsdb_assertions::read_transactions(
            &r.path.ok_or("Missing transaction FSDB path")?,
            r.limit.unwrap_or(10000),
            r.transaction_query.map(serde_json::from_value).transpose()
                .map_err(|error| error.to_string())?.unwrap_or_default(),
        ),
        #[cfg(fsdb)]
        "kdbOpen" => native_kdb.open(&r.path.ok_or("Missing KDB directory")?),
        #[cfg(fsdb)]
        "kdbInstances" => kdb::lookup(&r.query.unwrap_or_default(), "instances"),
        #[cfg(fsdb)]
        "kdbModuleSources" => kdb::module_sources(),
        #[cfg(fsdb)]
        "kdbResolve" => native_kdb.resolve(&r.query.ok_or("Missing hierarchy")?),
        #[cfg(fsdb)]
        "kdbPackedStruct" => native_kdb.packed_struct(&r.query.ok_or("Missing hierarchy")?),
        #[cfg(fsdb)]
        "kdbInterfaceMember" => {
            native_kdb.interface_member(&r.query.ok_or("Missing interface member")?)
        }
        #[cfg(fsdb)]
        "kdbInterfaceUsers" => kdb::lookup(
            &r.query.ok_or("Missing interface member")?,
            "interfaceUsers",
        ),
        #[cfg(fsdb)]
        "kdbParent" => kdb::lookup(&r.query.unwrap_or_default(), "parent"),
        #[cfg(fsdb)]
        "kdbScopes" => kdb::lookup(&r.query.unwrap_or_default(), "scopes"),
        #[cfg(fsdb)]
        "kdbSignals" => kdb::signals(&r.query.ok_or("Missing design scope")?),
        #[cfg(fsdb)]
        "kdbChildren" => kdb::lookup(&r.query.unwrap_or_default(), "children"),
        #[cfg(fsdb)]
        "kdbPortLinks" => native_kdb.ports(&r.query.ok_or("Missing module instance")?),
        "open" => {
            let path = r.path.ok_or("Missing path")?;
            let new = Database::open(&path, independent, r.cadence_shm.unwrap_or(false))?;
            let mut result = new.meta();
            let budget = db
                .as_ref()
                .map(|s| s.cache.stats.budget)
                .unwrap_or(cache::DEFAULT_BUDGET);
            let mut store = Store::new(new, budget);
            if r.live_vcd == Some(true) {
                if !matches!(store.database, Database::Vcd(_)) {
                    return Err("Live samples require a VCD capture".into());
                }
                store.live_vcd = Some(
                    std::fs::OpenOptions::new()
                        .append(true)
                        .open(path)
                        .map_err(|error| error.to_string())?,
                );
                result["supportsOrderedHistory"] = json!(false);
            }
            *db = Some(store);
            Ok(result)
        }
        "addLiveSignal" => {
            let store = db.as_mut().ok_or("No open database")?;
            if store.live_vcd.is_none() {
                return Err("No open live capture".into());
            }
            let Database::Vcd(wave) = &mut store.database else {
                return Err("No open live VCD".into());
            };
            let path = r.path.ok_or("Missing live signal path")?;
            let index = wave.add_live_signal(
                &path,
                r.live_width.ok_or("Missing live signal width")?,
                r.live_text.unwrap_or_default(),
                r.live_real.unwrap_or_default(),
            )?;
            let signal = &wave.signals[index];
            store.ids.entry(signal.id.clone()).or_default().push(index);
            store.search = None;
            store.scope_search = None;
            Ok(json!({"signal": signal, "total": wave.signals.len()}))
        }
        "appendLiveSamples" => {
            let store = db.as_mut().ok_or("No open database")?;
            let file = store.live_vcd.as_mut().ok_or("No open live capture")?;
            let Database::Vcd(wave) = &mut store.database else {
                return Err("No open live VCD".into());
            };
            let samples = r.samples.ok_or("Missing live samples")?;
            if samples.len() > 512 {
                return Err("Live sample batch exceeds 512 rows".into());
            }
            let changed = wave.append_live(file, samples)?;
            if changed {
                store.cache = cache::Cache::new(store.cache.stats.budget);
            }
            Ok(json!({ "end": wave.end.to_string(), "changed": changed }))
        }
        "hdlLocations" => match &db.as_ref().ok_or("No open database")?.database {
            Database::Shm(wave) => wave.hdl_locations(),
            #[cfg(all(target_os = "linux", target_arch = "x86_64", target_env = "gnu"))]
            Database::Vendor(wave) => wave.hdl_locations(),
            _ => Ok(json!([])),
        },
        "hdlLanguages" => {
            let store = db.as_ref().ok_or("No open database")?;
            let descriptors = r.descriptors.unwrap_or_default();
            if descriptors.len() > 10000 {
                return Err("Too many HDL language descriptors".into());
            }
            let mut language_at: Box<dyn FnMut(usize) -> Option<HdlLanguage> + '_> = match &store.database {
                Database::IndependentFsdb(reader) => {
                    let session = reader.session.borrow();
                    Box::new(move |index| session.declarations.get(index)?.language)
                }
                #[cfg(fsdb)]
                Database::Fsdb(reader) => Box::new(move |index| match reader.languages.get(index)? {
                    1 => Some(HdlLanguage::Verilog),
                    2 => Some(HdlLanguage::Vhdl),
                    _ => None,
                }),
                _ => return Ok(json!(vec![Option::<&str>::None; descriptors.len()])),
            };
            let signals = store.database.signals();
            let languages: Vec<_> = descriptors.iter().map(|descriptor| {
                let mut matching = store.ids.get(&descriptor.id)?.iter().copied().filter(|&index| {
                    let signal = &signals[index];
                    descriptor.scope.as_ref() == Some(&signal.scope) &&
                        descriptor.name.as_ref() == Some(&signal.name)
                });
                let language = language_at(matching.next()?)?;
                if matching.any(|index| language_at(index) != Some(language)) {
                    return None;
                }
                Some(match language {
                    HdlLanguage::Verilog => "verilog",
                    HdlLanguage::Vhdl => "vhdl",
                })
            }).collect();
            Ok(json!(languages))
        }
        "fstAnalyze" => {
            let Database::Fst(reader, _) = &db.as_ref().ok_or("No open database")?.database else {
                return Err("FST analysis requires an FST recording".into());
            };
            let request = serde_json::from_value(r.analysis.ok_or("Missing FST analysis request")?)
                .map_err(|error| error.to_string())?;
            reader.borrow_mut().analyze(request)
        }
        "fstScopes" => {
            let Database::Fst(reader, _) = &db.as_ref().ok_or("No open database")?.database else {
                return Err("FST hierarchy requires an FST recording".into());
            };
            let fst = reader.borrow();
            let offset = r.offset.unwrap_or(0).min(fst.scopes.len());
            let end = (offset + r.limit.unwrap_or(512).clamp(1, 1500)).min(fst.scopes.len());
            Ok(json!({"total":fst.scopes.len(),"scopes":&fst.scopes[offset..end]}))
        }
        "scopeSignals" => Ok(db.as_mut().ok_or("No open database")?.scope_signals(
            r.query.unwrap_or_default(),
            r.offset.unwrap_or(0),
            r.limit.unwrap_or(512).clamp(1, 1500),
            r.include_vhdl_members.unwrap_or(false),
            r.declarations.unwrap_or(false),
        )),
        "search" => {
            let store = db.as_mut().ok_or("No open database")?;
            Ok(store.search(
                r.query.unwrap_or_default().to_lowercase(),
                r.offset.unwrap_or(0),
                r.limit.unwrap_or(1500).clamp(1, 1500),
                r.starts_with.unwrap_or(false),
            ))
        }
        "cacheStats" => Ok(db.as_ref().ok_or("No open database")?.cache_stats()),
        "cacheConfigure" => {
            let store = db.as_mut().ok_or("No open database")?;
            let budget = r
                .bytes
                .unwrap_or(cache::DEFAULT_BUDGET as u64)
                .min(cache::MAX_BUDGET)
                .min(isize::MAX as u64);
            store.cache.configure(budget as usize);
            let disk = r.psfxl_bytes.map(|bytes| bytes.min(cache::MAX_BUDGET));
            let memory = r
                .psfxl_memory_bytes
                .map(|bytes| bytes.min(cache::MAX_BUDGET));
            if let Database::Shm(reader) = &store.database {
                reader.configure_cache(disk, memory);
            }
            #[cfg(all(target_os = "linux", target_arch = "x86_64", target_env = "gnu"))]
            if let Database::Vendor(reader) = &store.database {
                reader.configure_psfxl_cache(disk, memory);
            }
            Ok(store.cache_stats())
        }
        "describe" => {
            let store = db.as_ref().ok_or("No open database")?;
            let descriptors = r.descriptors.unwrap_or_else(|| {
                r.signals
                    .unwrap_or_default()
                    .into_iter()
                    .map(|id| Descriptor {
                        id,
                        scope: None,
                        name: None,
                    })
                    .collect()
            });
            if descriptors.len() > 100000 {
                return Err("Too many descriptors (max 100000)".into());
            }
            let found: Vec<_> = descriptors
                .iter()
                .filter_map(|d| {
                    if let Some(v) = store.virtuals.get(&d.id) {
                        if d.scope
                            .as_ref()
                            .map(|s| s != &v.signal.scope)
                            .unwrap_or(false)
                            || d.name
                                .as_ref()
                                .map(|s| s != &v.signal.name)
                                .unwrap_or(false)
                        {
                            return None;
                        }
                        return Some(store.virtual_description(v));
                    }
                    store
                        .ids
                        .get(&d.id)
                        .and_then(|indices| {
                            indices
                                .iter()
                                .map(|&i| &store.database.signals()[i])
                                .find(|s| {
                                    d.scope.as_ref().map(|v| v == &s.scope).unwrap_or(true)
                                        && d.name.as_ref().map(|v| v == &s.name).unwrap_or(true)
                                        && r.query
                                            .as_ref()
                                            .map(|q| format!("{}.{}", s.scope, s.name) == *q)
                                            .unwrap_or(true)
                                })
                        })
                        .or_else(|| {
                            // Legacy PSFXL projects stored a catalogue ordinal.
                            // Resolve against the saved path after catalogue changes.
                            let shm_catalog = match &store.database {
                                Database::Shm(_) => true,
                                #[cfg(all(
                                    target_os = "linux",
                                    target_arch = "x86_64",
                                    target_env = "gnu"
                                ))]
                                Database::Vendor(wave) => wave.backend == "shm-lib",
                                _ => false,
                            };
                            if !d.id.starts_with("psfxl:") && !shm_catalog {
                                return None;
                            }
                            let scope = d.scope.as_ref()?;
                            let name = d.name.as_ref()?;
                            store.database.signals().iter().find(|signal| {
                                signal.id.starts_with("psfxl:") == d.id.starts_with("psfxl:")
                                    && (&signal.scope == scope
                                        || (d.id.starts_with("psfxl:") && signal.id == d.id))
                                    && &signal.name == name
                                    && r.query
                                        .as_ref()
                                        .is_none_or(|query| format!("{scope}.{name}") == *query)
                            })
                        })
                        .map(|s| json!(s))
                })
                .collect();
            Ok(json!(found))
        }
        "matchNames" => db
            .as_ref()
            .ok_or("No open database")?
            .match_names(r.names.ok_or("Missing names")?, r.query.unwrap_or_default()),
        "defineVirtual" => {
            let store = db.as_mut().ok_or("No open database")?;
            let signal = store.define(
                r.definition.ok_or("Missing definition")?,
                r.name.unwrap_or_default(),
            )?;
            let mut definitions: Vec<_> = store.virtuals.values().collect();
            definitions.sort_by_key(|v| v.depth);
            Ok(
                json!({"signal":signal,"definitions":definitions.iter().map(|v|store.virtual_description(v)).collect::<Vec<_>>()}),
            )
        }
        "overview" => db.as_mut().ok_or("No open database")?.overview(
            &r.name.ok_or("Missing signal ID")?,
            r.start
                .ok_or("Missing start")?
                .parse()
                .map_err(|_| "Invalid start")?,
            r.end
                .ok_or("Missing end")?
                .parse()
                .map_err(|_| "Invalid end")?,
            r.bins.unwrap_or(1),
        ),
        "query" => db.as_mut().ok_or("No open database")?.query(
            &r.signals.ok_or("Missing signals")?,
            r.start
                .ok_or("Missing start")?
                .parse()
                .map_err(|_| "Invalid start")?,
            r.end
                .ok_or("Missing end")?
                .parse()
                .map_err(|_| "Invalid end")?,
            r.limit.unwrap_or(20000),
            r.preserve_same_tick.unwrap_or(false),
            r.include_event_sequence.unwrap_or(false),
            r.sample_only.unwrap_or(false),
            r.raw_logic.unwrap_or(false),
        ),
        _ => Err("Unknown method".into()),
    }
}
mod decoder;

fn main() {
    if std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--decoder-lua")
    {
        if let Err(error) = decoder::run() {
            eprintln!("Lua decoder: {error}");
            std::process::exit(1);
        }
        return;
    }
    let independent = std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--independent");
    let mut db = None;
    let mut kdb = None;
    #[cfg(fsdb)]
    let mut native_kdb = kdb::NativeKdb::default();
    #[cfg(fsdb)]
    let mut assertion_cursor = None;
    let stdin = io::stdin();
    let mut stdout = io::BufWriter::new(io::stdout().lock());
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let response = match serde_json::from_str::<Request>(&line) {
            Ok(r) => {
                let id = r.id.clone();
                match run(
                    r,
                    &mut db,
                    independent.then_some(&mut kdb),
                    #[cfg(fsdb)]
                    &mut native_kdb,
                    #[cfg(fsdb)]
                    &mut assertion_cursor,
                ) {
                    Ok(result) => json!({"id":id,"result":result}),
                    Err(e) => json!({"id":id,"error":e}),
                }
            }
            Err(e) => json!({"id":null,"error":e.to_string()}),
        };
        if writeln!(stdout, "{response}")
            .and_then(|_| stdout.flush())
            .is_err()
        {
            break;
        }
    }
}
