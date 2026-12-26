use flow_guest::{Error, MAX_METADATA, Value, decode, encode, map};

#[test]
fn exact_integer_widths_and_sign() {
    for (number, expected) in [
        (0, vec![0]),
        (23, vec![23]),
        (24, vec![24, 24]),
        (-25, vec![56, 24]),
        (255, vec![24, 255]),
        (256, vec![25, 1, 0]),
        (65536, vec![26, 0, 1, 0, 0]),
        (4294967296, vec![27, 0, 0, 0, 1, 0, 0, 0, 0]),
        ((1 << 53) - 1, vec![27, 0, 31, 255, 255, 255, 255, 255, 255]),
        (1 - (1 << 53), vec![59, 0, 31, 255, 255, 255, 255, 255, 254]),
    ] {
        let v = Value::Integer(number);
        assert_eq!(encode(&v), Ok(expected.clone()));
        assert_eq!(decode(&expected), Ok(v));
    }
    for n in [i64::MIN, i64::MAX, 1 << 53, -(1 << 53)] {
        assert_eq!(encode(&n.into()), Err(Error::Invalid));
    }
}

#[test]
fn floats_are_finite_and_normalized() {
    let fraction = [0xfb, 0xbf, 0xf8, 0, 0, 0, 0, 0, 0];
    assert_eq!(decode(&fraction), Ok(Value::Float(-1.5)));
    assert_eq!(encode(&Value::from(-1.5f32)).unwrap(), fraction);
    assert_eq!(encode(&(-0.0).into()), Ok(vec![0]));
    assert_eq!(encode(&3.0.into()), Ok(vec![3]));
    for n in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, f64::MAX] {
        assert_eq!(encode(&n.into()), Err(Error::Invalid));
    }
    let smallest = Value::from(f64::from_bits(1));
    assert_eq!(decode(&encode(&smallest).unwrap()), Ok(smallest));
}

#[test]
fn sorted_utf8_keys_and_typed_accessors() {
    let unordered = map! { "€" => 4, "é" => 3u32, "aa" => 2i64, "x" => 1 };
    let expected = [
        0xa4, 0x61, 0x78, 1, 0x62, 0x61, 0x61, 2, 0x62, 0xc3, 0xa9, 3, 0x63, 0xe2, 0x82, 0xac, 4,
    ];
    assert_eq!(encode(&unordered).unwrap(), expected);
    let sorted = decode(&expected).unwrap();
    assert_eq!(sorted.as_map().unwrap()[0].0, "x");
    assert_eq!(unordered.as_map().unwrap()[0].0, "€");
    let values = vec![
        Value::from(true),
        false.into(),
        Value::Null,
        1.5.into(),
        (-2).into(),
        String::from("\u{feff}文字").into(),
        vec![0u8, 255].into(),
    ];
    let data = map! { "items" => values.clone() };
    let unpacked = decode(&encode(&data).unwrap()).unwrap();
    let items = unpacked.get("items").unwrap().as_array().unwrap();
    assert_eq!(items, values);
    assert_eq!(items[0].as_bool(), Some(true));
    assert_eq!(items[1].as_bool(), Some(false));
    assert_eq!(items[3].as_f64(), Some(1.5));
    assert_eq!(items[4].as_f64(), Some(-2.0));
    assert_eq!(items[4].as_u32(), None);
    assert_eq!(items[5].as_str(), Some("\u{feff}文字"));
    assert_eq!(items[6].as_bytes(), Some(&[0u8, 255][..]));
    let null = &items[2];
    assert_eq!(null.as_str(), None);
    assert_eq!(null.as_array(), None);
    assert_eq!(null.as_bytes(), None);
    assert_eq!(null.as_map(), None);
    assert_eq!(null.as_bool(), None);
    assert_eq!(null.as_f64(), None);
    assert_eq!(null.as_i64(), None);
}

#[test]
fn reject_noncanonical_encodings_and_unsafe_maps() {
    for invalid in [
        &[][..],
        &[0, 1],
        &[0x18, 0x17],
        &[0x19, 0, 255],
        &[0x1c],
        &[0x9f, 0xff],
        &[0x1b, 0, 32, 0, 0, 0, 0, 0, 0],
        &[0x3b, 0, 31, 255, 255, 255, 255, 255, 255],
        &[0x5b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff],
        &[0x61, 0x80],
        &[0x62, 0x61],
        &[0xc0, 0x61, 0x61],
        &[0xf7],
        &[0xf9, 0, 0],
        &[0xfb, 0x80, 0, 0, 0, 0, 0, 0, 0],
        &[0xfb, 0x7f, 0xf0, 0, 0, 0, 0, 0, 0],
        &[0xa1, 1, 0],
        &[0xa2, 0x61, 98, 1, 0x61, 97, 0],
        &[0xa2, 0x60, 1, 0x60, 0],
    ] {
        assert_eq!(decode(invalid), Err(Error::Invalid), "{invalid:x?}");
    }
    for key in ["__proto__", "prototype", "constructor"] {
        let invalid = map! { key => 0 };
        assert_eq!(encode(&invalid), Err(Error::Invalid));
        let mut bytes = vec![0xa1, 0x60 + key.len() as u8];
        bytes.extend(key.bytes());
        bytes.push(0);
        assert_eq!(decode(&bytes), Err(Error::Invalid));
    }
    assert_eq!(encode(&map! { "x" => true, "x" => 2 }), Err(Error::Invalid));
}

#[test]
fn enforce_exact_byte_depth_and_item_limits() {
    let full = Value::Bytes(vec![0; MAX_METADATA - 3]);
    let bytes = encode(&full).unwrap();
    assert_eq!(bytes.len(), MAX_METADATA);
    assert_eq!(decode(&bytes), Ok(full));
    assert_eq!(
        encode(&vec![0u8; MAX_METADATA - 2].into()),
        Err(Error::Space)
    );
    assert_eq!(decode(&vec![0; MAX_METADATA + 1]), Err(Error::Space));
    let nested = (0..24).fold(Value::Null, |v, _| Value::Array(vec![v]));
    let bytes = encode(&nested).unwrap();
    assert_eq!(decode(&bytes).unwrap(), nested);
    assert_eq!(encode(&Value::Array(vec![nested])), Err(Error::Space));
    assert_eq!(decode(&[&[0x81][..], &bytes].concat()), Err(Error::Space));
    assert_eq!(decode(&[0x99, 0x40, 0]), Err(Error::Space));
    assert_eq!(decode(&[0xb9, 0x20, 0]), Err(Error::Space));
    let wide = Value::Array(vec![Value::Null; 16_383]);
    assert_eq!(decode(&encode(&wide).unwrap()), Ok(wide));
    let too_many = Value::Array(vec![Value::Null; 16_384]);
    assert_eq!(encode(&too_many), Err(Error::Space));
    let fields = Value::Map(vec![(String::new(), Value::Null); 8_192]);
    assert_eq!(encode(&fields), Err(Error::Space));
}
