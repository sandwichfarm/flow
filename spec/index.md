# FLOW 1.0 specification

A local application sends a processor a bounded interval of work. The processor returns one answer. The host checks it, decides who can use it and can retire the processor at any time.

An image editor can ask for a histogram of 4,096 pixels. A streaming application can ask for the next 512 samples. Each request has a start tick, a count, an input and an exact output size. The application defines what those bytes mean.

## Implement a processor

Choose a **profile** that defines the data and timing rules, then a **projection** that defines how the processor runs. Two projections are specified here.

| I want to | Start here |
| --- | --- |
| Write one editable, offline document | [Iframe and window.flow](./iframe.md) |
| Export a compiled module from any language | [WebAssembly ABI](./wasm.md) |
| Understand the same calculation in both | [Histogram profile and reference cases](./conformance.md) |

## Implement a host

1. Read the [core contract](./core.md) for admission, version negotiation, time, order, cancellation and ownership.
2. Apply [isolation and failure handling](./isolation.md) before processing any untrusted bytes.
3. Implement the [representation](./wire.md) used by your projection. A browser can move the input and destination as independent allocations. A native Wasm host can call the module directly.
4. Follow the [host walkthrough](./host.md), then exercise the [conformance cases](./conformance.md). The [extension guide](./projections.md) covers another runtime or profile.

## Status and conventions

FLOW 1.0 is an experimental independent protocol. The protocol version, SDK release, profile version and artifact revision each have their own meaning. A host and processor can implement this specification without using the reference SDK, a publishing service or a particular application.

The capitalized requirements MUST, MUST NOT, REQUIRED, SHALL, SHALL NOT, SHOULD, SHOULD NOT, RECOMMENDED, MAY and OPTIONAL have the meanings in BCP 14, [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119) and [RFC 8174](https://www.rfc-editor.org/rfc/rfc8174). Only uppercase uses carry that force. The core, isolation rules, applicable projection, metadata and named profile specify conformance. The conformance chapter defines expected outcomes. Walkthroughs, implementation defaults and extension advice are informative. A test passing on one runtime makes no claim about another.

All sizes count bytes unless stated otherwise. KiB and MiB mean 1,024 and 1,048,576 bytes. Integer ranges include both limits. Intervals use an exclusive end. The [layout tables](./layout.json), [metadata schema](./metadata.schema.json), [descriptor schema](./descriptor.schema.json) and [binary examples](./examples.json) support implementers. Apply the prose rules too, especially for byte limits, state and cross-field checks.
