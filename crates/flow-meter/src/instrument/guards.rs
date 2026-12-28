use super::unsigned;
use wasmparser::Operator;

const GET: u8 = 0x23;
const SET: u8 = 0x24;
const I32_CONST: u8 = 0x41;
const I64_CONST: u8 = 0x42;
const TRAP_IF: &[u8] = &[0x04, 0x40, 0x00, 0x0b]; // if [] unreachable end

/// These templates do not branch across guest instructions. A trap is fatal,
/// so a failed call cannot leave a depth balance for another invocation.
pub(super) struct Guards {
    fuel: u32,
    enter: Vec<u8>,
    leave: Vec<u8>,
    bytes: Vec<u8>,
    pages: Vec<u8>,
    elements: Vec<u8>,
}

impl Guards {
    pub fn new(fuel: u32) -> Self {
        let depth = fuel + 2;
        let mut enter = Vec::new();
        global(&mut enter, GET, depth);
        enter.push(0x45); // i32.eqz
        enter.extend_from_slice(TRAP_IF);
        adjust(&mut enter, depth, 0x6b); // i32.sub
        let mut leave = Vec::new();
        adjust(&mut leave, depth, 0x6a); // i32.add
        Self {
            fuel,
            enter,
            leave,
            // Charge ceil(bytes / 4), pages * 16384 or elements * 2.
            bytes: dynamic(fuel, &[I64_CONST, 3, 0x7c, I64_CONST, 2, 0x88]),
            pages: dynamic(fuel, &[I64_CONST, 14, 0x86]),
            elements: dynamic(fuel, &[I64_CONST, 1, 0x86]),
        }
    }

    pub fn prepay(&self, out: &mut Vec<u8>, cost: u32) {
        global(out, GET, self.fuel);
        out.push(I64_CONST);
        // Positive signed LEB128. Each chunk costs at most 64 instructions
        // plus 512 units for initializing up to 4096 declared locals.
        if cost >= 64 {
            out.push(cost as u8 | 0x80);
            out.push((cost >> 7) as u8);
        } else {
            out.push(cost as u8);
        }
        debit(out, self.fuel);
    }

    pub fn insert(&self, out: &mut Vec<u8>, op: &Operator<'_>, original: &[u8]) {
        use Operator::*;
        match op {
            Call { .. } | CallIndirect { .. } => {
                out.extend_from_slice(&self.enter);
                out.extend_from_slice(original);
                out.extend_from_slice(&self.leave);
                return;
            }
            MemoryCopy { .. } | MemoryInit { .. } | MemoryFill { .. } => {
                out.extend_from_slice(&self.bytes);
            }
            MemoryGrow { .. } => out.extend_from_slice(&self.pages),
            TableCopy { .. } | TableInit { .. } | TableFill { .. } | TableGrow { .. } => {
                out.extend_from_slice(&self.elements);
            }
            _ => {}
        }
        out.extend_from_slice(original);
    }
}

fn global(out: &mut Vec<u8>, opcode: u8, index: u32) {
    out.push(opcode);
    unsigned(out, index);
}

fn adjust(out: &mut Vec<u8>, index: u32, op: u8) {
    global(out, GET, index);
    out.extend_from_slice(&[I32_CONST, 1, op]);
    global(out, SET, index);
}

fn debit(out: &mut Vec<u8>, fuel: u32) {
    out.push(0x7d); // i64.sub
    global(out, SET, fuel);
    global(out, GET, fuel);
    out.extend_from_slice(&[I64_CONST, 0, 0x53]); // i64.lt_s
    out.extend_from_slice(TRAP_IF);
}

/// Every admitted bulk length is the top i32 operand. Preserve it in a
/// private global for the duration of a straight-line, callback-free guard.
fn dynamic(fuel: u32, scale: &[u8]) -> Vec<u8> {
    let scratch = fuel + 1;
    let mut out = Vec::new();
    global(&mut out, SET, scratch);
    global(&mut out, GET, fuel);
    global(&mut out, GET, scratch);
    out.push(0xad); // i64.extend_i32_u
    out.extend_from_slice(scale);
    debit(&mut out, fuel);
    global(&mut out, GET, scratch);
    out
}

pub(super) fn terminates_chunk(op: &Operator<'_>) -> bool {
    use Operator::*;
    matches!(
        op,
        Block { .. }
            | Loop { .. }
            | If { .. }
            | Else
            | End
            | Br { .. }
            | BrIf { .. }
            | BrTable { .. }
            | Return
            | Unreachable
    )
}
