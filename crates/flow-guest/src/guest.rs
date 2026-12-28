use crate::{
    Block, Description, Error, MAX_DATA, MAX_INTEGER, MAX_METADATA, Offer, Processor, Result,
    Signal, Value, decode, encode, map,
};

/// The in-process implementation of the Wasm ABI, suitable for native tests.
///
/// Each instance accepts one Open (1), followed by Work (3) and Signal (5)
/// in host order. Close (9) is final and idempotent. Discard the instance on
/// any error, including when a callback has partially advanced its state.
pub struct Guest<P> {
    identity: Description,
    state: State<P>,
}

enum State<P> {
    New,
    Active(P, usize),
    Closed,
}

impl<P: Processor> Guest<P> {
    /// Start a new instance with empty processor state.
    pub const fn new(identity: Description) -> Self {
        Self {
            identity,
            state: State::New,
        }
    }

    /// Revoke this guest without entering its close callback. Ordinary Rust
    /// destructors may still run as the local processor state is dropped.
    pub fn abort(&mut self) {
        self.state = State::Closed;
    }

    /// Dispatch one call. Only `output[..written]` is defined on success.
    /// On failure, ignore the whole output and close the binding.
    pub fn call(&mut self, opcode: u32, input: &[u8], output: &mut [u8]) -> Result<usize> {
        let result = match (opcode, &mut self.state) {
            (1, State::New) => self.open(input, output),
            (3, State::Active(p, limit)) => work(p, input, output, *limit),
            (5, State::Active(p, limit)) => signal(p, input, output, *limit),
            (9, state) if input.is_empty() => {
                if let State::Active(p, _) = state {
                    p.close();
                }
                self.abort();
                Ok(0)
            }
            _ => Err(Error::Invalid),
        };
        if result.is_err() {
            self.abort();
        }
        result
    }

    fn open(&mut self, input: &[u8], output: &mut [u8]) -> Result<usize> {
        let offer = read_offer(self.identity, decode(input)?)?;
        let (capacity, max_bytes) = (offer.capacity, offer.max_bytes);
        let (processor, extra) = P::open(offer)?;
        let ready = encode(&map! {
            "profile" => self.identity.profile,
            "minor" => 0,
            "capacity" => capacity,
            "maxBytes" => max_bytes,
            "description" => self.identity.complete(extra)?,
        })?;
        output
            .get_mut(..ready.len())
            .ok_or(Error::Space)?
            .copy_from_slice(&ready);
        self.state = State::Active(processor, max_bytes as usize);
        Ok(ready.len())
    }
}

fn read_offer(identity: Description, value: Value) -> Result<Offer> {
    let n = |key| value.get(key).and_then(Value::as_u32).ok_or(Error::Invalid);
    let profile = value
        .get("profile")
        .and_then(Value::as_str)
        .ok_or(Error::Invalid)?;
    if profile != identity.profile {
        return Err(Error::Unsupported);
    }
    let minor = u16::try_from(n("minor")?).map_err(|_| Error::Invalid)?;
    let rate = n("rate")?;
    let capacity = n("capacity")?;
    let ceiling = n("maxBytes")?;
    if rate == 0 || !(1..=256).contains(&capacity) || !(1..=MAX_DATA as u32).contains(&ceiling) {
        return Err(Error::Invalid);
    }
    let config = match value {
        Value::Map(mut fields) if fields.len() == 6 => {
            let at = fields
                .iter()
                .position(|(key, _)| key == "config")
                .ok_or(Error::Invalid)?;
            Some(fields.swap_remove(at).1)
        }
        Value::Map(fields) if fields.len() == 5 => None,
        _ => return Err(Error::Invalid),
    };
    Ok(Offer {
        profile: identity.profile.into(),
        rate,
        minor,
        capacity,
        max_bytes: ceiling.min(identity.max_bytes as u32),
        config,
    })
}

fn padded(size: usize) -> usize {
    (size + 7) & !7
}

fn body(input: &[u8], prefix: usize, length: usize) -> Result<(&[u8], &[u8])> {
    if length > MAX_METADATA {
        return Err(Error::Space);
    }
    let end = prefix + length;
    let (header, data) = input.split_at_checked(padded(end)).ok_or(Error::Invalid)?;
    if header[end..].iter().any(|&byte| byte != 0) {
        return Err(Error::Invalid);
    }
    Ok((&header[prefix..end], data))
}

fn work<P: Processor>(p: &mut P, input: &[u8], output: &mut [u8], limit: usize) -> Result<usize> {
    // All field boundaries are inside the checked 24-byte prefix.
    let header = input.first_chunk::<24>().ok_or(Error::Invalid)?;
    let start = u64::from_le_bytes(header[..8].try_into().unwrap());
    let count = u32::from_le_bytes(header[8..12].try_into().unwrap());
    let meta_len = u32::from_le_bytes(header[12..16].try_into().unwrap()) as usize;
    let in_len = u32::from_le_bytes(header[16..20].try_into().unwrap()) as usize;
    let out_len = u32::from_le_bytes(header[20..24].try_into().unwrap()) as usize;
    if count == 0 || start > MAX_INTEGER - u64::from(count) {
        return Err(Error::Invalid);
    }
    let (metadata, data) = body(input, 24, meta_len)?;
    if data.len() != in_len {
        return Err(Error::Invalid);
    }
    if in_len > limit || out_len > limit {
        return Err(Error::Space);
    }
    let meta = if metadata.is_empty() {
        None
    } else {
        Some(decode(metadata)?)
    };
    let result = output.get_mut(..out_len).ok_or(Error::Space)?;
    result.fill(0);
    p.process(Block {
        start,
        count,
        meta,
        input: data,
        output: result,
    })?;
    Ok(out_len)
}

fn signal<P: Processor>(p: &mut P, input: &[u8], output: &mut [u8], limit: usize) -> Result<usize> {
    let size = u32::from_le_bytes(*input.first_chunk().ok_or(Error::Invalid)?) as usize;
    let (metadata, data) = body(input, 4, size)?;
    if data.len() > limit {
        return Err(Error::Space);
    }
    let mut reply = Vec::new();
    let result = p.signal(Signal {
        meta: decode(metadata)?,
        data,
        reply: &mut reply,
    })?;
    match result {
        Some(meta) => write_signal(meta, &reply, output, limit),
        None if reply.is_empty() => Ok(0),
        None => Err(Error::Failed),
    }
}

fn write_signal(meta: Value, data: &[u8], output: &mut [u8], limit: usize) -> Result<usize> {
    if data.len() > limit {
        return Err(Error::Space);
    }
    let bytes = encode(&meta)?;
    let end = 4 + bytes.len();
    let offset = padded(end);
    let result = output.get_mut(..offset + data.len()).ok_or(Error::Space)?;
    result[..4].copy_from_slice(&(bytes.len() as u32).to_le_bytes());
    result[4..end].copy_from_slice(&bytes);
    result[end..offset].fill(0);
    result[offset..].copy_from_slice(data);
    Ok(result.len())
}
