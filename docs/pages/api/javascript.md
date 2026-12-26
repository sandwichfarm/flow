# JavaScript API

The reference package is `@sandwichfarm/flow`. These TypeScript declarations are generated from its public entry points during the site build. The compiled browser API uses ordinary JavaScript. Use a reviewed checkout and its lockfile for the [host example](../guide/host.md).

## Choose an entry point

| Task | Entry point | Start with |
| --- | --- | --- |
| Write a document | Host-provided `window.flow` | [Strict callbacks and controls](../spec/iframe.md) |
| Admit HTML or Wasm | `/iframe` or `/wasm` | `mountIframe` or `mountWasm` |
| Schedule blocks | `/session` | `connect(binding.port, options)` |
| Inspect inert HTML | `/strict` | `parseStrictDocument` |
| Inspect a compiled artifact at build time | `/admission` | `await readWasmDescription(bytes)` |
| Implement a trusted binding | `/guest` | `installGuest` |
| Inspect separate Work and Result buffers | `/native` | `packNative` and `decodeNative` |
| Audit the exact reviewed worker program at build time | `/processor-build` | `processorProgram` |
| Read binary fixtures | `/wire` and `/cbor` | `decodeRecord` and `decodeValue` |

All paths in the table are relative to the package name. Documents use the injected facade without imports. A host should keep private ports, resource reservations and signer decisions outside that facade.

The low-level `FlowAPI` type describes binding methods. The [strict document surface](../spec/iframe.md#controls-and-drawing) additionally supplies `control` callbacks and bounded `flow.set` and `flow.draw` operations.

## Calling conventions

- A mount resolves with a disposable binding. Give only the trusted session the binding's port. If mounting fails, report the reason and keep any previous good instance intact.
- A session sends Open once. Wait for `onReady` and finish profile setup before dispatch. A positive work ordinal identifies an accepted request. `undefined` signals backpressure or a closed gate.
- Input and result views can have nonzero byte offsets. Preserve `byteOffset` and `byteLength`. Use ordinary unshared `Uint8Array` values for raw bytes.
- Metadata uses the [negotiated representation](../spec/wire.md#native-work-and-result). An omitted field differs from `null`. Typed declarations alone cannot check a profile or establish artifact authorization.

## Send an owned buffer

Select `carrier: 'native'` in the session offer only for a compatible binding. Open and Ready still use packed records. Use the capacity selected in Ready. Each Work and Result then carries its own fields and exact spans. The recipient checks lengths, identity and limits before delivery.

```js
const input = Uint8Array.of(0, 7, 7, 255)
const ordinal = session.work({
  start: 0, count: 4, outputBytes: 1024,
  input, moveInput: true
})
```

Grant a move only for a whole, fixed buffer after its final local read. A successful transfer detaches **all** views of that buffer. If another reader, retry or validation needs the bytes, omit the grant or preserve an independently budgeted snapshot. A partial view cannot authorize transfer of its neighbors. The optional second span, `auxiliary`, has its own `moveAuxiliary` decision.

Use `context` to correlate a private reservation with a completion and `retainedBytes` to account for held memory. Check data and all staged signals in `validateResult`, including for cancelled work. Commit only from synchronous `onResult` while the job remains current. Return exactly `false` to decline a pending display. A cancellation cannot rewind the processor's state.

## Dispatch a reviewed document

Unpinned HTML runs through restricted interpretation. A mismatched application pin fails. A matching pin alone authorizes neither a separate worker program nor guarded same-task execution. These require additional host decisions at admission. See the [reviewed execution rules](../spec/iframe.md#reviewed-execution-choices) before supplying those options. A program assembled with `processorProgram` still needs its own review, exact pairing and authorization.

## Select Wasm execution

For registry generation, pass an ordinary `Uint8Array` to `readWasmDescription`. It snapshots the selected bytes and runs the bundled static verifier, including the [descriptor checks](../spec/wasm.md#descriptor), without executing the guest. The returned description identifies the artifact. Every launch still requires independent authority, digest verification and runtime admission.

The lab supplies no application pin and follows the release's restricted default policy. An application can explicitly request `'interpreter'` or `'metered'`. The second choice runs a [verified instrumented copy](../spec/wasm.md#verified-instrumentation) under browser supervision.

A supplied application pin must match under every policy. A valid explicit choice selects the restricted execution method even for a pinned build. The value `'direct'` is invalid as an option. Direct execution requires a matching, independently reviewed application pin and no explicit alternative. Keep this policy with the host and stop on admission failure. See the [complete host call](../spec/host.md).

## Generated declarations

Imports between these sections are omitted for readability. Each heading gives a public module path.

<!-- declarations -->
