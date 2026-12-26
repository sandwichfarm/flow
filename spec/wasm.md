# WebAssembly projection

A FLOW 1.0 compiled guest is one self-contained wasm32 core module. A native host can execute it with four exports and two regions of private memory. A browser host can use a dedicated worker and the same call sequence. Neither the module nor a native host needs HTML, an iframe, a message port or a publishing service.

## Artifact and admission

Start with the exact bytes selected by host policy. Verify their identity and digest, enforce [isolation and resource limits](./isolation.md) and validate the module before executing any guest code. The optional [signed file convention](./isolation.md) is outside the ABI.

The reference browser host rejects a supplied application pin that differs from the expected digest before taking an artifact snapshot or entering the launch queue. An omitted pin selects verified metering by default. A direct build requires independent authorization for its exact digest. An explicit `metered` or `interpreter` policy still applies with an exact pin. A failed launch MUST NOT retry under a different policy. A historical pin authorizes only the selected historical bytes under current host policy. A changed artifact needs a new admission decision.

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
| Globals and exports | 256 globals and at most six exports, restricted to the names and types below |
| Linear memory | Exactly one private memory, declared minimum equal to maximum, 1–512 pages of 65,536 bytes |
| Table | At most one private wasm32 `funcref` table with equal minimum and maximum, at most 4,096 entries |
| Elements | At most 64 segments and 4,096 function indices in total across active, passive and declarative segments. No expression lists |
| Data | At most 512 active and passive segments combined. The optional data count must agree. All segment payloads count toward the artifact ceiling |

Use checked arithmetic for counts, byte spans and aggregate reservations. Validate all sections through end of input, including unused declarations and code. Check active initializers against the actual memory and table during admission or instantiation. Budget for passive segments retained outside linear memory as well as the later work of copying their contents. An instance with no imports and no start function can still require substantial initialization.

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
3. Save both pairs for this instance. Region queries MUST be stable and preserve processing state and mailbox contents. Read both pairs again to confirm stability, then recheck both before each invocation and after it returns successfully. A changed span, detached view or unexpected memory replacement terminates the instance.
4. To support full metadata, the negotiated `maxBytes` MUST fit both `inputCapacity - 65560` and `outputCapacity - 65544`. A nonpositive bound cannot support a session. The first allowance includes a 24-byte prefix. The second includes up to eight bytes of overhead for a maximally sized Signal value.

### Invoke safely

The host keeps generation, pending work and ordinals privately. Only one invocation may run on an instance at a time. At each entry, charge the [execution budget](./isolation.md), verify the regions and check the whole input fits. Write exactly those bytes at the input offset. Call `flow_call(opcode, inputLength)` synchronously. All fixed-width fields below are unsigned little-endian. All lengths exclude unused capacity.

On success the return value is the exact number of bytes starting at the output offset. Require it to fit the checked capacity and the operation's output shape. Reacquire or verify views after guest execution. Even a zero-page [memory growth request can detach views](https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/JavaScript_interface/Memory/grow#detachment_upon_growing). Finish validation and copy or consume the result before any subsequent invocation. Guest memory can never serve as shared storage for another processor.

## Operations

Only opcodes 1, 3, 5 and 9 enter the module. All structured values use the [FLOW CBOR encoding](./wire.md), including its byte and depth limits. Reserved padding bytes MUST be zero. `align8(n)` rounds a nonnegative byte count up to the nearest multiple of eight, leaving aligned values unchanged.

### Open · 1

The first call supplies exactly the encoded [Open map](./core.md) for the guest ABI, without prefix or padding. Its fields are `profile`, `minor`, `rate`, `capacity`, `maxBytes` and optional `config`. The result is exactly one encoded Ready map with `profile`, `minor`, `capacity`, `maxBytes` and optional `description`. Check the profile against the static descriptor before calling. Validate selected limits, protocol minor and all profile requirements. If Ready includes a description, its profile, name and role MUST exactly match the descriptor. Do not accept another Open.

The trusted browser worker negotiates the browser carrier independently. Open and Ready use the same ordered channel as controls and Work. Omit `carrier` to retain the packed browser records. An offer of `carrier: 'native'` requires the same selection in the browser Ready and authorizes independent raw spans for Work and Result. For the native carrier the worker limits offered capacity to the smaller of the requested capacity and 51 slots. The packed limit is 256. The worker removes `carrier` before encoding the guest Open. It validates the guest Ready against that reduced ABI offer and adds the browser selection to its own Ready. A guest that adds a browser field to Ready fails validation. There is no processing probe to infer support. The same compiled artifact can serve either carrier without recompilation.

### Work · 3

| Offset | Type | Field |
| ---: | --- | --- |
| 0 | u64 | Start tick |
| 8 | u32 | Tick count |
| 12 | u32 | Profile metadata bytes `M` |
| 16 | u32 | Raw input bytes `I` |
| 20 | u32 | Exact output bytes `O` |

Enforce the [core interval](./core.md). Require `M ≤ 65536` and both `I` and `O` at most negotiated `maxBytes`. Starting at byte 24 write only the encoded profile value, corresponding to the browser Work map's optional `value` field. If absent, `M = 0`. Zero-pad to `P = 24 + align8(M)`. Write exactly `I` bytes at `P`. Require `inputLength = P + I`. A successful call MUST return `O` with only the raw result bytes. There is no result header, metadata or padding.

The [packed browser Work map](./wire.md) must fit the CBOR limits as a whole. With `value` present, the map adds 19 bytes plus the encoded unsigned `outputBytes` value, four items and one level of nesting. A profile value of at most 65,512 encoded bytes, 16,380 items and depth 23 fits for every legal output length under that encoding. The mailbox alone permits the full CBOR limits for the profile value. The native browser carrier has its own metadata accounting. A host must satisfy both its carrier limits and the guest ABI.

The [same six pixels](./examples.json) as the [browser example](./wire.md) have this complete 30-byte Work input.

```text
02 00 00 00 01 00 00 00 06 00 00 00 00 00 00 00
06 00 00 00 00 04 00 00 00 01 00 7f ff ff
```

Call `flow_call(3, 30)`. Expect 1,024 bytes. In a separate workload, 4,096 input bytes without profile metadata take 4,120 bytes in the input region.

### Browser worker ownership and timing

The native carrier supplies checked, independent, fixed-size allocations. A profile with two input spans defines their lengths and meaning. The worker writes `input` followed by `auxiliary`, omitting absent spans. Their sum is `I`. Only the profile value and those bytes enter the guest. The worker checks that the entire packet fits, writes the prefix and metadata directly into the verified input region, clears every padding byte and writes each raw span once. It rewrites the header and padding even if the guest modified them on the previous call.

The worker can retain two private canonical encodings. One holds a repeated number of at most nine encoded bytes. Both signs of zero encode as integer zero. The other holds a repeated map of at most 256 encoded bytes and 16 scalar or empty-list fields. It compares all keys and values and keeps no caller arrays or guest views. A miss uses the checked CBOR encoder. A profile that uses a number for ordinary Work must authorize this shape for the selected artifact independently. Controls, variable metadata and cached values all preserve the original ABI. A separate worker and fresh binding have their own cache.

After a successful call and final memory and region checks, require exactly `O` result bytes **before** release. Copy them once to independently owned storage and transfer that storage to the host. A consumed first span of the exact size may serve as the return carrier. It has already crossed into private guest memory and has no remaining reader in the worker. A host that needs the original must retain an independent witness or supply a snapshot. All other results get a fresh exact allocation. The guest sees disjoint input and output and never receives a handle to the carrier.

| Browser route | Explicit raw input moves | Explicit raw output moves |
| --- | --- | --- |
| Native, direct or verified metered | One per present span into private memory | One to the carrier |
| Native, interpreter | One per present span into trusted staging and one combined move into interpreter-managed guest memory | One from guest memory to staging and one to the carrier |
| Packed, direct or verified metered | One into the Work record, one into the ABI packet and one into private memory | One private-memory slice and one into the Result record |
| Packed, interpreter | Packed staging plus the interpreter's ingress move | Packed staging plus the interpreter's egress move |

These are successful Work-path copies for nonempty raw data. An exact moved span detaches on successful submission. A borrowed whole span requires a browser snapshot. A borrowed subrange requires copying the authorized bytes into its own allocation. Aliased readers also require independent storage. Count staging before admission, profile-specific transformations, host validation, SDK destination clearing, DSP and browser-internal work separately. Signal still has its own packet, copy and allocation costs.

On native Work the trusted worker reports a finite, nonnegative `elapsedMs` in the browser Result. It measures the synchronous operation from immediately after the supervisor begin notice through private ingress, execution, checks and output acquisition. The interval excludes queueing, browser transport and host validation. A coarse clock may report zero. Packed sessions omit this measurement. Timing stays outside guest-visible values and MUST NOT affect computed results. Both supervisor notices, the independent termination deadline and the worker's own late-return check remain mandatory in the reference implementation.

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

Every negative `flow_call` return ends the session, including −1 through −4. Treat other negative values as unknown errors. Never interpret a negative value as an unsigned length. A trap, resource failure, invalid output or missed deadline also ends the session. On failure discard the entire output. The host MUST NOT invoke `flow_call` on that instance again, even for Close.

A host runtime may use private diagnostics, including its own numeric codes. Those codes are outside the guest ABI.

Cancellation before entry may remove queued work and retire it as skipped. Once inside a call, invalidate delivery and wait for checked completion or terminate the executor. A completed call can have advanced state. Apply the [reset and retirement rules](./core.md) before resuming dependent work. The ABI has no reentrant Cancel, Result or Ready entry point.

## Verified instrumentation

This section defines the optional `metered` execution policy. It applies to a host claiming this policy. The guest still ships the ordinary four-export ABI. A host using an interpreter can use the interpreter's own instruction accounting under the [isolation rules](./isolation.md).

### Prepare a private copy

1. Verify the digest and fully admit the original module. Never accept pre-instrumented bytes from a guest as evidence of metering. The published identity, descriptor and all static ceilings apply to the original.
2. Derive a private execution copy of at most 16,777,216 bytes. Append exactly three mutable globals in order. With `G` original globals these are i64 fuel at `G` initialized to 0, i32 scratch at `G+1` initialized to 0 and i32 remaining call depth at `G+2` initialized to 511. If necessary insert the global section immediately before exports. Append one export, `__flow_fuel`, for global `G`. Keep that export private to the trusted executor.
3. Preserve the header, section order and every byte of untouched sections. Preserve original global and export entries, function order, local declarations, instruction bytes and immediates, including padded indices. Insert only the guards below. Recompute affected body and section sizes and vector counts. Use shortest LEB128 encodings for new lengths, counts, indices and constants.
4. Validate the entire copy as Wasm. Independently parse both byte sequences and verify the prescribed relation through the end of every section, body and module. Check each payment, target, private index, operation, operand and guard placement. Reject unrecognized instructions, modifications, extra bytes and references from original code to the new globals. A successful Wasm type check alone cannot establish that the guards are present.
5. Snapshot the verified copy in trusted memory. Instantiate only that copy in a fresh supervised executor. No import or start function can enter the guest during instantiation. Apply the [initialization, fuel and deadline limits](./isolation.md). On any refusal, trap or missing check, discard the instance and any pending output. The host MUST NOT try another execution policy.

The verifier accepts valid original instructions only in the following hexadecimal opcode ranges. These ranges narrow the earlier admission rules. They cannot enable a disabled feature. For prefix `fc`, decode the subopcode as an unsigned LEB128 integer.

| Opcode | Permitted values |
| --- | --- |
| Single-byte opcode | `00–05`, `0b–11`, `1a–1c`, `20–26`, `28–c4`, `d0–d2` |
| `fc` subopcode | `00–11` |

### Charge instructions

Partition each function's original instruction stream into consecutive runs. End a run immediately after 64 instructions or the first `block`, `loop`, `if`, `else`, `end`, `br`, `br_if`, `br_table`, `return` or `unreachable`, whichever comes first. Include the terminating instruction. The function entry, each loop iteration and each branch continuation therefore encounter a charge. A return to a caller resumes a run it already paid for.

Prepay one unit per original instruction in the run, including structural markers. On the first run of every function invocation add `ceil(declaredLocals / 8)`, excluding parameters. The resulting payment is in 1 through 576. Guards themselves incur no recursive charge.

For these operations, charge the following **additional** amount immediately before executing the instruction, even when the requested operation will fail. The top i32 operand is the requested length. Zero-extend it to i64 before arithmetic.

| Instruction | Extra payment for unsigned length `n` |
| --- | ---: |
| `memory.copy`, `memory.fill`, `memory.init` | `ceil(n / 4)` for bytes |
| `memory.grow` | `n × 16384` for pages |
| `table.copy`, `table.fill`, `table.init`, `table.grow` | `n × 2` for elements |

Before every `call` and `call_indirect`, trap if remaining depth is zero, then decrement it. Increment it immediately after a normal return. The initial 511 allows at most 512 simultaneous guest frames including the top-level entry. A trap is terminal, so a failed invocation can never reuse an unbalanced counter. The engine can reach its own stack limit sooner.

### Guard templates

The following sequences define the insertions in linear Wasm notation. Substitute the appended global indices for `F`, `S` and `D` in order. Expand upper-case sequence names inline. `TRAP` uses an empty block type. A debit stores the signed difference and traps on a negative balance before the charged operations. All guards finish their control constructs before the next original instruction and preserve its operands.

```text
TRAP       = if unreachable end
DEBIT      = i64.sub global.set F global.get F i64.const 0 i64.lt_s TRAP
PREPAY(k)  = global.get F i64.const k DEBIT
BEFORECALL = global.get D i32.eqz TRAP global.get D i32.const 1 i32.sub global.set D
AFTERCALL  = global.get D i32.const 1 i32.add global.set D
BULK(cost) = global.set S global.get F global.get S i64.extend_i32_u cost DEBIT global.get S
BYTES      = i64.const 3 i64.add i64.const 2 i64.shr_u
PAGES      = i64.const 14 i64.shl
ELEMENTS   = i64.const 1 i64.shl
```

Insert `PREPAY(k)` first in each run, then surround each call with `BEFORECALL` and `AFTERCALL` or precede a variable-cost instruction with the corresponding `BULK` template. For example, a first run with nine locals and three instructions prepays five units. If one instruction is `memory.fill` of nine bytes, it debits three more before the fill. Even the largest possible extra charge, `(2^32 − 1) × 16384`, fits in a signed i64.
