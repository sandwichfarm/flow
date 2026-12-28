//! Verify prepaid instruction runs without reconstructing the emitter's output.
//! Read the candidate's declared payment first, then consume exactly that many
//! source operations. A control transfer must end a run. Every possible target
//! (loop header, else arm, block continuation or callee) therefore starts with
//! a fresh charge. Branches to the implicit function end return to an already
//! charged caller. All inserted conditionals close before a guest opcode, so
//! original branch depths and operand-stack shapes remain unchanged.

use super::{
    INVALID, exact, require,
    template::{self, Unit},
    unsigned,
};
use crate::Result;
use wasmparser::{BinaryReader, FunctionBody, Operator};

pub(super) fn check(original: &[u8], mut program: BinaryReader<'_>, fuel: u32) -> Result<()> {
    let mut source = BinaryReader::new(original, 0);
    let functions = source.read_var_u32()?;
    require(functions > 0 && functions == unsigned(&mut program)?)?;
    for _ in 0..functions {
        let before = source.read_var_u32()? as usize;
        let after = unsigned(&mut program)? as usize;
        function(source.read_bytes(before)?, program.read_bytes(after)?, fuel)?;
    }
    require(source.eof() && program.eof())
}

fn function(original: &[u8], program: &[u8], fuel: u32) -> Result<()> {
    let body = FunctionBody::new(BinaryReader::new(original, 0));
    let mut locals = body.get_locals_reader()?;
    let mut total = 0u32;
    for _ in 0..locals.get_count() {
        total = total.checked_add(locals.read()?.0).ok_or(INVALID)?;
    }
    require(total <= 4096)?;
    let prefix = locals.original_position();
    let mut target = BinaryReader::new(program, 0);
    exact(&mut target, &original[..prefix])?;
    let mut source = BinaryReader::new(&original[prefix..], prefix);
    require(!source.eof())?;
    let mut setup = total.div_ceil(8);
    while !source.eof() {
        let paid = template::prepayment(&mut target, fuel)?;
        let operations = paid.checked_sub(setup).ok_or(INVALID)?;
        require((1..=64).contains(&operations))?;
        for slot in 1..=operations {
            let start = source.original_position();
            let op = source.read_operator()?;
            let raw = &original[start..source.original_position()];
            let boundary = check_operation(&mut target, fuel, op, raw)?;
            require((slot == operations) == (boundary || slot == 64))?;
        }
        setup = 0;
    }
    require(target.eof())
}

// Decode source instructions for their exact extents and global references.
// Classify control and variable-cost operations independently by core opcode.
// An extension outside the admitted subset must be reviewed before use here.
fn check_operation(
    target: &mut BinaryReader<'_>,
    fuel: u32,
    op: Operator<'_>,
    raw: &[u8],
) -> Result<bool> {
    if let Operator::GlobalGet { global_index } | Operator::GlobalSet { global_index } = op {
        require(global_index < fuel)?;
    }
    let mut boundary = false;
    match raw[0] {
        // unreachable, block, loop, if, else, end, br, br_if, br_table, return
        0x00 | 0x02..=0x05 | 0x0b..=0x0f => boundary = true,
        0x10 | 0x11 => {
            template::enter_call(target, fuel)?;
            exact(target, raw)?;
            template::leave_call(target, fuel)?;
            return Ok(false);
        }
        0x40 => template::bulk(target, fuel, Unit::Page)?,
        0xfc => extended(target, fuel, &raw[1..])?,
        // nop, stack, variable, table, memory, scalar numeric and reference ops
        0x01 | 0x1a..=0x1c | 0x20..=0x26 | 0x28..=0x3f | 0x41..=0xc4 | 0xd0..=0xd2 => {}
        _ => return Err(INVALID),
    }
    exact(target, raw)?;
    Ok(boundary)
}

fn extended(target: &mut BinaryReader<'_>, fuel: u32, immediate: &[u8]) -> Result<()> {
    match BinaryReader::new(immediate, 0).read_var_u32()? {
        // Saturating conversions, data.drop, elem.drop and table.size.
        0..=7 | 9 | 13 | 16 => Ok(()),
        // memory.init, memory.copy, memory.fill
        8 | 10 | 11 => template::bulk(target, fuel, Unit::Byte),
        // table.init, table.copy, table.grow, table.fill
        12 | 14 | 15 | 17 => template::bulk(target, fuel, Unit::Reference),
        _ => Err(INVALID),
    }
}
