# Introduction

FLOW is a local processing protocol. An application gives a processor an interval of work and the bytes it needs. It accepts a matching answer once or records why that interval failed.

A music editor can ask for 512 stereo frames. An image editor can ask how often each brightness value appears. In both cases the application knows how much output to expect before sending any input.

## Try it in a minute

Open the <a href="/lab/" target="_self" rel="external">processor lab</a> in a modern browser over HTTPS or loopback. Nothing to install. No account, microphone or audio file is needed.

1. Choose **Stereo gain** and press **Run HTML**. The host generates a test tone with peak amplitude `0.250`. At half gain the result peaks at `0.125`.
2. Select **Byte histogram** and press **Compare HTML and Wasm**. The lab runs the editable HTML and a precompiled Rust module on the same four input bytes.
3. Change the input from `0 7 7 255` to `7 7 7 7`. Both processors should return a single nonzero bin containing four.

The examples run in restricted local environments. The lab fetches its own static assets on load. It keeps your edits in memory and discards them on reload.

For a disconnected session, <a href="/flow-lab.html" download="flow-lab.html" target="_self">download the complete lab</a>. Open the saved file in your browser. The processor code, interpreter and compiled module are all inside that one file.

## Learn three terms

| Term | Decision | In the histogram example |
| --- | --- | --- |
| **Host** | Which exact artifact can run, when work begins and where results go | The lab offers one slot and checks the output |
| **Profile** | What each tick and byte means | `flow.histogram/1` counts octets into 256 unsigned counters |
| **Projection** | How to call the processor and contain its execution | A private iframe binding or a Wasm module in a supervised worker |

The same host can use different projections for two stages in one graph. The stages exchange data through the host. A processor never sees the graph or receives a handle to a neighbor.

## Choose a path

- **Write a processor** with [one HTML document](./author.md), or [compile a Rust guest](./compiled.md). Compare their [byte layouts](./histogram.md).
- **Build an application** with the [browser host example](./host.md), then look at [audio routing](./wubl.md) and [migration](./migration.md).
- **Implement the protocol** from the [FLOW 1.0 specification](../spec/index.md). Follow the [lifecycle](./lifecycle.md), [isolation rules](../spec/isolation.md) and [conformance cases](../spec/conformance.md).
- **Give an agent context** with the [machine-readable index and short task files](../agents/index.md).

## Status

FLOW 1.0 is experimental. The protocol, package release, application profile and artifact revision each have independent versions. This guide describes the reference implementation. The [specification](../spec/index.md) identifies the normative requirements. References to proposed publication conventions do not imply adoption by a standards body.
