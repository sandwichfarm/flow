# Conformance and executable vectors

A conformance claim MUST identify the implementation and revision, role, projection, trust tier, supported profiles, environment and limits. A processor implements its profile and the guest side of one projection. A host implements the [core](./core.md), [isolation rules](./isolation.md), applicable projection and profile validation. An implementation can support one projection without claiming the other.

The expected outcomes below are normative for the roles they exercise. Reference tools and commands are informative. A test failure disproves the corresponding claim. Passing a finite suite alone cannot establish containment or timing guarantees.

## Start with the shared transcript

The [complete example](./examples.json) describes one session as both [browser records](./wire.md) and [Wasm calls](./wasm.md). Every hex string represents bytes in transmission order, two digits per byte. Read fixed fields little-endian. Preserve the byte order of the embedded CBOR.

For the [native vectors](../vectors/native.json), add the carrier to Open and Ready. Set every property listed in [the layout](./layout.json), including those whose value is `undefined`. Use the same input and output as the example below. The base charges exclude any declared result reservation or retained evidence. Add each valid metadata case separately to Work and check the extra charge. The fallback hex gives the contents of the independent metadata buffer. For negative cases replace the listed fields on the original Work or Result. Reject every such message before processor invocation or delivery.

1. Open generation 9 with the offer below. Require Ready before processing. The fixture description has profile `flow.histogram/1`, name `Histogram` and role `analysis`.
2. Issue Work 1 for ticks [4,294,967,298, 4,294,967,304). The six input bytes are `00 01 00 7f ff ff`. The output is 1,024 bytes with nonzero counts only at bins 0, 1, 127 and 255. Their values in that order are 2, 1, 1 and 2.
3. Send Signal 2 with text `"ping"`. Expect guest Signal 1 with the same text and no data. Then close. Wasm correlates operations by the call stack. The host tracks the same ordinals privately.
4. Repeat with a fresh binding. Apply one negative case at a time. For `hex` cases examine the complete supplied record or Signal mailbox. For `change` cases replace the one byte at the indicated zero-based offset of the **original Result record**. A stale generation has no effect. A wrong count terminates the pending request. Wrong bins fail profile validation even when framing and pending checks succeeded.

```json
{"profile":"flow.histogram/1","minor":0,"rate":1,"capacity":2,"maxBytes":65536}
```

### The histogram profile

This small, stateless reference profile counts unsigned eight-bit values. The test treats each pixel as one tick. It makes no assumption about image geometry.

| Item | Requirement for `flow.histogram/1` |
| --- | --- |
| Open | Positive integer rate. Configuration absent. Selected `maxBytes` at least 1,024. Support the exact offer above for the shared test |
| Ready | Require a description with the negotiated profile and role `analysis` |
| Work | One byte per tick, no profile metadata, `1 ≤ count ≤ min(65536, maxBytes)` and `outputBytes = 1024` |
| Result | Exactly 256 unsigned little-endian u32 counts, no profile metadata. Reset all bins for each request. Value `i` increments the word at offset `4 × i` |
| Signal | The only host Signal is text `"ping"` with no raw data. Echo it exactly once in the guest direction |
| State and failure | Independent intervals. No seed, persistent state or checkpoint. Invalid data fails the request and session. A missing histogram cannot stand in for a valid result |

The host MUST check the total against the count. For conformance, compare every bin bit-for-bit with an independently computed histogram. Include zero-valued bins. A total alone cannot reveal two swapped bins.

## Portable fixtures

| File | How to run it |
| --- | --- |
| [CBOR values](../vectors/cbor.json) | Decode each valid `hex`, check its value where provided and require byte-identical re-encoding. Reject every invalid item. The byte-string case decodes to `00 ff 10 80` |
| [Browser records](../vectors/wire.json) | Read each valid `record` with optional `dataHex` and require exactly the supplied `hex`. Decode independently. Reject each invalid frame. These are isolated framing cases, so an arbitrary positive work ID can appear |
| [Session traces](../vectors/session.json) | Open using the fixed bytes. Reject each `invalid` frame in a separate session. For each entry in `traces`, accept Ready, issue the two Work records and attempt a third. If requested, cancel 1. Inject each named reply and compare cumulative delivery, retirement, credit and closure. Use the separate `replay` object for C05 |
| [Histogram ABI](../examples/histogram/vectors.json) | Compare exact setup bytes, Signal and Work inputs, nonzero counters and guest error codes. Use a fresh instance for each failure case, entering its specified initial state first |
| [Full session](./examples.json) | Run the six-pixel sequence in both projections, then its negative cases. `reject` means invalid bytes, `ignore` means no observable transition, `fail` means refuse delivery and stop the session |

The reference SDK uses the exact `closed` strings in the fixtures and retains slots for staged results. Other hosts compare the cause of closure and account for credit under the [core rules](./core.md). For example, in `C03-ordered` a host can report `available` as one while holding Result 2 for delivery, provided it still charges the retained bytes. The third request before any reply must still encounter backpressure.

`C04-stale` and `C04-retired` deliberately inject both Result and Retired for one cancelled request to exercise host duplicate handling. Guests MUST NOT send both. A recognized duplicate cannot produce a second delivery, retirement or refund. Ignore well-formed stale generations. An unrecognized reply in the current generation ends the session.

The JSON [setup schema](./metadata.schema.json) and [descriptor schema](./descriptor.schema.json) use [JSON Schema 2020-12](https://json-schema.org/draft/2020-12/json-schema-core). They check shape after parsing. Implement byte limits, duplicate detection, canonical encodings, field relationships and state transitions separately.

## Required outcomes

### Session

| ID | Exercise | Required result |
| --- | --- | --- |
| C01 | Unsupported major, required feature, invalid minor selection or increased capacity | Reject before Work. No protocol substitution |
| C02 | Capacity two, issue three requests before a reply | Two reservations. Backpressure for the third. No ID or retained payload for it |
| C03 | Complete the second request first, then repeat it | Accept once. Maintain dependent order. Independent completion can release its slot immediately. No duplicate delivery or refund |
| C04 | Cancel, inject old-generation traffic and race late Result against retirement | Suppress delivery. Keep credit until actual retirement. A skipped stateful interval requires reset. A seek cannot consume an older result |
| C05 | Start counter `v = 1`. Each same-tick control `x` sets `v = 2v + x`. Emit one byte, increment and save `v` | Controls 2 then 3 give byte 11 and checkpoint 12. Reversed controls give 12 and 13. Restore 12 into a fresh binding, apply 3 then 2 and expect 56 and 57 |
| C06 | Fault while a dependent result is staged | Visible terminal failure. Discard staged output, invalidate affected dependencies and leave unrelated instances usable |
| C07 | Offer native. Omit or change the echo, exceed the native slot ceiling, then repeat with valid packed and native pairs | Reject asymmetric choices before work. Never change carrier on a live binding |
| C08 | Send the same Work at one below, exactly at and one above byte and slot limits. Retain private evidence through cancellation | No detachment or ordinal advance on refusal. Release all charges exactly once after a matching terminal outcome |
| C09 | Cancel a staged native answer with Signals. Reject a result after the last Signal fails validation. Revoke during a callback | No effects escape suppressed or invalid work. Do not publish the remaining effects after revocation |

For C05, run the `replay.cases` entries in order, each on a fresh binding with the specified generation. Set Open `config` to `seed` or to the saved checkpoint from the zero-based case named by `restore`. Thus `restore: 0` supplies 12. The reference browser fixture offers `demo.counter/1` with `minor = 2`, `rate = 30`, `capacity = 2` and `maxBytes = 32`. After Ready, send the listed integer Signals in order, then Work at the supplied `start` and `count`.

Compare both `output` and `checkpoint`. The browser fixture requests one output byte and reads the incremented checkpoint from Result metadata. Other projections can expose the same two observations through a test processor. For example, a Wasm test processor could return two raw bytes, the emitted byte followed by the checkpoint. Wasm Work has no Result metadata.

Exercise deadline expiry with the timer callback delayed until after an answer arrives. Withdrawal inside a delivery callback must suppress further staged delivery. Test byte pressure independently of slot pressure. Test the final representable tick, ordinal exhaustion, malformed profile data and idempotent disposal.

### Iframe and browser transport

| ID | Exercise | Required result |
| --- | --- | --- |
| F01 | Optional signed host with no selector, explicit default, FLOW, malformed, unknown or duplicate selectors | Bind exactly the authorized protocol or refuse before frame creation. Identical bytes under two selectors do not share authority |
| F02 | Invalid first message, extra or repeated handoff, child context, replacement, revocation or delayed callback | Only the single registered document can acquire the binding. Close ports, remove the frame and prevent subsequent delivery on failure |
| F03 | Work requests 4,096 bytes. Compare a 4,128-byte packed Result without metadata against one truncated by a byte. On a native binding, compare a 4,096-byte result buffer against a 4,095-byte buffer | Only the exact answer can commit. Charge the full backing allocation |
| F04 | Forbidden markup, unavailable interpreter, excessive controls, allocation or execution | Refuse or stop within policy. No privileged fallback. Preserve a healthy sibling |
| F05 | Send whole exclusive, borrowed, aliased and sliced inputs. Hold an old output view and try subsequent writes | Successful move detaches the sender. Borrowers remain usable. No disclosure of neighbouring bytes and no later output writable through an old view |
| F06 | Change a native property, add an unexpected port, vary raw length or reuse a backing across fields | Reject before commit and close all unexpected capabilities. Preserve the active profile and exact interval checks |
| F07 | Deliver a native strict display receipt, delay one across a control, suppress one and repeat a positive receipt | Release only a matching live change. Do not overwrite a newer control. Refuse duplicate publication and bound the queue |
| F08 | Exercise both reviewed dispatch choices, startup failure, delayed teardown and a nested frame | Neither option exposes the private event or authorizes another endpoint. Revoke invalid frames |
| F09 | For an offered reviewed worker, alter either pin, the program after mount, the registration or the progress response. Reach the launch cap | No unreviewed execution. Snapshot the pair before awaiting. Fail closed without fallback. A stopped processor cannot retain an active grant |

For F03 use the packed representation. For the native equivalent supply the 4,096-byte buffer itself and the matching structured fields. Replay the six-pixel histogram with both representations. Compare every bin and the returned allocation independently. A passing echo does not establish a correct processing path.

**Reference browser Signal budget.** Use a fresh binding with `maxBytes = 262144` for each case. Emit two Signals in one Work callback with text metadata `part-a` and `part-b`. Each label takes seven CBOR bytes, padded to eight. With 131,032 raw bytes per Signal, the two 32-byte headers, aligned metadata and data total exactly [262,144 bytes](./isolation.md#signals).

Run both carriers. At the limit and one byte below, expect both Signals in order, before the packed Result or attached to the native Result. Add one data byte to the second Signal, then try the original lengths with its label changed to `part-end` to cross the alignment boundary. In each excess case the reference guest faults without publishing either Signal or the Result.

### Compiled guests and interoperability

| ID | Exercise | Required result |
| --- | --- | --- |
| W01 | Import, start section, excessive memory, descriptor mismatch, invalid signature or overlapping region | Refuse before use. Reject every statically detectable fault before executing guest code |
| W02 | Valid 4,096-byte reply, short output, changing span, out-of-bounds offset, trap or exhausted fuel | Only the valid output can reach a consumer. Retire a faulty executor without relying on cleanup |
| W03 | For verified instrumentation, change one guard, original instruction, private global, section or length in the execution copy. Also exceed the private copy ceiling | Refuse before instantiation of that copy. Never fall back to another policy |
| W04 | In the instrumented policy, exercise loops, indirect recursion, bulk memory and table operations, including initialization from passive segments | Charge the prescribed amounts before execution. Stop on exhausted fuel or depth. A region check cannot obtain a fresh allowance |
| P01 | Replay published blocks through an independently written host, hand-authored Wasm, a compiled guest and the strict document | Identical bins, intervals, ownership and terminal outcomes for supported commands. Keep isolation results separate for each execution tier |

F01 belongs to applications claiming the optional publication convention. The reference browser loader starts from an already authorized artifact. Signature verification belongs to the application.

W03 and W04 apply to the [verified instrumentation policy](./wasm.md#verified-instrumentation). Include a copy with a valid Wasm type check and an incorrect charge. Compare successful executions of the same original module against the interpreter when both policies are available. Compare the profile results and lifecycle. The two engines can exhaust fuel at different points. Report the selected policy and any earlier engine stack failure separately.

## Reproduce the reference checks

Use a checkout with the pinned dependencies, Node 26, pnpm 10.24.0, Rust 1.95 or later with target `wasm32-unknown-unknown`, and Playwright's matching Chromium, Firefox and WebKit binaries. After dependency provisioning, run from the repository root.

```sh
pnpm generate
node --test spec/*.test.mjs examples/histogram/tests/interop.test.mjs
pnpm test
cargo test --locked --workspace
pnpm test:browser
```

The focused Node command executes the strict document and host examples from these pages. It also checks the hand-written WAT and Rust guests against an independent host. The full Node run includes the same tests and the codec, state machine and browser binding tests. The headless browser suite runs both host snippets against the strict document and the compiled Rust guest offline. It exercises the module with `execution` omitted, then with `'interpreter'` and `'metered'` selected explicitly. Run that cross-projection case alone with `node --test --test-concurrency=1 spec/*.browser.mjs`.

To check a built module separately, run

```sh
cargo run --locked -p flow-meter --bin flow-validate -- \
  target/wasm32-unknown-unknown/release/flow_histogram.wasm
```

The validator checks admission of the original module and initializes the native interpreter, including version and region checks. It cannot certify the publisher, profile arithmetic or the application's authorization. For browser deployment, check the selected execution policy separately. The reference browser SDK defaults to `metered` for unpinned guests. This policy requires a verified execution copy within 16 MiB and successful initialization on the target engine. Admission refusal is terminal.

A report SHOULD include fixture revision, exact artifact digest, runner versions, enforcement settings, observed trace and reproduction command for each failed case. Distinguish passed, failed, unsupported and untested cases. Separate resource measurements from correctness. A faster wrong result still fails.
