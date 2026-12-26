use super::*;
use std::io::Write;
use std::process::Command;

#[test]
fn offline_validator_reads_local_bytes_and_runs_dynamic_admission() {
    let path = std::env::temp_dir().join(format!("flow-validate-{}.wasm", std::process::id()));
    let mut file = std::fs::File::create_new(&path).unwrap();
    file.write_all(&compile(SOURCE)).unwrap();
    drop(file);
    let validator = || Command::new(env!("CARGO_BIN_EXE_flow-validate"));
    let success = validator().arg(&path).output().unwrap();
    assert!(success.status.success());
    assert_eq!(
        String::from_utf8(success.stdout).unwrap().trim(),
        DESCRIPTOR
    );
    assert!(success.stderr.is_empty());
    assert_eq!(validator().output().unwrap().status.code(), Some(2));
    assert_eq!(
        validator()
            .arg(&path)
            .arg(&path)
            .output()
            .unwrap()
            .status
            .code(),
        Some(2)
    );
    let wrong = replace(SOURCE, "i32.const 65536)", "i32.const 65535)");
    std::fs::write(&path, compile(&wrong)).unwrap();
    let failure = validator().arg(&path).output().unwrap();
    assert_eq!(failure.status.code(), Some(1));
    assert!(failure.stdout.is_empty());
    assert!(
        String::from_utf8(failure.stderr)
            .unwrap()
            .contains("version mismatch")
    );
    std::fs::remove_file(&path).unwrap();
    assert_eq!(
        validator().arg(&path).output().unwrap().status.code(),
        Some(1)
    );
}
