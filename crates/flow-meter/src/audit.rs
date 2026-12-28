//! Independent verification of the private, metered execution copy.
//!
//! The caller has admitted the original core module and validated the copy
//! with a Wasm engine. This verifier checks the relation between the two.
//! It reads lengths from the copy, consumes the exact original bytes, and
//! checks the meaning and width of every insertion, without re-emitting code.
//!
//! Original validation establishes that all guest global indices precede the
//! new ones. Unchanged types, function indices, table, memory, initializers,
//! exports and custom sections prevent the copy from adding capabilities.
//! Only the host gets access to the appended fuel global. It must start each
//! entry with nonnegative fuel, forbid reentry and discard the instance on a
//! trap. The depth counter need not recover from a failed call.

mod code;
mod template;

#[cfg(test)]
mod tests;

use crate::{Error, Result};
use wasmparser::BinaryReader;

const INVALID: Error = Error::InvalidModule("unverified meter transformation");
const MAGIC: &[u8] = b"\0asm\x01\0\0\0";

pub(crate) fn verify(original: &[u8], program: &[u8]) -> Result<()> {
    sections(original, program).map_err(|_| INVALID)
}

fn require(condition: bool) -> Result<()> {
    if condition { Ok(()) } else { Err(INVALID) }
}

fn exact(reader: &mut BinaryReader<'_>, expected: &[u8]) -> Result<()> {
    require(reader.read_bytes(expected.len())? == expected)
}

fn width(value: u32) -> usize {
    (u32::BITS - value.leading_zeros()).max(1).div_ceil(7) as usize
}

// Rewritten sizes, indices and counts have exactly one unsigned LEB spelling.
// Opaque original bytes, including any padded link-time immediates, stay intact.
fn unsigned(reader: &mut BinaryReader<'_>) -> Result<u32> {
    let start = reader.original_position();
    let value = reader.read_var_u32()?;
    require(reader.original_position() - start == width(value))?;
    Ok(value)
}

fn payload<'a>(reader: &mut BinaryReader<'a>, id: u8) -> Result<BinaryReader<'a>> {
    require(reader.read_u8()? == id)?;
    let len = unsigned(reader)? as usize;
    Ok(BinaryReader::new(reader.read_bytes(len)?, 0))
}

enum Stage {
    Initial,
    Globals(u32),
    Exports(u32),
    Code,
}

fn sections(original: &[u8], program: &[u8]) -> Result<()> {
    require(original.len() <= 4 * 1024 * 1024 && program.len() <= 16 * 1024 * 1024)?;
    let mut source = BinaryReader::new(original, 0);
    let mut target = BinaryReader::new(program, 0);
    exact(&mut source, MAGIC)?;
    exact(&mut target, MAGIC)?;
    let mut stage = Stage::Initial;
    while !source.eof() {
        let start = source.original_position();
        let id = source.read_u8()?;
        let size = source.read_var_u32()? as usize;
        let bytes = source.read_bytes(size)?;
        match id {
            6 if matches!(stage, Stage::Initial) => {
                stage = Stage::Globals(globals(&mut target, Some(bytes))?);
            }
            7 => {
                let fuel = match stage {
                    Stage::Initial => globals(&mut target, None)?,
                    Stage::Globals(index) => index,
                    _ => return Err(INVALID),
                };
                exports(&mut target, bytes, fuel)?;
                stage = Stage::Exports(fuel);
            }
            10 => {
                let Stage::Exports(fuel) = stage else {
                    return Err(INVALID);
                };
                code::check(bytes, payload(&mut target, 10)?, fuel)?;
                stage = Stage::Code;
            }
            // Custom, type, function, table, memory, element, data, data count.
            0 | 1 | 3 | 4 | 5 | 9 | 11 | 12 => {
                exact(&mut target, &original[start..source.original_position()])?;
            }
            _ => return Err(INVALID),
        }
    }
    require(matches!(stage, Stage::Code) && target.eof())
}

fn retained(target: &mut BinaryReader<'_>, original: Option<&[u8]>, extra: u32) -> Result<u32> {
    let Some(bytes) = original else {
        require(unsigned(target)? == extra)?;
        return Ok(0);
    };
    let mut source = BinaryReader::new(bytes, 0);
    let count = source.read_var_u32()?;
    require(count.checked_add(extra) == Some(unsigned(target)?))?;
    exact(target, &bytes[source.original_position()..])?;
    Ok(count)
}

fn globals(target: &mut BinaryReader<'_>, original: Option<&[u8]>) -> Result<u32> {
    let mut section = payload(target, 6)?;
    let index = retained(&mut section, original, 3)?;
    require(index <= 256)?;
    template::initializers(&mut section)?;
    require(section.eof())?;
    Ok(index)
}

fn exports(target: &mut BinaryReader<'_>, original: &[u8], fuel: u32) -> Result<()> {
    let mut section = payload(target, 7)?;
    retained(&mut section, Some(original), 1)?;
    require(unsigned(&mut section)? == 11)?;
    exact(&mut section, b"__flow_fuel")?;
    require(section.read_u8()? == 3 && unsigned(&mut section)? == fuel && section.eof())
}
