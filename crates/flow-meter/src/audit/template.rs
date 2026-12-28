//! Check inserted operations by decoding the execution copy. The expected
//! operands identify private globals, never host imports or guest locals.

use super::{INVALID, exact, require, width};
use crate::Result;
use wasmparser::{BinaryReader, BlockType, Operator, Operator::*};

const TRAP_IF: Operator<'static> = If {
    blockty: BlockType::Empty,
};

fn get(global_index: u32) -> Operator<'static> {
    GlobalGet { global_index }
}

fn set(global_index: u32) -> Operator<'static> {
    GlobalSet { global_index }
}

// The only inserted signed immediates are small nonnegative constants.
// Their shortest signed LEB width includes one extra sign bit.
fn expect(reader: &mut BinaryReader<'_>, pattern: &[Operator<'static>]) -> Result<()> {
    for expected in pattern {
        let start = reader.original_position();
        let actual = reader.read_operator()?;
        require(&actual == expected)?;
        let immediate = match expected {
            GlobalGet { global_index } | GlobalSet { global_index } => width(*global_index),
            I32Const { value } => width((*value as u32) << 1),
            I64Const { value } => width((*value as u32) << 1),
            If { .. } => 1,
            _ => 0,
        };
        require(reader.original_position() - start == 1 + immediate)?;
    }
    Ok(())
}

pub(super) fn initializers(reader: &mut BinaryReader<'_>) -> Result<()> {
    // Mutable i64 fuel, mutable i32 scratch, then 511 available nested calls.
    exact(reader, &[0x7e, 1])?;
    expect(reader, &[I64Const { value: 0 }, End])?;
    exact(reader, &[0x7f, 1])?;
    expect(reader, &[I32Const { value: 0 }, End])?;
    exact(reader, &[0x7f, 1])?;
    expect(reader, &[I32Const { value: 511 }, End])
}

// At entry to this sequence the stack ends in [fuel, debit]. Every charge
// stores the difference before a signed test. Insufficient fuel traps before
// any of the charged guest operations can execute.
fn debit(reader: &mut BinaryReader<'_>, fuel: u32) -> Result<()> {
    expect(
        reader,
        &[
            I64Sub,
            set(fuel),
            get(fuel),
            I64Const { value: 0 },
            I64LtS,
            TRAP_IF,
            Unreachable,
            End,
        ],
    )
}

pub(super) fn prepayment(reader: &mut BinaryReader<'_>, fuel: u32) -> Result<u32> {
    expect(reader, &[get(fuel)])?;
    let start = reader.original_position();
    let I64Const { value } = reader.read_operator()? else {
        return Err(INVALID);
    };
    // Up to 64 original operations and ceil(4096 declared locals / 8).
    require((1..=576).contains(&value))?;
    let units = value as u32;
    require(reader.original_position() - start == 1 + width(units << 1))?;
    debit(reader, fuel)?;
    Ok(units)
}

pub(super) fn enter_call(reader: &mut BinaryReader<'_>, fuel: u32) -> Result<()> {
    let depth = fuel + 2;
    expect(
        reader,
        &[
            get(depth),
            I32Eqz,
            TRAP_IF,
            Unreachable,
            End,
            get(depth),
            I32Const { value: 1 },
            I32Sub,
            set(depth),
        ],
    )
}

pub(super) fn leave_call(reader: &mut BinaryReader<'_>, fuel: u32) -> Result<()> {
    let depth = fuel + 2;
    expect(
        reader,
        &[get(depth), I32Const { value: 1 }, I32Add, set(depth)],
    )
}

pub(super) enum Unit {
    Byte,
    Page,
    Reference,
}

// A variable-length operation consumes an i32 length on top of its operands.
// Preserve the other operands and restore that exact length for the guest.
// The widest debit, u32::MAX << 14, cannot overflow positive i64 fuel math.
pub(super) fn bulk(reader: &mut BinaryReader<'_>, fuel: u32, unit: Unit) -> Result<()> {
    let scratch = fuel + 1;
    expect(
        reader,
        &[set(scratch), get(fuel), get(scratch), I64ExtendI32U],
    )?;
    match unit {
        Unit::Byte => expect(
            reader,
            &[
                I64Const { value: 3 },
                I64Add,
                I64Const { value: 2 },
                I64ShrU,
            ],
        )?,
        Unit::Page => expect(reader, &[I64Const { value: 14 }, I64Shl])?,
        Unit::Reference => expect(reader, &[I64Const { value: 1 }, I64Shl])?,
    }
    debit(reader, fuel)?;
    expect(reader, &[get(scratch)])
}
