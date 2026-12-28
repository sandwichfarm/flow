//! Emit a private program from an admitted module. Preserve every original
//! instruction and index. The independent audit runs before publication.

mod guards;

use crate::{Error, Result};
use guards::{Guards, terminates_chunk};
use wasmparser::{BinaryReader, CodeSectionReader, FunctionBody, Parser, Payload};

const PROGRAM_LIMIT: usize = 16 * 1024 * 1024;
const FUEL_NAME: &[u8] = b"__flow_fuel";

/// The caller has already checked the complete original artifact with wasmi.
pub(super) fn rewrite(binary: &[u8]) -> Result<Vec<u8>> {
    let mut out = Vec::with_capacity(binary.len().next_power_of_two());
    let mut cursor = 8; // magic and version
    out.extend_from_slice(&binary[..cursor]);
    let mut fuel_index = None;
    for payload in Parser::new(0).parse_all(binary) {
        let payload = payload?;
        let Some((_, range)) = payload.as_section() else {
            continue;
        };
        match payload {
            Payload::GlobalSection(reader) => {
                let entries = &binary[reader.original_position()..range.end];
                globals(&mut out, reader.count(), entries)?;
                fuel_index = Some(reader.count());
            }
            Payload::ExportSection(reader) => {
                if fuel_index.is_none() {
                    globals(&mut out, 0, &[])?;
                }
                let entries = &binary[reader.original_position()..range.end];
                exports(&mut out, reader.count(), entries, fuel_index.unwrap_or(0))?;
            }
            Payload::CodeSectionStart { .. } => {
                let data = BinaryReader::new(&binary[range.clone()], range.start);
                let code = CodeSectionReader::new(data)?;
                functions(&mut out, binary, code, fuel_index.unwrap_or(0))?;
            }
            _ => append(&mut out, &binary[cursor..range.end])?,
        }
        cursor = range.end;
    }
    Ok(out)
}

fn globals(out: &mut Vec<u8>, count: u32, entries: &[u8]) -> Result<()> {
    out.push(6);
    sized(out, |out| {
        unsigned(out, count + 3);
        append(out, entries)?;
        // Mutable i64 fuel and two private i32 slots. At a top-level entry
        // there are 511 further calls available before the depth ceiling.
        out.extend_from_slice(&[0x7e, 1, 0x42, 0, 0x0b]);
        out.extend_from_slice(&[0x7f, 1, 0x41, 0, 0x0b]);
        out.extend_from_slice(&[0x7f, 1, 0x41, 0xff, 3, 0x0b]);
        Ok(())
    })
}

fn exports(out: &mut Vec<u8>, count: u32, entries: &[u8], fuel: u32) -> Result<()> {
    out.push(7);
    sized(out, |out| {
        unsigned(out, count + 1);
        append(out, entries)?;
        unsigned(out, FUEL_NAME.len() as u32);
        out.extend_from_slice(FUEL_NAME);
        out.push(3); // global
        unsigned(out, fuel);
        Ok(())
    })
}

fn functions(
    out: &mut Vec<u8>,
    binary: &[u8],
    code: CodeSectionReader<'_>,
    fuel: u32,
) -> Result<()> {
    let guards = Guards::new(fuel);
    out.push(10);
    sized(out, |out| {
        unsigned(out, code.count());
        for body in code {
            sized(out, |out| function(out, binary, body?, &guards))?;
        }
        Ok(())
    })
}

fn function(
    out: &mut Vec<u8>,
    binary: &[u8],
    body: FunctionBody<'_>,
    guards: &Guards,
) -> Result<()> {
    let mut locals = 0u32;
    for local in body.get_locals_reader()? {
        locals += local?.0;
    }
    let mut ops = body.get_operators_reader()?;
    append(out, &binary[body.range().start..ops.original_position()])?;
    let mut chunk = Vec::new();
    let mut prefix = Vec::with_capacity(24);
    let mut entry_cost = locals.div_ceil(8);
    while !ops.eof() {
        let mut count = 0;
        chunk.clear();
        while count < 64 {
            let (op, start) = ops.read_with_offset()?;
            let original = &binary[start..ops.original_position()];
            guards.insert(&mut chunk, &op, original);
            count += 1;
            if terminates_chunk(&op) {
                break;
            }
        }
        prefix.clear();
        guards.prepay(&mut prefix, count + entry_cost);
        append(out, &prefix)?;
        append(out, &chunk)?;
        entry_cost = 0;
    }
    Ok(())
}

fn append(out: &mut Vec<u8>, bytes: &[u8]) -> Result<()> {
    if out.len() + bytes.len() > PROGRAM_LIMIT {
        return Err(Error::Bounds);
    }
    out.extend_from_slice(bytes);
    Ok(())
}

/// Use one output buffer. Backfill a canonical section or body size after
/// emission, avoiding a second program-sized allocation.
fn sized(out: &mut Vec<u8>, emit: impl FnOnce(&mut Vec<u8>) -> Result<()>) -> Result<()> {
    let start = out.len();
    append(out, &[0; 4])?;
    emit(out)?;
    let mut prefix = Vec::with_capacity(4);
    unsigned(&mut prefix, (out.len() - start - 4) as u32);
    out.splice(start..start + 4, prefix);
    Ok(())
}

fn unsigned(out: &mut Vec<u8>, mut value: u32) {
    while value >= 128 {
        out.push(value as u8 | 0x80);
        value >>= 7;
    }
    out.push(value as u8);
}

#[cfg(test)]
mod tests;
