# Metadata and browser records

Use one ordered private endpoint. Open, Ready and control operations use [packed records](#one-record-per-message). Work and Result use the representation selected at Open. The [native carrier](#native-work-and-result) sends ordinary values and transfers independent buffers directly. A [Wasm module](./wasm.md) receives a private call layout. The [machine-readable layout](./layout.json) lists the fields and limits.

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

## Native Work and Result

Select this representation only when both the Open and Ready maps contain `carrier: "native"`. Each Work or Result is one structured-clone message. The receiver MUST check the representation against the live session and reject an unexpected operation or shape. Close unexpected ports and terminate the binding. Never trust a message to choose its own carrier.

The message is a plain record with **all twelve** own enumerable data properties below, no extensions and no capabilities. A dash means the property has value `undefined`. An optional value uses `undefined` when absent. Numeric fields are JavaScript numbers. Apply [core integer and interval limits](./core.md#time-and-order).

| Property | Host → guest | Guest → host |
| --- | --- | --- |
| `op` | 3 | 4 |
| `generation` | Live generation | Echo |
| `id` | Next Work ordinal in the command stream | Echo |
| `start`, `count` | Work interval | Echo both exactly |
| `outputBytes` | Integer 0 through the agreed maximum | — |
| `elapsedMs` | — | Optional finite, nonnegative measurement from the trusted executor |
| `data` | Optional primary buffer | Required buffer of exactly the promised size, including zero |
| `auxiliary` | Optional independent buffer | — |
| `meta` | Optional profile value | Optional profile value |
| `signals` | — | Optional dense array of 1–64 packed Signals |
| `receipt` | — | Optional literal `true` for a held presentation change |

### Buffers

Every buffer is one exact ordinary fixed-length, attached, unshared `ArrayBuffer`. Backings in a message MUST be disjoint, including encoded metadata and every Signal. Check the combined primary and auxiliary length against `maxBytes`. Profiles assign roles, alignment, shapes and byte order. No processing buffer resides in an envelope or in metadata.

An exclusive grant lets the sender list that backing for transfer. Without a grant, an immediate structured clone can isolate a borrowed full input. Copy a valid subrange to a private exact allocation before sending. If the sender defers a borrowed request, take an isolated snapshot at admission. Return the destination by transfer. Do not retain or expose previous output views across a reuse. Never transfer an interpreter heap or a Wasm memory object.

### Metadata

Leave absent metadata undefined. The native form supports a scalar or a map with at most 16 keys. A scalar is null, a boolean, a safe integer, a finite non-integral number or a well-formed string of at most 512 UTF-16 code units. Canonicalize signed integer zero to zero. This rule never converts the contents of a processing buffer.

Keys are ASCII strings of at most 128 bytes, subject to the reserved names above. Each value is a scalar or a dense list of at most 64 items. Each list item is a scalar or a map of at most 16 scalar entries. Apply the same key restrictions at both levels. Preserve list order and canonical key order when exposing the value. Reject holes, accessors and unexpected properties.

Charge 16 bytes per map or array, 8 plus twice the key length per key, 9 per scalar and an additional three bytes per UTF-16 code unit in a string scalar. Charge zero for absence. A sender MAY instead represent any valid metadata value as one exact, independently transferred buffer containing a single [canonical item](#structured-values). Use the latter for values outside the structured subset or exceeding its 65,536-byte charge. Charge the exact encoded size. A raw metadata buffer containing no item is invalid. Byte-string metadata therefore always has an explicit type. A receiver MUST validate either representation before invoking the processor.

### Effects and timing

Each embedded Signal has the enclosing generation, the next guest Signal ordinal and the normal Signal shape and limits. Check the entire batch, at most 262,144 packed bytes, and charge its count and bytes against the receiving rate limits. The host MUST validate the complete profile result and every effect before committing either. Discard effects of failed or cancelled work. Preserve their order at commit. A standalone Signal retains its own ordering and control semantics. Timing is diagnostic. An authored metadata value cannot substitute for an executor measurement.

On a stateful binding, if a result with attached Signals arrives before an earlier outstanding result, hold the batch until its dependencies settle. A later standalone Signal cannot overtake the held batch. Charge it at receipt, preserve its position and keep it even if the earlier batch is cancelled. If two batches would require incompatible dependency and Signal order, terminate before publishing either. Check liveness after every host callback.

### Presentation receipt

Only the trusted presentation adapter can request this receipt. With `receipt: true`, hold the display change until a positive host-to-guest Retired for this exact generation and Work ordinal. Requesting the receipt adds no work ordinal. The host sends it after synchronous acceptance by a live, current job before its original deadline. A replacement using the same slot cannot extend that deadline. Cancel suppresses the change. Remove the pending callback before invoking it. Reject an unknown or duplicate positive receipt for the active generation. A fault or teardown discards outstanding changes. A private implementation MUST bound pending callbacks, bytes and display targets. Ordinary processing needs no receipt.

### Browser credit

The reference browser binding reserves a maximum of 16,777,216 work bytes per instance. Count the packed request length or 128 bytes plus the native metadata charge and both input lengths. Add the promised output length and all retained private bytes, including profile evidence. Reserve before transferring any buffer.

The binding also caps staged completion storage at 33,587,200 logical bytes. Reserve 128 bytes plus two 65,536-byte metadata allowances per packed slot. Native slots add two 262,144-byte Signal allowances. This accounts for transmitted and decoded values. The respective charges are 131,200 and 655,488 bytes. Open can offer up to 256 slots. A native Ready MUST select at most 51 and stay within the offer. These charges bound admission. They do not predict the browser's physical allocation or include the binding's separate runtime and display budgets.

## One record per message

For a packed record the sender MUST transfer one fixed, ordinary, unshared [ArrayBuffer](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Transferable_objects) as the entire message. The receiver MUST reject wrappers, extra ports, shared storage, resizable buffers and malformed records. Close any unexpected transferred ports. A message has no trailing bytes, concatenated records, sender field, extra envelope or additional authority.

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
| 7 Retired, host | Pending native presentation receipt only | Absent | None |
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

The 16-byte map ends exactly at offset 48. A packed Result without metadata is 1,056 bytes. A separate request for 4,096 bytes with no result metadata requires a 4,128-byte packed Result. A 4,127-byte message fails either framing or the pending length check, even if its data length field was shortened to match. On the [native carrier](#native-work-and-result) the corresponding buffer contains exactly 4,096 bytes and the fields travel separately.
