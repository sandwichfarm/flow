use super::*;

fn stage(bytes: &[u8]) -> usize {
    BRIDGE.with_borrow_mut(|b| b.buffer[..bytes.len()].copy_from_slice(bytes));
    bytes.len()
}

fn setup() -> usize {
    BRIDGE.with_borrow_mut(|b| *b = Bridge::new());
    let module = wat::parse_str(include_str!("../../tests/fixtures/copy.wat")).unwrap();
    stage(&module)
}

#[test]
fn metered_bridge_uses_only_the_staging_buffer() {
    let len = setup();
    let pointer = meter_buffer();
    let size = meter_load(len, 0);
    let descriptor = br#"{"abi":65536,"profile":"test.copy/1","name":"Copy","role":"transform"}"#;
    assert_eq!(size as usize, descriptor.len());
    BRIDGE.with_borrow(|b| assert_eq!(&b.buffer[..descriptor.len()], descriptor));
    assert_eq!(meter_memory_bytes(), 6 * 65536);
    assert_eq!(meter_max_bytes(), 65536);
    assert_eq!(meter_call(1, stage(&[0xa0])), 52);
    let signal = [1, 0, 0, 0, 0xf6, 0, 0, 0, 7, 8, 9];
    assert_eq!(meter_call(5, stage(&signal)), signal.len() as i32);
    BRIDGE.with_borrow(|b| assert_eq!(&b.buffer[..signal.len()], &signal));
    assert_eq!(meter_buffer(), pointer);
    assert_eq!(meter_call(9, 0), 0);
    assert_eq!(meter_call(1, 1), -9);
    assert_eq!(meter_max_bytes(), 0);
}

#[test]
fn direct_preflight_never_instantiates_the_guest() {
    assert!(meter_load(setup(), 1) > 0);
    assert_eq!(meter_memory_bytes(), 6 * 65536);
    assert_eq!(meter_max_bytes(), 0);
    assert_eq!(meter_call(1, 1), -9);
}

#[test]
fn bridge_aborts_on_reuse_bad_modes_and_oversized_slices() {
    assert_eq!(meter_load(setup(), 3), -9);
    assert_eq!(meter_load(setup() + MAX_REGION, 0), -6);
    assert!(meter_load(setup(), 0) > 0);
    assert_eq!(meter_load(0, 0), -9);
    assert_eq!(meter_memory_bytes(), 0);
    assert!(meter_load(setup(), 0) > 0);
    assert_eq!(meter_call(1, usize::MAX), -6);
    assert_eq!(meter_call(1, 1), -9);
}

#[test]
fn instrumented_mode_exposes_only_the_verified_private_copy() {
    let len = setup();
    assert!(meter_program().is_null());
    assert_eq!(meter_program_len(), 0);
    assert!(meter_load(len, 2) > 0);
    assert!(!meter_program().is_null());
    assert!(meter_program_len() > len);
    assert_eq!(meter_memory_bytes(), 6 * 65536);
    assert_eq!(meter_max_bytes(), 0);
    assert_eq!(meter_call(1, 0), -9);
    assert!(meter_program().is_null());
    assert_eq!(meter_program_len(), 0);
}
