mod admission;
#[cfg(not(target_arch = "wasm32"))]
mod cli;
mod execution;

use flow_meter::{Error, Processor, admit};

const SOURCE: &str = include_str!("../fixtures/copy.wat");
const DESCRIPTOR: &str =
    r#"{"abi":65536,"profile":"test.copy/1","name":"Copy","role":"transform"}"#;
const OPEN: &[u8] = b"\xa5\x64rate\x19\xbb\x80\x65minor\x00\x67profile\x6btest.copy/1\x68capacity\x01\x68maxBytes\x1a\x00\x01\x00\x00";
const READY: &[u8] =
    b"\xa4\x65minor\x00\x67profile\x6btest.copy/1\x68capacity\x01\x68maxBytes\x1a\x00\x01\x00\x00";

fn compile(source: &str) -> Vec<u8> {
    wat::parse_str(source).unwrap()
}

fn replace(source: &str, from: &str, to: &str) -> String {
    assert_eq!(source.matches(from).count(), 1);
    source.replace(from, to)
}

fn extra(declaration: &str) -> String {
    replace(SOURCE, "(module", &format!("(module\n  {declaration}"))
}

fn on_call(source: &str, code: &str) -> String {
    let locals = "(local $size i32)";
    replace(source, locals, &format!("{locals}\n    {code}"))
}

fn instance(source: &str) -> Result<Processor, Error> {
    admit(&compile(source))?.instantiate()
}

fn active(source: &str) -> Processor {
    let mut guest = instance(source).unwrap();
    assert_eq!(guest.call(1, OPEN).unwrap(), READY);
    guest
}
