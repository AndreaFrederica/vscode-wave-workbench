// SPDX-License-Identifier: MPL-2.0

use super::{super::{bytes::{invalid, Cursor, Input}, codec::Compression}, FileReader};
use serde::Serialize;
use std::{collections::{BTreeMap, BTreeSet}, io, path::Path};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransactionCatalog {
    scale: String,
    streams: BTreeSet<String>,
    relation_names: BTreeSet<String>,
    finalized: bool,
}

pub fn transaction_catalog(path: impl AsRef<Path>) -> io::Result<TransactionCatalog> {
    let mut file = FileReader::open(path)?;
    let mut scopes = BTreeMap::new();
    let mut streams = BTreeSet::new();
    let mut relation_names = BTreeSet::new();
    let [scope_blocks, definition_blocks, _] = std::mem::take(&mut file.container.transaction_blocks);
    for block in scope_blocks {
        let data = file.block_at(block.offset, block.stored_bytes, Compression::Lzo1x)?;
        read_scopes(&data, &mut scopes)?;
    }
    for (page, block) in definition_blocks.into_iter().enumerate() {
        let data = file.block_at(block.offset, block.stored_bytes, Compression::Lzo1x)?;
        if data.len() > 1 << 16 {
            return Err(invalid("FSDB transaction declaration page exceeds bounds"));
        }
        read_definitions(&data, page << 16, &mut scopes, &mut streams, &mut relation_names)?;
    }
    if !scopes.is_empty() {
        return Err(invalid("Missing FSDB transaction stream declarations"));
    }
    let final_size = Cursor::new(&file.read(0x528, 8)?).uint(8)?;
    Ok(TransactionCatalog { scale: file.container.timescale, streams, relation_names,
        finalized: final_size == file.container.file_bytes })
}

fn record_scope(scopes: &mut BTreeMap<usize, String>, names: &[String], input: &mut Cursor<'_>) -> io::Result<()> {
    let offset = input.uint(4)? as usize;
    if names.first().is_none_or(|name| name != "$trans_root") || scopes.len() >= 100_000 ||
        scopes.insert(offset, names.join(".")).is_some() {
        return Err(invalid("Invalid FSDB transaction scope declaration"));
    }
    Ok(())
}

fn read_scopes(data: &[u8], scopes: &mut BTreeMap<usize, String>) -> io::Result<()> {
    if data == [0xfe, 0, 0xff] {
        return Ok(());
    }
    let mut input = Cursor::new(data);
    input.expect(0xfe)?;
    input.expect(1)?;
    input.uint(4)?;
    let mut names = Vec::new();
    loop {
        match input.byte()? {
            0 => {
                let name = input.string()?;
                if name.is_empty() || names.len() >= 256 {
                    return Err(invalid("Invalid FSDB transaction scope name or depth"));
                }
                names.push(name);
                match input.byte()? {
                    0 => {}
                    1 => record_scope(scopes, &names, &mut input)?,
                    _ => return Err(invalid("Invalid FSDB transaction scope flags")),
                }
            }
            0xfd => {
                if names.pop().is_none() {
                    return Err(invalid("Unbalanced FSDB transaction scope"));
                }
                match input.byte()? {
                    0 => {}
                    1 => record_scope(scopes, &names, &mut input)?,
                    _ => return Err(invalid("Invalid FSDB transaction scope close flags")),
                }
            }
            0x40 if names.is_empty() && input.remaining().is_empty() => return Ok(()),
            _ => return Err(invalid("Unrecognized FSDB transaction scope record")),
        }
    }
}

fn read_definitions(data: &[u8], base: usize, scopes: &mut BTreeMap<usize, String>,
    streams: &mut BTreeSet<String>, relations: &mut BTreeSet<String>) -> io::Result<()> {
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
                    input.uint(2)?;
                    if input.take(3)? != [3, 0x2e, 1] {
                        return Err(invalid("Unrecognized FSDB transaction stream type"));
                    }
                    match input.byte()? {
                        0 => {
                            let attributes = input.uint(2)? as usize;
                            input.take(attributes * 2)?;
                        }
                        3 => {}
                        0x12 | 0x13 | 0x26 | 0x2c => input.expect(3)?,
                        _ => return Err(invalid("Unrecognized FSDB transaction stream declaration metadata")),
                    }
                    if !streams.insert(format!("{scope}.{name}")) {
                        return Err(invalid("Duplicate FSDB transaction stream declaration"));
                    }
                }
                0xd0 => {
                    input.uint(2)?;
                    input.expect(3)?;
                    let kind = input.byte()?;
                    input.expect(1)?;
                    input.byte()?;
                    match kind {
                        0x2f => {
                            if input.string()? != name {
                                return Err(invalid("FSDB transaction relation names do not match"));
                            }
                            relations.insert(name);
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
