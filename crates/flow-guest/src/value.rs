/// Portable control values. Map keys are unique text strings on the wire.
///
/// [`crate::encode`] sorts maps and normalizes integral floats to integers.
/// [`crate::decode`] returns maps in wire order. Equality includes that order.
#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    /// A present null value.
    Null,
    /// A truth value.
    Bool(bool),
    /// An integer between −(2⁵³ − 1) and 2⁵³ − 1.
    Integer(i64),
    /// A finite number. Only non-integral values use CBOR binary64.
    Float(f64),
    /// UTF-8 text.
    Text(String),
    /// Opaque bytes.
    Bytes(Vec<u8>),
    /// An ordered collection.
    Array(Vec<Value>),
    /// Text-keyed fields, encoded in deterministic order.
    Map(Vec<(String, Value)>),
}

impl Value {
    /// Look up a field in a map.
    pub fn get(&self, key: &str) -> Option<&Self> {
        self.as_map()?
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v)
    }

    /// Borrow text.
    pub fn as_str(&self) -> Option<&str> {
        if let Self::Text(v) = self {
            Some(v)
        } else {
            None
        }
    }

    /// Read a boolean.
    pub fn as_bool(&self) -> Option<bool> {
        if let Self::Bool(v) = self {
            Some(*v)
        } else {
            None
        }
    }

    /// Read an integer or float as a number.
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Self::Integer(v) => Some(*v as f64),
            Self::Float(v) => Some(*v),
            _ => None,
        }
    }

    /// Read an integer.
    pub fn as_i64(&self) -> Option<i64> {
        if let Self::Integer(v) = self {
            Some(*v)
        } else {
            None
        }
    }

    /// Read an in-range unsigned integer.
    pub fn as_u32(&self) -> Option<u32> {
        self.as_i64()?.try_into().ok()
    }

    /// Borrow an array.
    pub fn as_array(&self) -> Option<&[Self]> {
        if let Self::Array(v) = self {
            Some(v)
        } else {
            None
        }
    }

    /// Borrow map entries.
    pub fn as_map(&self) -> Option<&[(String, Self)]> {
        if let Self::Map(v) = self {
            Some(v)
        } else {
            None
        }
    }

    /// Borrow opaque bytes.
    pub fn as_bytes(&self) -> Option<&[u8]> {
        if let Self::Bytes(v) = self {
            Some(v)
        } else {
            None
        }
    }
}

macro_rules! convert {
    ($variant:ident, $($ty:ty),+) => {$(
        impl From<$ty> for Value {
            fn from(value: $ty) -> Self {
                Self::$variant(value.into())
            }
        }
    )+};
}

convert!(Bool, bool);
convert!(Integer, i32, u32, i64);
convert!(Float, f32, f64);
convert!(Text, &str, String);
convert!(Array, Vec<Value>);
convert!(Bytes, Vec<u8>);

/// Construct a [`Value::Map`](crate::Value::Map) with values converted by `From`.
///
/// ```
/// use flow_guest::map;
/// let status = map! { "ready" => true, "points" => 256 };
/// assert_eq!(status.get("points").unwrap().as_u32(), Some(256));
/// ```
#[macro_export]
macro_rules! map {
    ($($key:expr => $value:expr),* $(,)?) => {
        $crate::Value::Map(vec![$(($key.into(), $crate::Value::from($value))),*])
    };
}
