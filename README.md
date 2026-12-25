# Wasm initialization in short-lived workers

This isolated branch exercises only the browser's built-in worker and WebAssembly APIs. Each page makes 28 workers in order. A worker computes a digest, instantiates a shared helper module and may compile a second, small module. The main thread waits for one result and terminates that worker before creating the next one.

## Run

On Ubuntu 24.04 with Node 26, use a fresh checkout of this branch. Repeat with the other package version (1.65.1 or 1.66.1) to compare WebKit 27.2 builds 2388 and 2413.

```sh
npm install --ignore-scripts --no-save playwright@1.66.1
node node_modules/playwright/cli.js install --with-deps webkit
node compare.mjs
```

The runner launches each bundled Linux WebKit binary in a disposable profile without an inspector. A loopback server supplies the local HTML and collects the result. It never participates in worker execution.

| Case | Difference |
| --- | --- |
| stock | Untouched async fixture in [probe.js](./probe.js) |
| sync | The same script uses the synchronous constructors on the dedicated worker |
| poke | The page sends one extra phase query after one second to a worker that is still busy. The worker does not retry the operation |

The eight-second watchdog applies to every launch. Each case stops at the first incorrect response, delayed wake in the third case or eight completed pages. Counts refer to successful pages. A successful response after a poke is recorded separately from an unassisted launch. A single failure is sufficient to show a liveness problem. A set of successes can only establish what happened during those launches.

For a one-page test, paste the contents of `probe.js` into a secure blank page allowing Wasm and Blob workers and call `await workerCompilationProbe('async')`. On a fresh page compare with `await workerCompilationProbe('sync')`.
