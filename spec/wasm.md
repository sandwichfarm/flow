# WebAssembly projection

A FLOW 1.0 compiled guest is one self-contained wasm32 core module. A native host can execute it with four exports and two regions of private memory. A browser host can use a dedicated worker and the same call sequence. Neither the module nor a native host needs HTML, an iframe, a message port or a publishing service.

## Artifact and admission

Start with the exact bytes selected by host policy. Verify their identity and digest, enforce [isolation and resource limits](./isolation.md) and validate the module before executing any guest code. The optional [signed file convention](./isolation.md) is outside the ABI.

Require a valid [WebAssembly binary module](https://webassembly.github.io/spec/core/binary/modules.html) with binary version 1. Reject import and start sections, including an empty import section. There are no host imports, WASI functions or ambient services. Reject components, shared memory, memory64, multiple memories, threads, custom page sizes, tail calls, extended constant expressions, exception handling, GC types, SIMD and relaxed SIMD.

The portable instruction set comprises core scalar integer and floating-point operations, control flow, ordinary calls, indirect calls, globals, reference types, multi-value functions, sign extensions, saturating float-to-integer conversions and bulk memory within the limits below. No reference crosses the ABI. A processor MUST obey the profile's equivalence rules, including rounding and any specified NaN policy. A portable processor cannot depend on a particular engine's choice of NaN payload.

### Static ceilings

The following limits apply before local host budgets, which MAY be stricter. Reject a module exceeding any applicable limit or requesting an unsupported feature.

| Item | Maximum or requirement |
| --- | --- |
| Artifact | 4,194,304 bytes, 128 custom sections including the descriptor |
| Types | 1,024 function types in at most 65,536 section payload bytes. At most 32 parameters and 32 results per type |
| Functions | 4,096 functions. At most 1,048,576 code bytes after the body count and 131,072 bytes per body |
| Locals | 4,096 declared per body and 65,536 declared across the module |
| Control flow | 128 nested block, loop or if constructs inside a function. Up to 4,096 non-default targets per branch table |
| Globals and exports | 256 globals and the permitted exports below |
| Linear memory | Exactly one private memory, declared minimum equal to maximum, 1–512 pages of 65,536 bytes |
| Table | At most one private wasm32 `funcref` table with equal minimum and maximum, at most 4,096 entries |
| Initialization | 64 element segments with a total of 4,096 function indices, no expression lists. At most 512 data segments |

### Descriptor

Exactly one custom section named `flow.descriptor` MUST follow the WebAssembly custom section framing. The bytes after the section name are a compact UTF-8 [JSON](https://www.rfc-editor.org/rfc/rfc8259#section-4) object of at most 16,384 bytes. There is no terminator or additional length word.

```json
{"abi":65536,"profile":"flow.histogram/1","name":"Histogram","role":"analysis"}
```

- Require `abi` equal to integer 65,536 and the [description fields](./core.md) `profile`, `name` and `role`. Reject an unsupported feature. In 1.0 the top-level `features` and `required` fields, if present, must be empty arrays. Other fields are inert profile data.
- Accept any object member order, preserving it for byte comparisons. Reject repeated names, even with alternate escapes. Reject `__proto__`, `prototype` and `constructor` at every depth. Root depth is zero, maximum nested value depth 24.
- Require valid Unicode, no byte order mark and no whitespace outside strings. Encode quotations and backslashes as `\"` and `\\`. Use the short escapes `\b`, `\t`, `\n`, `\f` and `\r` where applicable. Encode remaining C0 control characters as lowercase `\u00xx`. Use literal UTF-8 for all other characters, including `/`.
- Only integers in the inclusive range ±9,007,199,254,740,991 are allowed as JSON numbers. Use decimal digits, an optional leading minus for negative values, no leading zeroes, no exponent, no fraction and no negative zero. Zero is `0`.

The [descriptor schema](./descriptor.schema.json) checks the structure after parsing. Check the original spelling, duplicate names, depth and UTF-8 byte lengths independently. The descriptor identifies what the guest offers. Trust and resource limits come from the host.

## Four exports

| Export | Exact type | Meaning |
| --- | --- | --- |
| `memory` | Linear memory | The one private memory |
| `flow_version` | `() → i32` | Upper 16 bits major, lower 16 bits minor. Return `0x00010000` |
| `flow_region` | `(i32) → i64` | Kind 0 is host input, kind 1 guest output |
| `flow_call` | `(i32, i32) → i32` | Opcode, input length in bytes. Return signed status or length |

The linker symbols `__data_end` and `__heap_base` MAY also be exported as immutable i32 globals. Reject all other exports, names and signatures. The host MUST NOT depend on optional linker symbols or call a guest allocator.

### Establish the regions

Instantiate with fresh memory and no imports. Check `flow_version()` against the descriptor. For each of `flow_region(0)` and `flow_region(1)`, interpret the i64 result as 64 unsigned bits. Bits 0–31 hold the byte offset. Bits 32–63 hold the byte capacity. A JavaScript host must split the bits using `BigInt` before converting either word to a number.

1. Require each offset divisible by 8. Require each capacity in 1 through 4,259,864 bytes.
2. With memory size `S` require `offset ≤ S` and `capacity ≤ S - offset` before computing the exclusive end. The two half-open regions MUST be disjoint.
3. Save both pairs for this instance. Region queries MUST be stable and preserve processing state and mailbox contents. Recheck both before each invocation and after it returns successfully. A changed span, detached view or unexpected memory replacement terminates the instance.
4. To support full metadata, the negotiated `maxBytes` MUST fit both `inputCapacity - 65560` and `outputCapacity - 65544`. A nonpositive bound cannot support a session. The first allowance includes a 24-byte prefix. The second includes up to eight bytes of overhead for a maximally sized Signal value.

### Invoke safely

The host keeps generation, pending work and ordinals privately. Only one invocation may run on an instance at a time. At each entry, charge the [execution budget](./isolation.md), verify the regions and check the whole input fits. Write exactly those bytes at the input offset. Call `flow_call(opcode, inputLength)` synchronously. All fixed-width fields below are unsigned little-endian. All lengths exclude unused capacity.

On success the return value is the exact number of bytes starting at the output offset. Require it to fit the checked capacity and the operation's output shape. Reacquire or verify views after guest execution. Even a zero-page [memory growth request can detach views](https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/JavaScript_interface/Memory/grow#detachment_upon_growing). Finish validation and copy or consume the result before any subsequent invocation. Guest memory can never serve as shared storage for another processor.

## Operations

Only opcodes 1, 3, 5 and 9 enter the module. All structured values use the [FLOW CBOR encoding](./wire.md), including its byte and depth limits. Reserved padding bytes MUST be zero. `align8(n)` rounds a nonnegative byte count up to the nearest multiple of eight, leaving aligned values unchanged.

### Open · 1

The first call supplies exactly the encoded [Open map](./core.md), without prefix or padding. The result is exactly one encoded Ready map. Check the profile against the static descriptor before calling. Validate selected limits, protocol minor and all profile requirements. If Ready includes a description, its profile, name and role MUST exactly match the descriptor. Do not accept another Open.

### Work · 3

| Offset | Type | Field |
| ---: | --- | --- |
| 0 | u64 | Start tick |
| 8 | u32 | Tick count |
| 12 | u32 | Profile metadata bytes `M` |
| 16 | u32 | Raw input bytes `I` |
| 20 | u32 | Exact output bytes `O` |

Enforce the [core interval](./core.md). Require `M ≤ 65536` and both `I` and `O` at most negotiated `maxBytes`. Starting at byte 24 write only the encoded profile value, corresponding to the browser Work map's optional `value` field. If absent, `M = 0`. Zero-pad to `P = 24 + align8(M)`. Write exactly `I` bytes at `P`. Require `inputLength = P + I`. A successful call MUST return `O` with only the raw result bytes. There is no result header, metadata or padding.

The [same six pixels](./examples.json) as the [browser example](./wire.md) have this complete 30-byte Work input.

```text
02 00 00 00 01 00 00 00 06 00 00 00 00 00 00 00
06 00 00 00 00 04 00 00 00 01 00 7f ff ff
```

Call `flow_call(3, 30)`. Expect 1,024 bytes. In a separate workload, 4,096 input bytes without profile metadata take 4,120 bytes in the input region.

### Signal · 5

Write a u32 metadata length `M` at offset 0, then exactly one encoded profile value at offset 4. Require `1 ≤ M ≤ 65536`. Zero-pad to `P = align8(4 + M)` measured **from the start of the mailbox**. The remaining `inputLength - P` bytes carry optional data, at most negotiated `maxBytes`. Require `P ≤ inputLength` before subtracting.

An empty result emits no Signal. A nonempty result uses exactly the same packing and limits, and represents one guest Signal. The binding allocates the outgoing ordinal. For example, text `"ping"` with no data takes 16 bytes, `05 00 00 00 64 70 69 6e 67 00 00 00 00 00 00 00`.

### Close · 9

Supply zero input bytes and require a zero return. A clean host MAY call this once from the active state. A revoked or failed guest has no guaranteed cleanup. Retire the instance independently of guest cooperation.

## Errors and cancellation

| Return | Meaning |
| ---: | --- |
| −1 | Unsupported configuration or option |
| −2 | Invalid input or operation |
| −3 | Insufficient space |
| −4 | Processor failure |

Reject every other negative return as an unknown status. Never interpret negative values as unsigned lengths. A trap, resource failure, invalid status, invalid output or missing deadline ends the session. A host runtime may use private diagnostics, including its own numeric codes. Those codes are outside the guest ABI.

Cancellation before entry may remove queued work and retire it as skipped. Once inside a call, invalidate delivery and wait for checked completion or terminate the executor. A completed call can have advanced state. Apply the [reset and retirement rules](./core.md) before resuming dependent work. The ABI has no reentrant Cancel, Result or Ready entry point.
