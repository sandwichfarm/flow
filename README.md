# FLOW

A host asks a local processor for a bounded interval of work. The processor returns one result. The host owns the clock, the connections, the budget and the decision to accept or discard the answer.

FLOW is a draft processing protocol with two executable projections. **Iframe** processors are single HTML files with a restricted `window.flow` API. **WebAssembly** processors are self-contained binaries with private memory and two reusable buffers. The same application can host both. FLOW has no dependency on a relay, signer, application server or a particular editor.

The host and processor agree on intervals, limits and result ownership once per session. A [browser binding](spec/wire.md#native-work-and-result) can transfer a whole input to its last reader, keeping control messages separate from the processing buffers. A [compiled guest](spec/wasm.md) works through its own checked memory regions. Both follow the same ordering, cancellation and validation rules.

## Start with one file

[Run the processor lab](https://flow.wubl.one/lab/) in a browser, or [download the offline lab](https://flow.wubl.one/flow-lab.html). Both include editable HTML examples and a compiled guest.

Open the [HTML histogram](examples/histogram/index.html) in a text editor. Its script counts each distinct input byte. A FLOW host can run that file offline with no guest compiler. Opening it as an ordinary page leaves the code inert. The [stereo gain control](examples/gain.html) shows an interactive processor.

The same histogram is written in [Rust](examples/histogram/src/lib.rs) and [WebAssembly text](examples/wat/histogram.wat). The conformance tests compare all 256 counters against an independent implementation. Learn the [shared semantics](spec/core.md), [isolation rules](spec/isolation.md), [browser API](spec/iframe.md) and [Wasm ABI](spec/wasm.md).

## Run the reference host

Use Node 26, pnpm 10.24.0 and Rust 1.99.1. Install the WebAssembly target once. The browser packages, example guests and documentation are built locally. The documentation preview is a static file server.

```sh
rustup target add wasm32-unknown-unknown
pnpm install --frozen-lockfile
pnpm build
pnpm docs:build
pnpm docs:dev
```

Open the lab in the preview to run an editable document and compare both projections. The [hosting walkthrough](spec/host.md) covers embedding in another application. Serve the generated ES modules in `dist/` together, including the split chunks. The source entry points can also be imported directly by TypeScript-aware bundlers after `pnpm generate`.

### Use the host in another application

After `pnpm build`, run `pnpm pack:browser`. This creates `dist/flow-browser.tgz` with the ES modules, declarations, license and notices. The command installs the archive in an empty project offline, type-checks every entry point and sends a binary record through the installed codec. The same archive ships in the `flow-browser` CI artifact.

```sh
npm install --offline --ignore-scripts /path/to/flow-browser.tgz
```

Import `connect` from `@sandwichfarm/flow/session`, `mountIframe` from `@sandwichfarm/flow/iframe` or `mountWasm` from `@sandwichfarm/flow/wasm`. Configure your browser bundler to include the split chunks. The archive has no runtime package dependencies. It requires no public registry release.

## Build a compiled guest

The [guest crate](crates/flow-guest) supplies callbacks and mailbox exports. A host can validate a guest without executing application work. The minimal build below compiles the histogram with a fixed memory size and checks the result offline.

```sh
node scripts/generate.mjs histogram
cargo run --locked -p flow-meter --bin flow-validate -- target/wasm32-unknown-unknown/release/flow_histogram.wasm
```

The [binary records](spec/wire.md), [vectors](vectors/) and [guide to adding projections](spec/projections.md) are intended for independent implementations. The Rust SDK is optional.

## Test

```sh
pnpm exec playwright install chromium firefox webkit
cargo test --locked --workspace
pnpm test
pnpm test:browser
pnpm docs:test
rustup toolchain install nightly-2026-12-18 --profile minimal --component llvm-tools-preview --target wasm32-unknown-unknown
pnpm coverage --with-site
```

The line check also needs Clang with a Wasm backend. Use LLVM on macOS. Run the tests after building the repository. Each test opens only local fixtures. The [coverage records](evidence/f40b387/README.md) include the 4,301 executable lines, per-file hashes, the first Linux WebKit timeout and the follow-up with unchanged production code.

## Trust boundary

The host verifies and authorizes the exact bytes before launching a processor. A valid signature alone cannot confer trust. External HTML uses a restricted interpreter and declarative interface. External Wasm runs under metering. Direct execution is reserved for immutable, independently pinned application assets. Never populate the application pin from a document, a project record or the processor’s own data.

Browser scheduling cannot guarantee a hard real-time deadline or an operating-system memory ceiling. Read the [threat model](spec/isolation.md) before hosting third-party processors. The Web publication binding follows an [open proposal](https://github.com/dskvr/nips/pull/32). The protocol itself is independent of that publication format.

The project is licensed under [MIT](LICENSE). Third-party components retain their own licenses.
