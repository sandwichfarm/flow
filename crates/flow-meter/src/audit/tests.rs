//! Independently assembled text fixtures. Costs and control-flow boundaries
//! are spelled out at the call sites. No test invokes the transformation.

use super::{INVALID, MAGIC, verify};

const DEBIT: &str = "i64.sub global.set F global.get F i64.const 0 i64.lt_s if unreachable end";
const ENTER: &str = "global.get D i32.eqz if unreachable end
                     global.get D i32.const 1 i32.sub global.set D";
const LEAVE: &str = "global.get D i32.const 1 i32.add global.set D";
const BYTES: &str = "i64.const 3 i64.add i64.const 2 i64.shr_u";
const PAGES: &str = "i64.const 14 i64.shl";
const REFS: &str = "i64.const 1 i64.shl";

fn pay(amount: i32) -> String {
    format!("global.get F i64.const {amount} {DEBIT}")
}

fn bulk(scale: &str) -> String {
    format!("global.set S global.get F global.get S i64.extend_i32_u {scale} {DEBIT} global.get S")
}

fn specimen(count: usize, code: &str, instrumented: bool) -> Vec<u8> {
    let locals = "(global (mut i32) (i32.const 7))".repeat(count);
    let mut extra = "";
    let mut export = "";
    let mut version = String::new();
    let mut region = String::new();
    if instrumented {
        extra = "(global (mut i64) (i64.const 0))
                 (global (mut i32) (i32.const 0))
                 (global (mut i32) (i32.const 511))";
        export = r#"(export "__flow_fuel" (global F))"#;
        version = pay(2);
        region = pay(5);
    }
    let text = format!(
        r#"
        (module
            (@custom "flow.descriptor"
              "{{\"abi\":65536,\"profile\":\"test.audit/1\",\"name\":\"Probe\",\"role\":\"test\"}}")
            (type (func (result i32)))
            (memory (export "memory") 5 5)
            (table 1 1 funcref)
            {locals} {extra}
            (func (export "flow_version") (type 0) {version} i32.const 65536)
            (func (export "flow_region") (param i32) (result i64)
                {region} i64.const 0x00020018_00024000 i64.const 0x00020018_00001000 local.get 0 select)
            (func (export "flow_call") (param i32 i32) (result i32) {code})
            {export}
            (elem (i32.const 0) func 0)
            (data "abc"))
    "#
    );
    let text = text
        .replace(" F", &format!(" {count}"))
        .replace(" S", &format!(" {}", count + 1))
        .replace(" D", &format!(" {}", count + 2));
    wat::parse_str(text).unwrap()
}

// A valid Wasm program can still be an invalid transformation.
fn valid_module(bytes: &[u8]) {
    wasmi::Module::new(&wasmi::Engine::default(), bytes).unwrap();
}

fn accepted(original: &[u8], program: &[u8]) {
    valid_module(original);
    valid_module(program);
    assert_eq!(verify(original, program), Ok(()));
}

fn rejected(original: &[u8], program: &[u8]) {
    assert_eq!(verify(original, program), Err(INVALID));
}

fn altered(bytes: &[u8], pattern: &[u8], replacement: &[u8]) -> Vec<u8> {
    assert_eq!(pattern.len(), replacement.len());
    let offset = bytes
        .windows(pattern.len())
        .rposition(|w| w == pattern)
        .unwrap();
    let mut changed = bytes.to_vec();
    changed[offset..offset + pattern.len()].copy_from_slice(replacement);
    changed
}

#[test]
fn original_sections_and_private_global_identity_are_binding() {
    for count in [0, 1, 125, 127, 128, 256] {
        let before = specimen(count, "i32.const 0", false);
        let after = specimen(count, &format!("{} i32.const 0", pay(2)), true);
        accepted(&before, &after);
        rejected(&before, &before);
        for (pattern, replacement) in [
            (&b"Probe"[..], &b"probe"[..]),
            (b"abc", b"xyz"),
            (b"flow_call", b"flow_cAll"),
            (b"__flow_fuel", b"__flow_fueL"),
            (&[0x41, 0xff, 0x03, 0x0b], &[0x41, 0xfe, 0x03, 0x0b]),
            (&[0x41, 0, 0x0b], &[0x41, 1, 0x0b]),
        ] {
            let change = altered(&after, pattern, replacement);
            valid_module(&change);
            rejected(&before, &change);
        }
    }
}

#[test]
fn original_global_indices_and_locals_must_stay_unchanged() {
    let original = "(local i32) global.get 0 local.tee 2";
    let before = specimen(1, original, false);
    let paid = pay(4);
    let text = format!("(local i32) {paid} global.get 0 local.tee 2");
    let after = specimen(1, &text, true);
    accepted(&before, &after);
    for changed in [
        text.replace("local i32", "local i32 i32"),
        text.replace("global.get 0", "global.get 2"),
        text.replace("global.get F", "global.get 1")
            .replace("global.set F", "global.set 1")
            .replace("i64.lt_s", "i64.lt_u"),
    ] {
        let bytes = specimen(1, &changed, true);
        valid_module(&bytes);
        rejected(&before, &bytes);
    }
    for change in [
        altered(&after, &[0x41, 7, 0x0b], &[0x41, 6, 0x0b]),
        altered(&after, b"__flow_fuel\x03\x01", b"__flow_fuel\x03\x02"),
        altered(&after, &[0x7e, 1, 0x42, 0, 0x0b], &[0x7e, 1, 0x42, 1, 0x0b]),
    ] {
        valid_module(&change);
        rejected(&before, &change);
    }
}

#[test]
fn loop_reentry_branches_and_fallthrough_need_their_own_charge() {
    let locals = "(local i32 i64 i32 i32 i32 i32 i32 i32 i32)";
    let original = format!("{locals} block loop i32.const 0 br_if 0 br 1 end end i32.const 0");
    let before = specimen(0, &original, false);
    let (a, b, c) = (pay(1), pay(2), pay(3));
    let correct = format!(
        "{locals} {c} block {a} loop {b} i32.const 0 br_if 0 {a} br 1 {a} end {a} end {b} i32.const 0"
    );
    accepted(&before, &specimen(0, &correct, true));
    for wrong in [
        correct.replacen(&c, &b, 1),
        correct.replace(&format!("loop {b}"), "loop"),
        correct.replace(&format!("br_if 0 {a}"), "br_if 0"),
        correct.replace(&format!("{a} end"), "end"),
        correct.replace("br_if 0", "br_if 1"),
        correct.replace("i64.lt_s", "i64.lt_u"),
        correct.replace("if unreachable end", "if nop end"),
        correct.replace("i64.sub", "i64.add"),
    ] {
        let after = specimen(0, &wrong, true);
        valid_module(&after);
        rejected(&before, &after);
    }
}

#[test]
fn explicit_and_implicit_control_edges_are_checked_even_in_dead_code() {
    let (a, b, c) = (pay(1), pay(2), pay(3));
    for (plain, checked) in [
        (
            "i32.const 1 if nop else nop end i32.const 2",
            format!("{b} i32.const 1 if {b} nop else {b} nop end {b} i32.const 2"),
        ),
        (
            "block i32.const 0 br_table 0 0 end i32.const 1 return unreachable",
            format!(
                "{a} block {b} i32.const 0 br_table 0 0 {a} end {b} i32.const 1 return {a} unreachable {a}"
            ),
        ),
        ("i32.const 0 nop", format!("{c} i32.const 0 nop")),
    ] {
        accepted(&specimen(0, plain, false), &specimen(0, &checked, true));
    }
}

#[test]
fn static_payment_covers_every_operation_and_all_declared_locals() {
    let nops = "nop ".repeat(64);
    let before = specimen(0, &format!("{nops} i32.const 0"), false);
    let correct = format!("{} {nops} {} i32.const 0", pay(64), pay(2));
    accepted(&before, &specimen(0, &correct, true));
    for amount in [-1, 0, 1, 63, 65, 577] {
        rejected(
            &before,
            &specimen(0, &correct.replace(&pay(64), &pay(amount)), true),
        );
    }
    let locals = format!("(local {})", "i32 ".repeat(4096));
    let before = specimen(0, &format!("{locals} {nops} i32.const 0"), false);
    let correct = format!("{locals} {} {nops} {} i32.const 0", pay(576), pay(2));
    accepted(&before, &specimen(0, &correct, true));
    rejected(
        &before,
        &specimen(0, &correct.replace(&pay(576), &pay(64)), true),
    );
}

#[test]
fn direct_and_indirect_calls_enforce_and_restore_depth() {
    let source = "call 0 drop i32.const 0 call_indirect (type 0)";
    let before = specimen(128, source, false);
    let prefix = pay(5);
    let correct = format!(
        "{prefix} {ENTER} call 0 {LEAVE} drop i32.const 0 {ENTER} call_indirect (type 0) {LEAVE}"
    );
    accepted(&before, &specimen(128, &correct, true));
    for wrong in [
        correct.replacen(ENTER, "", 1),
        correct.replace(&format!("{ENTER} call_indirect"), "call_indirect"),
        correct.replacen(LEAVE, "", 1),
        correct.trim_end_matches(LEAVE).to_owned(),
        correct.replace("i32.sub", "i32.add"),
        correct.replace("i32.add", "i32.sub"),
        correct.replace("if unreachable end", "if nop end"),
        correct.replace("global.set D", "global.set S"),
    ] {
        let after = specimen(128, &wrong, true);
        valid_module(&after);
        rejected(&before, &after);
    }
}

#[test]
fn bulk_debits_match_each_operation_and_preserve_guest_length() {
    let range = "i32.const 0 i32.const 0 i32.const 1";
    for (operands, op, scale, result, price) in [
        (range, "memory.copy", BYTES, "i32.const 0", 6),
        (range, "memory.fill", BYTES, "i32.const 0", 6),
        (range, "memory.init 0", BYTES, "i32.const 0", 6),
        ("i32.const 1", "memory.grow", PAGES, "", 3),
        (range, "table.copy", REFS, "i32.const 0", 6),
        (range, "table.init 0", REFS, "i32.const 0", 6),
        (
            "i32.const 0 ref.null func i32.const 1",
            "table.fill",
            REFS,
            "i32.const 0",
            6,
        ),
        ("ref.null func i32.const 1", "table.grow", REFS, "", 4),
    ] {
        let original = format!("{operands} {op} {result}");
        let before = specimen(2, &original, false);
        let debit = bulk(scale);
        let correct = format!("{} {operands} {debit} {op} {result}", pay(price));
        accepted(&before, &specimen(2, &correct, true));
        for wrong in [
            correct.replace(&debit, ""),
            correct.replace(scale, "i64.const 0 i64.mul"),
            correct.replace("i64.extend_i32_u", "i64.extend_i32_s"),
            correct.replace("global.set S", "global.set D"),
            correct.replace("global.get S", "global.get D"),
            correct.replace(&format!("global.get S {op}"), &format!("i32.const 1 {op}")),
        ] {
            let after = specimen(2, &wrong, true);
            valid_module(&after);
            rejected(&before, &after);
        }
    }
    let plain = "data.drop 0 elem.drop 0 table.size";
    accepted(
        &specimen(0, plain, false),
        &specimen(0, &format!("{} {plain}", pay(4)), true),
    );
}

#[test]
fn new_extensions_and_private_guest_indices_fail_closed() {
    // These sources would already fail admission. Guard the audit boundary
    // independently in case the accepted instruction set expands in future.
    for (plain, price) in [
        ("return_call 0", 2),
        ("i32.const 0 i32.const 0 memory.discard i32.const 1", 5),
        ("global.get 2", 2),
        ("i32.const 0 global.set 1 i32.const 0", 4),
    ] {
        let before = specimen(0, plain, false);
        let after = specimen(0, &format!("{} {plain}", pay(price)), true);
        rejected(&before, &after);
    }
}

#[test]
fn structural_mutations_cannot_change_or_append_capabilities() {
    let before = specimen(0, "i32.const 1", false);
    let text = format!("{} i32.const 1", pay(2));
    let after = specimen(0, &text, true);
    for i in 0..after.len() {
        let mut corrupt = after.clone();
        corrupt[i] ^= 1;
        rejected(&before, &corrupt);
        rejected(&before, &after[..i]);
    }
    let mut extra = after.clone();
    extra.extend([0, 1, 0]);
    valid_module(&extra);
    rejected(&before, &extra);
    let read_fuel = text.replacen("i64.const 2", "global.get F", 1);
    let change = specimen(0, &read_fuel, true);
    valid_module(&change);
    rejected(&before, &change);
    for id in [2, 8, 10] {
        let mut bad = MAGIC.to_vec();
        bad.extend([id, 1, 0]);
        rejected(&bad, &after);
    }
    let mut duplicate = before.clone();
    duplicate.extend([7, 1, 0]);
    rejected(&duplicate, &after);
}

// Locate the last function through the streaming parser, independently of
// the binary cursor used by the verifier. These small fixtures use one-byte
// code and body sizes, so a single LEB-padding byte can be added in place.
fn layout(module: &[u8]) -> (usize, std::ops::Range<usize>) {
    use wasmparser::{Parser, Payload};

    let mut code = 0;
    let mut body = 0..0;
    for item in Parser::new(0).parse_all(module) {
        match item.unwrap() {
            Payload::CodeSectionStart { range, .. } => code = range.start,
            Payload::CodeSectionEntry(entry) => body = entry.range(),
            _ => {}
        }
    }
    assert!(code > 0 && body.start > code);
    (code, body)
}

fn padded(module: &[u8], pos: usize, lengths: &[usize]) -> Vec<u8> {
    let mut changed = module.to_vec();
    for &offset in lengths {
        assert!(changed[offset] < 127);
        changed[offset] += 1;
    }
    assert!(changed[pos] < 128);
    changed[pos] |= 128;
    changed.insert(pos + 1, 0);
    valid_module(&changed);
    changed
}

#[test]
fn padded_original_bytes_are_preserved_but_generated_encodings_are_minimal() {
    let before = specimen(0, "(local i32) i32.const 0", false);
    let after = specimen(0, &format!("(local i32) {} i32.const 0", pay(3)), true);
    let (source, old) = layout(&before);
    let (code, body) = layout(&after);
    accepted(&before, &after);
    let sizes = [code - 1, body.start - 1];
    // Noncanonical code length, function count, function length, private
    // global index and i64 debit constant. Each preserves Wasm semantics.
    for bad in [
        padded(&after, code - 1, &[]),
        padded(&after, code, &[code - 1]),
        padded(&after, body.start - 1, &[code - 1]),
        padded(&after, body.start + 4, &sizes),
        padded(&after, body.start + 6, &sizes),
    ] {
        rejected(&before, &bad);
    }
    // A guest may have padded local group counts and immediate operands.
    for (a, b) in [(old.start, body.start), (old.end - 2, body.end - 2)] {
        let linked = padded(&before, a, &[source - 1, old.start - 1]);
        let metered = padded(&after, b, &sizes);
        accepted(&linked, &metered);
        rejected(&linked, &after);
        rejected(&before, &metered);
    }
}
