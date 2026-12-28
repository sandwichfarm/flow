use crate::{Error, Result};
use serde_json::Value;

pub(crate) const ABI: i32 = 1 << 16;
const INVALID: Error = Error::InvalidModule("invalid flow.descriptor");
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

pub(crate) fn parse(bytes: &[u8]) -> Result<&str> {
    if bytes.len() > 16 * 1024 {
        return Err(Error::Bounds);
    }
    let text = std::str::from_utf8(bytes).map_err(|_| INVALID)?;
    let value: Value = serde_json::from_str(text).map_err(|_| INVALID)?;
    let fields = value.as_object().ok_or(INVALID)?;
    // preserve_order retains the author's key order. Round-tripping discards
    // duplicate keys, including escaped spellings, and normalizes whitespace.
    if value["abi"] != ABI
        || !value["profile"].as_str().is_some_and(profile)
        || !label(&value["name"], 128)
        || !label(&value["role"], 64)
        || !bounded(&value, 0)
        || value.to_string().as_bytes() != bytes
    {
        return Err(INVALID);
    }
    for key in ["required", "features"] {
        if let Some(options) = fields.get(key)
            && !options.as_array().is_some_and(Vec::is_empty)
        {
            return Err(Error::InvalidModule("unsupported FLOW feature"));
        }
    }
    Ok(text)
}

fn label(value: &Value, limit: usize) -> bool {
    value.as_str().is_some_and(|s| {
        s.len() <= limit
            && !s
                .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
                .is_empty()
            && !s.contains(char::is_control)
    })
}

fn profile(value: &str) -> bool {
    let Some((id, version)) = value.split_once('/') else {
        return false;
    };
    value.len() <= 128
        && id.starts_with(|c: char| c.is_ascii_lowercase())
        && id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"._-".contains(&c))
        && version.starts_with(|c: char| matches!(c, '1'..='9'))
        && version.bytes().all(|c| c.is_ascii_digit())
}

fn bounded(value: &Value, depth: usize) -> bool {
    if depth > 24 {
        return false;
    }
    match value {
        Value::Array(values) => values.iter().all(|v| bounded(v, depth + 1)),
        Value::Object(fields) => fields.iter().all(|(key, value)| {
            !matches!(key.as_str(), "__proto__" | "constructor" | "prototype")
                && bounded(value, depth + 1)
        }),
        Value::Number(n) => n
            .as_i64()
            .is_some_and(|x| x.unsigned_abs() <= MAX_SAFE_INTEGER),
        _ => true,
    }
}
