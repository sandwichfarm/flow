# Rust SDK

Use `flow-guest` to write a processor and `flow-meter` to validate or run an independently supplied module. Both references below come from the Rust sources in this checkout.

- <a href="/rustdoc/flow_guest/index.html" rel="external" target="_self">Generated guest API</a> includes the callback trait, metadata values, descriptor, errors and export macro.
- <a href="/rustdoc/flow_meter/index.html" rel="external" target="_self">Generated host API</a> includes static admission, instantiation, memory accounting and calls.

## Guest entry points

Implement <a href="/rustdoc/flow_guest/trait.Processor.html" rel="external" target="_self">Processor</a> on a type holding your instance state.

| Method | When called | Return |
| --- | --- | --- |
| `open(offer)` | Once after registration and negotiation | `Result<(Self, Value)>` with a description map |
| `process(&mut self, block)` | Once for an admitted interval | `Result<()>` after filling `block.output` |
| `signal(&mut self, signal)` | On an ordered control message | `Result<Option<Value>>` and optionally reply bytes |
| `close(&mut self)` | Best effort during normal release | No return data |

The `Block` borrows a read-only input slice and an exact mutable output slice. Use `to_le_bytes()` and `from_le_bytes()` for fixed-width fields. Check your profile's event and sample rules before any mutation.

The <a href="/rustdoc/flow_guest/macro.export.html" rel="external" target="_self">export macro</a> supplies `flow_version`, `flow_region`, `flow_call` and the descriptor. Use it once per compiled module. The [complete project](../guide/compiled.md) includes the Cargo manifest, build flags and guest implementation.

## Errors returned by a guest

| Code | Variant | Host response |
| ---: | --- | --- |
| −1 | `Unsupported` | Report incompatible configuration |
| −2 | `Invalid` | Stop on a malformed or out-of-sequence call |
| −3 | `Space` | Refuse work outside memory or negotiated limits |
| −4 | `Failed` | Surface the processor failure |

Every negative guest return ends the session, including all four codes above. Traps, invalid offsets and exhausted execution budgets are also terminal. Discard the whole output and retire the instance without another call, even for Close. Host-side error values are separate from the four guest status codes.

## Native host sequence

1. Verify and bound the local bytes. Call <a href="/rustdoc/flow_meter/fn.admit.html" rel="external" target="_self">admit</a>. A valid artifact has passed static checks.
2. Check `artifact.descriptor()` against application policy and reserve `artifact.memory_bytes()` plus runtime overhead.
3. Call `artifact.instantiate()` to establish private memory and stable regions. Keep the instance under a supervisor with finite deadlines.
4. Send Open through `processor.call(1, &open)` with the encoded offer. Check Ready. Use opcode 3 with a [24-byte Work prefix](../spec/wasm.md), opcode 5 for Signal and opcode 9 for Close.
5. Check every returned span, state transition and profile result. Retire the instance after failure.

The Rust host handles module admission and metered execution. Your application still owns the timeline, artifact identity, aggregate limits and reportable outcomes. Use the [shared fixtures](../spec/conformance.md) to check a new host.
