use flow_guest::{Block, Error, Offer, Processor, Signal, Value};
use flow_histogram::Histogram;

fn offer() -> Offer {
    Offer {
        profile: "flow.histogram/1".into(),
        rate: 1,
        minor: 0,
        capacity: 2,
        max_bytes: 65536,
        config: None,
    }
}

#[test]
fn count_full_input_then_reset_bins_and_echo_ping() {
    let (mut guest, _) = Histogram::open(offer()).unwrap();
    let mut output = [0xcc; 1024];
    let full = vec![255; 65536];
    let mut same = [0u32; 256];
    same[255] = 65536;
    let mut mixed = [0u32; 256];
    mixed[0] = 1;
    mixed[7] = 2;
    mixed[255] = 1;
    for (data, expected) in [(full.as_slice(), same), (&[0, 7, 7, 255], mixed)] {
        guest
            .process(Block {
                start: 0,
                count: data.len() as u32,
                meta: None,
                input: data,
                output: &mut output,
            })
            .unwrap();
        assert!(
            output
                .as_chunks::<4>()
                .0
                .iter()
                .copied()
                .map(u32::from_le_bytes)
                .eq(expected)
        );
    }
    let mut reply = Vec::new();
    let ping = Signal {
        meta: "ping".into(),
        data: &[],
        reply: &mut reply,
    };
    assert_eq!(guest.signal(ping), Ok(Some("ping".into())));
    assert!(reply.is_empty());
}

#[test]
fn reject_unsupported_options_and_payload_shapes() {
    for options in [
        Offer {
            config: Some(Value::Null),
            ..offer()
        },
        Offer {
            max_bytes: 1023,
            ..offer()
        },
    ] {
        assert_eq!(Histogram::open(options).err(), Some(Error::Unsupported));
    }
    let mut guest = Histogram;
    for (meta, count, size) in [(Some(Value::Null), 1, 1024), (None, 2, 1024), (None, 1, 0)] {
        let block = Block {
            start: 0,
            count,
            meta,
            input: &[1],
            output: &mut vec![0; size],
        };
        assert_eq!(guest.process(block), Err(Error::Invalid));
    }
    for (meta, data) in [("ping", &[1][..]), ("unknown", &[])] {
        let msg = Signal {
            meta: meta.into(),
            data,
            reply: &mut Vec::new(),
        };
        assert_eq!(guest.signal(msg), Err(Error::Unsupported));
    }
}
