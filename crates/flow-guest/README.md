# FLOW Rust guest SDK

Implement one processor in a Rust library and export it as a self-contained wasm32 module. The SDK has no third-party dependencies. It provides the descriptor, fixed mailboxes, metadata codec and lifecycle checks for the [FLOW 1.0 Wasm ABI](../../spec/wasm.md).

## Start with the histogram

From the repository root, build and inspect the [byte histogram](../../examples/histogram/README.md). The example uses Rust 1.95 or newer and the `wasm32-unknown-unknown` target.

```sh
cargo rustc --locked -p flow-histogram --lib --release --target wasm32-unknown-unknown -- \
  -C link-arg=--initial-memory=4194304 -C link-arg=--max-memory=4194304
cargo run --locked -p flow-meter --bin flow-validate -- \
  target/wasm32-unknown-unknown/release/flow_histogram.wasm
cargo test --locked -p flow-guest -p flow-histogram
cargo doc --locked --no-deps -p flow-guest
```

The example's [Cargo manifest](../../examples/histogram/Cargo.toml) uses `cdylib` for the Wasm artifact and `rlib` for ordinary Rust tests. A new guest needs only the local `flow-guest` dependency. Adjust its path to your checkout. The example's `wat` development dependency is for an independent interoperability test.

## Implement a profile

Implement [`Processor`](src/lib.rs) for the type that holds your state. Call `export!` once at module scope. These arguments produce a descriptor, select the profile, and reserve room for up to 65,536 bytes of raw data in either direction.

```rust
flow_guest::export!(
    Histogram,
    profile = "flow.histogram/1",
    name = "Histogram",
    role = "analysis",
    max_bytes = 65536,
);
```

| Callback | Your responsibility |
| --- | --- |
| `open(offer)` | Reject unsupported configuration. Return the initial state and a description map. Use `map! {}` for the standard fields alone. |
| `process(block)` | Check the profile shape and fill the zeroed output slice. Interpret numeric data with explicit byte order. Return `Ok(())` on success. |
| `signal(message)` | Optionally handle a control. Return `Ok(None)` for silence or `Ok(Some(value))` for one response. Append optional bytes to `message.reply` only with a response. |
| `close()` | Optionally release resources on a clean close. A trap or revocation can end the instance immediately. |

The SDK selects minor zero and accepts the offered capacity. It caps the maximum payload at the smaller of the offered ceiling and `max_bytes`. It fills in missing `profile`, `name` and `role` fields of the Ready description and rejects conflicts. Profile identifiers must carry a positive major version. The macro checks the [label limits](../../spec/core.md) at compile time. It escapes quotes and backslashes in the compact JSON descriptor.

`Value` represents control data. Use `map!`, `Value::get` and typed accessors for fields. `None` and `Some(Value::Null)` distinguish an omitted value from a present null. The [codec](src/cbor.rs) checks key order, sizes and numeric bounds. It can allocate for metadata. Send bulk data in byte slices. A Work call without metadata needs no SDK heap allocation.

## Size and test the guest

Each region starts at an eight-byte boundary and reserves `max_bytes + 65560` bytes. Budget for **two** regions plus stack, state and heap. Use equal initial and maximum memory settings in multiples of 65,536 bytes within the host's limits. The example uses 4 MiB. Increasing the data limit may require more memory. Run the validator on the exact bytes you will hand to a host.

The [native harness](src/guest.rs) exposes `Guest::<P>::new(Description::new(...))` and `guest.call(op, input, output)`. It runs the same parsing and callbacks as the Wasm exports. Use a fresh instance after an error. Portable processors use only their explicit inputs and state. Avoid ambient services, nondeterministic seeds, nested calls and retained mailbox references.

[The independent host tests](../../examples/histogram/tests/abi.mjs) drive the compiled exports, including malformed input, fixed regions, output lengths and the shared [CBOR vectors](../../vectors/cbor.json).
