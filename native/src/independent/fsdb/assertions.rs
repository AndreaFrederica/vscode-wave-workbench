// SPDX-License-Identifier: MPL-2.0

use super::{
    super::bytes::{invalid, Cursor, Input},
    declarations::declarations,
    events::{EventReader, Symbols},
    transactions::physical_scale,
    FileReader,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashSet, io, path::Path};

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
}

#[derive(Default)]
pub struct AssertionSelection {
    pub offset: usize,
    pub exact: Option<Value>,
    pub window: Option<Value>,
    pub records: Option<Vec<u64>>,
    pub keep_cursor: bool,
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
    let window: Option<Window> = window.map(serde_json::from_value).transpose()?;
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

    let mut file = FileReader::open(path)?;
    let scale = file.container.timescale.clone();
    let finalized = Cursor::new(&file.read(0x528, 8)?).uint(8)? == file.container.file_bytes;
    let unit = if exact_time.is_some() || first.is_some() || last.is_some() {
        u128::from(
            physical_scale(&scale)
                .ok_or_else(|| invalid("Unsupported FSDB assertion time scale"))?,
        )
    } else {
        1
    };
    let (declarations, _) = declarations(&mut file)?;
    let mut reader = EventReader::open(&mut file, false)?;
    let mut symbols = None;
    let mut attempts = Vec::new();
    let mut record_numbers = Vec::new();
    let mut scanned_ids = HashSet::new();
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
    'signals: for declaration in declarations.into_iter().filter(|row| row.assertion) {
        let path = format!("{}.{}", declaration.scope, declaration.name);
        if exact.as_ref().is_some_and(|query| path != query.path)
            || !scanned_ids.insert(declaration.native_id)
            || !reader.indexed(declaration.native_id)
        {
            continue;
        }
        let Ok(samples) = reader.read_assertion_chain(&mut file, declaration.native_id) else {
            unreadable += 1;
            continue;
        };
        if symbols.is_none() {
            symbols = Some(Symbols::open(&mut file)?);
        }
        let scoped = window
            .as_ref()
            .is_none_or(|query| query.paths.is_empty() || query.paths.contains(&path));
        for sample in samples {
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
            let row = || {
                json!({
                    "path": path, "status": status,
                    "start": sample.start.to_string(), "end": sample.end.to_string(),
                })
            };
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
            if first.is_some_and(|first| time < first) || last.is_some_and(|last| time > last) {
                continue;
            }
            if skip != 0 {
                skip -= 1;
                continue;
            }
            if attempts.len() >= limit.clamp(1, 10_000) {
                truncated = true;
                if index_limit.is_none() {
                    break 'signals;
                }
                continue;
            }
            attempts.push(row());
            record_numbers.push(visited);
            if let Some(records) = requested.as_mut() {
                records.next();
                if records.peek().is_none() {
                    break 'signals;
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
    if index_overflow {
        response["assertionIndexOverflow"] = json!(true);
    } else if index_limit.is_some() && finalized && unreadable == 0 {
        response["assertionIndex"] = json!(index);
    }
    Ok(response)
}
