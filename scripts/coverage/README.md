# Executable line coverage

Use the repository's Node, pnpm and Rust versions. Coverage needs a Clang with a Wasm backend and the matching LLVM tools from the pinned Rust nightly. On macOS, install LLVM and put its bin directory on PATH or set `CC_wasm32_unknown_unknown` to its Clang. Release builds use the normal Rust toolchain.

```sh
rustup target add wasm32-unknown-unknown
rustup toolchain install nightly-2026-12-18 --profile minimal --component llvm-tools-preview --target wasm32-unknown-unknown
pnpm install --frozen-lockfile
pnpm exec playwright install chromium firefox webkit
pnpm build
pnpm docs:build
pnpm docs:test
pnpm coverage --with-site
```

`pnpm coverage` runs the protocol, SDK and examples. The site option also validates the prior browser report against every lab and theme source in the checkout. CI runs the normal workspace, protocol, browser and documentation tests separately. Timing measurements use uninstrumented builds.

For a focused run, use `pnpm coverage:web`, `pnpm coverage:rust` or `node scripts/coverage.mjs --wat`. These commands replace their own reports. A full run checks the collector itself and writes `coverage/summary.md` and `coverage/summary.json`.

## Reading the evidence

Each production file has a source digest, sorted executable line numbers, the number of new lines, the covered count, missing lines, unmapped locations and target evidence. All executable lines in this initial release are new. A file with no executable statements contributes zero to the denominator. The revision is a SHA-256 digest of the sorted path and source-digest pairs. A source change during collection invalidates the run.

The gate requires a nonempty inventory, all required executions, passing tests and every mapped production line hit. It rejects missing targets, invalid locations, unmatched production functions and stale evidence. A failed or interrupted run has `complete: false`. Use the separate target records to distinguish a hit on one platform from a hit on both. Line coverage makes no assertion about every branch, input, resource bound or deadline.

## Browser, worker, frame and Node

`coverage/web.json` includes the TypeScript runtime, HTML examples and `scripts/generate.mjs`. Node's type stripping preserves source lines. Istanbul instruments each original module before bundling and emits an inline source map. The denominator includes statement starts, conditional arms, logical operands and default argument expressions. Repeated hits on the same line count once. Unloaded files stay in the inventory.

The test runner copies the source into a temporary directory and uses the same probes in the Node module loader and the esbuild plugin. The workspace generator compiles the meter and Histogram. The temporary generator builds all browser entries, including the reviewed processor worker before its supervisor embeds it. Both generator invocations contribute counters. Playwright receives a private run identifier and the original source position on first execution through the debug channel. This also captures workers and opaque frames that close before a final snapshot. Bootstrap and worker entries require hits in their own browser realms. Shared modules combine legitimate unit and browser executions.

The QuickJS facade and example scripts are instrumented inside the interpreter. Their statement locations include the original file's leading lines. A private bitmap survives until disposal of the QuickJS context, including registration failures. The harness reads it through the existing supervisory handles. There are no additional guest globals, host callbacks or protocol messages. The third-party QuickJS engine and generated copies of first-party code do not contribute duplicate lines.

## Native and compiled Wasm

`coverage/rust.json` combines four LLVM exports. Each one also has an LCOV file in the same directory.

- `native` runs the workspace test binaries with LLVM instrumentation. Child invocations of the validator write their own profiles.
- `wasm-tests` executes the wasm32 workspace test binaries through their exported test harnesses.
- `wasm-guest` runs the independent ABI and metadata vectors against an instrumented Rust Histogram guest.
- `wasm-meter` drives the instrumented trusted meter with an unmodified release guest. It checks the interpreter, direct execution and the verified fuel-metered program against the same Histogram cases. Instrumentation changes a module's exports and would interfere with guest admission.

A Cargo workspace wrapper selects first-party code. The isolated test crate links minicov into Wasm only during coverage. After real execution the harness copies counters out of each instance and deduplicates identical snapshots. Snapshot counts are unsuitable as absolute invocation counts. The matching LLVM tools merge those profiles and export the original binaries' line counts.

Every Rust file in a workspace package's source tree is inventoried. A syntax visitor identifies explicit test-only spans and flags production functions without a mapping on either target. Mixed test and production conditions remain in the denominator. The union counts shared lines once. The validator's file and process interface runs natively and remains visible in any Wasm mappings emitted for it.

## Hand-written WAT

`coverage/wat.json` uses the parser's original instruction spans. A second assembly inserts a stack-neutral flag write immediately before each executable function instruction. Structural delimiters and data declarations have no instruction counter. The flags use new globals outside guest memory. The independent host runs both the original and instrumented guests against the ABI vectors. It checks all expected responses and compares complete memory digests at each instance boundary.
