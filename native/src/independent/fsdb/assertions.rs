// SPDX-License-Identifier: MPL-2.0

use super::{
    super::bytes::{invalid, Cursor, Input},
    assertion_index::{Block, Builder, Index},
    declarations::declarations,
    events::{EventReader, Symbols},
    transactions::physical_scale,
    FileReader,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    cmp::Reverse,
    collections::{BTreeSet, HashMap, HashSet, VecDeque},
    io,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Exact {
    path: String,
    start_fs: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Window {
    #[serde(default)]
    paths: Vec<String>,
    first_start_fs: Option<String>,
    last_start_fs: Option<String>,
    index_limit: Option<usize>,
    build_sparse_index: Option<bool>,
    sparse_index: Option<Index>,
}

#[derive(Default)]
pub struct AssertionSelection {
    pub offset: usize,
    pub exact: Option<Value>,
    pub window: Option<Value>,
    pub records: Option<Vec<u64>>,
    pub keep_cursor: bool,
    pub segments: Option<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Segments {
    mode: Mode,
    paths: Vec<PathBuf>,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Stitch,
    Switch,
}

struct Source {
    path: PathBuf,
    start: u64,
    end: u64,
}

struct OpenSource {
    file: FileReader,
    reader: EventReader,
    symbols: Option<Symbols>,
}

impl OpenSource {
    fn new(mut file: FileReader) -> io::Result<Self> {
        let reader = EventReader::open(&mut file, false)?;
        Ok(Self {
            file,
            reader,
            symbols: None,
        })
    }
}

type PropertySources = Vec<(String, Vec<(usize, u32)>)>;

fn property_sources(
    files: impl Iterator<Item = io::Result<(usize, FileReader)>>,
    sources: &[Source],
) -> io::Result<PropertySources> {
    let mut positions = HashMap::new();
    let mut properties = Vec::<(String, Vec<(usize, u32)>)>::new();
    for file in files {
        let (index, mut file) = file?;
        let (mut declarations, _) = declarations(&mut file)?;
        if declarations
            .iter()
            .any(|row| row.assertion_dependencies.is_some())
        {
            declarations.reverse();
        }
        let mut seen = HashSet::new();
        for row in declarations
            .into_iter()
            .filter(|row| row.assertion && !row.assertion_expression && seen.insert(row.native_id))
        {
            let path = format!("{}.{}", row.scope, row.name);
            let position = *positions.entry(path.clone()).or_insert_with(|| {
                properties.push((path, Vec::new()));
                properties.len() - 1
            });
            properties[position].1.push((index, row.native_id));
        }
    }
    for (_, segments) in &mut properties {
        segments.sort_by_key(|&(index, _)| (sources[index].start, Reverse(index)));
    }
    Ok(properties)
}

fn timeline(sources: &[Source], mode: Mode) -> io::Result<Vec<Option<(u64, u64)>>> {
    let mut ordered: Vec<_> = (0..sources.len()).collect();
    ordered.sort_by_key(|&index| (sources[index].start, Reverse(index)));
    let mut bounds = vec![None; sources.len()];
    let mut previous_end = None;
    let mut previous_start = None;
    let mut first = 0;
    for (position, &index) in ordered.iter().enumerate() {
        let source = &sources[index];
        // A stitch uses the last manifest member at equal starts.
        if previous_start == Some(source.start) && mode == Mode::Stitch {
            continue;
        }
        if mode == Mode::Switch {
            if previous_end.is_some_and(|end| source.start < end)
                || previous_start == Some(source.start)
            {
                return Err(invalid("Overlapping virtual FSDB switch segments"));
            }
            if previous_end.is_some_and(|end| end < source.start) {
                first = position;
            }
        }
        let start = source.start.max(previous_end.unwrap_or(0));
        if start <= source.end {
            bounds[index] = Some((start, source.end));
            previous_end = Some(source.end);
        }
        previous_start = Some(source.start);
    }
    for &index in &ordered[..first] {
        bounds[index] = None;
    }
    Ok(bounds)
}

fn open_source<'a>(
    active: &'a mut VecDeque<(usize, OpenSource)>,
    sources: &[Source],
    index: usize,
) -> io::Result<&'a mut OpenSource> {
    let entry = if let Some(position) = active.iter().position(|(key, _)| *key == index) {
        active.remove(position).unwrap()
    } else {
        (
            index,
            OpenSource::new(FileReader::open(&sources[index].path)?)?,
        )
    };
    if active.len() == 4 {
        active.pop_front();
    }
    active.push_back(entry);
    Ok(&mut active.back_mut().unwrap().1)
}

fn assertion_row(path: &str, status: &str, start: u64, end: u64) -> Value {
    json!({"path": path, "status": status, "start": start.to_string(), "end": end.to_string()})
}

pub fn read_assertion_expressions(
    path: impl AsRef<Path>,
    root: &str,
    limit: usize,
    start_fs: Option<&str>,
    end_fs: Option<&str>,
) -> io::Result<Value> {
    let mut file = FileReader::open(path)?;
    let scale = file.container.timescale.clone();
    let window = match (start_fs, end_fs) {
        (None, None) => None,
        (Some(start), Some(end)) => {
            let start = start.parse::<u128>().map_err(|_| invalid("Invalid expression start time"))?;
            let end = end.parse::<u128>().map_err(|_| invalid("Invalid expression end time"))?;
            if start > end {
                return Err(invalid("Expression window start follows its end"));
            }
            let tick = physical_scale(&scale)
                .ok_or_else(|| invalid("Unsupported FSDB assertion time scale"))?;
            Some((start, end, u128::from(tick)))
        }
        _ => return Err(invalid("An expression window requires both endpoints")),
    };
    let finalized = Cursor::new(&file.read(0x528, 8)?).uint(8)? == file.container.file_bytes;
    let (declarations, _) = declarations(&mut file)?;
    let mut entries = HashMap::new();
    for declaration in declarations.into_iter().filter(|row| row.assertion) {
        let path = format!("{}.{}", declaration.scope, declaration.name);
        if let Some(previous) = entries.insert(path, declaration) {
            return Err(invalid(format!(
                "Duplicate FSDB assertion declaration {}",
                previous.name
            )));
        }
    }
    let root_entry = entries
        .get(root)
        .filter(|row| !row.assertion_expression)
        .ok_or_else(|| invalid("Recorded FSDB assertion path not found"))?;
    let dependencies = root_entry
        .assertion_dependencies
        .as_deref()
        .unwrap_or_default();
    let mut pending: VecDeque<_> = dependencies.iter().map(String::as_str).collect();
    let mut seen = HashSet::new();
    let mut reader = EventReader::open(&mut file, false)?;
    let mut symbols = None;
    let mut expressions = Vec::new();
    let mut unreadable = 0;
    let mut truncated = false;
    let mut remaining = limit.clamp(1, 10_000);
    let mut expression_times = Vec::new();
    while let Some(path) = pending.pop_front() {
        let Some(entry) = entries.get(path).filter(|entry| entry.assertion_expression) else {
            continue;
        };
        if !seen.insert(path) {
            continue;
        }
        let references = entry.assertion_dependencies.as_deref().unwrap_or_default();
        pending.extend(references.iter().map(String::as_str));
        let mut attempts = Vec::new();
        if reader.indexed(entry.native_id) {
            match reader.read_assertion_chain(&mut file, entry.native_id) {
                Ok(groups) => {
                    if symbols.is_none() {
                        symbols = Some(Symbols::open(&mut file)?);
                    }
                    for row in groups.into_iter().flat_map(|group| group.attempts) {
                        if window.is_some_and(|(start, end, tick)| {
                            u128::from(row.start) * tick < start || u128::from(row.end) * tick > end
                        }) {
                            continue;
                        }
                        if remaining == 0 {
                            truncated = true;
                            break;
                        }
                        let Ok(status) = symbols.as_ref().unwrap().value(row.status) else {
                            unreadable += 1;
                            continue;
                        };
                        expression_times.push((row.start, row.end, expressions.len(), attempts.len()));
                        attempts.push(assertion_row(path, status, row.start, row.end));
                        remaining -= 1;
                    }
                }
                Err(_) => unreadable += 1,
            }
        }
        expressions.push(json!({"path": path, "dependencies": references, "attempts": attempts}));
    }
    let mut root_timing_complete = false;
    if !expression_times.is_empty() && reader.indexed(root_entry.native_id) {
        if let Ok(groups) = reader.read_assertion_chain(&mut file, root_entry.native_id) {
            root_timing_complete = finalized;
            let mut root_times: Vec<_> = groups.into_iter().flat_map(|group| group.attempts)
                .map(|row| (row.start, row.end, row.status)).collect();
            root_times.sort_unstable();
            expression_times.sort_unstable();
            let mut roots = root_times.iter().enumerate().peekable();
            let mut by_end = BTreeSet::new();
            for (start, end, expression, attempt) in expression_times {
                while let Some((index, &(_, root_end, _))) =
                    roots.next_if(|&(_, &(root_start, _, _))| root_start <= start)
                {
                    by_end.insert((root_end, index));
                }
                // Containment can give multiple candidates even when there is only one expression record.
                let mut candidates = by_end.range((end, 0)..);
                let examples: Vec<_> = candidates.by_ref().take(2).map(|&(_, index)| {
                    let (start, end, status) = root_times[index];
                    let status = symbols.as_ref().and_then(|symbols| symbols.value(status).ok());
                    json!({"start": start.to_string(), "end": end.to_string(), "status": status})
                }).collect();
                expressions[expression]["attempts"][attempt]["rootTimeCandidates"] = json!({
                    "examples": examples, "more": candidates.next().is_some(),
                });
            }
        }
    }
    Ok(
        json!({"scale": scale, "path": root, "dependencies": dependencies,
        "expressions": expressions, "finalized": finalized, "truncated": truncated, "unreadable": unreadable,
        "rootTimingComplete": root_timing_complete,
        "window": start_fs.zip(end_fs).map(|(start, end)| json!({"startFs": start, "endFs": end}))}),
    )
}

fn indexed_window(
    index: Index,
    sources: &[Source],
    bounds: &[Option<(u64, u64)>],
    unit: u128,
    first: Option<i128>,
    last: Option<i128>,
    limit: usize,
) -> io::Result<Value> {
    let mut active = VecDeque::new();
    let mut attempts = Vec::new();
    let mut records = Vec::new();
    let mut visited = 0;
    let mut truncated = false;
    let time = |tick| i128::try_from(u128::from(tick) * unit).unwrap_or(i128::MAX);
    'blocks: for block in index.blocks {
        if first.is_some_and(|first| time(block.max_start) < first)
            || last.is_some_and(|last| time(block.min_start) > last)
        {
            continue;
        }
        let Some((start, end)) = bounds[block.source] else {
            return Err(invalid("Invalid FSDB assertion index source range"));
        };
        let OpenSource {
            file,
            reader,
            symbols,
        } = open_source(&mut active, sources, block.source)?;
        let samples =
            reader.read_assertion_group(file, block.checkpoint, block.skip + block.count)?;
        visited += samples.len();
        let samples = &samples[block.skip..];
        if !block.matches(samples)
            || samples
                .iter()
                .any(|sample| sample.end < start || sample.end > end)
        {
            return Err(invalid(
                "The independent FSDB assertion index no longer matches the recording",
            ));
        }
        if symbols.is_none() {
            *symbols = Some(Symbols::open(file)?);
        }
        for (offset, sample) in samples.iter().enumerate() {
            let time = time(sample.start);
            if first.is_some_and(|first| time < first) || last.is_some_and(|last| time > last) {
                continue;
            }
            if attempts.len() >= limit {
                truncated = true;
                break 'blocks;
            }
            let status = symbols.as_ref().unwrap().value(sample.status)?;
            attempts.push(assertion_row(&block.path, status, sample.start, sample.end));
            records.push(block.first_record + offset as u64);
        }
    }
    Ok(json!({
        "scale": index.scale, "unreadable": 0, "truncated": truncated, "finalized": true,
        "queryApplied": false, "windowApplied": true, "visited": visited,
        "nextOffset": truncated.then_some(attempts.len()), "cursorRetained": false, "recordOffset": 0,
        "recordNumbers": records, "attempts": attempts, "assertionSparseIndexUsed": true,
    }))
}

fn virtual_ranges(bounds: &[Option<(u64, u64)>], scale: &str) -> io::Result<Value> {
    let tick = u128::from(
        physical_scale(scale).ok_or_else(|| invalid("Unsupported FSDB assertion time scale"))?,
    );
    let mut ranges: Vec<_> = bounds.iter().copied().flatten().collect();
    ranges.sort_unstable();
    let mut continuous: Vec<(u64, u64)> = Vec::new();
    for (start, end) in ranges {
        if let Some((_, previous_end)) = continuous
            .last_mut()
            .filter(|(_, previous_end)| start <= *previous_end)
        {
            *previous_end = (*previous_end).max(end);
        } else {
            continuous.push((start, end));
        }
    }
    Ok(json!(continuous.into_iter().map(|(start, end)| json!({
        "startFs": (u128::from(start) * tick).to_string(), "endFs": (u128::from(end) * tick).to_string(),
    })).collect::<Vec<_>>()))
}

pub fn read_assertions(
    path: impl AsRef<Path>,
    limit: usize,
    selection: AssertionSelection,
) -> io::Result<Value> {
    let AssertionSelection {
        offset,
        exact,
        window,
        records,
        keep_cursor,
        segments,
    } = selection;
    if window.is_some() && (exact.is_some() || records.is_some() || keep_cursor || offset != 0) {
        return Err(invalid("An assertion window requires a fresh scan"));
    }
    if records.as_ref().is_some_and(|records| {
        keep_cursor
            || exact.is_some()
            || offset != 0
            || records.is_empty()
            || records.len() > limit.min(1000)
            || records[0] == 0
            || records.windows(2).any(|pair| pair[0] >= pair[1])
    }) || (keep_cursor && exact.is_some())
    {
        return Err(invalid("Invalid selection of FSDB assertion records"));
    }
    let exact: Option<Exact> = exact.map(serde_json::from_value).transpose()?;
    let mut window: Option<Window> = window.map(serde_json::from_value).transpose()?;
    let valid_path = |path: &str| !path.is_empty() && !path.contains('\0') && path.len() <= 4096;
    if exact.as_ref().is_some_and(|query| !valid_path(&query.path))
        || window.as_ref().is_some_and(|query| {
            query.paths.len() > 4096 || query.paths.iter().any(|path| !valid_path(path))
        })
    {
        return Err(invalid("Invalid FSDB assertion path"));
    }
    let exact_time = exact
        .as_ref()
        .map(|query| query.start_fs.parse::<u128>())
        .transpose()
        .map_err(|_| invalid("Invalid assertion start time"))?;
    let bound = |value: Option<&str>| {
        value
            .map(str::parse::<i128>)
            .transpose()
            .map_err(|_| invalid("Invalid FSDB assertion window time"))
    };
    let first = bound(
        window
            .as_ref()
            .and_then(|query| query.first_start_fs.as_deref()),
    )?;
    let last = bound(
        window
            .as_ref()
            .and_then(|query| query.last_start_fs.as_deref()),
    )?;
    if first.zip(last).is_some_and(|(first, last)| first > last) {
        return Err(invalid("Assertion window start follows its end"));
    }

    let segments: Option<Segments> = segments.map(serde_json::from_value).transpose()?;
    let mode = segments.as_ref().map(|segments| segments.mode);
    let paths = segments.map_or_else(
        || vec![path.as_ref().to_path_buf()],
        |segments| segments.paths,
    );
    if paths.is_empty() || paths.len() > 1024 {
        return Err(invalid("Invalid number of virtual FSDB assertion segments"));
    }
    let mut scale = None;
    let mut finalized = true;
    let mut sources = Vec::with_capacity(paths.len());
    let mut identity = blake3::Hasher::new();
    identity.update(match mode {
        Some(Mode::Switch) => b"switch",
        Some(Mode::Stitch) => b"stitch",
        None => b"physical",
    });
    for path in paths {
        let mut file = FileReader::open(&path)?;
        let metadata = file.file.metadata()?;
        identity.update(path.as_os_str().as_encoded_bytes());
        identity.update(&[0]);
        identity.update(&metadata.len().to_le_bytes());
        identity.update(format!("{:?}", metadata.modified()?).as_bytes());
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            for field in [
                metadata.dev(),
                metadata.ino(),
                metadata.ctime() as u64,
                metadata.ctime_nsec() as u64,
            ] {
                identity.update(&field.to_le_bytes());
            }
        }
        if scale
            .as_ref()
            .is_some_and(|scale| scale != &file.container.timescale)
        {
            return Err(invalid(
                "Virtual FSDB assertion segments use different time scales",
            ));
        }
        scale.get_or_insert_with(|| file.container.timescale.clone());
        finalized &= Cursor::new(&file.read(0x528, 8)?).uint(8)? == file.container.file_bytes;
        sources.push(Source {
            path,
            start: file.container.start,
            end: file.container.end,
        });
    }
    let scale = scale.unwrap();
    let bounds = match mode {
        Some(mode) => timeline(&sources, mode)?,
        None => vec![Some((0, u64::MAX))],
    };
    let ranges = mode.map(|_| virtual_ranges(&bounds, &scale)).transpose()?;
    let unit = if exact_time.is_some() || first.is_some() || last.is_some() {
        u128::from(
            physical_scale(&scale)
                .ok_or_else(|| invalid("Unsupported FSDB assertion time scale"))?,
        )
    } else {
        1
    };
    let paths = window.as_ref().map_or_else(Vec::new, |window| {
        let mut paths = window.paths.clone();
        paths.sort_unstable();
        paths.dedup();
        paths
    });
    let limit = limit.clamp(1, 10_000);
    let identity = identity.finalize().to_hex().to_string();
    if let Some(saved) = window
        .as_mut()
        .and_then(|window| window.sparse_index.take())
    {
        if !finalized || !saved.valid(&scale, &identity, &paths, sources.len()) {
            return Err(invalid(
                "The independent FSDB assertion index no longer matches the recording",
            ));
        }
        let mut response = indexed_window(saved, &sources, &bounds, unit, first, last, limit)?;
        if let Some(ranges) = ranges {
            response["assertionRanges"] = ranges;
        }
        return Ok(response);
    }
    let files = sources
        .iter()
        .enumerate()
        .rev()
        .filter(|(index, _)| mode != Some(Mode::Switch) || bounds[*index].is_some())
        .map(|(index, source)| FileReader::open(&source.path).map(|file| (index, file)));
    let properties = property_sources(files, &sources)?;
    let mut active = VecDeque::new();
    let mut attempts = Vec::new();
    let mut record_numbers = Vec::new();
    let mut unreadable = 0;
    let mut visited = 0;
    let mut skip = offset;
    let mut truncated = false;
    let mut requested = records.as_ref().map(|ids| ids.iter().copied().peekable());
    let mut index = Vec::new();
    let mut index_bytes = 0;
    let mut index_limit = window
        .as_ref()
        .and_then(|query| query.index_limit)
        .map(|limit| limit.min(4096));
    let mut index_overflow = false;
    let mut sparse = window
        .as_ref()
        .is_some_and(|window| window.build_sparse_index == Some(true))
        .then(Builder::default);
    'properties: for (path, segments) in properties {
        if exact.as_ref().is_some_and(|query| path != query.path) {
            continue;
        }
        let scoped = window
            .as_ref()
            .is_none_or(|query| query.paths.is_empty() || query.paths.contains(&path));
        for (source_index, id) in segments {
            let Some((start, end)) = bounds[source_index] else {
                continue;
            };
            let OpenSource {
                file,
                reader,
                symbols,
            } = open_source(&mut active, &sources, source_index)?;
            if !reader.indexed(id) {
                continue;
            }
            let Ok(samples) = reader.read_assertion_chain(file, id) else {
                unreadable += 1;
                continue;
            };
            if symbols.is_none() {
                *symbols = Some(Symbols::open(file)?);
            }
            for group in samples {
                let clipped_prefix = group.attempts.partition_point(|sample| sample.end < start);
                let end = group.attempts.partition_point(|sample| sample.end <= end);
                let kept = &group.attempts[clipped_prefix..end];
                if scoped && !kept.is_empty() {
                    if let Some(builder) = sparse.as_mut() {
                        if !builder.push(Block::new(
                            &path,
                            source_index,
                            group.checkpoint,
                            clipped_prefix,
                            visited + 1,
                            kept,
                        )) {
                            sparse = None;
                        }
                    }
                }
                for sample in kept {
                    let Ok(status) = symbols.as_ref().unwrap().value(sample.status) else {
                        unreadable += 1;
                        continue;
                    };
                    visited += 1;
                    let time = u128::from(sample.start) * unit;
                    if !scoped
                        || exact_time.is_some_and(|wanted| time != wanted)
                        || requested
                            .as_mut()
                            .is_some_and(|records| records.peek() != Some(&visited))
                    {
                        continue;
                    }
                    let row = || assertion_row(&path, status, sample.start, sample.end);
                    if let Some(limit) = index_limit {
                        index_bytes += path.len() + status.len() + 64;
                        if index.len() >= limit || index_bytes > 2 * 1024 * 1024 {
                            index.clear();
                            index_limit = None;
                            index_overflow = true;
                        } else {
                            index.push((visited, row()));
                        }
                    }
                    let time = i128::try_from(time).unwrap_or(i128::MAX);
                    if first.is_some_and(|first| time < first)
                        || last.is_some_and(|last| time > last)
                    {
                        continue;
                    }
                    if skip != 0 {
                        skip -= 1;
                        continue;
                    }
                    if attempts.len() >= limit {
                        truncated = true;
                        if index_limit.is_none() && sparse.is_none() {
                            break 'properties;
                        }
                        continue;
                    }
                    attempts.push(row());
                    record_numbers.push(visited);
                    if let Some(records) = requested.as_mut() {
                        records.next();
                        if records.peek().is_none() {
                            break 'properties;
                        }
                    }
                }
            }
        }
    }
    let next_offset = if truncated {
        Some(
            offset
                .checked_add(attempts.len())
                .ok_or_else(|| invalid("Assertion offset overflow"))?,
        )
    } else {
        None
    };
    let mut response = json!({
        "scale": scale, "unreadable": unreadable, "truncated": truncated, "finalized": finalized,
        "queryApplied": exact.is_some(), "windowApplied": window.is_some(), "visited": visited,
        "nextOffset": next_offset, "cursorRetained": false, "recordOffset": offset,
        "recordNumbers": (window.is_some() || records.is_some()).then_some(record_numbers), "attempts": attempts,
    });
    if let Some(ranges) = ranges {
        response["assertionRanges"] = ranges;
    }
    if index_overflow {
        response["assertionIndexOverflow"] = json!(true);
    } else if index_limit.is_some() && finalized && unreadable == 0 {
        response["assertionIndex"] = json!(index);
    }
    if let Some(builder) = sparse.filter(|_| finalized && unreadable == 0) {
        response["assertionSparseIndex"] =
            json!(Index::new(scale, identity, paths, builder.blocks));
    }
    Ok(response)
}
