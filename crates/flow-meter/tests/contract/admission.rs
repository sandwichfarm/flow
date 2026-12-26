use super::*;
use flow_meter::MAX_MODULE_BYTES;

fn descriptor(json: &str) -> Vec<u8> {
    let escaped = |s: &str| s.replace('\\', "\\\\").replace('"', "\\\"");
    compile(&replace(SOURCE, &escaped(DESCRIPTOR), &escaped(json)))
}

fn reject(source: &str) {
    assert!(admit(&compile(source)).is_err(), "unexpected admission");
}

#[test]
fn admits_private_tables_and_rust_linker_markers() {
    let source = extra(
        r#"(table 1 1 funcref)
        (elem (i32.const 0) func 0)
        (global (export "__data_end") i32 (i32.const 0))
        (global (export "__heap_base") i32 (i32.const 0))"#,
    );
    let binary = compile(&source);
    let artifact = admit(&binary).unwrap();
    assert_eq!(artifact.descriptor(), DESCRIPTOR);
    assert_eq!(artifact.memory_bytes(), 6 * 65536);
    assert_eq!(artifact.instantiate().unwrap().max_bytes(), 65536);
}

#[test]
fn rejects_missing_duplicate_noncanonical_and_ambiguous_descriptors() {
    let custom = SOURCE
        .lines()
        .find(|line| line.contains("@custom"))
        .unwrap();
    reject(&replace(SOURCE, custom, ""));
    reject(&extra(custom));
    let binary = compile(SOURCE);
    let start = binary
        .windows(DESCRIPTOR.len())
        .position(|w| w == DESCRIPTOR.as_bytes())
        .unwrap();
    let mut malformed = binary;
    malformed[start] = 0xff;
    assert!(admit(&malformed).is_err());
    for bad in [
        "null",
        "{",
        "[]",
        "{}",
        " {\"abi\":65536}",
        "true",
        &DESCRIPTOR.replace("65536", "65537"),
        &DESCRIPTOR.replace("65536", "65536.0"),
        &DESCRIPTOR.replace("65536", "65536 "),
        &DESCRIPTOR.replace("Copy", "\\u0043opy"),
        &DESCRIPTOR.replace("Copy", ""),
        &DESCRIPTOR.replace("Copy", " \u{feff} "),
        &DESCRIPTOR.replace("Copy", "\\n"),
        &DESCRIPTOR.replace("Copy", &"é".repeat(65)),
        &DESCRIPTOR.replace("transform", &"t".repeat(65)),
        &DESCRIPTOR.replace("test.copy/1", "Test.copy/1"),
        &DESCRIPTOR.replace("test.copy/1", "test.copy/01"),
        &DESCRIPTOR.replace("test.copy/1", "test.copy"),
        &DESCRIPTOR.replace("test.copy/1", "test.copy/1/1"),
        &DESCRIPTOR.replace("test.copy/1", "test$copy/1"),
        &DESCRIPTOR.replace("test.copy/1", &format!("{}/1", "a".repeat(127))),
    ] {
        assert!(admit(&descriptor(bad)).is_err(), "accepted {bad}");
    }
}

#[test]
fn bounds_extension_values_and_rejects_prototype_keys_at_any_depth() {
    let with = |fields: &str| {
        descriptor(&format!(
            "{},{fields}}}",
            &DESCRIPTOR[..DESCRIPTOR.len() - 1]
        ))
    };
    for bad in [
        r#""name":"Another""#,
        r#""extension":{"a":1,"a":2}"#,
        r#""extension":{"constructor":0}"#,
        r#""__proto__":{}"#,
        r#""nested":[{"prototype":[]}]"#,
        r#""extension":9007199254740992"#,
        r#""extension":1.5"#,
        r#""features":["wasi"]"#,
        r#""required":null"#,
        &format!("\"extension\":{}1{}", "[".repeat(24), "]".repeat(24)),
        &format!("\"extension\":\"{}\"", "x".repeat(16384)),
    ] {
        assert!(admit(&with(bad)).is_err());
    }
    let valid = with(r#""features":[],"required":[],"extension":[-9007199254740991,null,true]"#);
    assert!(admit(&valid).is_ok());
}

#[test]
fn denies_other_authorities_unrecognized_exports_and_incorrect_signatures() {
    for declaration in [
        r#"(import "capability" "clock" (func))"#,
        r#"(import "host" "memory" (memory 6 6))"#,
        "(func $boot) (start $boot)",
        r#"(func (export "other"))"#,
        r#"(global (export "__data_end") (mut i32) (i32.const 4))"#,
        r#"(table (export "leak") 1 1 funcref)"#,
        "(func (param v128))",
        "(func (result i32) (f32.const 0))",
        "(func $tail (return_call $tail))",
    ] {
        reject(&extra(declaration));
    }
    for (from, to) in [
        (r#"(export "flow_version")"#, ""),
        (r#"(export "flow_region")"#, r#"(export "region")"#),
        ("(param $len i32)", "(param $len i32) (param i32)"),
        (
            r#"(export "flow_version")"#,
            r#"(export "flow_version") (param i64)"#,
        ),
    ] {
        reject(&replace(SOURCE, from, to));
    }
}

#[test]
fn memory_and_table_reservations_cannot_grow_or_be_shared() {
    for memory in ["6", "6 7", "0 0", "513 513", "6 6 shared", "i64 6 6"] {
        reject(&replace(SOURCE, "6 6", memory));
    }
    for declaration in [
        "(memory 1 1)",
        "(table 0 funcref)",
        "(table 1 2 funcref)",
        "(table 1 1 externref)",
        "(table 4097 4097 funcref)",
        "(table 1 1 funcref) (table 1 1 funcref)",
        "(table 1 1 funcref) (elem (i32.const 0) funcref (ref.func 0))",
        &format!(
            "(table 1 1 funcref) (elem (i32.const 0) func {})",
            "0 ".repeat(4097)
        ),
    ] {
        reject(&extra(declaration));
    }
    assert!(instance(&replace(SOURCE, "6 6", "512 512")).is_ok());
}

#[test]
fn bounds_parser_counts_nesting_locals_branches_and_size_before_compilation() {
    assert!(matches!(
        admit(&vec![0; MAX_MODULE_BYTES + 1]),
        Err(Error::Bounds)
    ));
    for broken in [&b"not wasm"[..], &b"\0asm\x01\0\0\0\x01\x02\x01"[..]] {
        assert!(admit(broken).is_err());
    }
    for declaration in [
        &format!("(func (param {}))", "i32 ".repeat(33)),
        &format!("(func (local {}))", "i32 ".repeat(4097)),
        &format!("(func (local {}))", "i32 ".repeat(4000)).repeat(17),
        &format!("(func {}{})", "block ".repeat(129), "end ".repeat(129)),
        &format!("(func i32.const 0 br_table {})", "0 ".repeat(4098)),
        &format!("(func {})", "nop ".repeat(128 * 1024)),
        &"(func)".repeat(4097),
        &"(@custom \"extra\" \"\")".repeat(128),
    ] {
        reject(&extra(declaration));
    }
}

#[test]
fn counts_active_and_passive_initializers_before_instantiation() {
    // The fixture already contains one active data segment. Only the
    // declared table and active elements are initialized at launch.
    let passive_data = r#"(data "x")"#.repeat(511);
    let passive_refs = "(elem func 0)".repeat(63);
    let table = "(table 4096 4096 funcref)";
    let active = format!("(elem (i32.const 0) func {})", "0 ".repeat(4033));
    let fields = format!("{table}{active}{passive_refs}{passive_data}");
    assert!(instance(&extra(&fields)).is_ok());
    reject(&extra(&format!(r#"{fields}(data "x")"#)));
    reject(&extra(&format!("{fields}(elem func 0)")));
    let over_count = format!("{table}{active}(elem func {})", "0 ".repeat(64));
    reject(&extra(&over_count));
    let out_of_bounds = "(table 1 1 funcref) (elem (i32.const 1) func 0)";
    assert!(matches!(instance(&extra(out_of_bounds)), Err(Error::Trap)));
}

#[test]
fn rejects_empty_import_sections_and_excessive_tiny_functions() {
    // Insert a well-formed import section with a zero-length import vector.
    // The section itself is forbidden even when it confers no authority.
    let mut binary = compile(SOURCE);
    let mut sections = wasmparser::BinaryReader::new(&binary[8..], 8);
    let offset = loop {
        let start = sections.original_position();
        if sections.read_u8().unwrap() == 3 {
            break start;
        }
        let length = sections.read_var_u32().unwrap() as usize;
        sections.read_bytes(length).unwrap();
    };
    binary.splice(offset..offset, [2, 1, 0]);
    assert!(matches!(admit(&binary), Err(Error::InvalidModule(_))));

    // The pinned interpreter's strict parser rejects a large code section
    // averaging fewer than 40 bytes per function across all launch policies.
    reject(&extra(&"(func)".repeat(400)));
}
