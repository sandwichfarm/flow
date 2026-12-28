use crate::{Error, MAX_INTEGER, MAX_METADATA, Result, Value};
use core::cmp::Ordering;

const MAX_ITEMS: usize = 16_384;
const MAX_DEPTH: usize = 24;

/// Decode one deterministic FLOW metadata value. Reject trailing data, unsafe
/// names, imprecise numbers, unsorted keys, tags and indefinite lengths.
pub fn decode(bytes: &[u8]) -> Result<Value> {
    if bytes.len() > MAX_METADATA {
        return Err(Error::Space);
    }
    let mut reader = Reader {
        rest: bytes,
        left: MAX_ITEMS,
    };
    let value = reader.value(0)?;
    if !reader.rest.is_empty() {
        return Err(Error::Invalid);
    }
    Ok(value)
}

/// Encode one deterministic FLOW metadata value without mutating its maps.
/// Reject duplicates, unsafe names, over-budget data and non-finite numbers.
pub fn encode(value: &Value) -> Result<Vec<u8>> {
    let mut writer = Writer {
        bytes: Vec::new(),
        left: MAX_ITEMS,
    };
    writer.value(value, 0)?;
    Ok(writer.bytes)
}

fn charge(left: &mut usize, depth: usize) -> Result<()> {
    if depth > MAX_DEPTH || *left == 0 {
        return Err(Error::Space);
    }
    *left -= 1;
    Ok(())
}

fn order(a: &str, b: &str) -> Ordering {
    (a.len(), a).cmp(&(b.len(), b))
}

fn check_key(key: &str, previous: Option<&str>) -> Result<()> {
    if matches!(key, "__proto__" | "constructor" | "prototype")
        || previous.is_some_and(|p| order(p, key) != Ordering::Less)
    {
        return Err(Error::Invalid);
    }
    Ok(())
}

struct Reader<'a> {
    rest: &'a [u8],
    left: usize,
}

impl<'a> Reader<'a> {
    fn take<const N: usize>(&mut self) -> Result<[u8; N]> {
        let (bytes, rest) = self.rest.split_first_chunk().ok_or(Error::Invalid)?;
        self.rest = rest;
        Ok(*bytes)
    }

    fn argument(&mut self, info: u8) -> Result<u64> {
        let (number, minimum) = match info {
            0..=23 => return Ok(info.into()),
            24 => (u8::from_be_bytes(self.take()?).into(), 24),
            25 => (u16::from_be_bytes(self.take()?).into(), 1 << 8),
            26 => (u32::from_be_bytes(self.take()?).into(), 1 << 16),
            27 => (u64::from_be_bytes(self.take()?), 1 << 32),
            _ => return Err(Error::Invalid),
        };
        if number < minimum {
            return Err(Error::Invalid);
        }
        Ok(number)
    }

    fn string(&mut self, size: usize) -> Result<&'a [u8]> {
        let (value, rest) = self.rest.split_at_checked(size).ok_or(Error::Invalid)?;
        self.rest = rest;
        Ok(value)
    }

    fn simple(&mut self, info: u8) -> Result<Value> {
        match info {
            20 => Ok(Value::Bool(false)),
            21 => Ok(Value::Bool(true)),
            22 => Ok(Value::Null),
            27 => {
                let v = f64::from_be_bytes(self.take()?);
                if !v.is_finite() || v.trunc() == v {
                    return Err(Error::Invalid);
                }
                Ok(Value::Float(v))
            }
            _ => Err(Error::Invalid),
        }
    }

    fn map(&mut self, size: usize, depth: usize) -> Result<Value> {
        let mut fields: Vec<(String, Value)> = Vec::new();
        for _ in 0..size {
            let Value::Text(key) = self.value(depth)? else {
                return Err(Error::Invalid);
            };
            check_key(&key, fields.last().map(|(k, _)| k.as_str()))?;
            fields.push((key, self.value(depth)?));
        }
        Ok(Value::Map(fields))
    }

    fn value(&mut self, depth: usize) -> Result<Value> {
        charge(&mut self.left, depth)?;
        let [tag] = self.take()?;
        let (major, info) = (tag >> 5, tag & 31);
        if major == 7 {
            return self.simple(info);
        }
        let arg = self.argument(info)?;
        if major <= 1 {
            if arg > MAX_INTEGER - u64::from(major) {
                return Err(Error::Invalid);
            }
            let n = arg as i64;
            return Ok(Value::Integer(if major == 0 { n } else { -1 - n }));
        }
        let size = usize::try_from(arg).map_err(|_| Error::Invalid)?;
        match major {
            2 => Ok(Value::Bytes(self.string(size)?.to_vec())),
            3 => {
                let text = str::from_utf8(self.string(size)?).map_err(|_| Error::Invalid)?;
                Ok(Value::Text(text.to_owned()))
            }
            4 if size <= self.left => {
                let mut values = Vec::new();
                for _ in 0..size {
                    values.push(self.value(depth + 1)?);
                }
                Ok(Value::Array(values))
            }
            5 if size <= self.left / 2 => self.map(size, depth + 1),
            4 | 5 => Err(Error::Space),
            _ => Err(Error::Invalid),
        }
    }
}

struct Writer {
    bytes: Vec<u8>,
    left: usize,
}

impl Writer {
    fn put(&mut self, bytes: &[u8]) -> Result<()> {
        if bytes.len() > MAX_METADATA - self.bytes.len() {
            return Err(Error::Space);
        }
        self.bytes.extend_from_slice(bytes);
        Ok(())
    }

    fn head(&mut self, major: u8, value: u64) -> Result<()> {
        let tag = major << 5;
        let (info, width) = match value {
            0..=23 => return self.put(&[tag | value as u8]),
            24..=255 => (24, 1),
            256..=65535 => (25, 2),
            65536..=4294967295 => (26, 4),
            _ => (27, 8),
        };
        self.put(&[tag | info])?;
        self.put(&value.to_be_bytes()[8 - width..])
    }

    fn string(&mut self, major: u8, bytes: &[u8]) -> Result<()> {
        self.head(major, bytes.len() as u64)?;
        self.put(bytes)
    }

    fn integer(&mut self, n: i64) -> Result<()> {
        if n.unsigned_abs() > MAX_INTEGER {
            return Err(Error::Invalid);
        }
        if n < 0 {
            self.head(1, (-1 - n) as u64)
        } else {
            self.head(0, n as u64)
        }
    }

    fn float(&mut self, n: f64) -> Result<()> {
        if !n.is_finite() {
            return Err(Error::Invalid);
        }
        if n.trunc() == n {
            return self.integer(n as i64);
        }
        self.put(&[0xfb])?;
        self.put(&n.to_be_bytes())
    }

    fn map(&mut self, fields: &[(String, Value)], depth: usize) -> Result<()> {
        if fields.len() > self.left / 2 {
            return Err(Error::Space);
        }
        self.head(5, fields.len() as u64)?;
        let mut entries: Vec<_> = fields.iter().collect();
        entries.sort_unstable_by(|a, b| order(&a.0, &b.0));
        let mut previous = None;
        for (key, value) in entries {
            charge(&mut self.left, depth)?;
            check_key(key, previous)?;
            self.string(3, key.as_bytes())?;
            self.value(value, depth)?;
            previous = Some(key.as_str());
        }
        Ok(())
    }

    fn value(&mut self, value: &Value, depth: usize) -> Result<()> {
        charge(&mut self.left, depth)?;
        match value {
            Value::Null => self.put(&[0xf6]),
            Value::Bool(v) => self.put(&[if *v { 0xf5 } else { 0xf4 }]),
            Value::Integer(v) => self.integer(*v),
            Value::Float(v) => self.float(*v),
            Value::Text(text) => self.string(3, text.as_bytes()),
            Value::Bytes(data) => self.string(2, data),
            Value::Array(values) => {
                self.head(4, values.len() as u64)?;
                for item in values {
                    self.value(item, depth + 1)?;
                }
                Ok(())
            }
            Value::Map(fields) => self.map(fields, depth + 1),
        }
    }
}
