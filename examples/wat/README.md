# Hand-written FLOW module

[histogram.wat](histogram.wat) implements the [byte histogram](../histogram/README.md) directly from the [Wasm ABI](../../spec/wasm.md). It imports nothing and has five fixed memory pages. The two aligned regions start at offsets 4,096 and 147,456 and each holds 131,096 bytes.

To keep the independent parser small, Open accepts only the 63-byte offer in [the vectors](../histogram/vectors.json). It compares all bytes before copying the prepared 124-byte Ready response. The only supported Signal is the padded text `"ping"`. Work accepts arbitrary pixel blocks within the negotiated limits and computes each result from scratch.

From the repository root, assemble with the workspace tool and validate the resulting file. Enable annotations so the assembler preserves the `flow.descriptor` custom section.

```sh
mkdir -p target
pnpm exec wat2wasm --enable-annotations examples/wat/histogram.wat -o target/histogram-wat.wasm
cargo run --locked -p flow-meter --bin flow-validate -- target/histogram-wat.wasm
```

The [interoperability checks](../histogram/tests/interop.test.mjs) run this guest alongside the Rust processor. A [second assembler](../histogram/tests/assemble.rs) checks that the same source and descriptor compile through the Rust `wat` parser.
