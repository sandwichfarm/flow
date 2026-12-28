//! Offline admission check. The host supplies a local file, never a guest URL.

use flow_meter::{MAX_MODULE_BYTES, admit};
use std::{env, fs::File, io::Read, process::ExitCode};

fn main() -> ExitCode {
    let mut args = env::args_os().skip(1);
    let Some(path) = args.next().filter(|_| args.next().is_none()) else {
        eprintln!("Usage: flow-validate <module.wasm>");
        return ExitCode::from(2);
    };
    match validate(path) {
        Ok(descriptor) => {
            println!("{descriptor}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("FLOW rejected the module. {error}");
            ExitCode::FAILURE
        }
    }
}

fn validate(path: std::ffi::OsString) -> Result<String, Box<dyn std::error::Error>> {
    let mut binary = Vec::new();
    File::open(path)?
        .take((MAX_MODULE_BYTES + 1) as u64)
        .read_to_end(&mut binary)?;
    let artifact = admit(&binary)?;
    let descriptor = artifact.descriptor().to_owned();
    artifact.instantiate()?;
    Ok(descriptor)
}
