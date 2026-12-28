use flow_guest::{
    Block, Description, Error, Guest, MAX_DATA, MAX_METADATA, Offer, Processor, Result, Signal,
    Value, decode, encode, map,
};

fn identity() -> Description {
    Description::new("demo-echo.v1_a/13", "Echo", "pass", 256)
}

struct Echo {
    sequence: u32,
}

impl Processor for Echo {
    fn open(offer: Offer) -> Result<(Self, Value)> {
        let description = match offer.config {
            Some(Value::Bool(false)) => return Err(Error::Unsupported),
            Some(Value::Null) => Value::Null,
            Some(Value::Text(mode)) if mode == "oversize" => {
                map! { "bytes" => vec![0u8; MAX_METADATA] }
            }
            Some(Value::Map(fields)) => Value::Map(fields),
            _ => map! {
                "rate" => offer.rate, "highest" => u32::from(offer.minor),
                "ceiling" => offer.max_bytes, "role" => "pass",
            },
        };
        Ok((Self { sequence: 0 }, description))
    }

    fn process(&mut self, block: Block<'_>) -> Result<()> {
        assert!(block.output.iter().all(|v| *v == 0));
        if block.meta == Some(Value::Bool(false)) {
            return Err(Error::Failed);
        }
        if block.meta == Some(Value::Null) {
            assert_eq!(block.start, 1 << 32);
            assert_eq!(block.count, 3);
            assert_eq!(block.input, &[0xfa, 0x00, 0x61]);
        }
        self.sequence += 1;
        if let Some(first) = block.output.first_mut() {
            *first = self.sequence as u8;
        }
        Ok(())
    }

    fn signal(&mut self, signal: Signal<'_>) -> Result<Option<Value>> {
        match signal.meta {
            Value::Bool(false) => return Err(Error::Unsupported),
            Value::Null => return Ok(None),
            Value::Integer(0) => {
                signal.reply.push(0);
                return Ok(None);
            }
            Value::Integer(n) if (1..=257).contains(&n) => {
                signal.reply.resize(n as usize, 0xaa);
            }
            _ => signal.reply.extend_from_slice(signal.data),
        }
        Ok(Some(signal.meta))
    }
}

fn offer() -> Value {
    map! {
        "profile" => "demo-echo.v1_a/13", "minor" => 65535, "rate" => u32::MAX,
        "capacity" => 256, "maxBytes" => MAX_DATA as u32,
    }
}

fn field(value: Value, name: &str, new: impl Into<Value>) -> Value {
    let mut fields = value.as_map().unwrap().to_vec();
    fields.retain(|(key, _)| key != name);
    fields.push((name.into(), new.into()));
    Value::Map(fields)
}

fn start(value: Value) -> Result<(Guest<Echo>, Value)> {
    let mut guest = Guest::new(identity());
    let mut bytes = vec![0; MAX_METADATA];
    let len = guest.call(1, &encode(&value)?, &mut bytes)?;
    Ok((guest, decode(&bytes[..len])?))
}

fn active() -> Guest<Echo> {
    start(offer()).unwrap().0
}

fn work(meta: &[u8], data: &[u8], output: u32) -> Vec<u8> {
    let mut bytes = (1u64 << 32).to_le_bytes().to_vec();
    for word in [3, meta.len() as u32, data.len() as u32, output] {
        bytes.extend(word.to_le_bytes());
    }
    bytes.extend(meta);
    bytes.resize(bytes.len().next_multiple_of(8), 0);
    bytes.extend(data);
    bytes
}

fn signal(value: Value, data: &[u8]) -> Vec<u8> {
    let metadata = encode(&value).unwrap();
    let mut bytes = (metadata.len() as u32).to_le_bytes().to_vec();
    bytes.extend(metadata);
    bytes.resize(bytes.len().next_multiple_of(8), 0);
    bytes.extend(data);
    bytes
}

#[test]
fn offer_is_bounded_and_ready_matches_static_identity() {
    let (_, ready) = start(offer()).unwrap();
    let desc = ready.get("description").unwrap();
    assert_eq!(ready.get("profile"), desc.get("profile"));
    assert_eq!(ready.get("minor"), Some(&0.into()));
    assert_eq!(ready.get("capacity"), Some(&256.into()));
    assert_eq!(ready.get("maxBytes"), Some(&256.into()));
    assert_eq!(desc.get("name"), Some(&"Echo".into()));
    assert_eq!(desc.get("role"), Some(&"pass".into()));
    assert_eq!(desc.get("highest"), Some(&65535.into()));
    assert_eq!(desc.get("rate"), Some(&u32::MAX.into()));
    assert_eq!(desc.get("ceiling"), Some(&256.into()));
    let limited = field(offer(), "maxBytes", 1);
    let (mut guest, ready) = start(limited).unwrap();
    assert_eq!(ready.get("maxBytes"), Some(&1.into()));
    assert_eq!(
        guest.call(3, &work(&[], &[1, 2], 0), &mut []),
        Err(Error::Space)
    );
    let extra = field(offer(), "config", map! { "mode" => "mono" });
    let (_, ready) = start(extra).unwrap();
    assert_eq!(
        ready.get("description").unwrap().get("mode"),
        Some(&"mono".into())
    );
}

#[test]
fn bad_offer_or_description_fails_before_work() {
    for (name, value) in [
        ("profile", Value::Null),
        ("rate", 0.into()),
        ("minor", 65536.into()),
        ("capacity", 257.into()),
        ("capacity", 0.into()),
        ("maxBytes", 0.into()),
        ("maxBytes", (MAX_DATA as u32 + 1).into()),
        ("unknown", false.into()),
    ] {
        assert_eq!(
            start(field(offer(), name, value)).err(),
            Some(Error::Invalid)
        );
    }
    let unknown = field(field(offer(), "extra", 1), "config", true);
    assert_eq!(start(unknown).err(), Some(Error::Invalid));
    assert_eq!(start(map! {}).err(), Some(Error::Invalid));
    assert_eq!(
        start(field(offer(), "profile", "other/1")).err(),
        Some(Error::Unsupported)
    );
    assert_eq!(
        start(field(offer(), "config", false)).err(),
        Some(Error::Unsupported)
    );
    for config in [
        Value::Null,
        map! { "name" => "Other" },
        map! { "role" => 1 },
    ] {
        assert_eq!(
            start(field(offer(), "config", config)).err(),
            Some(Error::Failed)
        );
    }
    let oversize = field(offer(), "config", "oversize");
    assert_eq!(start(oversize).err(), Some(Error::Space));
    let mut guest = Guest::<Echo>::new(identity());
    assert_eq!(
        guest.call(1, &encode(&offer()).unwrap(), &mut []),
        Err(Error::Space)
    );
    assert_eq!(
        guest.call(1, &encode(&offer()).unwrap(), &mut [0; 1024]),
        Err(Error::Invalid)
    );
}

#[test]
fn processing_is_ordered_zeroed_and_closed_once() {
    let mut guest = active();
    let mut bytes = [0xffu8; 8];
    let data = work(&[0xf6], &[0xfa, 0, 0x61], 3);
    assert_eq!(guest.call(3, &data, &mut bytes), Ok(3));
    assert_eq!(bytes, [1, 0, 0, 255, 255, 255, 255, 255]);
    assert_eq!(guest.call(3, &work(&[], &[], 0), &mut []), Ok(0));
    assert_eq!(guest.call(3, &work(&[], &[], 8), &mut bytes), Ok(8));
    assert_eq!(bytes, [3, 0, 0, 0, 0, 0, 0, 0]);
    assert_eq!(guest.call(9, &[], &mut []), Ok(0));
    assert_eq!(guest.call(9, &[], &mut []), Ok(0));
    assert_eq!(guest.call(3, &data, &mut bytes), Err(Error::Invalid));
}

#[test]
fn work_rejects_bad_prefix_body_and_processor_failure() {
    let data = work(&[0xf5], &[0], 3);
    for end in 0..data.len() {
        assert_eq!(
            active().call(3, &data[..end], &mut [0; 3]),
            Err(Error::Invalid)
        );
    }
    for (at, word, error) in [
        (4, u32::MAX, Error::Invalid),
        (8, 0, Error::Invalid),
        (12, u32::MAX, Error::Space),
        (16, 2, Error::Invalid),
        (20, 257, Error::Space),
        (25, 1, Error::Invalid),
    ] {
        let mut bad = data.clone();
        bad[at..at + 4].copy_from_slice(&word.to_le_bytes());
        assert_eq!(active().call(3, &bad, &mut [0; 1024]), Err(error));
    }
    assert_eq!(active().call(3, &data, &mut [0; 2]), Err(Error::Space));
    assert_eq!(
        active().call(3, &work(&[0xff], &[], 0), &mut []),
        Err(Error::Invalid)
    );
    let mut guest = active();
    assert_eq!(
        guest.call(3, &work(&[0xf4], &[], 0), &mut []),
        Err(Error::Failed)
    );
    assert_eq!(guest.call(3, &data, &mut [0; 3]), Err(Error::Invalid));
}

#[test]
fn signal_metadata_and_payload_have_distinct_bounds() {
    let mut guest = active();
    let mut out = vec![0xff; MAX_METADATA + 8 + 256];
    for len in 0..=17 {
        let bytes = signal(Value::Bytes(vec![8; len]), &[1, 2, 3, 4]);
        let n = guest.call(5, &bytes, &mut out).unwrap();
        assert_eq!(&out[..n], bytes);
    }
    let full = signal(Value::Bytes(vec![9; MAX_METADATA - 3]), &[42; 256]);
    assert_eq!(guest.call(5, &full, &mut out), Ok(out.len()));
    assert_eq!(out, full);
    assert_eq!(guest.call(5, &signal(Value::Null, &[]), &mut []), Ok(0));
    assert_eq!(guest.call(5, &signal(256.into(), &[]), &mut out), Ok(264));
    assert!(out[8..264].iter().all(|&b| b == 0xaa));
    for (bad, expected) in [
        (signal(false.into(), &[]), Error::Unsupported),
        (vec![0; 3], Error::Invalid),
        (vec![0; 8], Error::Invalid),
        (vec![0xff; 4], Error::Space),
        (signal(Value::Null, &[0; 257]), Error::Space),
        (signal(257.into(), &[]), Error::Space),
        (signal(0.into(), &[]), Error::Failed),
    ] {
        assert_eq!(active().call(5, &bad, &mut out), Err(expected));
    }
    assert_eq!(active().call(5, &full, &mut [0; 8]), Err(Error::Space));
}

#[test]
fn default_callbacks_reject_unknown_controls() {
    struct Silent;
    impl Processor for Silent {
        fn open(_: Offer) -> Result<(Self, Value)> {
            Ok((Self, map! {}))
        }
        fn process(&mut self, _: Block<'_>) -> Result<()> {
            Ok(())
        }
    }
    let mut guest = Guest::<Silent>::new(identity());
    let mut out = [0; 256];
    guest.call(1, &encode(&offer()).unwrap(), &mut out).unwrap();
    assert_eq!(guest.call(3, &work(&[], &[], 0), &mut out), Ok(0));
    assert_eq!(
        guest.call(5, &signal(Value::Null, &[]), &mut out),
        Err(Error::Unsupported)
    );
}

#[test]
fn abort_and_fault_avoid_cleanup_callbacks() {
    use std::sync::atomic::{AtomicU32, Ordering::Relaxed};

    struct TracksClose;
    static CLOSES: AtomicU32 = AtomicU32::new(0);
    impl Processor for TracksClose {
        fn open(_: Offer) -> Result<(Self, Value)> {
            Ok((Self, map! {}))
        }
        fn process(&mut self, _: Block<'_>) -> Result<()> {
            Err(Error::Failed)
        }
        fn close(&mut self) {
            CLOSES.fetch_add(1, Relaxed);
        }
    }

    let begin = || {
        let mut guest = Guest::<TracksClose>::new(identity());
        guest
            .call(1, &encode(&offer()).unwrap(), &mut [0; 256])
            .unwrap();
        guest
    };
    let mut clean = begin();
    clean.call(9, &[], &mut []).unwrap();
    clean.call(9, &[], &mut []).unwrap();
    assert_eq!(CLOSES.load(Relaxed), 1);
    let mut revoked = begin();
    revoked.abort();
    assert_eq!(
        revoked.call(3, &work(&[], &[], 0), &mut []),
        Err(Error::Invalid)
    );
    let mut failed = begin();
    assert_eq!(
        failed.call(3, &work(&[], &[], 0), &mut []),
        Err(Error::Failed)
    );
    failed.call(9, &[], &mut []).unwrap();
    assert_eq!(CLOSES.load(Relaxed), 1);
}
