//! Add stack-neutral probes to the instruction stream of a textual guest.
//! Exported globals live outside the guest's data, state and ABI mailboxes.
use std::{collections::BTreeSet, env, fmt::Write, fs};

use wast::{
    Wat,
    core::{Expression, FuncKind, Instruction, ModuleField, ModuleKind},
    parser::{ParseBuffer, parse},
    token::Index,
};

fn trace(body: &mut Expression, source: &str, base: u32, lines: &mut BTreeSet<u32>) {
    assert!(body.branch_hints.is_empty());
    let spans = body.instr_spans.take().expect("instruction positions");
    let ops = std::mem::take(&mut body.instrs);
    assert_eq!(spans.len(), ops.len());
    let mut result = Vec::new();
    for (op, span) in ops.into_vec().into_iter().zip(spans.into_vec()) {
        // Structural delimiters and implicit ends are not source actions.
        if !matches!(op, Instruction::Else(_) | Instruction::End(_)) {
            let line = u32::try_from(span.linecol_in(source).0).unwrap();
            lines.insert(line + 1);
            result.push(Instruction::I32Const(1));
            result.push(Instruction::GlobalSet(Index::Num(base + line, span)));
        }
        result.push(op);
    }
    body.instrs = result.into_boxed_slice();
}

fn instrument(source: &str) -> (Vec<u8>, BTreeSet<u32>) {
    let count = source.lines().count();
    let mut text = source
        .trim_end()
        .strip_suffix(')')
        .expect("module")
        .to_owned();
    for n in 1..=count {
        writeln!(
            text,
            "(global (export \"__line_{n}\") (mut i32) (i32.const 0))"
        )
        .unwrap();
    }
    text.push(')');
    let mut buffer = ParseBuffer::new(&text).unwrap();
    buffer.track_instr_spans(true);
    let Wat::Module(mut module) = parse(&buffer).unwrap() else {
        panic!("expected a module")
    };
    let ModuleKind::Text(fields) = &mut module.kind else {
        panic!("expected text")
    };
    let globals = fields
        .iter()
        .filter(|f| matches!(f, ModuleField::Global(_)))
        .count();
    let base = u32::try_from(globals - count).unwrap();
    let mut lines = BTreeSet::new();
    for field in fields {
        assert!(!matches!(field, ModuleField::Import(_)));
        if let ModuleField::Func(function) = field {
            let FuncKind::Inline { expression, .. } = &mut function.kind else {
                panic!("import")
            };
            trace(expression, source, base, &mut lines);
        }
    }
    (module.encode().unwrap(), lines)
}

fn main() {
    let mut args = env::args_os().skip(1);
    let source = fs::read_to_string(args.next().unwrap()).unwrap();
    let (binary, lines) = instrument(&source);
    fs::write(args.next().unwrap(), binary).unwrap();
    for line in lines {
        println!("{line}");
    }
}
