// SPDX-License-Identifier: MPL-2.0

use super::{Declaration, FileReader, HdlLanguage};
use crate::independent::{
    bytes::{invalid, Cursor, Input},
    codec::{Compression, MAX_BLOCK},
};
use std::{collections::HashSet, io};

const VARIABLE_PAGE: usize = 65536;

pub(super) fn declarations(file: &mut FileReader) -> io::Result<Vec<Declaration>> {
    let mut variable_pages = 0;
    let mut output = Vec::new();
    let mut seen = HashSet::new();
    for ordinal in 0..file.container.snapshots.len() {
        // Group pointers use the file-wide variable page address. Each
        // snapshot may end on a short page, including an empty first snapshot.
        let variable_base = variable_pages * VARIABLE_PAGE;
        variable_pages += file.container.snapshots[ordinal].variables.len();
        if variable_pages > MAX_BLOCK / VARIABLE_PAGE {
            return Err(invalid("Plain FSDB variable table exceeds page budget"));
        }
        read_snapshot(file, ordinal, variable_base, &mut output, &mut seen)?;
    }
    Ok(output)
}

fn read_snapshot(
    file: &mut FileReader,
    ordinal: usize,
    variable_base: usize,
    output: &mut Vec<Declaration>,
    seen: &mut HashSet<(String, String)>,
) -> io::Result<()> {
    let snapshot = &file.container.snapshots[ordinal];
    let signal_count = snapshot.id_offset + snapshot.signal_word;
    if signal_count > 65536 {
        return Err(invalid("Plain FSDB signal ID width exceeds bounds"));
    }
    let scopes = snapshot
        .scopes
        .iter()
        .map(|block| (block.offset, block.stored_bytes))
        .collect::<Vec<_>>();
    let variables = snapshot
        .variables
        .iter()
        .map(|block| (block.offset, block.stored_bytes))
        .collect::<Vec<_>>();
    let scopes = stream(file, scopes)?;
    let mut variable_stream = Vec::new();
    let page_count = variables.len();
    for (page, (offset, size)) in variables.into_iter().enumerate() {
        let block = file.block_at(offset, size, Compression::Lzo1x)?;
        if block.is_empty()
            || block.len() > VARIABLE_PAGE
            || (page + 1 < page_count && block.len() != VARIABLE_PAGE)
        {
            return Err(invalid("Invalid plain FSDB variable page length"));
        }
        variable_stream.extend(block);
    }
    let start = usize::from(variable_base == 0);
    if scopes.len() + variable_stream.len() > MAX_BLOCK
        || (start == 1 && variable_stream.first() != Some(&0xbf))
    {
        return Err(invalid("Invalid plain FSDB declaration stream"));
    }
    let mut input = Cursor::new(&scopes);
    input.expect(0xfe)?;
    input.expect(0)?;
    let mut stack = Vec::<(String, u8)>::new();
    let mut groups = Groups {
        stream: &variable_stream,
        variable_base,
        start,
        signal_count,
        spans: Vec::new(),
        output,
        seen,
    };
    let mut scopes = 0;
    loop {
        let offset = input.pos;
        match input.byte()? {
            // VCS also uses kind 4 for generated unnamed scopes.
            kind @ (0 | 1 | 3 | 4) => {
                let name = input.string()?;
                input.string()?; // Module definition.
                input.expect(0)?;
                let full = if let Some((parent, _)) = stack.last() {
                    format!("{parent}.{name}")
                } else {
                    name
                };
                scopes += 1;
                if stack.len() >= 256 || scopes > 1_000_000 {
                    return Err(invalid("Plain FSDB hierarchy exceeds bounds"));
                }
                match input.byte()? {
                    0 => {}
                    flag @ (1 | 0x11) => {
                        groups.read(&full, input.uint(4)? as usize, false, flag == 0x11)?
                    }
                    _ => return Err(invalid("Invalid plain FSDB variable group flag")),
                }
                stack.push((full, kind));
            }
            0xfd => {
                let (scope, kind) = stack
                    .pop()
                    .ok_or_else(|| invalid("Plain FSDB scope stack underflow"))?;
                match input.byte()? {
                    0 => {}
                    1 => {
                        // A task scope can carry its parent's deferred variable declarations.
                        let owner = if kind == 1 {
                            stack.last().map_or(scope.as_str(), |(parent, _)| parent)
                        } else {
                            &scope
                        };
                        groups.read(owner, input.uint(4)? as usize, true, false)?;
                    }
                    _ => return Err(invalid("Invalid plain FSDB scope close flag")),
                }
            }
            0xff if stack.is_empty() && input.remaining().is_empty() => break,
            opcode => {
                return Err(invalid(format!(
                    "Unrecognized plain FSDB scope opcode {opcode:#04x} at {offset}"
                )))
            }
        }
    }
    groups.spans.sort_unstable();
    let mut cursor = start;
    for (start, end) in groups.spans {
        if start != cursor {
            return Err(invalid("Plain FSDB variable groups leave a gap"));
        }
        cursor = end;
    }
    if cursor != variable_stream.len() {
        return Err(invalid("Unexpected bytes after plain FSDB declarations"));
    }
    Ok(())
}

struct Groups<'a> {
    stream: &'a [u8],
    variable_base: usize,
    start: usize,
    signal_count: u64,
    spans: Vec<(usize, usize)>,
    output: &'a mut Vec<Declaration>,
    seen: &'a mut HashSet<(String, String)>,
}

impl Groups<'_> {
    fn read(&mut self, scope: &str, address: usize, closing: bool, arrays: bool) -> io::Result<()> {
        let start = address
            .checked_sub(self.variable_base)
            .filter(|&start| start >= self.start)
            .ok_or_else(|| invalid("Plain FSDB variable group precedes its snapshot"))?;
        let tail = self
            .stream
            .get(start..)
            .ok_or_else(|| invalid("Plain FSDB variable group exceeds stream"))?;
        let mut cursor = Cursor::new(tail);
        let mut remaining_children = Vec::<u64>::new();
        let mut array_members: Option<u64> = None;
        loop {
            match cursor.byte()? {
                0xff if remaining_children.is_empty() && array_members.is_none() => break,
                4 | 15 if remaining_children.is_empty() => {
                    if let Some(members) = &mut array_members {
                        *members = members.checked_sub(1)
                            .ok_or_else(|| invalid("Invalid plain FSDB array arity"))?;
                    }
                    self.variable(scope, &mut cursor)?;
                }
                0xc0 if arrays && array_members.is_none() => {
                    array_members = Some(cursor.uint(4)?);
                    cursor.string()?; // The leaf records already contain the full names.
                }
                0xc1 if array_members == Some(0) => array_members = None,
                // A closing group can also contain a named structure tree.
                0xc7 if closing && remaining_children.len() < 256 => {
                    cursor.expect(0x0a)?;
                    let children = cursor.uint(4)?;
                    cursor.string()?;
                    if let Some(remaining) = remaining_children.last_mut() {
                        *remaining = remaining
                            .checked_sub(1)
                            .ok_or_else(|| invalid("Invalid plain FSDB structure arity"))?;
                    }
                    remaining_children.push(children);
                }
                0xc8 if closing && remaining_children.last() == Some(&0) => {
                    remaining_children.pop();
                }
                _ => return Err(invalid("Invalid plain FSDB variable group record")),
            }
        }
        self.spans.push((start, start + cursor.pos));
        Ok(())
    }

    fn variable(&mut self, scope: &str, cursor: &mut Cursor<'_>) -> io::Result<()> {
        if self.output.len() >= 1_000_000 {
            return Err(invalid("Plain FSDB declarations exceed bounds"));
        }
        let name = cursor.string()?;
        let flags = cursor.byte()?;
        let shape = flags & !0x40;
        if shape & 0xf0 != 0x10 {
            return Err(invalid("Invalid plain FSDB wire range"));
        }
        let left = bound(cursor, shape & 3)?;
        let right = bound(cursor, shape >> 2 & 3)?;
        let id = cursor.uint(2)?;
        if flags & 0x40 != 0 && !matches!(cursor.byte()?, 0x10 | 0x20) {
            return Err(invalid("Invalid plain FSDB port direction"));
        }
        let matches_range = shape == 0x10
            || name.ends_with(&format!("[{left}:{right}]"))
            || left == right && name.ends_with(&format!("[{left}]"));
        if !(1..self.signal_count).contains(&id) {
            return Err(invalid("Plain FSDB wire ID exceeds the declaration table"));
        }
        if !matches_range {
            return Err(invalid(format!(
                "Plain FSDB wire {name:?} does not match its range [{left}:{right}]"
            )));
        }
        if !self.seen.insert((scope.to_owned(), name.clone())) {
            return Err(invalid("Duplicate plain FSDB wire name in scope"));
        }
        let width = left.abs_diff(right) + 1;
        self.output.push(Declaration {
            native_id: id as u32,
            scope: scope.to_owned(),
            name,
            width: u32::try_from(width).map_err(|_| invalid("Plain FSDB wire width overflow"))?,
            supported: width <= 65536,
            real: false,
            text: false,
            object_reference: false,
            class_member: false,
            assertion: false,
            assertion_dependencies: None,
            assertion_expression: false,
            language: Some(HdlLanguage::Verilog),
            std_logic: false,
            aggregates: None,
        });
        Ok(())
    }
}

fn stream(file: &mut FileReader, blocks: Vec<(u64, u32)>) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    for (offset, size) in blocks {
        let block = file.block_at(offset, size, Compression::Lzo1x)?;
        if bytes.len() + block.len() > MAX_BLOCK {
            return Err(invalid("Plain FSDB declaration stream exceeds bounds"));
        }
        bytes.extend(block);
    }
    Ok(bytes)
}

fn bound(input: &mut Cursor<'_>, encoding: u8) -> io::Result<i64> {
    let width = [0, 1, 2, 4][encoding as usize];
    let value = input.uint(width)?;
    Ok(if width == 4 {
        i64::from(value as i32)
    } else {
        value as i64
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_bit_declarations_accept_matching_index_suffix() {
        let mut groups = Groups {
            stream: &[],
            variable_base: 0,
            start: 1,
            signal_count: 3,
            spans: Vec::new(),
            output: &mut Vec::new(),
            seen: &mut HashSet::new(),
        };
        let declaration = b"q[3][7]\x00\x15\x07\x07\x01\x00";
        groups.variable("tb", &mut Cursor::new(declaration)).unwrap();
        assert_eq!(groups.output[0].name, "q[3][7]");
        assert_eq!(groups.output[0].width, 1);
        let bad_range = b"q[3][6]\x00\x15\x07\x07\x02\x00";
        assert!(groups.variable("tb", &mut Cursor::new(bad_range)).is_err());
    }
}
