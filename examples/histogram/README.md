# One histogram, three guests

The profile `flow.histogram/1` counts unsigned bytes. For a grayscale image, each byte is one pixel and each tick is one pixel position. The example has no UI or external services.

| Guest | What to inspect |
| --- | --- |
| [Strict HTML](index.html) | One inert document with a callback that writes the result in little-endian order |
| [Rust](src/lib.rs) | The same profile using the [guest SDK](../../crates/flow-guest/README.md) |
| [WebAssembly text](../wat/histogram.wat) | An independently written module supporting the [fixture offer](vectors.json) |

## Request and result

Open with `profile = "flow.histogram/1"`, `minor = 0`, `rate = 1`, `capacity = 2` and `maxBytes = 65536`. Omit configuration. This offer works on all three guests. The Rust guest also accepts other tick rates and capacities and negotiates a payload ceiling between 1,024 and 65,536 bytes.

For each Work call, supply 1 to 65,536 bytes within the negotiated limit. Set `count` to the input length and `outputBytes` to 1,024. Omit profile metadata. Each result starts with fresh counters.

- Bin `i` is the unsigned little-endian 32-bit integer at offset `4 * i`.
- Input `00 07 07 ff` gives counts 1, 2 and 1 in bins 0, 7 and 255 respectively. The other 253 counters are zero.
- The sum of all 256 counts equals the number of input bytes.
- A Signal containing only the text `"ping"` gets one identical Signal in reply.

## Reproduce the comparison

With the workspace dependencies installed, run these commands from the repository root.

```sh
pnpm generate histogram
cargo test --locked -p flow-guest -p flow-histogram
node --test examples/histogram/tests/*.test.mjs
```

The compiled guest is `target/wasm32-unknown-unknown/release/flow_histogram.wasm` under the default Cargo target directory. The [standalone host](tests/abi.mjs) uses the built-in WebAssembly API exclusively on local test artifacts. It checks both compiled guests against [the published call transcript](../../spec/examples.json) and [additional vectors](vectors.json). A [separate test](tests/strict.test.mjs) runs the HTML document through the strict interpreter and compares every bin.

### Read the vectors

All `Hex` strings encode whole bytes with lowercase hexadecimal digits. After the Open and Ready exchange, each entry in `blocks` names a complete Wasm request in `workHex`. The `nonzero` list contains pairs of bin index and expected count. Omitted bins are zero. The first block includes all 1,024 result bytes in `resultHex`.

For each rejection case, start a fresh guest. Use its initial state for `new`, call Open for `active`, and call Open then Close for `closed`. Pass `inputHex` to the listed `op`. Expect the signed return `code` and discard the instance. The tests additionally probe that rejected calls cannot reactivate it.
