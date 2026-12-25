# JavaScript API

The reference package is `@sandwichfarm/flow`. These TypeScript declarations are generated from its public entry points during the site build. The compiled browser API uses ordinary JavaScript. Use a reviewed checkout and its lockfile for the [host example](../guide/host.md).

## Choose an entry point

| Task | Entry point | Start with |
| --- | --- | --- |
| Write a document | Host-provided `window.flow` | [Strict callbacks and controls](../spec/iframe.md) |
| Admit HTML or Wasm | `/iframe` or `/wasm` | `mountIframe` or `mountWasm` |
| Schedule blocks | `/session` | `connect(binding.port, options)` |
| Inspect inert HTML | `/strict` | `parseStrictDocument` |
| Implement a trusted binding | `/guest` | `installGuest` |
| Read binary fixtures | `/wire` and `/cbor` | `decodeRecord` and `decodeValue` |

All paths in the table are relative to the package name. Documents use the injected facade without imports. A host should keep private ports, resource reservations and signer decisions outside that facade.

The low-level `FlowAPI` type describes binding methods. The [strict document surface](../spec/iframe.md#controls-and-drawing) additionally supplies `control` callbacks and bounded `flow.set` and `flow.draw` operations.

## Calling conventions

- A mount resolves with a disposable binding. Give only the trusted session the binding's port. If mounting fails, report the reason and keep any previous good instance intact.
- A session sends Open once. Wait for `onReady` and finish profile setup before dispatch. A positive work ordinal identifies an accepted request. `undefined` signals backpressure or a closed gate.
- Input and result views can have nonzero byte offsets. Preserve `byteOffset` and `byteLength`. Use ordinary unshared `Uint8Array` values for raw bytes.
- Metadata must satisfy the [CBOR rules](../spec/wire.md). An omitted field differs from `null`. Typed declarations alone cannot check a profile or establish artifact authorization.

## Select Wasm execution

The lab supplies no application pin and follows the release's restricted default policy. An application can explicitly request `'interpreter'` or `'metered'`. The second choice runs a [verified instrumented copy](../spec/wasm.md#verified-instrumentation) under browser supervision.

An explicit choice takes precedence over an application pin. The value `'direct'` is invalid as an option. Direct execution requires a matching, independently reviewed application pin and no explicit alternative. Keep this policy with the host and stop on admission failure. See the [complete host call](../spec/host.md).

## Generated declarations

Imports between these sections are omitted for readability. Each heading gives a public module path.

<!-- declarations -->
