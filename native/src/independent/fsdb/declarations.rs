// SPDX-License-Identifier: MPL-2.0

use super::{
    super::{
        bytes::{invalid, Cursor, Input},
        codec::{Compression, MAX_BLOCK},
    },
    templates::{Atom, ClassMemberKind, Templates},
    FileReader,
};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    io,
    sync::Arc,
};

const PAGE: usize = 65536;
const SCOPE_PAGE: usize = 1 << 20;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HdlLanguage {
    Verilog,
    Vhdl,
}

#[derive(Clone, Debug, Serialize)]
pub struct Declaration {
    pub native_id: u32,
    pub scope: String,
    pub name: String,
    pub width: u32,
    pub supported: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub real: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub text: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub object_reference: bool,
    #[serde(skip)]
    pub class_member: bool,
    #[serde(skip)]
    pub(super) assertion: bool,
    #[serde(skip)]
    pub(super) assertion_dependencies: Option<Vec<String>>,
    #[serde(skip)]
    pub(super) assertion_expression: bool,
    #[serde(skip)]
    pub language: Option<HdlLanguage>,
    #[serde(skip)]
    pub(super) std_logic: bool,
    #[serde(skip)]
    pub aggregates: Option<Box<[String]>>,
}

struct Scope {
    fullname: String,
    template: Option<u32>,
    variables: Option<u32>,
    language: Option<HdlLanguage>,
}

enum Variable {
    Typed { id: u32, index: usize },
    Literal { id: u32, atom: Atom, hidden: bool, assertion: bool,
        assertion_dependencies: Option<Vec<String>>, assertion_expression: bool },
    ClassMember { id: u32, atom: Atom, instance: Arc<str>, kind: ClassMemberKind },
}

pub(super) fn declarations(
    file: &mut FileReader,
) -> io::Result<(Vec<Declaration>, Vec<Declaration>)> {
    let templates = Templates::open(file)?;
    let variables = variable_groups(file, &templates)?;
    let mut declarations = Vec::new();
    let mut hidden_declarations = Vec::new();
    let mut referenced = HashSet::new();
    let mut atoms = HashMap::<u32, Vec<Atom>>::new();
    let mut previous = None;
    let mut virtual_base = 0;
    for ordinal in 0..file.container.snapshots.len() {
        let blocks: Vec<_> = file.container.snapshots[ordinal]
            .scopes
            .iter()
            .map(|block| (block.offset, block.stored_bytes))
            .collect();
        if !(1..=MAX_BLOCK / SCOPE_PAGE).contains(&blocks.len()) {
            return Err(invalid("FSDB scope snapshot exceeds page budget"));
        }
        let mut raw = Vec::new();
        for (index, &(offset, stored_bytes)) in blocks.iter().enumerate() {
            let page = file.block_at(offset, stored_bytes, Compression::Lzo1x)?;
            if page.is_empty() || page.len() > SCOPE_PAGE
                || index + 1 < blocks.len() && page.len() != SCOPE_PAGE
            {
                return Err(invalid("Invalid FSDB scope page length"));
            }
            raw.extend(page);
        }
        let (scopes, footer) = scope_snapshot(&raw, &templates, virtual_base, previous)?;
        previous = footer.or(previous);
        virtual_base += (blocks.len() * SCOPE_PAGE) as u64;
        for scope in scopes {
            let Some(offset) = scope.variables else {
                continue;
            };
            let group = variables
                .get(&offset)
                .ok_or_else(|| invalid(format!("Invalid FSDB variable group pointer {offset}")))?;
            referenced.insert(offset);
            if let Some(key) = scope.template {
                if let std::collections::hash_map::Entry::Vacant(entry) = atoms.entry(key) {
                    entry.insert(templates.atoms(key)?);
                }
            }
            let complete_templates = scope.language == Some(HdlLanguage::Vhdl) &&
                scope.template.and_then(|key| atoms.get(&key)).is_some_and(|slots| {
                let recorded: HashSet<_> = group.iter().filter_map(|variable| match variable {
                    Variable::Typed { index, .. } => Some(*index),
                    _ => None,
                }).collect();
                recorded.len() == slots.len()
            });
            for variable in group {
                let (id, atom, hidden, assertion, instance) = match variable {
                    Variable::Literal { id, atom, hidden, assertion, .. } => (*id, atom, *hidden, *assertion, None),
                    Variable::ClassMember { id, atom, instance, kind } => {
                        (*id, atom, false, false, Some((instance.as_ref(), *kind)))
                    }
                    Variable::Typed { id, index } => {
                        let atom = scope
                            .template
                            .and_then(|key| atoms.get(&key))
                            .and_then(|atoms| atoms.get(*index))
                            .ok_or_else(|| {
                                invalid(format!(
                                    "FSDB variable slot {index} is missing from scope {}",
                                    scope.fullname
                                ))
                            })?;
                        (*id, atom, false, false, None)
                    }
                };
                let mut fullname = scope.fullname.clone();
                let mut name = atom.name.as_str();
                if let Some((instance, _)) = instance {
                    fullname.push('.');
                    fullname.push_str(instance);
                }
                if instance.is_some() || !atom.aggregates.is_empty() || scope.language == Some(HdlLanguage::Vhdl) {
                    if let Some((member_scope, leaf)) = name.rsplit_once('.') {
                        fullname.push('.');
                        fullname.push_str(member_scope);
                        name = leaf;
                    }
                }
                let declaration = Declaration {
                    native_id: id,
                    scope: fullname,
                    name: name.to_owned(),
                    width: u32::try_from(atom.width)
                        .map_err(|_| invalid("FSDB declared width exceeds u32"))?,
                    supported: atom.supported && (1..=65536).contains(&atom.width),
                    real: atom.real,
                    text: instance.is_some_and(|(_, kind)| kind != ClassMemberKind::Numeric),
                    object_reference: instance.is_some_and(|(_, kind)| kind == ClassMemberKind::Reference),
                    class_member: instance.is_some(),
                    assertion,
                    assertion_dependencies: match variable {
                        Variable::Literal { assertion_dependencies, .. } => assertion_dependencies.clone(),
                        _ => None,
                    },
                    assertion_expression: matches!(variable, Variable::Literal { assertion_expression: true, .. }),
                    language: if instance.is_some() { Some(HdlLanguage::Verilog) } else { scope.language },
                    std_logic: atom.std_logic,
                    aggregates: (complete_templates && !atom.aggregates.is_empty()).then(|| {
                        atom.aggregates.iter().rev().map(|path| format!("{}.{path}", scope.fullname)).collect()
                    }),
                };
                if hidden {
                    hidden_declarations.push(declaration);
                } else {
                    declarations.push(declaration);
                }
            }
        }
    }
    if variables.len() != referenced.len() {
        return Err(invalid("Unreferenced FSDB variable lists"));
    }
    let class_ids: HashSet<_> = declarations.iter()
        .filter(|row| row.class_member)
        .map(|row| row.native_id)
        .collect();
    let is_placeholder = |row: &Declaration| {
        row.scope == "$object_root.$hidden_class" && class_ids.contains(&row.native_id)
    };
    declarations.retain(|row| !is_placeholder(row));
    hidden_declarations.retain(|row| !is_placeholder(row));
    Ok((declarations, hidden_declarations))
}

fn scope_snapshot(
    raw: &[u8],
    templates: &Templates,
    virtual_base: u64,
    predecessor: Option<u64>,
) -> io::Result<(Vec<Scope>, Option<u64>)> {
    // VCS +fsdb+delta can write an empty snapshot before the first dump.
    // The next snapshot links to the terminator at offset three.
    if virtual_base == 0 && predecessor.is_none() && raw == [0xfe, 4, 0x80, 0xff, 0x40, 0] {
        return Ok((Vec::new(), Some(3)));
    }
    let mut cursor = Cursor::new(raw);
    cursor.expect(0xfe)?;
    let detached = match cursor.byte()? {
        0 => true,
        4 => false,
        _ => return Err(invalid("Unrecognized FSDB scope snapshot header")),
    };
    if let Some(previous) = predecessor.filter(|_| !detached) {
        let descriptor = cursor.byte()?;
        if descriptor > 3 || cursor.uint(1 << descriptor)? != previous {
            return Err(invalid("FSDB scope snapshot predecessor mismatch"));
        }
    }
    let mut rows = Vec::<Scope>::new();
    let mut stack = Vec::<usize>::new();
    loop {
        let start = cursor.pos as u64;
        let code = cursor.byte()?;
        match code {
            0 | 1 | 3 | 7 | 0x1f..=0x22 | 0x80 | 0xfa | 0xfb => {
                let parent = stack.last().map(|&index| &rows[index]);
                let (name, template) = if matches!(code, 0 | 1 | 3 | 7 | 0x1f..=0x22 | 0x80) {
                    if code == 0x80 {
                        cursor.expect(0)?;
                    }
                    let name = cursor.string()?;
                    let definition = cursor.string()?;
                    if code == 0x1f && (parent.is_none() || name.is_empty() || definition.is_empty()) {
                        return Err(invalid(format!(
                            "Invalid FSDB interface scope {name} ({definition}) at {start}"
                        )));
                    }
                    if matches!(code, 0x21 | 0x22)
                        && (parent.is_none() || !definition.contains("/."))
                    {
                        return Err(invalid("Invalid FSDB interface reference scope"));
                    }
                    cursor.byte()?; // Scope kind.
                    (name, None)
                } else {
                    let name = if code == 0xfa {
                        Some(cursor.string()?)
                    } else {
                        None
                    };
                    let descriptor = cursor.byte()?;
                    if !matches!(descriptor, 0 | 0x10) || code == 0xfa && descriptor != 0 {
                        return Err(invalid("Unrecognized FSDB scope template flags"));
                    }
                    let key = cursor.uint(2)? as u32;
                    templates.scope(key)?;
                    let name = if let Some(name) = name {
                        name
                    } else {
                        let index = cursor.uint(1 << (descriptor >> 4))? as usize;
                        let parent = parent
                            .and_then(|scope| scope.template)
                            .ok_or_else(|| invalid("FSDB indexed child has no parent template"))?;
                        templates
                            .scope(parent)?
                            .children
                            .get(index)
                            .cloned()
                            .ok_or_else(|| invalid("FSDB child index exceeds parent template"))?
                    };
                    (name, Some(key))
                };
                let flags = cursor.byte()?;
                if !matches!(
                    flags,
                    0 | 1 | 4 | 5 | 0xc | 0xd | 0x11 | 0x15 | 0x1d | 0x40 | 0x41 | 0x4c | 0x4d
                        | 0x81 | 0x85 | 0x8d | 0x2d | 0x3d
                ) {
                    return Err(invalid(format!("Unrecognized FSDB scope flags {flags:#x} for {name} at {start}")));
                }
                let language = match (code, flags) {
                    // VCS MX writes VHDL architecture scopes as template references with this flag.
                    (0xfa | 0xfb, 0x2d | 0x3d) => Some(HdlLanguage::Vhdl),
                    (_, 0x40 | 0x41 | 0x4c | 0x4d) | (0x80, _) => parent.and_then(|scope| scope.language),
                    _ => Some(HdlLanguage::Verilog),
                };
                let variables = if flags & 1 != 0 {
                    Some(cursor.uint(4)? as u32)
                } else {
                    None
                };
                if flags & 0xc == 4 {
                    let marker = cursor.byte()?;
                    if marker <= 3 {
                        cursor.uint(1 << marker)?;
                    } else if !matches!(marker, 0x40..=0x7f) {
                        return Err(invalid("Unrecognized FSDB scope marker"));
                    }
                }
                let fullname = parent.map_or_else(
                    || name.clone(),
                    |parent| format!("{}.{name}", parent.fullname),
                );
                if stack.len() >= 256 || rows.len() >= 1_000_000 {
                    return Err(invalid("FSDB scope tree exceeds budget"));
                }
                stack.push(rows.len());
                rows.push(Scope {
                    fullname,
                    template,
                    variables,
                    language,
                });
            }
            0xfd => {
                if stack.pop().is_none() {
                    return Err(invalid("FSDB scope stack underflow"));
                }
                match cursor.byte()? {
                    0 => {}
                    4 => {
                        let descriptor = cursor.byte()?;
                        if !matches!(
                            descriptor,
                            0x40 | 0x41 | 0x42 | 0x50 | 0x51 | 0x52 | 0x55 | 0x56 | 0x5e
                        ) {
                            return Err(invalid("Unrecognized FSDB scope close descriptor"));
                        }
                        cursor.uint(1 << (descriptor & 3))?;
                    }
                    _ => return Err(invalid("Unrecognized FSDB scope close flags")),
                }
            }
            0xff if stack.is_empty() => {
                if detached {
                    if !matches!(cursor.remaining(), [] | [0xff]) {
                        return Err(invalid("Unrecognized detached FSDB scope footer"));
                    }
                    return Ok((rows, None));
                }
                let descriptor = cursor.uint(2)?;
                if !matches!(descriptor, 0 | 4 | 8 | 0x0a | 0x42) {
                    return Err(invalid("Unrecognized FSDB scope footer descriptor"));
                }
                let base = cursor.uint((1 << (descriptor & 3)) - 1)? << 8;
                // A later snapshot can contain only the backlink and terminator.
                if descriptor == 0x42 {
                    if predecessor.is_none() || !rows.is_empty() || base != virtual_base
                        || !cursor.remaining().is_empty()
                    {
                        return Err(invalid("Invalid empty FSDB scope snapshot footer"));
                    }
                    return Ok((rows, Some(virtual_base + start)));
                }
                let footer = cursor.uint(1 << ((descriptor >> 2) & 3))?;
                if base != virtual_base
                    || !(virtual_base..virtual_base + start).contains(&footer)
                    || !cursor.remaining().is_empty()
                {
                    return Err(invalid("FSDB scope footer exceeds snapshot"));
                }
                return Ok((rows, Some(virtual_base + start)));
            }
            _ => {
                return Err(invalid(format!(
                    "Unrecognized FSDB scope opcode {code:#x} at {start}"
                )))
            }
        }
    }
}

struct VariableCursor<'a> {
    pages: &'a [Vec<u8>],
    address: usize,
    scratch: Vec<u8>,
}

impl VariableCursor<'_> {
    fn string(&mut self) -> io::Result<String> {
        let mut bytes = Vec::new();
        loop {
            let page = self
                .pages
                .get(self.address / PAGE)
                .ok_or_else(|| invalid("FSDB variable string exceeds page table"))?;
            let offset = self.address % PAGE;
            let chunk = page
                .get(offset..)
                .filter(|part| !part.is_empty())
                .ok_or_else(|| invalid("FSDB variable string starts in unmapped page tail"))?;
            let end = chunk.iter().position(|&byte| byte == 0);
            let length = end.unwrap_or(chunk.len());
            if length + bytes.len() > 1 << 20 {
                return Err(invalid("FSDB variable string exceeds bounds"));
            }
            bytes.extend_from_slice(&chunk[..length]);
            self.address += length;
            if end.is_some() {
                self.address += 1;
                return String::from_utf8(bytes)
                    .map_err(|_| invalid("Invalid UTF-8 in FSDB variable name"));
            }
            if page.len() != PAGE {
                return Err(invalid("Unterminated FSDB variable string"));
            }
        }
    }
}

impl Input for VariableCursor<'_> {
    fn take(&mut self, count: usize) -> io::Result<&[u8]> {
        self.scratch.clear();
        while self.scratch.len() < count {
            let offset = self.address % PAGE;
            let amount = (count - self.scratch.len()).min(PAGE - offset);
            let part = self
                .pages
                .get(self.address / PAGE)
                .and_then(|page| page.get(offset..offset + amount))
                .ok_or_else(|| invalid("FSDB variable read enters unmapped page tail"))?;
            self.scratch.extend_from_slice(part);
            self.address += amount;
        }
        Ok(&self.scratch)
    }
}

fn read_id(input: &mut impl Input, descriptor: u8, previous: u32) -> io::Result<u32> {
    let mode = descriptor >> 4 & 3;
    if mode == 3 {
        previous
            .checked_add(1)
            .filter(|_| previous != 0)
            .ok_or_else(|| invalid("Invalid FSDB incremental signal ID"))
    } else {
        Ok(input.uint(1 << mode)? as u32)
    }
}

fn variable_groups(
    file: &mut FileReader,
    templates: &Templates,
) -> io::Result<HashMap<u32, Vec<Variable>>> {
    let blocks: Vec<_> = file
        .container
        .snapshots
        .iter()
        .flat_map(|snapshot| &snapshot.variables)
        .map(|block| (block.offset, block.stored_bytes))
        .collect();
    if blocks.len() > MAX_BLOCK / PAGE {
        return Err(invalid("FSDB variable table exceeds page budget"));
    }
    let mut pages = Vec::new();
    for (offset, length) in blocks {
        let raw = file.block_at(offset, length, Compression::Lzo1x)?;
        if raw.is_empty() || raw.len() > PAGE {
            return Err(invalid("FSDB variable page exceeds capacity"));
        }
        pages.push(raw);
    }

    let mut groups = HashMap::new();
    let mut ordinal = 0;
    let mut previous = 0;
    for snapshot in &file.container.snapshots {
        let count = snapshot.variables.len();
        if count == 0 {
            continue;
        }
        let final_page = ordinal + count - 1;
        if pages[ordinal..final_page]
            .iter()
            .any(|page| page.len() != PAGE)
        {
            return Err(invalid("Non-final FSDB variable page is short"));
        }
        let end = final_page * PAGE + pages[final_page].len();
        let mut input = VariableCursor {
            pages: &pages,
            address: ordinal * PAGE,
            scratch: Vec::new(),
        };
        if ordinal == 0 {
            input.expect(0xbf)?;
        }
        while input.address < end {
            let address = input.address;
            let mut records = Vec::new();
            let mut next_index = 0;
            loop {
                let mut tag = input.byte()?;
                if tag == 0xd3 {
                    input.expect(0x3f)?;
                    tag = 0x3f;
                }
                let (id, variable) = match tag {
                    0xff => break,
                    0xda => {
                        let instance: Arc<str> = input.string()?.into();
                        input.expect(0x14)?;
                        previous = input.uint(2)? as u32;
                        let template = input.uint(2)? as u32;
                        if previous == 0 || previous > file.container.header_max_id || input.uint(2)? != 0 {
                            return Err(invalid("Invalid FSDB class instance header"));
                        }
                        for (atom, kind) in templates.class_atoms(template)? {
                            input.expect(0xd9)?;
                            let descriptor = input.byte()?;
                            if !matches!(descriptor, 0xd0 | 0xf0) {
                                return Err(invalid("Unrecognized FSDB class member ID descriptor"));
                            }
                            previous = read_id(&mut input, descriptor, previous)?;
                            if previous == 0 || previous > file.container.header_max_id ||
                                records.len() >= 1_000_000 || input.address > end {
                                return Err(invalid("FSDB class member exceeds ID, count or snapshot bounds"));
                            }
                            records.push(Variable::ClassMember {
                                id: previous,
                                atom,
                                instance: instance.clone(),
                                kind,
                            });
                        }
                        input.expect(0xdb)?;
                        continue;
                    }
                    0xd8 => {
                        let name = input.string()?;
                        input.expect(0x10)?;
                        let id = input.uint(2)? as u32;
                        let template = input.uint(2)? as u32;
                        if input.uint(2)? != 0 {
                            return Err(invalid("Unsupported flags in FSDB selected variable"));
                        }
                        let atom = templates.selected_atom(name, template)?;
                        (
                            id,
                            Variable::Literal {
                                id,
                                atom,
                                hidden: false,
                                assertion: false,
                                assertion_dependencies: None,
                                assertion_expression: false,
                            },
                        )
                    }
                    0xd5 => {
                        let descriptor = input.byte()?;
                        // Flag 0x02 preserves the ID and template index layout.
                        if descriptor & 0x0d != 0 {
                            return Err(invalid("Unrecognized FSDB variable index descriptor"));
                        }
                        let id = read_id(&mut input, descriptor, previous)?;
                        let mode = descriptor >> 6;
                        let index = if mode == 3 {
                            next_index
                        } else {
                            input.uint(1 << mode)? as usize
                        };
                        next_index = index + 1;
                        (id, Variable::Typed { id, index })
                    }
                    0..=63 => {
                        let name = input.string()?;
                        let shape = input.byte()?;
                        let assertion = matches!(shape, 0x54 | 0x64)
                            && matches!(tag, 0x24 | 0x30..=0x34 | 0x36 | 0x38 | 0x3b | 0x3e);
                        let mut assertion_dependencies = None;
                        let (id, width, hidden) = if assertion {
                            input.expect(1)?;
                            let id = input.uint(if shape == 0x54 { 2 } else { 4 })? as u32;
                            if input.take(3)? != [3, 0, 0] {
                                return Err(invalid("Unrecognized FSDB assertion declaration"));
                            }
                            let count = input.uint(4)? as usize;
                            if count > 4096 { return Err(invalid("Too many FSDB assertion dependencies")); }
                            if count != 0 {
                                let mut dependencies = Vec::with_capacity(count);
                                for _ in 0..count {
                                    dependencies.push(input.string()?);
                                }
                                assertion_dependencies = Some(dependencies);
                            }
                            (id, 2, false)
                        } else if tag == 0x3f && shape == 0x50 {
                            let id = input.uint(2)? as u32;
                            input.expect(2)?;
                            (id, 1, true)
                        } else if shape & 0x50 == 0x10 {
                            let descriptor = if shape & 0x20 != 0 {
                                input.byte()?
                            } else {
                                0x10
                            };
                            let widths = [0, 1, 2, 4];
                            let left = input.uint(widths[(shape & 3) as usize])?;
                            let right = input.uint(widths[(shape >> 2 & 3) as usize])?;
                            let id = read_id(&mut input, descriptor, previous)?;
                            if shape & 0x80 != 0 {
                                input.uint(2)?;
                            }
                            (id, left.abs_diff(right) as usize + 1, descriptor & 4 != 0)
                        } else {
                            return Err(invalid(format!(
                                "Unrecognized FSDB literal shape {shape:#x} for {name}"
                            )));
                        };
                        let atom = Atom {
                            name,
                            width,
                            supported: !assertion && tag != 63,
                            real: tag == 3,
                            std_logic: false,
                            aggregates: Vec::new(),
                        };
                        (id, Variable::Literal { id, atom, hidden, assertion, assertion_dependencies,
                            assertion_expression: assertion && tag == 0x3b })
                    }
                    _ => {
                        return Err(invalid(format!(
                            "Unrecognized FSDB literal variable kind {tag:#x}"
                        )))
                    }
                };
                if id == 0
                    || id > file.container.header_max_id
                    || records.len() >= 1_000_000
                    || input.address > end
                {
                    return Err(invalid(
                        "FSDB variable list exceeds ID, count or snapshot bounds",
                    ));
                }
                records.push(variable);
                previous = id;
            }
            if input.address > end || groups.insert(address as u32, records).is_some() {
                return Err(invalid("FSDB variable group exceeds snapshot"));
            }
        }
        ordinal += count;
    }
    Ok(groups)
}
