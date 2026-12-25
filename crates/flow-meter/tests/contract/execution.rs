use super::*;

const SIGNAL: &[u8] = &[1, 0, 0, 0, 0xf6, 0, 0, 0, 0xaa];
const VERSION: &str = "i32.const 65536)";
const REGION: &str = "(select (i64.const 0x20018_00030018)";

fn work(data: &[u8]) -> Vec<u8> {
    let mut input = Vec::new();
    input.extend_from_slice(&321u64.to_le_bytes());
    input.extend_from_slice(&512u32.to_le_bytes());
    input.extend_from_slice(&1u32.to_le_bytes());
    input.extend_from_slice(&(data.len() as u32).to_le_bytes());
    input.extend_from_slice(&(data.len() as u32).to_le_bytes());
    input.extend_from_slice(&[0xa0, 0, 0, 0, 0, 0, 0, 0]);
    input.extend_from_slice(data);
    input
}

fn fail(guest: &mut Processor, op: u32, input: &[u8], error: Error) {
    assert_eq!(guest.call(op, input), Err(error));
    assert_eq!(guest.call(9, &[]), Err(Error::State));
}

#[test]
fn independent_guest_echoes_binary_and_control_data_with_canonical_headers() {
    let mut guest = active(SOURCE);
    assert_eq!(guest.call(5, SIGNAL).unwrap(), SIGNAL);
    for size in [0, 4096, 65536] {
        let data: Vec<u8> = (0..size).map(|i| (i * 13 + 19) as u8).collect();
        assert_eq!(guest.call(3, &work(&data)).unwrap(), data);
    }
    assert_eq!(guest.call(9, &[]).unwrap(), &[] as &[u8]);
    fail(&mut guest, 1, OPEN, Error::State);
}

#[test]
fn rejects_aliasing_wrapped_out_of_range_oversized_and_unaligned_spans() {
    for output in [
        "0x20018_00010000",
        "0x20018_00030010",
        "0x20018_fffffff8",
        "0x20018_00050000",
        "0x20018_00030019",
        "0x0_00030018",
        "0xffffffff_00030018",
    ] {
        let source = replace(SOURCE, "0x20018_00030018", output);
        assert!(matches!(instance(&source), Err(Error::Bounds)));
    }
    let tiny = replace(SOURCE, "0x20018_00010000", "0x1_00010000");
    let mut guest = instance(&tiny).unwrap();
    assert_eq!(guest.max_bytes(), 0);
    fail(&mut guest, 1, OPEN, Error::Bounds);
}

#[test]
fn checks_regions_before_and_after_every_call() {
    let source = extra("(global $moved (mut i64) (i64.const 0))");
    let source = replace(
        &source,
        "(local.get $kind)))",
        "(local.get $kind)) global.get $moved i64.add)",
    );
    let after = on_call(&source, "(global.set $moved (i64.const 8))");
    fail(&mut instance(&after).unwrap(), 1, OPEN, Error::Bounds);
    let unstable = replace(
        &source,
        "i64.add)",
        "i64.add (global.set $moved (i64.const 8)))",
    );
    assert!(matches!(instance(&unstable), Err(Error::Bounds)));
    let counter = replace(
        &source,
        "(module",
        "(module (global $queries (mut i32) (i32.const 0))",
    );
    let before = replace(
        &counter,
        "i64.add)",
        r#"i64.add
        (global.set $queries (i32.add (global.get $queries) (i32.const 1)))
        (if (i32.eq (global.get $queries) (i32.const 4))
          (then (global.set $moved (i64.const 8)))))"#,
    );
    fail(&mut instance(&before).unwrap(), 1, OPEN, Error::Bounds);
}

#[test]
fn meters_setup_and_traps_unsound_initialization() {
    let loop_forever = "(loop br 0)";
    let version = replace(SOURCE, VERSION, &format!("{loop_forever} {VERSION}"));
    let region = replace(SOURCE, REGION, &format!("{loop_forever} {REGION}"));
    for source in [version, region] {
        assert!(matches!(instance(&source), Err(Error::Fuel)));
    }
    let recursive = extra("(func $recurse call $recurse)");
    let recursive = replace(&recursive, VERSION, &format!("call $recurse {VERSION}"));
    assert!(matches!(instance(&recursive), Err(Error::Trap)));
    let wrong = replace(SOURCE, VERSION, "i32.const 0)");
    assert!(matches!(instance(&wrong), Err(Error::InvalidModule(_))));
    assert!(matches!(
        instance(&extra(r#"(data (i32.const -1) "x")"#)),
        Err(Error::Trap)
    ));
}

#[test]
fn exhausts_fuel_on_loops_and_bulk_operations_without_poisoning_siblings() {
    let mut sibling = active(SOURCE);
    let loop_forever = on_call(SOURCE, "(loop br 0)");
    fail(&mut instance(&loop_forever).unwrap(), 1, OPEN, Error::Fuel);
    let copy_loop = r#"
        (if (i32.ne (local.get $op) (i32.const 1))
          (then
            (loop
              (memory.copy (i32.const 0) (i32.const 1) (i32.const 393215))
              (local.set $size (i32.add (local.get $size) (i32.const 1)))
              (br_if 0 (i32.lt_u (local.get $size) (i32.const 150))))))"#;
    let bulk = on_call(SOURCE, copy_loop);
    for (op, input) in [(3, work(&[]).as_slice()), (5, SIGNAL), (9, &[])] {
        fail(&mut active(&bulk), op, input, Error::Fuel);
    }
    assert_eq!(sibling.call(5, SIGNAL).unwrap(), SIGNAL);
    let bad = on_call(SOURCE, "unreachable");
    fail(&mut instance(&bad).unwrap(), 1, OPEN, Error::Trap);
    assert_eq!(sibling.call(3, &work(b"ok")).unwrap(), b"ok");
}

#[test]
fn fixed_memory_growth_fails_and_initialization_checks_version() {
    let source = replace(
        SOURCE,
        VERSION,
        "(if (i32.ne (memory.grow (i32.const 1)) (i32.const -1)) (then unreachable)) i32.const 65536)",
    );
    assert_eq!(active(&source).max_bytes(), 65536);
}

#[test]
fn maps_guest_codes_and_rejects_unknown_status() {
    for (code, error) in [
        (-1, Error::UnsupportedConfiguration),
        (-2, Error::InvalidInput),
        (-3, Error::InsufficientSpace),
        (-4, Error::GuestFailure),
        (-5, Error::Trap),
        (i32::MIN, Error::Trap),
    ] {
        let source = on_call(SOURCE, &format!("(return (i32.const {code}))"));
        fail(&mut instance(&source).unwrap(), 1, OPEN, error);
    }
    for (index, error) in [
        Error::UnsupportedConfiguration,
        Error::InvalidInput,
        Error::InsufficientSpace,
        Error::GuestFailure,
        Error::InvalidModule("invalid"),
        Error::Bounds,
        Error::Trap,
        Error::Fuel,
        Error::State,
    ]
    .into_iter()
    .enumerate()
    {
        assert_eq!(error.code(), -(index as i32 + 1));
        assert!(!error.to_string().is_empty());
    }
}

#[test]
fn rejects_call_order_and_invalid_framing_before_dispatch() {
    fail(&mut instance(SOURCE).unwrap(), 3, &work(&[]), Error::State);
    fail(&mut active(SOURCE), 1, OPEN, Error::State);
    fail(&mut active(SOURCE), 2, &[], Error::State);
    fail(&mut instance(SOURCE).unwrap(), 1, &[], Error::Bounds);
    fail(&mut active(SOURCE), 9, &[0], Error::Bounds);
    for invalid in [
        &[][..],
        &[0; 8],
        &[0xff; 8],
        &[1, 0, 0, 0, 0xa0],
        &[1, 0, 0, 0, 0xa0, 1, 0, 0],
    ] {
        fail(&mut active(SOURCE), 5, invalid, Error::Bounds);
    }
    for (offset, number) in [
        (4, u32::MAX),
        (8, 0),
        (12, u32::MAX),
        (16, u32::MAX),
        (16, 5),
        (20, u32::MAX),
        (20, 200_000),
        (24, 0xff00),
    ] {
        let mut invalid = work(b"abc");
        invalid[offset..offset + 4].copy_from_slice(&number.to_le_bytes());
        fail(&mut active(SOURCE), 3, &invalid, Error::Bounds);
    }
    fail(&mut active(SOURCE), 3, &[0; 23], Error::Bounds);
}

#[test]
fn checks_every_reply_before_releasing_bytes() {
    for status in [0, 65537, 131097, i32::MAX] {
        let source = on_call(SOURCE, &format!("(return (i32.const {status}))"));
        fail(&mut instance(&source).unwrap(), 1, OPEN, Error::Bounds);
    }
    let mut mismatch = work(b"abcd");
    mismatch[20] -= 1;
    fail(&mut active(SOURCE), 3, &mismatch, Error::Bounds);
    let malformed = on_call(
        SOURCE,
        "(if (i32.ne (local.get $op) (i32.const 1)) (then (return (i32.const 2))))",
    );
    fail(&mut active(&malformed), 5, SIGNAL, Error::Bounds);
    fail(&mut active(&malformed), 9, &[], Error::Bounds);
    let silent = on_call(
        SOURCE,
        "(if (i32.eq (local.get $op) (i32.const 5)) (then (return (i32.const 0))))",
    );
    assert!(active(&silent).call(5, SIGNAL).unwrap().is_empty());
}

#[test]
fn allows_passive_data_with_bounded_bulk_initialization() {
    let source = extra(r#"(data $payload "copy")"#);
    let load = r#"
        (if (i32.eq (local.get $op) (i32.const 1))
          (then
            (memory.init $payload (i32.const 4096) (i32.const 0) (i32.const 4))
            (data.drop $payload)))
        (if (i32.ne (i32.load8_u (i32.const 4096)) (i32.const 99))
          (then unreachable))"#;
    assert_eq!(
        active(&on_call(&source, load)).call(5, SIGNAL).unwrap(),
        SIGNAL
    );
}

fn bulk_work(repetitions: u32) -> Processor {
    // Each pass burns 16,384 units in memory.fill alone. The filled page is
    // disjoint from the request and from this fixture's small reply.
    let code = format!(
        r#"
        (if (i32.eq (local.get $op) (i32.const 3))
          (then
            (loop
              (memory.fill (i32.const 327680) (i32.const 0) (i32.const 65536))
              (local.set $size (i32.add (local.get $size) (i32.const 1)))
              (br_if 0 (i32.lt_u (local.get $size) (i32.const {repetitions}))))))"#
    );
    active(&on_call(SOURCE, &code))
}

#[test]
fn work_scales_with_host_ticks_and_has_a_hard_ceiling() {
    let packet = |count: u32| {
        let mut bytes = work(b"echo");
        bytes[8..12].copy_from_slice(&count.to_le_bytes());
        bytes
    };
    // Small work still has a fixed base allowance. Work above that allowance
    // must fit its admitted tick count, independent of earlier calls.
    assert_eq!(bulk_work(400).call(3, &packet(1)).unwrap(), b"echo");
    fail(&mut bulk_work(500), 3, &packet(1), Error::Fuel);
    assert_eq!(bulk_work(600).call(3, &packet(512)).unwrap(), b"echo");
    let mut guest = bulk_work(1000);
    assert_eq!(guest.call(3, &packet(1024)).unwrap(), b"echo");
    fail(&mut guest, 3, &packet(512), Error::Fuel);
    fail(&mut bulk_work(6000), 3, &packet(u32::MAX), Error::Fuel);
}
