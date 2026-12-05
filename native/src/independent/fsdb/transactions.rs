// SPDX-License-Identifier: MPL-2.0

use super::{super::{bytes::{invalid, Cursor, Input}, codec::{Compression, MAX_BLOCK}}, events::{timestamp, EventReader, Symbols}, FileReader};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::{BTreeMap, BTreeSet}, io, path::Path};
use super::templates::{primitive_width, Templates, TransactionAttributeType};
use super::transaction_stacks::TransactionStacks;

struct Stream {
    path: String,
    scope_order: usize,
    indexed_attributes: Vec<u16>,
}

struct Scope {
    path: String,
    order: usize,
}

struct TransactionCatalog {
    scale: String,
    streams: BTreeSet<String>,
    relation_channels: BTreeMap<u16, String>,
    finalized: bool,
    stream_ids: BTreeMap<u16, Stream>,
}

fn transaction_catalog(file: &mut FileReader) -> io::Result<TransactionCatalog> {
    let mut scopes = BTreeMap::new();
    let mut scope_order = BTreeMap::new();
    let mut streams = BTreeSet::new();
    let mut stream_ids = BTreeMap::new();
    let mut relation_channels = BTreeMap::new();
    let [scope_blocks, definition_blocks, _] = std::mem::take(&mut file.container.transaction_blocks);
    for block in scope_blocks {
        let data = file.block_at(block.offset, block.stored_bytes, Compression::Lzo1x)?;
        read_scopes(&data, &mut scopes, &mut scope_order)?;
    }
    for (page, block) in definition_blocks.into_iter().enumerate() {
        let data = file.block_at(block.offset, block.stored_bytes, Compression::Lzo1x)?;
        if data.len() > 1 << 16 {
            return Err(invalid("FSDB transaction declaration page exceeds bounds"));
        }
        read_definitions(&data, page << 16, &mut scopes, &mut stream_ids, &mut relation_channels)?;
    }
    streams.extend(stream_ids.values().map(|stream| stream.path.clone()));
    if streams.len() != stream_ids.len() {
        return Err(invalid("Duplicate FSDB transaction stream declaration"));
    }
    if !scopes.is_empty() {
        return Err(invalid("Missing FSDB transaction stream declarations"));
    }
    let final_size = Cursor::new(&file.read(0x528, 8)?).uint(8)?;
    Ok(TransactionCatalog { scale: file.container.timescale.clone(), streams, relation_channels,
        finalized: final_size == file.container.file_bytes, stream_ids })
}

fn record_scope(scopes: &mut BTreeMap<usize, Scope>, open: &[Scope], input: &mut Cursor<'_>) -> io::Result<()> {
    let offset = input.uint(4)? as usize;
    let scope = open.last().ok_or_else(|| invalid("Missing FSDB transaction scope"))?;
    if scopes.len() >= 100_000 ||
        scopes.insert(offset, Scope { path: scope.path.clone(), order: scope.order }).is_some() {
        return Err(invalid("Invalid FSDB transaction scope declaration"));
    }
    Ok(())
}

fn read_scopes(data: &[u8], scopes: &mut BTreeMap<usize, Scope>, order: &mut BTreeMap<String, usize>) -> io::Result<()> {
    if data == [0xfe, 0, 0xff] {
        return Ok(());
    }
    let mut input = Cursor::new(data);
    input.expect(0xfe)?;
    input.expect(1)?;
    input.uint(4)?;
    let mut open: Vec<Scope> = Vec::new();
    loop {
        match input.byte()? {
            0 => {
                let name = input.string()?;
                if name.is_empty() || open.len() >= 256 || (open.is_empty() && name != "$trans_root") ||
                    order.len() >= 100_000 {
                    return Err(invalid("Invalid FSDB transaction scope name or depth"));
                }
                // The scope entries are in preorder even when the stream declaration
                // offset appears on a later close record.
                let path = open.last().map_or(name.clone(), |parent| format!("{}.{name}", parent.path));
                let next = order.len();
                let ordinal = *order.entry(path.clone()).or_insert(next);
                open.push(Scope { path, order: ordinal });
                match input.byte()? {
                    0 => {}
                    1 => record_scope(scopes, &open, &mut input)?,
                    _ => return Err(invalid("Invalid FSDB transaction scope flags")),
                }
            }
            0xfd => {
                if open.pop().is_none() {
                    return Err(invalid("Unbalanced FSDB transaction scope"));
                }
                match input.byte()? {
                    0 => {}
                    1 => record_scope(scopes, &open, &mut input)?,
                    _ => return Err(invalid("Invalid FSDB transaction scope close flags")),
                }
            }
            0x40 if open.is_empty() && input.remaining().is_empty() => return Ok(()),
            _ => return Err(invalid("Unrecognized FSDB transaction scope record")),
        }
    }
}

fn read_definitions(data: &[u8], base: usize, scopes: &mut BTreeMap<usize, Scope>,
    streams: &mut BTreeMap<u16, Stream>, relations: &mut BTreeMap<u16, String>) -> io::Result<()> {
    let mut input = Cursor::new(data);
    input.expect(0xbf)?;
    while !input.remaining().is_empty() {
        let scope = scopes.remove(&(base + input.pos));
        while input.byte()? != 0xff {
            if data[input.pos - 1] != 0x26 || streams.len() + relations.len() >= 100_000 {
                return Err(invalid("Unrecognized FSDB transaction declaration record"));
            }
            let name = input.string()?;
            if name.is_empty() {
                return Err(invalid("Empty FSDB transaction declaration name"));
            }
            match input.byte()? {
                0xf0 => {
                    let Some(scope) = &scope else { return Err(invalid("FSDB transaction stream has no scope")); };
                    let flags = input.byte()?;
                    if !matches!(flags, 0x10 | 0x18) {
                        return Err(invalid("Unrecognized FSDB transaction stream flags"));
                    }
                    let id = input.uint(2)? as u16;
                    if input.take(3)? != [3, 0x2e, 1] {
                        return Err(invalid("Unrecognized FSDB transaction stream type"));
                    }
                    let mut indexed_attributes = Vec::new();
                    match input.byte()? {
                        0 => {
                            let attributes = input.uint(2)? as usize;
                            for _ in 0..attributes {
                                indexed_attributes.push(input.uint(2)? as u16);
                            }
                        }
                        3 => {}
                        0x01 | 0x12 | 0x13 | 0x26 | 0x2c => input.expect(3)?,
                        _ => return Err(invalid("Unrecognized FSDB transaction stream declaration metadata")),
                    }
                    if streams.insert(id, Stream { path: format!("{}.{name}", scope.path),
                        scope_order: scope.order, indexed_attributes }).is_some() {
                        return Err(invalid("Duplicate FSDB transaction stream ID"));
                    }
                }
                0xd0 => {
                    let channel = input.uint(2)? as u16;
                    input.expect(3)?;
                    let kind = input.byte()?;
                    input.expect(1)?;
                    input.byte()?;
                    match kind {
                        0x2f => {
                            if input.string()? != name {
                                return Err(invalid("FSDB transaction relation names do not match"));
                            }
                            if relations.insert(channel, name).is_some() {
                                return Err(invalid("Duplicate FSDB transaction relation channel"));
                            }
                        }
                        0x30 => { input.uint(2)?; }
                        _ => return Err(invalid("Unrecognized FSDB transaction declaration type")),
                    }
                }
                _ => return Err(invalid("Unrecognized FSDB transaction declaration format")),
            }
        }
    }
    Ok(())
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
struct Query {
    streams_only: bool,
    stream: Option<String>,
    id: Option<String>,
    ids: Option<Vec<String>>,
    start: Option<String>,
    end: Option<String>,
    scale_fs: Option<String>,
    offset: Option<usize>,
    #[serde(rename = "overviewBins")]
    overview_bins: Option<usize>,
    #[serde(rename = "overviewMode")]
    overview_mode: Option<String>,
    #[serde(rename = "orderKey")]
    order_key: Option<String>,
    // Callers request index construction as a hint for windowed reads.
    #[serde(rename = "buildIndex")]
    _build_index: bool,
}

struct TransactionRow {
    id: u64,
    stream: u16,
    start: u64,
    end: Option<u64>,
    label: u32,
    category: &'static str,
    attributes: Vec<Value>,
    stack: u64,
}

fn read_attribute(input: &mut Cursor<'_>, templates: &Templates, symbols: &Symbols, key: u16) -> io::Result<Value> {
    let (name, kind) = templates.transaction_attribute(key)?;
    let width = match kind {
        TransactionAttributeType::Primitive(19) => {
            let symbol = input.uint(4)? as u32;
            return Ok(json!({"name": name, "format": "text", "value": symbols.value(symbol)?}));
        }
        TransactionAttributeType::Primitive(dtype) => primitive_width(*dtype)?,
        TransactionAttributeType::Vector(width) => *width,
    };
    let value = input.take(width)?.iter().map(|&state| b"01xz".get(state as usize).copied().map(char::from)
        .ok_or_else(|| invalid("Invalid FSDB transaction attribute bit state"))).collect::<io::Result<String>>()?;
    Ok(json!({"name": name, "format": "binary", "value": value}))
}

fn read_rows(file: &mut FileReader, catalog: &TransactionCatalog, symbols: &Symbols) -> io::Result<Vec<TransactionRow>> {
    let range = file.container.transaction_records.clone();
    if catalog.streams.is_empty() {
        return Ok(Vec::new());
    }
    if range.start >= range.end || range.end > file.container.dictionary_extensions.start ||
        range.end - range.start > MAX_BLOCK as u64 {
        return Err(invalid("Invalid FSDB transaction record section bounds"));
    }
    let packed = file.read(range.start, (range.end - range.start) as usize)?;
    let mut section = Cursor::new(&packed);
    let mut decoded = 0;
    let mut rows = Vec::new();
    let mut ids = BTreeSet::new();
    let templates = Templates::open(file)?;
    while !section.remaining().is_empty() {
        let size = section.uint(4)? as usize;
        let data = file.codec.fsdb(Compression::Lzo1c, section.take(size)?, None)?;
        decoded += data.len();
        if decoded > MAX_BLOCK {
            return Err(invalid("FSDB transaction records exceed the decoded byte budget"));
        }
        let mut row = Cursor::new(&data);
        while !row.remaining().is_empty() {
            let id = row.uint(8)?;
            let flags = row.uint(2)?;
            if !matches!(flags >> 8, 4 | 5) {
                return Err(invalid("Unsupported FSDB transaction record flags"));
            }
            let kind = flags & 3;
            let start = timestamp(&mut row, 1 << ((flags >> 6) & 3))?;
            let end = if kind == 3 {
                let stop = timestamp(&mut row, 1 << ((flags >> 4) & 3))?;
                // This ordering field uses an eight-byte sentinel for an unfinished record.
                if row.uint(1 << ((flags >> 2) & 3))? == i64::MAX as u64 {
                    None
                } else {
                    if stop < start {
                        return Err(invalid("Invalid FSDB transaction interval"));
                    }
                    Some(stop)
                }
            } else {
                Some(start)
            };
            let label = u32::from(row.byte()?);
            let stream = row.uint(2)? as u16;
            let mut attributes = Vec::new();
            let (category, stack) = match (kind, row.byte()?) {
                (0, 1) if stream == 0 => (None, 0),
                (1, 0) => {
                    let stack = row.uint(2 + ((flags >> 8) & 1) as usize)?;
                    let definition = catalog.stream_ids.get(&stream).ok_or_else(|| invalid("Unknown FSDB message stream"))?;
                    for key in &definition.indexed_attributes {
                        attributes.push(read_attribute(&mut row, &templates, symbols, *key)?);
                    }
                    (Some("message"), stack)
                }
                (3, 1) => {
                    let layout = row.byte()?;
                    if !matches!(layout, 4..=7) {
                        return Err(invalid("Unsupported FSDB transaction payload layout"));
                    }
                    (Some("transaction"), row.uint(1 << (layout & 3))?)
                }
                (3, 3) => (Some("group"), row.uint(1 + ((flags >> 8) & 1) as usize)?),
                _ => return Err(invalid("Unsupported FSDB transaction record layout")),
            };
            let count = row.uint(4)? as usize;
            if count > 8192 {
                return Err(invalid("Too many FSDB transaction attributes"));
            }
            if count != 0 {
                row.expect(0)?;
                let first = attributes.len();
                for _ in 0..count {
                    let key = row.uint(2)? as u16;
                    attributes.push(read_attribute(&mut row, &templates, symbols, key)?);
                }
                attributes[first..].reverse();
            }
            if let Some(category) = category {
                if !catalog.stream_ids.contains_key(&stream) || !ids.insert(id) || rows.len() >= 1_000_000 {
                    return Err(invalid("Invalid FSDB transaction stream or ID"));
                }
                rows.push(TransactionRow { id, stream, start, end, label, category, attributes, stack });
            }
        }
    }
    Ok(rows)
}

pub(super) fn physical_scale(value: &str) -> Option<u64> {
    let end = value.find(|c: char| !c.is_ascii_digit())?;
    let unit = match value[end..].trim() {
        "s" => 1_000_000_000_000_000, "ms" => 1_000_000_000_000, "us" => 1_000_000_000,
        "ns" => 1_000_000, "ps" => 1_000, "fs" => 1, _ => return None,
    };
    value[..end].parse::<u64>().ok()?.checked_mul(unit)
}

fn read_relations(
    file: &mut FileReader,
    channels: &BTreeMap<u16, String>,
    selected: &BTreeSet<u64>,
    truncated: &mut bool,
) -> (Vec<Value>, usize, Vec<(String, u64, u64)>) {
    if selected.is_empty() || channels.is_empty() {
        return (Vec::new(), 0, Vec::new());
    }
    let Ok(mut reader) = EventReader::open(file, false) else {
        return (Vec::new(), channels.len(), Vec::new());
    };
    let mut edges = BTreeSet::new();
    let mut ordered_edges = Vec::new();
    let mut unreadable = 0;
    for (&channel, name) in channels {
        let result = reader.read_relation_chain(file, channel, |source, target| {
            if !selected.contains(&source) && !selected.contains(&target) {
                return;
            }
            // The predecessor relation is stored successor-first. The SDK exposes predecessor-first.
            let (master, slave) = if name == "succ-predecessor" { (target, source) } else { (source, target) };
            let edge = (name, master, slave);
            if ordered_edges.len() < 50_000 {
                ordered_edges.push((name.to_owned(), master, slave));
            } else {
                *truncated = true;
            }
            if edges.len() < 50_000 {
                edges.insert(edge);
            } else if !edges.contains(&edge) {
                *truncated = true;
            }
        });
        unreadable += usize::from(result.is_err());
    }
    let relations = edges.into_iter().map(|(name, master, slave)| {
        json!({"name": name, "master": master.to_string(), "slave": slave.to_string()})
    }).collect();
    (relations, unreadable, ordered_edges)
}

pub fn read_transactions(path: impl AsRef<Path>, limit: usize, query: Option<Value>) -> io::Result<Value> {
    let query: Query = query.map(serde_json::from_value).transpose().map_err(|e| invalid(e.to_string()))?.unwrap_or_default();
    let mut file = FileReader::open(path)?;
    let catalog = transaction_catalog(&mut file)?;
    let mut streams: Vec<_> = catalog.streams.iter().filter(|stream| query.stream.as_ref().is_none_or(|pattern| pattern == *stream)).collect();
    if streams.is_empty() && query.stream.is_some() {
        return Err(invalid("FSDB transaction stream not found"));
    }
    let has_window = query.start.is_some() || query.end.is_some();
    let ids: Option<BTreeMap<u64, usize>> = if let Some(raw) = query.ids.as_deref().or(query.id.as_ref().map(std::slice::from_ref)) {
        if raw.is_empty() || raw.len() > 512 || query.ids.is_some() && query.id.is_some() || query.stream.is_some() || has_window || query.streams_only {
            return Err(invalid("Invalid FSDB transaction ID selection"));
        }
        let ids = raw.iter().enumerate().map(|(position, id)| id.parse::<u64>().ok()
            .filter(|n| n.to_string() == *id)
            .map(|n| (n, position))
            .ok_or_else(|| invalid("Invalid FSDB transaction ID"))).collect::<io::Result<BTreeMap<_, _>>>()?;
        if ids.len() != raw.len() { return Err(invalid("FSDB transaction IDs must be distinct")); }
        Some(ids)
    } else { None };
    if query.offset.is_some() && (!has_window || query.streams_only || query.overview_bins.is_some()) || query.streams_only && has_window {
        return Err(invalid("FSDB transaction offset requires a detail window"));
    }
    let overview_bins = match query.overview_bins {
        None => None,
        Some(bins) if has_window && !query.streams_only && (1..=512).contains(&bins) && ids.is_none() => Some(bins),
        Some(_) => return Err(invalid("A transaction overview requires a window, stream detail and no ID selection")),
    };
    let overview_mode = query.overview_mode.clone().unwrap_or_else(|| "transaction-start".into());
    if !matches!(overview_mode.as_str(), "transaction-start" | "interval-occupancy") ||
        query.overview_bins.is_none() && query.overview_mode.is_some() {
        return Err(invalid("Choose transaction-start or interval-occupancy with overview bins"));
    }
    let order_key = query.order_key.clone();
    if let Some(key) = order_key.as_deref() {
        let valid = matches!(key, "transaction" | "stream" | "start" | "end" | "type" | "unfinished" | "parents") ||
            matches!(key, "presence:attribute" | "presence:tag") ||
            matches!(key, "relation:any") ||
            key.strip_prefix("attribute:").is_some_and(|name| !name.is_empty()) ||
            key.strip_prefix("presence:attribute:").is_some_and(|name| !name.is_empty()) ||
            key.strip_prefix("presence:tag:").is_some_and(|name| !name.is_empty()) ||
            key.strip_prefix("relation:from:").is_some_and(|name| !name.is_empty()) ||
            key.strip_prefix("relation:to:").is_some_and(|name| !name.is_empty()) ||
            key.strip_prefix("relation:both:").is_some_and(|name| !name.is_empty());
        if !valid || ids.is_some() || query.streams_only || query.offset.is_some() || overview_bins.is_some() {
            return Err(invalid("Choose a valid independent transaction sort key"));
        }
    }
    let mut transactions = Vec::new();
    let mut selected = BTreeSet::new();
    let mut visited = 0;
    let mut truncated = false;
    let mut unreadable_stacks = 0;
    let mut overview = overview_bins.map(|bins| vec![0usize; bins]);
    let mut order_keys = Vec::new();
    if !query.streams_only {
        let window = if has_window {
            let parse = |value: Option<String>| value.and_then(|v| v.parse::<u64>().ok())
                .ok_or_else(|| invalid("Invalid FSDB transaction window"));
            let start = parse(query.start.clone())?;
            let end = parse(query.end.clone())?;
            if start >= end { return Err(invalid("The transaction start tick must precede the end tick")); }
            let (source, target) = if let Some(scale) = query.scale_fs {
                let source = physical_scale(&catalog.scale).ok_or_else(|| invalid("Unsupported FSDB time precision"))?;
                let target = scale.parse::<u64>().ok().filter(|scale| *scale > 0)
                    .ok_or_else(|| invalid("Invalid FSDB transaction time scale"))?;
                (source, target)
            } else { (1, 1) };
            Some((u128::from(start) * u128::from(target), u128::from(end) * u128::from(target), u128::from(source)))
        } else { None };
        if !catalog.streams.is_empty() {
            let labels = Symbols::open(&mut file)?;
            let mut rows = read_rows(&mut file, &catalog, &labels)?;
            if let Some(ids) = &ids {
                rows.retain(|row| ids.contains_key(&row.id));
                rows.sort_unstable_by_key(|row| ids[&row.id]);
                let selected_streams: BTreeSet<_> = rows.iter()
                    .map(|row| catalog.stream_ids[&row.stream].path.as_str())
                    .collect();
                streams.retain(|stream| selected_streams.contains(stream.as_str()));
            } else {
                rows.sort_unstable_by_key(|row| (catalog.stream_ids[&row.stream].scope_order, row.stream, row.start, row.id));
            }
            let mut skip = query.offset.unwrap_or(0);
            let mut past_window = None;
            let mut stacks = None;
            for TransactionRow { id, stream, start, end, label, category, attributes, stack } in rows {
                if past_window == Some(stream) { continue; }
                let stream_id = stream;
                let stream = &catalog.stream_ids[&stream].path;
                if query.stream.as_ref().is_some_and(|wanted| wanted != stream) {
                    continue;
                }
                visited += 1;
                if let Some((first, last, scale)) = window {
                    let begin = u128::from(start) * scale;
                    if begin >= last {
                        past_window = Some(stream_id);
                        continue;
                    }
                    if end.is_some_and(|end| if end == start { begin < first } else { u128::from(end) * scale <= first }) {
                        continue;
                    }
                }
                if let Some(bins) = overview.as_mut() {
                    let (first, last, scale) = window.expect("overview requires a transaction window");
                    let begin = u128::from(start) * scale;
                    let width = last - first;
                    if overview_mode == "transaction-start" {
                        let position = ((begin.max(first) - first) * bins.len() as u128 / width)
                            .min(bins.len() as u128 - 1) as usize;
                        bins[position] += 1;
                    } else {
                        let finish = end.map_or(last, |value| (u128::from(value) * scale).min(last));
                        let overlap_start = begin.max(first);
                        let overlap_end = finish.max(overlap_start).min(last);
                        let first_bin = ((overlap_start - first) * bins.len() as u128 / width)
                            .min(bins.len() as u128 - 1) as usize;
                        let last_bin = if overlap_end <= overlap_start {
                            first_bin
                        } else {
                            (((overlap_end - 1) - first) * bins.len() as u128 / width)
                                .min(bins.len() as u128 - 1) as usize
                        };
                        for bin in first_bin..=last_bin { bins[bin] += 1; }
                    }
                    continue;
                }
                if let Some(key) = order_key.as_deref() {
                    let value = match key {
                        "transaction" => Some(("text", labels.value(label)?.to_string())),
                        "stream" => Some(("text", stream.to_string())),
                        "start" => Some(("integer", start.to_string())),
                        "end" => end.map(|value| ("integer", value.to_string())),
                        "type" => Some(("text", match category {
                            "transaction" => "Transaction",
                            "message" => "Message",
                            "group" => "Group",
                            _ => "Unknown",
                        }.to_string())),
                        "unfinished" if end.is_none() => Some(("tag", String::new())),
                        "parents" | "relation:any" => None,
                        "presence:attribute" => attributes.iter().next().map(|_| ("tag", String::new())),
                        "presence:tag" => attributes.iter().find(|attribute| {
                            attribute.get("format").and_then(Value::as_str) == Some("tag")
                        }).map(|_| ("tag", String::new())),
                        _ if key.starts_with("attribute:") || key.starts_with("presence:attribute:") || key.starts_with("presence:tag:") => {
                            let name = key.strip_prefix("attribute:").or_else(|| key.strip_prefix("presence:attribute:")).or_else(|| key.strip_prefix("presence:tag:")).unwrap();
                            attributes.iter().find_map(|attribute| {
                                let object = attribute.as_object()?;
                                if object.get("name")?.as_str()? != name { return None; }
                                if !key.starts_with("attribute:") { return Some(("tag", String::new())); }
                                Some((object.get("format")?.as_str()?, object.get("value")?.as_str()?.to_string()))
                            })
                        }
                        _ => None,
                    };
                    selected.insert(id);
                    order_keys.push(json!([id.to_string(), value.map(|(format, value)| json!([format, value]))]));
                    continue;
                }
                if skip > 0 { skip -= 1; continue; }
                if transactions.len() >= limit.clamp(1, 10_000) { truncated = true; break; }
                selected.insert(id);
                let mut item = json!({"id": id.to_string(), "stream": stream, "label": labels.value(label)?,
                    "category": category, "start": start.to_string(), "end": end.map(|end| end.to_string()), "attributes": attributes});
                // Verdi omits the begin stack of the zero ID. Nonzero groups
                // and messages expose their single stack at both boundaries.
                if id != 0 || category == "group" {
                    let reader = stacks.get_or_insert_with(|| TransactionStacks::open(&mut file).ok());
                    let frames = reader.as_mut().and_then(|reader| reader.frames(&mut file, stack, &mut truncated).ok());
                    if let Some(frames) = frames {
                        if frames.as_array().is_some_and(|frames| !frames.is_empty()) {
                            item["callStacks"] = match category {
                                "group" if id == 0 => json!({"end": frames}),
                                "group" | "message" => json!({"begin": frames, "end": frames}),
                                _ => json!({"begin": frames}),
                            };
                        }
                    } else {
                        unreadable_stacks += 1;
                    }
                }
                transactions.push(item);
            }
        }
        if let Some(id) = query.id.filter(|_| transactions.is_empty()) {
            return Err(invalid(format!("FSDB transaction ID not found or unreadable: {id}")));
        }
    }
    let relation_names = query.streams_only.then(|| catalog.relation_channels.values().collect::<BTreeSet<_>>());
    let (relations, unreadable, ordered_relations) = read_relations(&mut file, &catalog.relation_channels, &selected, &mut truncated);
    if order_key.as_deref() == Some("parents") || order_key.as_deref() == Some("relation:any") ||
        order_key.as_deref().is_some_and(|key| key.starts_with("relation:from:") || key.starts_with("relation:to:") || key.starts_with("relation:both:")) {
        let mut direct_parents = BTreeMap::<String, Vec<String>>::new();
        if order_key.as_deref() == Some("parents") {
            for (name, master, slave) in &ordered_relations {
                if name != "parent-child" {
                    continue;
                }
                direct_parents.entry(slave.to_string()).or_default().push(master.to_string());
            }
            for parents in direct_parents.values_mut() {
                parents.sort_unstable_by_key(|parent| parent.parse::<u64>().unwrap_or(u64::MAX));
            }
        }
        for row in &mut order_keys {
            let id = row.get(0).and_then(Value::as_str).unwrap_or_default();
            let key = order_key.as_deref().unwrap();
            let has_relation = if key == "parents" {
                if let Some(parents) = direct_parents.get(id) {
                    row[1] = json!(["text", parents.join(",")]);
                } else {
                    row[1] = json!(["text", ""]);
                }
                false
            } else if key == "relation:any" {
                relations.iter().any(|relation| relation.get("master").and_then(Value::as_str) == Some(id) || relation.get("slave").and_then(Value::as_str) == Some(id))
            } else {
                let (direction, name) = if let Some(name) = key.strip_prefix("relation:from:") {
                    ("from", name)
                } else if let Some(name) = key.strip_prefix("relation:to:") {
                    ("to", name)
                } else if let Some(name) = key.strip_prefix("relation:both:") {
                    ("both", name)
                } else {
                    ("", "")
                };
                relations.iter().any(|relation| {
                    let named = relation.get("name").and_then(Value::as_str) == Some(name);
                    let from = relation.get("slave").and_then(Value::as_str) == Some(id);
                    let to = relation.get("master").and_then(Value::as_str) == Some(id);
                    named && ((direction == "from" && from) || (direction == "to" && to) ||
                        (direction == "both" && (from || to)))
                })
            };
            if key != "parents" {
                row[1] = has_relation.then(|| json!(["tag", ""])).unwrap_or(Value::Null);
            }
        }
    }
    let relation_output = order_key.is_none().then_some(relations).unwrap_or_default();
    let overview_semantics = overview.as_ref().map(|_| overview_mode.as_str());
    Ok(json!({"scale": catalog.scale, "finalized": catalog.finalized, "streams": streams, "visited": visited,
        "relationNames": relation_names, "transactionDetailsComplete": query.streams_only || catalog.streams.is_empty(),
        "idBatchApplied": query.ids.is_some(), "offset": query.offset, "transactions": transactions, "relations": relation_output, "truncated": truncated,
        "unreadable": unreadable + unreadable_stacks, "overview": overview,
        "overviewSemantics": overview_semantics,
        "orderKeys": order_key.is_some().then_some(order_keys)}))
}
