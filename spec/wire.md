# Metadata and browser records

FLOW 1.0 uses one deterministic encoding for structured values in both projections. The **32-byte record prefix** belongs to the browser port. A [Wasm module](./wasm.md) receives a different, smaller layout. The [machine-readable layout](./layout.json) gives all fixed offsets.

## Structured values

Metadata is either absent where explicitly allowed or exactly one item from the following subset of [CBOR, RFC 8949](https://www.rfc-editor.org/rfc/rfc8949.html#section-3). CBOR multibyte arguments and floating-point values are **big-endian**. Fixed fields in FLOW prefixes are **little-endian**.

| Value | CBOR representation |
| --- | --- |
| Nonnegative integer | Major type 0, maximum 9,007,199,254,740,991 |
| Negative integer | Major type 1, argument `-1 - value`, minimum value −9,007,199,254,740,991 |
| Byte string | Major type 2, length in bytes, then exactly those bytes |
| Text | Major type 3, length in UTF-8 bytes, then well-formed UTF-8 |
| Array | Major type 4, item count, then the items in order |
| Map | Major type 5, pair count, then sorted text keys and their values |
| False, true, null | Single bytes `f4`, `f5`, `f6` respectively |
| Finite non-integer | `fb` followed by IEEE 754 binary64, even when a narrower float could represent it |

For major types 0 through 5, the first byte is `major × 32 + additional`. For an argument from 0 through 23, `additional` is the argument. Otherwise use 24, 25, 26 or 27 followed by 1, 2, 4 or 8 unsigned bytes respectively. Use the smallest width that fits. All lengths are definite.

**Canonical form.** Encode negative zero as integer zero. Reject integral floats, infinities, NaNs, binary16, binary32, tags, undefined, other simple values, indefinite forms and reserved arguments. FLOW fixes the float width and uses [length-first map ordering](https://www.rfc-editor.org/rfc/rfc8949.html#section-4.2.3). A library's default deterministic mode may choose a different float width or ordering.

**Text and keys.** Reject malformed UTF-8, surrogate code points, overlong encodings and values above U+10FFFF. Preserve an initial U+FEFF in a text string. Do not normalize. Sort keys first by UTF-8 byte length, then lexicographically by unsigned UTF-8 bytes. Require strict increase. Duplicate keys, non-text keys and the exact names `__proto__`, `prototype` and `constructor` at any depth are invalid. Decode maps into inert data. Never consult an inherited property to satisfy a required field.

**Limits.** One encoded item including headers, keys and descendants MUST fit in 65,536 bytes and contain at most 16,384 items. Count each container, scalar, key and value once. A byte or text string counts as one item. Root depth is zero. Each key, map value or array element is one level deeper. Maximum depth is 24. Check remaining bytes, depth and item counts before walking a container or allocating from its length. Reject truncation and trailing bytes.

For example, `{"b":0,"aa":0.5}` encodes as `a2 61 62 00 62 61 61 fb 3f e0 00 00 00 00 00 00`. The one-byte key comes first. The fraction takes nine bytes. Null occupies one byte and differs from an omitted field.

A JavaScript binding maps byte strings to private `Uint8Array` values, arrays to dense arrays and maps to plain records. Accept only own enumerable string-keyed data properties. Reject getters, setters, symbol fields, cycles and implicit conversions. Do not pass an untrusted executable object into a trusted realm for inspection. The [JSON Schema](./metadata.schema.json) covers the JSON-compatible subset of Open, Ready and Work. Use the relevant `$defs` member for the opcode. Byte strings, encoded size, negotiation and canonical form require their own checks.

## One record per message

After the [iframe handoff](./iframe.md), the sender MUST transfer one fixed, ordinary, unshared [ArrayBuffer](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Transferable_objects) as the entire message. The receiver MUST reject wrappers, extra ports, shared storage, resizable buffers and malformed records. Close any unexpected transferred ports. A message has no trailing bytes, concatenated records, sender field, extra envelope or additional authority.

```text
0                 8                16                24                32
|ver|op|flags|gen | id    | count  | start           | meta n | data n |
| metadata bytes ... | zero padding to an 8-byte boundary | data ...  |
```

| Offset | Type | Field |
| ---: | --- | --- |
| 0 | u8 | Major version, 1 |
| 1 | u8 | Operation number |
| 2 | u16 | Reserved flags, zero |
| 4 | u32 | Nonzero session generation |
| 8 | u32 | Ordinal or zero as specified below |
| 12 | u32 | Tick count |
| 16 | u64 | Start tick |
| 24 | u32 | Encoded metadata length `M` |
| 28 | u32 | Raw data length `D` |

All offsets are in bytes from the beginning of the message. Read the full u64 before converting to a narrower numeric representation. Only Work and Result carry a [valid positive interval](./core.md). Both start and count MUST be zero for every other operation.

### Operation table

| Code and sender | Ordinal | Metadata | Raw data |
| --- | --- | --- | --- |
| 1 Open, host | 0 | Open map | None |
| 2 Ready, guest | 0 | Ready map | None |
| 3 Work, host | Next host | Work map | Profile input |
| 4 Result, guest | Work target | Optional profile value | Exact requested length |
| 5 Signal, either | Next in sender's stream | One profile value | Optional |
| 6 Cancel, host | Work target | Absent | None |
| 7 Retired, guest | Work target | Absent | None |
| 8 Fault, guest | 0 or work target | Text, 1–128 UTF-8 bytes | None |
| 9 Close, either | 0 | Absent | None |

Use the [Open and Ready maps](./core.md). Work is a map with required `outputBytes` and optional `value`. No other keys are valid. `outputBytes` is the exact unsigned result length, including zero when the profile permits. `value` is the profile's own metadata. Result and Signal carry their profile value directly. A profile that needs interoperability with Wasm MUST permit a result with no metadata.

A work target is a positive ordinal for a Work on this binding. Result MUST echo its start and count too. Fault with ordinal zero terminates the whole session. Fault with a work target identifies the cause of the same terminal failure. A peer Close is terminal and does not require an acknowledgement.

### Validation algorithm

1. Confirm the trusted endpoint, message type and at least 32 bytes. Check the major, flags, opcode, generation, ordinal class and interval. Unknown operations and reserved bits are fatal.
2. Require `M ≤ 65536` and `D ≤ 4194304`. Compute `align8(n) = n + ((8 - n mod 8) mod 8)` using checked arithmetic. The first data byte has offset `P = 32 + align8(M)`. Require `P ≤ buffer length` and `D = buffer length - P`. Maximum record size is 4,259,872 bytes.
3. Require all bytes in `[32 + M, P)` to be zero. If `M` is positive, decode precisely `[32, 32 + M)`. With zero metadata length the value is absent. Zero data length means an empty byte sequence. No final padding follows data.
4. Check operation shape, then apply the [session rules](./core.md) for stale traffic, direction, negotiated limits, command order and pending requests. Check every profile field before use. A parsed record alone cannot prove a valid state transition.
5. The receiver MAY borrow data directly from the validated record. Keep the whole backing allocation charged or snapshot the selected span. Never forward a larger allocation containing bytes outside the authorized input.

## Required example

For [the histogram fixture](./examples.json), Work 1 in generation 9 starts at 4,294,967,298, consumes six pixels and requests 1,024 output bytes. The entire 54-byte message in hex is

```text
01 03 00 00 09 00 00 00 01 00 00 00 06 00 00 00
02 00 00 00 01 00 00 00 10 00 00 00 06 00 00 00
a1 6b 6f 75 74 70 75 74 42 79 74 65 73 19 04 00
00 01 00 7f ff ff
```

The 16-byte map ends exactly at offset 48. A Result without metadata is 1,056 bytes. A separate request for 4,096 bytes with no result metadata requires a 4,128-byte Result. A 4,127-byte message fails either framing or the pending length check, even if its data length field was shortened to match.
