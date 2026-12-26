//! Compile the independent guest with the reference text assembler.

#[test]
fn assemble_fixture() {
    let source = include_str!("../../wat/histogram.wat");
    let bytes = wat::parse_str(source).unwrap();
    assert!(bytes.starts_with(b"\0asm\x01\0\0\0"));
    assert!(bytes.windows(15).any(|s| s == b"flow.descriptor"));
    let descriptor =
        br#"{"abi":65536,"profile":"flow.histogram/1","name":"Histogram","role":"analysis"}"#;
    assert_eq!(
        bytes
            .windows(descriptor.len())
            .filter(|s| *s == descriptor)
            .count(),
        1
    );
}
