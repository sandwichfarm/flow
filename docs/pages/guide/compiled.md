# Build a Rust guest

Compile the same byte histogram used in the lab. Its output is a self-contained Wasm module. It needs one private memory, three callable exports and no browser page.

## Run the existing build

In the <a href="/lab/" target="_self" rel="external">processor lab</a>, choose **Byte histogram** and **Compare HTML and Wasm**. The second guest is the <a href="/examples/histogram/flow_histogram.wasm" download>compiled module</a> built alongside this site. The host uses a supervised worker to run it with metering enabled.

## Build from a checkout

Start at the root of a reviewed [FLOW source checkout](https://github.com/sandwichfarm/flow). Use Rust 1.95 or later with Cargo. Record the exact revision and toolchain when comparing artifacts. The following commands assume the standard Cargo target directory.

```sh
rustup target add wasm32-unknown-unknown
cargo test --locked -p flow-guest -p flow-histogram
cargo rustc --locked -p flow-histogram --release --lib \
  --target wasm32-unknown-unknown -- \
  -C link-arg=--initial-memory=4194304 \
  -C link-arg=--max-memory=4194304
```

The two linker arguments reserve 4 MiB and cap memory at the same size. This example leaves room for the guest's stack, heap and mailboxes. Choose an appropriate fixed size for each new guest. The projection limits a guest memory to 512 pages of 65,536 bytes.

## Validate before installation

```sh
cargo run --locked -p flow-meter --bin flow-validate -- \
  target/wasm32-unknown-unknown/release/flow_histogram.wasm
```

Check that the reported descriptor names `flow.histogram/1` with role `analysis`. This command checks the original module and initializes the native interpreter. A separate [conformance pass](../spec/conformance.md) checks output and failure behavior.

Before browser deployment, check the selected execution policy on the target engine. The default for an unpinned guest is `metered`. Its [instrumented copy](../spec/wasm.md#verified-instrumentation) must fit within 16 MiB and pass an independent audit. A successful `flow-validate` run gives no guarantee that these checks will pass. Never retry a refused launch under another policy.

Omit `applicationPin` for an external module. A supplied pin must come from the host's own reviewed inventory and match the digest exactly. A mismatch stops the mount, including when you explicitly select metering. For a saved project use the original bytes with the original identity. New compiler output requires a new digest and an independent policy decision.

To run your locally compiled guest in the lab, build the [site from the same checkout](./deploy.md#build-locally). The site build bundles the example produced by `pnpm generate`. Run generation again after changing the Rust source. Each new artifact needs an independent host admission decision.

## Send independent buffers

For a browser host, add `carrier: 'native'` to the offer in [the histogram host example](../spec/host.md). Require the same value in Ready. Leave the field out for a packed session. Both routes run this same compiled module. The trusted worker handles negotiation and presents the original Open and Work bytes to Rust.

Keep the default borrowed input when the caller still needs the pixels. When the request owns an entire fixed allocation with no later reader, `moveInput: true` transfers it on successful dispatch. Once detached, the input cannot be read or reused. A blocked request keeps its allocation. The example's six pixels need one move into private guest memory. The 1,024-byte histogram needs one move into a fresh, independent result allocation for direct or verified metered execution. An equal-sized response can reuse the consumed input carrier. Interpreter execution adds a private staging boundary.

The native Result supplies `elapsedMs` from the worker clock, including the synchronous adapter, execution and validation. Treat a missing measurement separately from an observed zero. Measure dispatch-to-result time on the host if you also need queueing and transport costs. See the [complete ownership and timing rules](../spec/wasm.md#browser-worker-ownership-and-timing).

## Manifest

The example uses a path to the sibling guest SDK. Its `cdylib` target supplies the Wasm file. The `rlib` target supports Rust tests.

<!-- source examples/histogram/Cargo.toml toml -->

## Complete processor

<!-- source examples/histogram/src/lib.rs rust -->

The SDK handles the descriptor, memory regions, metadata and opcode dispatch. The processor checks its own inputs and writes exactly 256 little-endian counters. A stack array is sufficient for this workload.

Use the [Rust SDK reference](../api/rust.md) for the callbacks and error codes. For another language, inspect the <a href="/examples/wat/histogram.wat" download>handwritten Wasm text guest</a>, then implement the [ABI](../spec/wasm.md) directly. Check it against the [same positive and negative fixtures](/examples/histogram/vectors.json).
