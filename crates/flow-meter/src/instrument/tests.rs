use crate::{Error, admit};
use wasmi::{Config, Engine, Instance, Module, Store, Val};

const SOURCE: &str = include_str!("../../tests/fixtures/copy.wat");

fn module(fields: &str, body: &str) -> Vec<u8> {
    let source = SOURCE
        .replace("(module", &format!("(module {fields}"))
        .replace("i32.const 65536)", &format!("{body} i32.const 65536)"));
    wat::parse_str(source).unwrap()
}

// A second fuel counter bounds the test harness if the generated guest is
// incorrect. The observed balance always comes from the inserted counter.
fn run(fields: &str, body: &str, allowance: i64) -> (bool, i64) {
    let binary = module(fields, body);
    let program = admit(&binary).unwrap().program().unwrap();
    let mut config = Config::default();
    config.consume_fuel(true).set_max_recursion_depth(1024);
    let engine = Engine::new(&config);
    let mut store = Store::new(&engine, ());
    store.set_fuel(1_000_000).unwrap();
    let module = Module::new(&engine, &program).unwrap();
    let instance = Instance::new(&mut store, &module, &[]).unwrap();
    let fuel = instance.get_global(&store, "__flow_fuel").unwrap();
    assert_eq!(fuel.get(&store).i64(), Some(0));
    fuel.set(&mut store, Val::I64(allowance)).unwrap();
    let version = instance
        .get_typed_func::<(), i32>(&store, "flow_version")
        .unwrap();
    let status = version.call(&mut store, ());
    if let Ok(value) = status {
        assert_eq!(value, 65536);
    }
    (status.is_ok(), fuel.get(&store).i64().unwrap())
}

#[test]
fn prepays_only_the_reached_runs_including_local_setup() {
    assert_eq!(run("", "", 2), (true, 0));
    assert_eq!(run("", "", 1), (false, -1));
    let body = format!("(local {}) {}", "i32 ".repeat(4096), "nop ".repeat(128));
    assert_eq!(run("", &body, 642), (true, 0));
    assert_eq!(run("", &body, 575), (false, -1));
    let early = format!("i32.const 65536 return {}", "nop ".repeat(128));
    assert_eq!(run("", &early, 2), (true, 0));
    let globals = "(global (mut i32) (i32.const 42))".repeat(256);
    let body = "global.get 255 i32.const 1 i32.add global.set 255";
    assert_eq!(run(&globals, body, 6), (true, 0));
}

#[test]
fn prepayment_survives_nested_control_flow_and_backward_branches() {
    for body in [
        "(loop br 0)",
        "(loop i32.const 1 br_if 0)",
        "(block (loop i32.const 0 br_table 0 1))",
        "(loop (if (i32.const 1) (then br 1)))",
        "(loop (if (i32.const 0) (then unreachable) (else br 1)))",
    ] {
        let (ok, fuel) = run("", body, 100);
        assert!(!ok && fuel < 0);
    }
    let body = "(block (result i32) i32.const 65536 br 0) return";
    assert_eq!(run("", body, 4), (true, 0));
}

#[test]
fn depth_guards_cover_direct_and_indirect_recursion_and_restore_after_returns() {
    let recursive = "(func $recurse call $recurse)";
    let (ok, fuel) = run(recursive, "call $recurse", 10_000);
    assert!(!ok);
    // The top-level chunk pays for 3 operations. Each of the 511 nested
    // calls enters a chunk with exactly two operations.
    assert_eq!(fuel, 10_000 - 3 - 511 * 2);
    let indirect = "(type $sig (func)) (table 1 1 funcref) (elem (i32.const 0) func $recurse)
        (func $recurse i32.const 0 call_indirect (type $sig))";
    assert_eq!(
        run(indirect, "call $recurse", 10_000),
        (false, 10_000 - 3 - 511 * 3)
    );
    let calls = "call $done ".repeat(600);
    assert_eq!(run("(func $done return)", &calls, 1202), (true, 0));
}

#[test]
fn charges_bulk_lengths_and_preserves_every_original_operand() {
    let fields = r#"(data $bytes "abcdefgh") (func $f) (table 16 16 funcref)
        (elem $refs func $f $f $f $f $f $f $f $f)"#;
    let cases = [
        ("i32.const 16 i32.const 32 i32.const N memory.copy", 2),
        ("i32.const 16 i32.const 42 i32.const N memory.fill", 2),
        ("i32.const 16 i32.const 0 i32.const N memory.init $bytes", 2),
        ("i32.const N memory.grow drop", 7 * 16384),
        ("i32.const 0 i32.const 8 i32.const N table.copy", 14),
        ("i32.const 0 ref.null func i32.const N table.fill", 14),
        ("i32.const 0 i32.const 0 i32.const N table.init $refs", 14),
        ("ref.null func i32.const N table.grow drop", 14),
    ];
    for (body, extra) in cases {
        let (empty_ok, empty) = run(fields, &body.replace('N', "0"), 500_000);
        let (full_ok, full) = run(fields, &body.replace('N', "7"), 500_000);
        assert!(empty_ok && full_ok, "{body}");
        assert_eq!(empty - full, extra, "{body}");
    }
    let copy = "i32.const 16 i32.const 0 i32.const 7 memory.init $bytes
        (if (i32.ne (i32.load8_u (i32.const 22)) (i32.const 103)) (then unreachable))";
    assert!(run(fields, copy, 50).0);
    let overflow = run("", "i32.const -1 memory.grow drop", 96_000_000);
    assert_eq!(
        overflow,
        (false, 96_000_000 - 5 - i64::from(u32::MAX) * 16384)
    );
}

#[test]
fn original_program_cannot_name_the_appended_globals() {
    for body in [
        "global.get 0 drop",
        "i64.const 40 global.set 0",
        "global.get 2 drop",
    ] {
        assert!(matches!(
            admit(&module("", body)),
            Err(Error::InvalidModule(_))
        ));
    }
    let globals = r#"(global (export "__flow_fuel") (mut i64) (i64.const 0))"#;
    assert!(admit(&module(globals, "")).is_err());
}

#[test]
fn rejects_admitted_code_that_would_exceed_the_execution_copy_ceiling() {
    // Every unreachable terminates a prepaid run. Assemble the cold bodies
    // directly to avoid building an enormous text fixture in the test VM.
    let binary = module(&"(func)".repeat(8), "");
    let mut expanded = binary[..8].to_vec();
    let mut reader = wasmparser::BinaryReader::new(&binary[8..], 8);
    while !reader.eof() {
        let id = reader.read_u8().unwrap();
        let size = reader.read_var_u32().unwrap() as usize;
        let section = reader.read_bytes(size).unwrap();
        expanded.push(id);
        if id != 10 {
            super::unsigned(&mut expanded, size as u32);
            expanded.extend_from_slice(section);
            continue;
        }
        let mut code = vec![11];
        assert_eq!(section[0], 11);
        for index in 0..8 {
            let at = 1 + index * 3;
            assert_eq!(section[at..at + 3], [2, 0, 0x0b]);
            super::unsigned(&mut code, 128_002);
            code.resize(code.len() + 128_001, 0);
            code.push(0x0b);
        }
        code.extend_from_slice(&section[25..]);
        super::unsigned(&mut expanded, code.len() as u32);
        expanded.extend_from_slice(&code);
    }
    let admitted = admit(&expanded).unwrap();
    assert_eq!(admitted.program(), Err(Error::Bounds));
}
