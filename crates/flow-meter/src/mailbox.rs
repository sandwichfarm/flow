use crate::{Error, Result};

const META: usize = 64 * 1024;
const DATA: usize = 4 * 1024 * 1024;
const HEADER: usize = 24;
pub(crate) const MAX_REGION: usize = HEADER + META + DATA;

#[derive(Clone, Copy, PartialEq)]
pub(crate) struct Span {
    pub offset: usize,
    pub size: usize,
}

impl Span {
    fn decode(raw: i64, memory: usize) -> Result<Self> {
        let offset = raw as u32 as usize;
        let size = (raw as u64 >> 32) as usize;
        if !offset.is_multiple_of(8)
            || !(1..=MAX_REGION).contains(&size)
            || offset > memory
            || size > memory - offset
        {
            return Err(Error::Bounds);
        }
        Ok(Self { offset, size })
    }
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) struct Regions {
    pub input: Span,
    pub output: Span,
}

impl Regions {
    pub fn decode(input: i64, output: i64, memory: usize) -> Result<Self> {
        let input = Span::decode(input, memory)?;
        let output = Span::decode(output, memory)?;
        if input.offset < output.offset + output.size && output.offset < input.offset + input.size {
            return Err(Error::Bounds);
        }
        Ok(Self { input, output })
    }

    pub fn max_bytes(&self) -> usize {
        self.input
            .size
            .saturating_sub(HEADER + META)
            .min(self.output.size.saturating_sub(8 + META))
    }
}

/// Transport-level checks only. The caller validates CBOR values against the
/// negotiated offer and profile before consuming any bytes.
pub(crate) enum Request {
    Open,
    Work { count: u64, output: usize },
    Signal,
    Close,
}

impl Request {
    pub fn parse(op: u32, input: &[u8]) -> Result<Self> {
        match op {
            1 if (1..=META).contains(&input.len()) => Ok(Self::Open),
            3 if input.len() >= HEADER => work(input),
            5 if signal(input) => Ok(Self::Signal),
            9 if input.is_empty() => Ok(Self::Close),
            _ => Err(Error::Bounds),
        }
    }

    /// The host supplies the interval before entering the guest. Profile
    /// metadata, guest reports and guest memory never influence this budget.
    pub fn fuel(&self) -> u64 {
        match self {
            Self::Work { count, .. } => (count * 24_000).clamp(8_000_000, 96_000_000),
            _ => 8_000_000,
        }
    }

    pub fn check_output(&self, bytes: &[u8]) -> Result<()> {
        let valid = match self {
            Self::Open => (1..=META).contains(&bytes.len()),
            Self::Work { output, .. } => bytes.len() == *output,
            Self::Signal => bytes.is_empty() || signal(bytes),
            Self::Close => bytes.is_empty(),
        };
        if !valid {
            return Err(Error::Bounds);
        }
        Ok(())
    }
}

fn word(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
}

fn work(bytes: &[u8]) -> Result<Request> {
    let start = u64::from_le_bytes(bytes[..8].try_into().unwrap());
    let count = u64::from(word(bytes, 8));
    let meta = word(bytes, 12) as usize;
    let input = word(bytes, 16) as usize;
    let output = word(bytes, 20) as usize;
    if count == 0
        || start > ((1 << 53) - 1) - count
        || input > DATA
        || output > DATA
        || payload(bytes, HEADER, meta) != Some(input)
    {
        return Err(Error::Bounds);
    }
    Ok(Request::Work { count, output })
}

fn signal(bytes: &[u8]) -> bool {
    if bytes.len() < 4 {
        return false;
    }
    let meta = word(bytes, 0) as usize;
    meta > 0 && payload(bytes, 4, meta).is_some_and(|n| n <= DATA)
}

fn payload(bytes: &[u8], prefix: usize, meta: usize) -> Option<usize> {
    if meta > META {
        return None;
    }
    let end = prefix + meta;
    let padded = end.next_multiple_of(8);
    let padding = bytes.get(end..padded)?;
    padding
        .iter()
        .all(|&b| b == 0)
        .then_some(bytes.len() - padded)
}
