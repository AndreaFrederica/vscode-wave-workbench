// SPDX-License-Identifier: MPL-2.0

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::ffi::{c_char, c_void, CStr, CString};
use std::os::unix::fs::MetadataExt;

mod assertion_sparse;

extern "C" {
    fn wave_kdb_error() -> *const c_char;
    fn wave_fsdb_open_assertions(
        home: *const c_char,
        path: *const c_char,
        log_directory: *const c_char,
    ) -> *mut c_void;
    fn wave_fsdb_assertion_page(
        handle: *mut c_void,
        emit: extern "C" fn(*mut c_void, *const c_char, *const c_char, u64, u64) -> i32,
        requested_path: *const c_char,
        scale: extern "C" fn(*mut c_void, *const c_char),
        user: *mut c_void,
        unreadable: *mut u32,
        complete: *mut i32,
    ) -> i32;
    fn wave_fsdb_close_assertions(handle: *mut c_void);
    fn wave_fsdb_transactions(
        home: *const c_char,
        path: *const c_char,
        log_directory: *const c_char,
        emit: extern "C" fn(
            *mut c_void,
            i64,
            *const c_char,
            *const c_char,
            *const c_char,
            u64,
            u64,
            i32,
        ) -> i32,
        filter: extern "C" fn(*mut c_void, u64, u64, i32) -> i32,
        stream: extern "C" fn(*mut c_void, *const c_char) -> i32,
        attribute: extern "C" fn(*mut c_void, *const c_char, *const c_char, *const c_char),
        transaction_frame: extern "C" fn(*mut c_void, i32, u32, *const c_char, u32),
        relation: extern "C" fn(*mut c_void, *const c_char, i64, i64),
        scale: extern "C" fn(*mut c_void, *const c_char),
        user: *mut c_void,
        unreadable: *mut u32,
        complete: *mut i32,
        truncated: *mut i32,
        transaction_ids: *const i64,
        transaction_id_count: usize,
        index_block: Option<extern "C" fn(*mut c_void, *const c_char, i64, u64, u64, u32, i32)>,
        ranges: *const TransactionBlockRange,
        range_count: usize,
        relation_kind: Option<extern "C" fn(*mut c_void, *const c_char)>,
    ) -> i32;
}

struct Recording {
    events: Vec<Value>,
    limit: usize,
    remaining_skip: usize,
    truncated: bool,
    scale: String,
    start_fs: Option<u128>,
    window: Option<AssertionWindow>,
    scale_fs: Option<u128>,
    visited: u64,
    requested_records: Option<std::vec::IntoIter<u64>>,
    next_record: Option<u64>,
    returned_records: Vec<u64>,
}

struct AssertionIndexBuilder {
    limit: usize,
    bytes: usize,
    records: Vec<(u64, Value)>,
    overflow: bool,
}

impl AssertionIndexBuilder {
    fn collect(&mut self, record: u64, bytes: usize, row: impl FnOnce() -> Value) {
        if self.records.len() == self.limit || self.bytes + bytes > 2 * 1024 * 1024 {
            self.records.clear();
            self.overflow = true;
        } else {
            self.bytes += bytes;
            self.records.push((record, row()));
        }
    }
}

fn text(pointer: *const c_char) -> String {
    unsafe { CStr::from_ptr(pointer).to_string_lossy().into_owned() }
}

extern "C" fn record_scale(user: *mut c_void, scale: *const c_char) {
    let recording = unsafe { &mut *user.cast::<Recording>() };
    recording.scale = text(scale);
    recording.scale_fs = fs_per_tick(recording.scale.trim());
}

extern "C" fn record_attempt(
    user: *mut c_void,
    path: *const c_char,
    result: *const c_char,
    start: u64,
    end: u64,
) -> i32 {
    let recording = unsafe { &mut *user.cast::<Recording>() };
    recording.visited += 1;
    if recording.requested_records.is_some() && recording.next_record != Some(recording.visited) {
        return 1;
    }
    if let Some(start_fs) = recording.start_fs {
        let Some(scale_fs) = recording.scale_fs else { return 0 };
        if u128::from(start) * scale_fs != start_fs {
            return 1;
        }
    }
    let row = || json!({
        "path": text(path),
        "status": text(result),
        "start": start.to_string(),
        "end": end.to_string(),
    });
    let mut building_index = false;
    if let Some(window) = recording.window.as_mut() {
        if !window.paths.is_empty() &&
            !window.paths.iter().any(|name| unsafe { CStr::from_ptr(path) } == name.as_c_str()) {
            return 1;
        }
        if let Some(index) = window.index.as_mut().filter(|index| !index.overflow) {
            let bytes = unsafe { CStr::from_ptr(path).count_bytes() + CStr::from_ptr(result).count_bytes() };
            index.collect(recording.visited, bytes + 64, row);
            building_index = !index.overflow;
        }
        if let Some(sparse) = window.sparse.as_mut() {
            let (path, status) = unsafe { (CStr::from_ptr(path), CStr::from_ptr(result)) };
            if !sparse.collect(recording.visited, path, status, start, end) {
                window.sparse = None;
            }
            building_index |= window.sparse.is_some();
        }
        // An index covers the property scope even if the returned window is already full.
        if recording.truncated {
            return i32::from(building_index);
        }
        if window.first.is_some() || window.last.is_some() {
            let Some(scale_fs) = recording.scale_fs else { return 0 };
            let Some(time) = u128::from(start).checked_mul(scale_fs).and_then(|time| i128::try_from(time).ok()) else { return 1 };
            if window.first.is_some_and(|first| time < first) || window.last.is_some_and(|last| time > last) {
                return 1;
            }
        }
    }
    if recording.remaining_skip > 0 {
        recording.remaining_skip -= 1;
        return 1;
    }
    if recording.events.len() == recording.limit {
        recording.truncated = true;
        return i32::from(building_index);
    }
    recording.events.push(row());
    if recording.window.is_some() {
        recording.returned_records.push(recording.visited);
    }
    if let Some(records) = recording.requested_records.as_mut() {
        recording.returned_records.push(recording.visited);
        recording.next_record = records.next();
        if recording.next_record.is_none() {
            return 0;
        }
    }
    1
}

pub(super) fn open_options(path: &str) -> Result<(CString, CString, tempfile::TempDir, CString), String> {
    let home = std::env::var("VERDI_HOME")
        .or_else(|_| std::env::var("NOVAS_HOME"))
        .map_err(|_| "Set VERDI_HOME to read FSDB data with NPI")?;
    let home = CString::new(home).map_err(|_| "Invalid Verdi installation path")?;
    let path = CString::new(path).map_err(|_| "Invalid FSDB path")?;
    let logs = tempfile::tempdir().map_err(|error| error.to_string())?;
    let log_directory = CString::new(logs.path().as_os_str().as_encoded_bytes())
        .map_err(|_| "Invalid Verdi log directory")?;
    Ok((home, path, logs, log_directory))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssertionQuery {
    path: String,
    start_fs: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssertionWindowQuery {
    #[serde(default)]
    paths: Vec<String>,
    first_start_fs: Option<String>,
    last_start_fs: Option<String>,
    index_limit: Option<usize>,
    build_sparse_index: Option<bool>,
    sparse_index: Option<assertion_sparse::Index>,
}

struct AssertionWindow {
    paths: Vec<CString>,
    first: Option<i128>,
    last: Option<i128>,
    index: Option<AssertionIndexBuilder>,
    sparse: Option<assertion_sparse::Builder>,
    saved_index: Option<assertion_sparse::Index>,
}

impl TryFrom<AssertionWindowQuery> for AssertionWindow {
    type Error = String;

    fn try_from(query: AssertionWindowQuery) -> Result<Self, String> {
        let parse = |bound: Option<String>| -> Result<Option<i128>, String> {
            bound.map(|value| value.parse().map_err(|_| "Invalid assertion window time".into())).transpose()
        };
        let first = parse(query.first_start_fs)?;
        let last = parse(query.last_start_fs)?;
        if first.zip(last).is_some_and(|(first, last)| first > last) {
            return Err("Assertion window start follows its end".into());
        }
        if query.paths.len() > 2 || query.paths.iter().any(|path| path.is_empty() || path.len() > 4096) {
            return Err("Invalid assertion window path".into());
        }
        let paths = query.paths.into_iter().map(CString::new).collect::<Result<Vec<_>, _>>()
            .map_err(|_| "Invalid assertion window path")?;
        let index = query.index_limit.map(|limit| AssertionIndexBuilder {
            limit: limit.clamp(1, 4096), bytes: 0, records: Vec::new(), overflow: false,
        });
        let sparse = (query.build_sparse_index == Some(true) && query.sparse_index.is_none()).then(Default::default);
        Ok(Self { paths, first, last, index, sparse, saved_index: query.sparse_index })
    }
}

pub struct AssertionCursor {
    handle: std::ptr::NonNull<c_void>,
    path: String,
    offset: usize,
    _logs: tempfile::TempDir,
}

impl AssertionCursor {
    fn open(filename: &str) -> Result<Self, String> {
        let (home, path, logs, log_directory) = open_options(filename)?;
        let handle = unsafe {
            wave_fsdb_open_assertions(home.as_ptr(), path.as_ptr(), log_directory.as_ptr())
        };
        let handle = std::ptr::NonNull::new(handle)
            .ok_or_else(|| text(unsafe { wave_kdb_error() }))?;
        Ok(Self { handle, path: filename.to_owned(), offset: 0, _logs: logs })
    }
}

impl Drop for AssertionCursor {
    fn drop(&mut self) {
        unsafe { wave_fsdb_close_assertions(self.handle.as_ptr()) };
    }
}

pub fn read(
    session: &mut Option<AssertionCursor>,
    path: &str,
    limit: usize,
    offset: usize,
    query: Option<AssertionQuery>,
    window: Option<AssertionWindowQuery>,
    records: Option<Vec<u64>>,
    keep_cursor: bool,
) -> Result<Value, String> {
    if window.is_some() && (query.is_some() || records.is_some() || keep_cursor || offset != 0) {
        return Err("An assertion window requires a fresh scan".into());
    }
    let mut window = window.map(AssertionWindow::try_from).transpose()?;
    let saved_index = window.as_mut().and_then(|window| window.saved_index.take());
    if let Some(records) = records.as_ref() {
        if keep_cursor || query.is_some() || offset != 0 || records.is_empty() ||
            records.len() > limit.min(1000) || records[0] == 0 ||
            records.windows(2).any(|pair| pair[0] >= pair[1])
        {
            return Err("Invalid selection of FSDB assertion records".into());
        }
    }
    if keep_cursor && query.is_some() {
        return Err("A retained assertion cursor requires an unfiltered scan".into());
    }
    let mut cursor = if keep_cursor && offset != 0 {
        if !session.as_ref().is_some_and(|cursor| cursor.path == path && cursor.offset == offset) {
            return Err("Invalid assertion cursor continuation".into());
        }
        session.take().unwrap()
    } else {
        session.take();
        AssertionCursor::open(path)?
    };
    let (requested_path, start_fs) = if let Some(query) = query {
        if query.path.is_empty() {
            return Err("The assertion path is empty".into());
        }
        let name = CString::new(query.path).map_err(|_| "Invalid assertion path")?;
        let start = query.start_fs.parse::<u128>().map_err(|_| "Invalid assertion start time")?;
        (Some(name), Some(start))
    } else {
        (None, None)
    };
    let mut requested_records = records.map(Vec::into_iter);
    let next_record = requested_records.as_mut().and_then(Iterator::next);
    let mut recording = Recording {
        events: Vec::new(),
        limit: limit.clamp(1, 10_000),
        remaining_skip: if keep_cursor { 0 } else { offset },
        truncated: false,
        scale: String::new(),
        start_fs,
        window,
        scale_fs: None,
        visited: 0,
        requested_records,
        next_record,
        returned_records: Vec::new(),
    };
    let mut unreadable = 0;
    let mut complete = 0;
    let index_visited = if let Some(index) = saved_index {
        let visited = assertion_sparse::read(cursor.handle.as_ptr(), &mut recording, index)
            .ok_or("The FSDB assertion index no longer matches the recording")?;
        complete = 1;
        Some(visited)
    } else {
        let ok = unsafe {
            wave_fsdb_assertion_page(
                cursor.handle.as_ptr(),
                record_attempt,
                requested_path.as_ref().map_or(std::ptr::null(), |name| name.as_ptr()),
                record_scale,
                (&mut recording as *mut Recording).cast(),
                &mut unreadable,
                &mut complete,
            )
        };
        if ok == 0 {
            return Err(text(unsafe { wave_kdb_error() }));
        }
        None
    };
    if recording.scale.is_empty() {
        return Err("Verdi reported no FSDB time precision".into());
    }
    let timed_window = recording.window.as_ref().is_some_and(|window| window.first.is_some() || window.last.is_some());
    if (start_fs.is_some() || timed_window) && recording.scale_fs.is_none() {
        return Err(format!("Unsupported FSDB time scale: {}", recording.scale));
    }
    let next_offset = if recording.truncated {
        Some(offset.checked_add(recording.events.len()).ok_or("Assertion offset overflow")?)
    } else {
        None
    };
    let retained = keep_cursor && next_offset.is_some();
    if let Some(next) = next_offset.filter(|_| retained) {
        cursor.offset = next;
        *session = Some(cursor);
    }
    let mut result = json!({
        "scale": recording.scale,
        "unreadable": unreadable,
        "truncated": recording.truncated,
        "finalized": complete != 0,
        "queryApplied": start_fs.is_some(),
        "windowApplied": recording.window.is_some(),
        "visited": index_visited.unwrap_or(recording.visited),
        "nextOffset": next_offset,
        "cursorRetained": retained,
        "recordOffset": offset,
        "recordNumbers": (recording.requested_records.is_some() || recording.window.is_some()).then_some(recording.returned_records),
        "attempts": recording.events,
    });
    if index_visited.is_some() {
        result["assertionSparseIndexUsed"] = json!(true);
    } else if let Some(window) = recording.window {
        if let Some(index) = window.index {
            if index.overflow {
                result["assertionIndexOverflow"] = json!(true);
            } else if complete != 0 && unreadable == 0 {
                result["assertionIndex"] = json!(index.records);
            }
        }
        if complete != 0 && unreadable == 0 {
            if let Some(sparse) = window.sparse {
                result["assertionSparseIndex"] = json!(sparse.finish(recording.scale));
            }
        }
    }
    Ok(result)
}

struct Transactions {
    rows: Vec<Value>,
    edges: BTreeSet<(String, i64, i64)>,
    relation_names: BTreeSet<String>,
    scale: String,
    limit: usize,
    truncated: bool,
    query: TransactionQuery,
    streams: BTreeSet<String>,
    window: Option<(u128, u128)>,
    unit: Option<u128>,
    visited: u64,
    indexed_streams: Vec<TransactionIndexStream>,
    block_count: usize,
    overview: Option<Vec<(u128, u64)>>,
    skipped: usize,
    order_keys: Vec<(String, Option<(String, String)>)>,
    order_row_id: Option<i64>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransactionQuery {
    id: Option<String>,
    ids: Option<Vec<String>>,
    stream: Option<String>,
    #[serde(default)]
    streams_only: bool,
    start: Option<String>,
    end: Option<String>,
    scale_fs: Option<String>,
    #[serde(default)]
    build_index: bool,
    index: Option<TransactionIndex>,
    overview_bins: Option<usize>,
    #[serde(rename = "overviewMode")]
    overview_mode: Option<String>,
    offset: Option<usize>,
    order_key: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct TransactionIndex {
    sdk: String,
    scale: String,
    streams: Vec<TransactionIndexStream>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct TransactionIndexStream {
    stream: String,
    // The first unindexed tick. An absent bound means the stream was exhausted.
    through: Option<String>,
    blocks: Vec<TransactionIndexBlock>,
}

#[derive(Deserialize, Serialize)]
struct TransactionIndexBlock {
    id: String,
    first: String,
    end: String,
    count: u32,
    open: bool,
}

#[repr(C)]
struct TransactionBlockRange {
    stream: *const c_char,
    id: i64,
    first: u64,
    count: u32,
}

const MAX_TRANSACTION_BLOCKS: usize = 8192;

extern "C" fn transaction_block(
    user: *mut c_void,
    stream: *const c_char,
    id: i64,
    first: u64,
    end: u64,
    count: u32,
    open: i32,
) {
    let recording = unsafe { &mut *user.cast::<Transactions>() };
    if count != 0 {
        recording.block_count += 1;
    }
    if recording.block_count > MAX_TRANSACTION_BLOCKS {
        return;
    }
    let stream = text(stream);
    if recording.indexed_streams.last().is_none_or(|entry| entry.stream != stream) {
        recording.indexed_streams.push(TransactionIndexStream {
            stream,
            through: None,
            blocks: Vec::new(),
        });
    }
    let entry = recording.indexed_streams.last_mut().unwrap();
    if count == 0 {
        // The native reader sends a zero-count marker with the prefix bound or EOF.
        entry.through = (open == 0).then(|| first.to_string());
    } else {
        entry.blocks.push(TransactionIndexBlock {
            id: id.to_string(),
            first: first.to_string(),
            end: end.to_string(),
            count,
            open: open != 0,
        });
    }
}

fn transaction_index_ranges(
    index: &TransactionIndex,
    names: &[CString],
    unit: u128,
    window: (u128, u128),
) -> Option<Vec<TransactionBlockRange>> {
    let (lower, upper) = window;
    let mut ranges = Vec::new();
    let mut total = 0;
    for (stream, name) in index.streams.iter().zip(names) {
        total += stream.blocks.len();
        if total > MAX_TRANSACTION_BLOCKS {
            return None;
        }
        let through = stream.through.as_deref().map_or(Some(u128::MAX), |value| {
            Some(u128::from(value.parse::<u64>().ok()?) * unit)
        })?;
        if upper > through {
            return None;
        }
        let mut last_start = 0;
        for block in &stream.blocks {
            let id = block.id.parse::<i64>().ok().filter(|id| *id >= 0)?;
            let first = block.first.parse::<u64>().ok()?;
            let end = block.end.parse::<u64>().ok()?;
            if first < last_start || !(1..=512).contains(&block.count) || (!block.open && end < first) {
                return None;
            }
            last_start = first;
            if u128::from(first) * unit < upper && (block.open || u128::from(end) * unit >= lower) {
                ranges.push(TransactionBlockRange { stream: name.as_ptr(), id, first, count: block.count });
            }
        }
    }
    Some(ranges)
}

fn transaction_sdk_key(home: &CStr) -> Option<String> {
    let library = std::path::Path::new(home.to_str().ok()?).join("share/NPI/lib/linux64/libNPI.so");
    let metadata = std::fs::metadata(library).ok()?;
    Some(format!(
        "{}:{}:{}:{}:{}",
        metadata.dev(),
        metadata.ino(),
        metadata.len(),
        metadata.ctime(),
        metadata.ctime_nsec(),
    ))
}

fn fs_per_tick(scale: &str) -> Option<u128> {
    let split = scale.find(|c: char| !c.is_ascii_digit())?;
    let factor = match scale[split..].trim() {
        "f" | "fs" => 1,
        "p" | "ps" => 1_000,
        "n" | "ns" => 1_000_000,
        "u" | "us" => 1_000_000_000,
        "m" | "ms" => 1_000_000_000_000,
        "s" => 1_000_000_000_000_000,
        _ => return None,
    };
    let magnitude = scale[..split].parse::<u64>().ok()?;
    let unit = u128::from(magnitude) * factor;
    (unit > 0 && unit <= u128::MAX / u128::from(u64::MAX)).then_some(unit)
}

extern "C" fn transaction_scale(user: *mut c_void, scale: *const c_char) {
    let recording = unsafe { &mut *user.cast::<Transactions>() };
    recording.scale = text(scale);
    recording.unit = if recording.query.scale_fs.is_some() {
        fs_per_tick(recording.scale.trim())
    } else {
        Some(1)
    };
}

extern "C" fn transaction_stream(user: *mut c_void, stream: *const c_char) -> i32 {
    let recording = unsafe { &mut *user.cast::<Transactions>() };
    let name = text(stream);
    let matches = recording
        .query
        .stream
        .as_ref()
        .is_none_or(|filter| name == *filter);
    if !matches {
        return 0;
    }
    if recording.streams.len() == 4096 && !recording.streams.contains(&name) {
        return -1;
    }
    recording.streams.insert(name);
    i32::from(!recording.query.streams_only)
}

extern "C" fn transaction_relation_kind(user: *mut c_void, name: *const c_char) {
    let recording = unsafe { &mut *user.cast::<Transactions>() };
    recording.relation_names.insert(text(name));
}

extern "C" fn transaction_filter(user: *mut c_void, start: u64, end: u64, open: i32) -> i32 {
    let recording = unsafe { &mut *user.cast::<Transactions>() };
    recording.visited += 1;
    let Some((lower, upper)) = recording.window else {
        return 1;
    };
    let Some(unit) = recording.unit else {
        return -1;
    };
    let first = u128::from(start) * unit;
    if first >= upper {
        return -1;
    }
    let overlaps = open != 0
        || if start == end { first >= lower } else { u128::from(end) * unit > lower };
    if overlaps {
        if let Some(bins) = recording.overview.as_mut() {
            let begin = first.max(lower);
            let first_bin = bins.partition_point(|(start, _)| *start <= begin) - 1;
            if recording.query.overview_mode.as_deref() != Some("interval-occupancy") {
                bins[first_bin].1 += 1;
            } else {
                let finish = if open != 0 {
                    upper
                } else {
                    (u128::from(end) * unit).min(upper)
                };
                let last_bin = if finish <= begin {
                    first_bin
                } else {
                    (bins.partition_point(|(start, _)| *start < finish) - 1).min(bins.len() - 1)
                };
                for (_, count) in &mut bins[first_bin..=last_bin] { *count += 1; }
            }
            return 0;
        }
        if recording.skipped < recording.query.offset.unwrap_or(0) {
            recording.skipped += 1;
            return 0;
        }
    }
    i32::from(overlaps)
}

extern "C" fn transaction(
    user: *mut c_void,
    id: i64,
    stream: *const c_char,
    label: *const c_char,
    category: *const c_char,
    start: u64,
    end: u64,
    open: i32,
) -> i32 {
    let recording = unsafe { &mut *user.cast::<Transactions>() };
    if let Some(key) = recording.query.order_key.as_deref() {
        let value = match key {
            "transaction" => Some(("text".into(), text(label))),
            "stream" => Some(("text".into(), text(stream))),
            "start" => Some(("integer".into(), start.to_string())),
            "end" if open == 0 => Some(("integer".into(), end.to_string())),
            "parents" => Some(("text".into(), String::new())),
            "type" => {
                let category = match text(category).as_str() {
                    "transaction" => "Transaction",
                    "message" => "Message",
                    "action" => "Action",
                    "group" => "Group",
                    _ => "Unknown",
                };
                Some(("text".into(), category.into()))
            }
            "unfinished" if open != 0 => Some(("tag".into(), String::new())),
            _ => None,
        };
        recording.order_keys.push((id.to_string(), value));
        recording.order_row_id = Some(id);
        return if key.starts_with("attribute:") {
            2
        } else if key.starts_with("relation:") {
            4
        } else if key.starts_with("presence:") {
            5
        } else if key == "parents" {
            6
        } else {
            3
        };
    }
    if recording.rows.len() == recording.limit {
        return 0;
    }
    recording.rows.push(json!({
        "id": id.to_string(),
        "stream": text(stream),
        "label": text(label),
        "category": text(category),
        "start": start.to_string(),
        "end": (open == 0).then(|| end.to_string()),
        "attributes": [],
    }));
    1
}

extern "C" fn attribute(
    user: *mut c_void,
    name: *const c_char,
    format: *const c_char,
    value: *const c_char,
) {
    let recording = unsafe { &mut *user.cast::<Transactions>() };
    if let Some(key) = recording.query.order_key.as_deref() {
        let format = text(format);
        let name = text(name);
        if let Some((_, current @ None)) = recording.order_keys.last_mut() {
            let matches = match key {
                "presence:attribute" => true,
                "presence:tag" => format == "tag",
                _ if key.starts_with("presence:attribute:") => key["presence:attribute:".len()..] == name,
                _ if key.starts_with("presence:tag:") => format == "tag" && key["presence:tag:".len()..] == name,
                _ => false,
            };
            if matches {
                *current = Some(("tag".into(), String::new()));
            } else if format != "unavailable" && key.strip_prefix("attribute:") == Some(name.as_str()) {
                *current = Some((format, text(value)));
            }
        }
        return;
    }
    if let Some(attributes) = recording
        .rows
        .last_mut()
        .and_then(|row| row["attributes"].as_array_mut())
    {
        attributes.push(json!({"name": text(name), "format": text(format), "value": text(value)}));
    }
}

extern "C" fn transaction_frame(
    user: *mut c_void,
    end: i32,
    index: u32,
    file: *const c_char,
    line: u32,
) {
    let recording = unsafe { &mut *user.cast::<Transactions>() };
    if let Some(row) = recording.rows.last_mut() {
        let boundary = if end == 0 { "begin" } else { "end" };
        let frames = &mut row["callStacks"][boundary];
        if frames.is_null() {
            *frames = json!([]);
        }
        if let Some(frames) = frames.as_array_mut() {
            frames.push(json!({ "index": index, "file": text(file), "line": line }));
        }
    }
}

extern "C" fn relation(user: *mut c_void, name: *const c_char, master: i64, slave: i64) {
    let recording = unsafe { &mut *user.cast::<Transactions>() };
    let name = text(name);
    if let Some(key) = recording.query.order_key.as_deref() {
        if key == "parents" {
            if name == "parent-child" && recording.order_row_id == Some(slave) {
                if let Some((_, Some((_, parents)))) = recording.order_keys.last_mut() {
                    if !parents.is_empty() {
                        parents.push(',');
                    }
                    parents.push_str(&master.to_string());
                }
            }
            return;
        }
        if let Some((_, current @ None)) = recording.order_keys.last_mut() {
            let matches = if let Some(id) = recording.order_row_id {
                if key == "relation:any" {
                    id == master || id == slave
                } else if let Some((direction, expected)) = key.strip_prefix("relation:").and_then(|key| key.split_once(':')) {
                    expected == name && match direction {
                        "from" => id == slave,
                        "to" => id == master,
                        _ => id == master || id == slave,
                    }
                } else {
                    false
                }
            } else {
                false
            };
            if matches {
                *current = Some(("tag".into(), String::new()));
            }
        }
        return;
    }
    let edge = (name, master, slave);
    if recording.edges.len() < 50_000 || recording.edges.contains(&edge) {
        recording.edges.insert(edge);
    } else {
        recording.truncated = true;
    }
}

pub fn read_transactions(
    path: &str,
    limit: usize,
    mut query: TransactionQuery,
) -> Result<Value, String> {
    let (home, path, _logs, log_directory) = open_options(path)?;
    let scale_fs = query
        .scale_fs
        .as_deref()
        .unwrap_or("1")
        .parse::<u128>()
        .ok()
        .filter(|size| *size > 0)
        .ok_or("Invalid transaction time scale")?;
    let window = match (&query.start, &query.end) {
        (None, None) => None,
        (Some(start), Some(end)) => {
            let first = start
                .parse::<u64>()
                .map_err(|_| "Invalid transaction start tick")?;
            let last = end
                .parse::<u64>()
                .map_err(|_| "Invalid transaction end tick")?;
            if first >= last {
                return Err("The transaction start tick must precede the end tick".into());
            }
            Some((
                u128::from(first)
                    .checked_mul(scale_fs)
                    .ok_or("Transaction start time is too large")?,
                u128::from(last)
                    .checked_mul(scale_fs)
                    .ok_or("Transaction end time is too large")?,
            ))
        }
        _ => return Err("Specify both transaction window ticks".into()),
    };
    let overview_mode = query.overview_mode.clone().unwrap_or_else(|| "transaction-start".into());
    if !matches!(overview_mode.as_str(), "transaction-start" | "interval-occupancy") ||
        query.overview_bins.is_none() && query.overview_mode.is_some() {
        return Err("Choose transaction-start or interval-occupancy with overview bins".into());
    }
    let overview = match query.overview_bins {
        None => None,
        Some(bins) => {
            let (first, last) = window.ok_or("A transaction overview requires a time window")?;
            if !(1..=512).contains(&bins) || query.streams_only {
                return Err("Choose 1 to 512 transaction overview bins for a recording or stream".into());
            }
            let ticks = (last - first) / scale_fs;
            let count = (bins as u128).min(ticks);
            Some((0..count).map(|i| (first + (ticks * i).div_ceil(count) * scale_fs, 0)).collect())
        }
    };
    if query.offset.is_some() && (window.is_none() || query.streams_only || query.overview_bins.is_some()) {
        return Err("A transaction offset requires a detail window".into());
    }
    if let Some(key) = query.order_key.as_deref() {
        let valid = matches!(key, "transaction" | "stream" | "start" | "end" | "type" | "unfinished" | "parents" |
            "presence:attribute" | "presence:tag" | "relation:any") ||
            ["attribute:", "presence:attribute:", "presence:tag:", "relation:both:", "relation:from:", "relation:to:"]
                .iter().any(|prefix| key.strip_prefix(prefix).is_some_and(|name| !name.is_empty()));
        if !valid || query.id.is_some() || query.ids.is_some() || query.streams_only ||
            query.offset.is_some() || query.overview_bins.is_some() {
            return Err("Choose a valid transaction sort key in a recording or stream".into());
        }
    }
    if query.stream.as_deref().is_some_and(str::is_empty) {
        return Err("The transaction stream name is empty".into());
    }
    let batch_lookup = query.ids.is_some();
    if query.id.is_some() && batch_lookup {
        return Err("Specify either an FSDB transaction ID or a list of IDs".into());
    }
    let selected: &[String] = query.ids.as_deref()
        .or_else(|| query.id.as_ref().map(std::slice::from_ref))
        .unwrap_or_default();
    if batch_lookup && !(1..=512).contains(&selected.len()) {
        return Err("Specify between 1 and 512 FSDB transaction IDs".into());
    }
    if !selected.is_empty() && (query.streams_only || query.stream.is_some() || window.is_some()) {
        return Err("FSDB transaction IDs cannot be combined with a stream or time filter".into());
    }
    let mut seen = BTreeSet::new();
    let transaction_ids = selected.iter().map(|id| {
        let value = id.parse::<i64>()
            .ok()
            .filter(|value| *value >= 0 && value.to_string() == *id)
            .ok_or("Invalid FSDB transaction ID")?;
        if !seen.insert(value) {
            return Err("FSDB transaction IDs must be distinct");
        }
        Ok(value)
    }).collect::<Result<Vec<_>, _>>()?;
    let sdk = (window.is_some() && (query.build_index || query.index.is_some()))
        .then(|| transaction_sdk_key(&home)).flatten();
    let index = query.index.take();
    let names = index.as_ref().and_then(|index| {
        if index.streams.len() > 4096 || index.streams.iter().any(|entry| {
            entry.stream.is_empty() || query.stream.as_ref().is_some_and(|stream| stream != &entry.stream)
        }) {
            return None;
        }
        index.streams.iter().map(|entry| CString::new(entry.stream.as_str()).ok()).collect::<Option<Vec<_>>>()
    });
    let ranges = index.as_ref().zip(names.as_ref()).zip(window).and_then(|((index, names), window)| {
        if sdk.as_ref() != Some(&index.sdk) {
            return None;
        }
        let unit = if query.scale_fs.is_some() { fs_per_tick(index.scale.trim())? } else { 1 };
        transaction_index_ranges(index, names, unit, window)
    });
    let build_index = ranges.is_none() && query.build_index && sdk.is_some() && !query.streams_only;
    let mut recording = Transactions {
        rows: Vec::new(),
        edges: BTreeSet::new(),
        relation_names: BTreeSet::new(),
        scale: String::new(),
        limit: limit.clamp(1, 10_000),
        truncated: false,
        query,
        streams: BTreeSet::new(),
        window,
        unit: None,
        visited: 0,
        indexed_streams: Vec::new(),
        block_count: 0,
        overview,
        skipped: 0,
        order_keys: Vec::new(),
        order_row_id: None,
    };
    let (mut unreadable, mut complete, mut truncated) = (0, 0, 0);
    let ok = unsafe {
        wave_fsdb_transactions(
            home.as_ptr(),
            path.as_ptr(),
            log_directory.as_ptr(),
            transaction,
            transaction_filter,
            transaction_stream,
            attribute,
            transaction_frame,
            relation,
            transaction_scale,
            (&mut recording as *mut Transactions).cast(),
            &mut unreadable,
            &mut complete,
            &mut truncated,
            transaction_ids.as_ptr(),
            transaction_ids.len(),
            build_index.then_some(transaction_block),
            ranges.as_ref().map_or(std::ptr::null(), |ranges| ranges.as_ptr()),
            ranges.as_ref().map_or(0, Vec::len),
            recording.query.streams_only.then_some(transaction_relation_kind),
        )
    };
    if ok == 0 {
        return Err(text(unsafe { wave_kdb_error() }));
    }
    if recording.scale.is_empty() {
        return Err("Verdi reported no FSDB time precision".into());
    }
    if window.is_some() && recording.unit.is_none() {
        return Err(format!("Unsupported FSDB time scale: {}", recording.scale));
    }
    if ranges.is_some() {
        let index = index.unwrap();
        let names: BTreeSet<_> = index.streams.iter().map(|entry| entry.stream.clone()).collect();
        if index.scale != recording.scale || names.len() != index.streams.len() || names != recording.streams {
            return Err("Could not reuse the FSDB transaction index".into());
        }
    }
    if recording.query.stream.is_some() && recording.streams.is_empty() {
        return Err(format!(
            "FSDB transaction stream not found: {}",
            recording.query.stream.unwrap()
        ));
    }
    if let Some(id) = recording.query.id {
        if recording.rows.is_empty() {
            return Err(format!("FSDB transaction ID not found or unreadable: {id}"));
        }
    }
    let relations: Vec<_> = recording
        .edges
        .into_iter()
        .map(|(name, master, slave)| {
            json!({
                "name": name, "master": master.to_string(), "slave": slave.to_string(),
            })
        })
        .collect();
    let index = (build_index && complete != 0 && unreadable == 0 && truncated == 0 &&
        !recording.truncated && (8..=MAX_TRANSACTION_BLOCKS).contains(&recording.block_count) &&
        recording.indexed_streams.len() == recording.streams.len()).then(|| TransactionIndex {
            sdk: sdk.unwrap(), scale: recording.scale.clone(), streams: recording.indexed_streams,
        });
    Ok(json!({
        "scale": recording.scale, "unreadable": unreadable, "finalized": complete != 0,
        "truncated": truncated != 0 || recording.truncated,
        "transactions": recording.rows, "relations": relations,
        "streams": recording.streams, "visited": recording.visited,
        "relationNames": recording.query.streams_only.then_some(recording.relation_names),
        "index": index, "indexUsed": ranges.is_some(),
        "idBatchApplied": batch_lookup,
        "overview": recording.overview.as_ref().map(|bins| bins.iter().map(|(_, count)| *count).collect::<Vec<_>>()),
        "overviewSemantics": recording.overview.as_ref().map(|_| overview_mode.as_str()),
        "offset": recording.query.offset,
        "orderKeys": recording.query.order_key.is_some().then_some(recording.order_keys),
    }))
}
