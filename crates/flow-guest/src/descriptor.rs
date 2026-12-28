use crate::{Error, MAX_DATA, Result, Value};

// Up to 64 bytes of JSON syntax, 128 profile bytes and the worst case
// where every byte in each label is a quote or backslash.
const SECTION_MAX: usize = 64 + 128 + (128 + 64) * 2;

/// Static identity and per-payload byte ceiling of an exported processor.
/// Use the same values in [`crate::export!`] and native [`crate::Guest`] tests.
#[derive(Clone, Copy, Debug)]
pub struct Description {
    pub(crate) profile: &'static str,
    name: &'static str,
    role: &'static str,
    pub(crate) max_bytes: usize,
}

impl Description {
    /// Check a guest declaration. [`crate::export!`] evaluates this at compile time.
    ///
    /// # Panics
    ///
    /// Panics for unsupported profile syntax, invalid labels or a data ceiling
    /// outside `1..=4_194_304`. Labels must have visible content and
    /// exclude C0 and C1 control characters.
    ///
    /// ```compile_fail
    /// use flow_guest::Description;
    /// const BAD_MAJOR: Description = Description::new("demo/01", "Demo", "echo", 8);
    /// ```
    ///
    /// ```compile_fail
    /// use flow_guest::Description;
    /// const BLANK_NAME: Description = Description::new("demo/1", " ", "echo", 8);
    /// ```
    pub const fn new(
        profile: &'static str,
        name: &'static str,
        role: &'static str,
        max_bytes: usize,
    ) -> Self {
        check_profile(profile.as_bytes());
        assert!(valid_label(name.as_bytes(), 128));
        assert!(valid_label(role.as_bytes(), 64));
        assert!(max_bytes > 0 && max_bytes <= MAX_DATA);
        Self {
            profile,
            name,
            role,
            max_bytes,
        }
    }

    /// Encode the exact UTF-8 bytes of the custom section payload. The
    /// returned length excludes unused buffer space. The export macro
    /// evaluates this at compile time so no JSON encoder ships in the guest.
    pub const fn section(&self) -> ([u8; SECTION_MAX], usize) {
        let chunks: [&[u8]; 7] = [
            br#"{"abi":65536,"profile":""#,
            self.profile.as_bytes(),
            br#"","name":""#,
            self.name.as_bytes(),
            br#"","role":""#,
            self.role.as_bytes(),
            br#""}"#,
        ];
        let mut bytes = [0; SECTION_MAX];
        let mut size = 0;
        let mut i = 0;
        while i < chunks.len() {
            let mut j = 0;
            while j < chunks[i].len() {
                let b = chunks[i][j];
                // Odd chunks are string contents. The others are JSON syntax.
                if i % 2 == 1 && matches!(b, b'"' | b'\\') {
                    bytes[size] = b'\\';
                    size += 1;
                }
                bytes[size] = b;
                size += 1;
                j += 1;
            }
            i += 1;
        }
        (bytes, size)
    }

    pub(crate) fn complete(self, mut description: Value) -> Result<Value> {
        let Value::Map(fields) = &mut description else {
            return Err(Error::Failed);
        };
        for (key, expected) in [
            ("profile", self.profile),
            ("name", self.name),
            ("role", self.role),
        ] {
            match fields.iter().find(|(k, _)| k == key) {
                Some((_, value)) if value.as_str() != Some(expected) => return Err(Error::Failed),
                Some(_) => (),
                None => fields.push((key.into(), expected.into())),
            }
        }
        Ok(description)
    }
}

const fn check_profile(bytes: &[u8]) {
    assert!(!bytes.is_empty() && bytes.len() <= 128 && bytes[0].is_ascii_lowercase());
    let mut i = 1;
    while i < bytes.len() && bytes[i] != b'/' {
        assert!(matches!(bytes[i], b'a'..=b'z' | b'0'..=b'9' | b'.' | b'_' | b'-'));
        i += 1;
    }
    i += 1;
    assert!(i < bytes.len() && matches!(bytes[i], b'1'..=b'9'));
    while i < bytes.len() {
        assert!(bytes[i].is_ascii_digit());
        i += 1;
    }
}

// Checked in const evaluation over the UTF-8 bytes of a valid Rust str.
// Match Unicode White_Space plus the byte-order mark and reject C0/C1.
const fn valid_label(mut bytes: &[u8], limit: usize) -> bool {
    if bytes.len() > limit {
        return false;
    }
    let mut visible = false;
    loop {
        bytes = match bytes {
            [] => return visible,
            [0..=31 | 127, ..] | [0xc2, 0x80..=0x9f, ..] => return false,
            [b' ', rest @ ..]
            | [0xc2, 0xa0, rest @ ..]
            | [0xe1, 0x9a, 0x80, rest @ ..]
            | [0xe2, 0x80, 0x80..=0x8a | 0xa8 | 0xa9 | 0xaf, rest @ ..]
            | [0xe2, 0x81, 0x9f, rest @ ..]
            | [0xe3, 0x80, 0x80, rest @ ..]
            | [0xef, 0xbb, 0xbf, rest @ ..] => rest,
            [_, rest @ ..] => {
                visible = true;
                rest
            }
        };
    }
}

/// Emit the FLOW 1.0 descriptor and WebAssembly entry points.
///
/// The final argument sets the maximum raw data bytes *per payload*. Each
/// aligned region reserves this amount plus 65,560 bytes for framing and
/// metadata. All four fields are compile-time literals. Only wasm32 builds
/// include the mailboxes and exports. See the [crate example](crate).
#[macro_export]
macro_rules! export {
    ($processor:ty, profile = $profile:literal, name = $name:literal,
        role = $role:literal, max_bytes = $max:expr $(,)?) => {
        const _: () = {
            const DESCRIPTION: $crate::Description =
                $crate::Description::new($profile, $name, $role, $max);
            const _: $crate::Description = DESCRIPTION;

            #[cfg(target_arch = "wasm32")]
            const _: () = {
                const SECTION_LEN: usize = DESCRIPTION.section().1;
                #[used]
                #[unsafe(link_section = "flow.descriptor")]
                static DESCRIPTOR: [u8; SECTION_LEN] =
                    *DESCRIPTION.section().0.first_chunk().unwrap();

                const SIZE: usize = $max + $crate::MAX_METADATA + 24;
                #[repr(align(8))]
                struct Mailbox([u8; SIZE]);
                // Keep zero-initialized regions separate from non-zero state
                // so no mailbox contents are embedded in the binary.
                std::thread_local! {
                    static REGIONS: std::cell::RefCell<(Mailbox, Mailbox)> = const {
                        std::cell::RefCell::new((Mailbox([0; SIZE]), Mailbox([0; SIZE])))
                    };
                    static GUEST: std::cell::RefCell<$crate::Guest<$processor>> = const {
                        std::cell::RefCell::new($crate::Guest::new(DESCRIPTION))
                    };
                }

                #[unsafe(no_mangle)]
                pub extern "C" fn flow_version() -> u32 {
                    $crate::VERSION
                }

                #[unsafe(no_mangle)]
                pub extern "C" fn flow_region(kind: u32) -> u64 {
                    REGIONS.with(|slot| {
                        let Ok(mut state) = slot.try_borrow_mut() else {
                            return 0;
                        };
                        let mailbox = match kind {
                            0 => &mut state.0,
                            1 => &mut state.1,
                            _ => return 0,
                        };
                        ((SIZE as u64) << 32) | mailbox.0.as_mut_ptr() as u64
                    })
                }

                #[unsafe(no_mangle)]
                pub extern "C" fn flow_call(opcode: u32, length: u32) -> i32 {
                    REGIONS.with(|slot| {
                        let Ok(mut state) = slot.try_borrow_mut() else {
                            return $crate::Error::Failed as i32;
                        };
                        let (input, output) = &mut *state;
                        GUEST.with_borrow_mut(|guest| {
                            let Some(bytes) = input.0.get(..length as usize) else {
                                guest.abort();
                                return $crate::Error::Space as i32;
                            };
                            match guest.call(opcode, bytes, &mut output.0) {
                                Ok(written) => written as i32,
                                Err(error) => error as i32,
                            }
                        })
                    })
                }
            };
        };
    };
}

#[cfg(test)]
mod tests {
    use super::{Description, valid_label};

    #[test]
    fn section_uses_literal_utf8_and_only_required_escapes() {
        let identity = Description::new("demo/1", r#"é "🌟""#, r"x\y", 1);
        let (bytes, n) = identity.section();
        let expected = r#"{"abi":65536,"profile":"demo/1","name":"é \"🌟\"","role":"x\\y"}"#;
        assert_eq!(&bytes[..n], expected.as_bytes());
        assert!(bytes[n..].iter().all(|&b| b == 0));
    }

    #[test]
    fn label_checks_match_host_boundaries() {
        assert!(valid_label(" \u{feff}工房".as_bytes(), 10));
        assert!(!valid_label("🌟".as_bytes(), 3));
        assert!(valid_label("🌟".as_bytes(), 4));
        for chars in ["", " ", "A\u{1f}", "\u{7f}A", "A\u{9f}", "\u{feff}"] {
            assert!(!valid_label(chars.as_bytes(), 64));
        }
        let whitespace: String = (0..=0x3000)
            .filter_map(char::from_u32)
            .filter(|c| c.is_whitespace())
            .filter(|c| !c.is_control())
            .collect();
        assert!(!valid_label(whitespace.as_bytes(), 128));
    }
}
