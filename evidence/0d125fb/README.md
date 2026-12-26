# FLOW executable line coverage

Both [Linux CI](https://github.com/sandwichfarm/flow/actions/runs/51775364034/job/160062129966) and local macOS arm64 independently covered **3,423 of 3,423** executable lines at [0d125fb](https://github.com/sandwichfarm/flow/commit/0d125fb742f6549a13f739204c9c1024bd5c2527). This is the runtime and guest SDK revision [used in Wubl](https://github.com/sandwichfarm/wubl/blob/73fd8bb55fecdb7022f3adad8d08d6338d8a3704/vendor/flow.json). All 63 source entries have identical source hashes, mapped locations and aggregate coverage in the two reports. The tables count a line once across its test targets. They measure line coverage only.

| System | Full report by target | Original report SHA-256 |
| --- | --- | --- |
| macOS arm64 | [Local run](./macos-arm64.json) | `ccdb4d715df0ba48200befddfe1dec1526cc25ef69f07efd3f950ccaeef880d4` |
| Ubuntu 24.04 x64 | [Linux CI](./ubuntu-x64.json) | `f4838c68d1649ab497ae6a4585ce8740b39d4d3d377d8fdf82772efed61a1888` |

The checked-in JSON keeps one file record per line. To restore the original indentation and verify both hashes, run the following command from this directory.

```sh
for report in macos-arm64.json ubuntu-x64.json
do
  node -e 'console.log(JSON.stringify(require("./" + process.argv[1]), null, 2))' "$report" | shasum -a 256
done
```

Target details can vary. For example, [the handler for a fault before load](../../web/src/iframe-guard.ts#L87) ran under Node on both systems. It also ran inside an iframe on Linux. A missing target hit stays visible in that target's record.

The [collection guide](../../scripts/coverage/README.md) describes the inventory and the commands. Coverage includes the executable processor examples and browser lab. Generated output, the QuickJS engine, tests and build infrastructure are outside the production source inventory. The reports enumerate exclusions. Each file lists mapped lines, missed lines, unmapped lines and its coverage count. The Web SDK, Rust sources and WAT example also list hit locations by execution target.

Source digest `0f48f167b662d72db4bdda3a2950d089aa7a2f47d894ca6db7f3894ac9938d4e`

| Scope | Covered | New lines | Unmapped |
| --- | ---: | ---: | ---: |
| web | 1724 | 1724 | 0 |
| rust | 1478 | 1478 | 0 |
| wat | 62 | 62 | 0 |
| site | 159 | 159 | 0 |
| **Total** | 3423 | 3423 | 0 |

## Rust platforms

The gate combines native and Wasm hits. These counts show each platform’s own mapped lines.

| Platform | Covered | Mapped | Files with misses |
| --- | ---: | ---: | --- |
| native | 1449 | 1449 | None |
| wasm | 1457 | 1478 | `crates/flow-meter/src/bin/flow-validate.rs` (21) |

## Source files

| Scope | Covered | New lines | Unmapped |
| --- | ---: | ---: | ---: |
| `examples/gain.html` | 26 | 26 | 0 |
| `examples/histogram/index.html` | 10 | 10 | 0 |
| `web/src/admission.ts` | 14 | 14 | 0 |
| `web/src/bootstrap.ts` | 8 | 8 | 0 |
| `web/src/byte-view.ts` | 11 | 11 | 0 |
| `web/src/cbor.ts` | 163 | 163 | 0 |
| `web/src/channel.ts` | 52 | 52 | 0 |
| `web/src/executor.ts` | 118 | 118 | 0 |
| `web/src/guest.ts` | 33 | 33 | 0 |
| `web/src/iframe-budget.ts` | 14 | 14 | 0 |
| `web/src/iframe-document.ts` | 43 | 43 | 0 |
| `web/src/iframe-guard.ts` | 46 | 46 | 0 |
| `web/src/iframe-supervisor.ts` | 33 | 33 | 0 |
| `web/src/iframe.ts` | 123 | 123 | 0 |
| `web/src/index.ts` | 0 | 0 | 0 |
| `web/src/negotiation.ts` | 42 | 42 | 0 |
| `web/src/session.ts` | 136 | 136 | 0 |
| `web/src/strict-bootstrap.ts` | 3 | 3 | 0 |
| `web/src/strict.ts` | 0 | 0 | 0 |
| `web/src/strict/display.ts` | 68 | 68 | 0 |
| `web/src/strict/document.ts` | 102 | 102 | 0 |
| `web/src/strict/facade.ts` | 122 | 122 | 0 |
| `web/src/strict/interpreter.ts` | 51 | 51 | 0 |
| `web/src/strict/render.ts` | 83 | 83 | 0 |
| `web/src/strict/style.ts` | 14 | 14 | 0 |
| `web/src/strict/worker.ts` | 29 | 29 | 0 |
| `web/src/types.ts` | 1 | 1 | 0 |
| `web/src/wasm.ts` | 71 | 71 | 0 |
| `web/src/wasm/control.ts` | 0 | 0 | 0 |
| `web/src/wasm/direct.ts` | 32 | 32 | 0 |
| `web/src/wasm/engine.ts` | 33 | 33 | 0 |
| `web/src/wasm/fuel.ts` | 20 | 20 | 0 |
| `web/src/wasm/interpreter.ts` | 10 | 10 | 0 |
| `web/src/wasm/mailbox.ts` | 58 | 58 | 0 |
| `web/src/wasm/reservations.ts` | 57 | 57 | 0 |
| `web/src/wasm/worker.ts` | 21 | 21 | 0 |
| `web/src/wire.ts` | 77 | 77 | 0 |
| `crates/flow-guest/src/cbor.rs` | 183 | 183 | 0 |
| `crates/flow-guest/src/descriptor.rs` | 111 | 111 | 0 |
| `crates/flow-guest/src/guest.rs` | 154 | 154 | 0 |
| `crates/flow-guest/src/lib.rs` | 4 | 4 | 0 |
| `crates/flow-guest/src/value.rs` | 46 | 46 | 0 |
| `crates/flow-meter/src/admission.rs` | 170 | 170 | 0 |
| `crates/flow-meter/src/audit.rs` | 77 | 77 | 0 |
| `crates/flow-meter/src/audit/code.rs` | 66 | 66 | 0 |
| `crates/flow-meter/src/audit/template.rs` | 99 | 99 | 0 |
| `crates/flow-meter/src/audit/tests.rs` | 0 | 0 | 0 |
| `crates/flow-meter/src/bin/flow-validate.rs` | 21 | 21 | 0 |
| `crates/flow-meter/src/bridge.rs` | 66 | 66 | 0 |
| `crates/flow-meter/src/bridge/tests.rs` | 0 | 0 | 0 |
| `crates/flow-meter/src/descriptor.rs` | 56 | 56 | 0 |
| `crates/flow-meter/src/instrument.rs` | 117 | 117 | 0 |
| `crates/flow-meter/src/instrument/guards.rs` | 72 | 72 | 0 |
| `crates/flow-meter/src/instrument/tests.rs` | 0 | 0 | 0 |
| `crates/flow-meter/src/lib.rs` | 40 | 40 | 0 |
| `crates/flow-meter/src/mailbox.rs` | 86 | 86 | 0 |
| `crates/flow-meter/src/processor.rs` | 85 | 85 | 0 |
| `examples/histogram/src/lib.rs` | 25 | 25 | 0 |
| `examples/wat/histogram.wat` | 62 | 62 | 0 |
| `docs/lab/dispatch.mjs` | 34 | 34 | 0 |
| `docs/lab/lab.mjs` | 80 | 80 | 0 |
| `docs/lab/tone.mjs` | 45 | 45 | 0 |
| `docs/.vitepress/theme/index.js` | 0 | 0 | 0 |
