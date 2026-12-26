# Performance results

**The first standalone implementation regressed.** Its iframe path removed a routing loop but packed and copied audio at multiple boundaries. It also lost Wubl's last-reader transfer. The earlier conclusion that INC is inherently faster is withdrawn. The old trials compare complete implementations with different host checks, scheduling, ownership and serialization costs.

## Historical baseline

In the original isolated pass-through check, 375 blocks took 29.60 ms with NAP-INC, 31.80 ms with NAP-FLOW and 38.85 ms with the first standalone `window.flow`. These are medians. All six rounds put the three implementations in that order. The [control records](https://github.com/sandwichfarm/wubl/blob/feat/standalone-flow/docs/performance/flow/control-observations.md) cannot isolate the cost of the transport.

**Mixed FLOW had the shortest reply times at 64 modules.** Half the processors used compiled Wasm. That graph started cleanly in all eight trials, matching the original INC release. The all-iframe FLOW graph started cleanly once. At 32 Acid instruments the Wasm export took 332 ms and the iframe export took 779 ms with identical PCM.

These are results for one application on one machine. FLOW does not guarantee a module count or execution time. The [full report](https://github.com/sandwichfarm/wubl/blob/feat/standalone-flow/docs/performance/flow/README.md) includes failures, source and build hashes, raw trials and replay instructions.

## What we measured

The six historical placements ran on a 16-core Apple M4 Max with 48 GiB of RAM. Web used muted Chromium 159. Desktop used packaged Electron 45.7.0 and the simulated native driver. The tests used 48 kHz stereo Float32 audio with 512 frames per block. Physical audio latency remains unknown. The [corrective experiment](./performance.md) separates the retained version from these initial measurements.

The initial standalone build was [Wubl 73fd8bb5](https://github.com/sandwichfarm/wubl/commit/73fd8bb55fecdb7022f3adad8d08d6338d8a3704) with [FLOW 0d125fb](https://github.com/sandwichfarm/flow/commit/0d125fb742f6549a13f739204c9c1024bd5c2527). Its processors had independent application pins. Measurements of downloaded, restricted processors appear separately.

## Starting and sustaining 64 modules

Each graph had 32 Acid → Saturate chains. Mixed graphs used all four source and effect placements equally. Each cell gives clean runs from Play out of four and the median of the runs’ p99 reply times. The horizon stayed at 40 ms. Of 48 attempts, 40 reached playback. All eight Wasm-only attempts failed to mount the entire graph and provide no comparable reply time.

| Placement | Web | Desktop |
| --- | ---: | ---: |
| A · JavaScript + INC | 4/4 · 14.05 ms | 4/4 · 20.65 ms |
| B · Rust + INC | 4/4 · 14.00 ms | 4/4 · 21.00 ms |
| C · Rust + NAP-FLOW | 4/4 · 21.00 ms | 1/4 · 30.20 ms |
| D · FLOW iframe | 1/4 · 28.25 ms | 0/4 · 40.40 ms |
| E · FLOW Wasm | Failed to mount | Failed to mount |
| F · FLOW mixed | 4/4 · 8.20 ms | 4/4 · 6.35 ms |

After startup, D sustained clean playback in all four Web trials and one desktop trial. F also played cleanly in eight 96-module trials. Of 48 excluded capacity trials across both counts, 24 entered playback and produced a master peak of zero. The other 24 timed out waiting for processors, including all 16 large all-Wasm trials. The [excluded runs](https://github.com/sandwichfarm/wubl/blob/feat/standalone-flow/docs/performance/flow/exclusions.md) explain why no valid paired claim is possible at 96. See the [capacity tables](https://github.com/sandwichfarm/wubl/blob/feat/standalone-flow/docs/performance/flow/capacity.md) for all tested counts.

**Memory and CPU.** The mixed graph used more memory at the end of the run. Median end-only RSS at 64 modules was 2,317 MiB on Web and 1,958 MiB on desktop, compared with 1,667 and 1,296 MiB for A. RSS can double-count shared pages. A renderer exited during every verified capacity interval. That breaks process continuity, so whole-application CPU and paired RSS are unavailable. The measurements do not establish lower CPU use. The [complete static inventory](https://github.com/sandwichfarm/wubl/issues/220) also grew from 4.96 to 8.25 MB compressed compared with the Rust port. That includes all offline assets. A cold visit may fetch only a subset.

## Rendering Acid

Six alternating pairs per count compared equivalent DSP on Web. Each timed round waited for every instrument. Readiness is the time to initialize the instrument set. Export measures the second in-memory Studio render. Each cell lists median times in milliseconds for iframe then Wasm.

| Instruments | Ready | Mean round | Export |
| ---: | ---: | ---: | ---: |
| 1 | 16.50 / 46.15 | 0.116 / 0.077 | 64.75 / 65.50 |
| 4 | 27.40 / 57.15 | 0.313 / 0.130 | 93.40 / 73.05 |
| 8 | 41.20 / 69.40 | 0.568 / 0.230 | 186.05 / 105.85 |
| 16 | 63.60 / 93.85 | 1.095 / 0.441 | 376.30 / 160.90 |
| 32 | 111.25 / 142.05 | 2.279 / 0.913 | 778.95 / 332.25 |

Wasm took longer to initialize at every count. At one instrument the Wasm export had a slightly higher median, with a shorter time in two of six pairs. At 32 instruments the median of the six paired iframe/Wasm export ratios was 2.35. No live underruns occurred during the separate four-second windows. See the [Acid comparison](https://github.com/sandwichfarm/wubl/blob/feat/standalone-flow/docs/performance/flow/acid.md) for tails, observed maxima and limits.

## What failed

- **Large Wasm graphs.** The original 64- and 96-module launches stopped with 60–62 active processors. A separate diagnostic observed a failure to allocate guest memory after compilation. The exact runtime limit remains unknown.
- **Editing and immediate playback.** All twelve standalone sessions in those two workloads failed. A finite summed input exceeded the per-processor output bound. [The host correction](https://github.com/sandwichfarm/wubl/issues/215) preserved the input. Short regression checks then matched the original scene WAV on both hosts. The initial five-minute comparison remains incomplete.
- **Diagnostics.** Two Web memory profiles timed out. Eight more profiles had incomplete counters. The five other controls, including iframe pass-through, produced 41 intact records. The overall diagnostic run failed the completeness requirement.

## Two bounded changes

1. **Kept.** [FLOW 7187499](https://github.com/sandwichfarm/flow/commit/71874992069f69f76759d7f5665f0b3f2ef11838) reuses static validation for identical, independently approved application bytes. Each launch still checks the digest and creates a fresh instance. In [four Chromium pairs](https://github.com/sandwichfarm/flow/issues/4#issuecomment-8072731378), the original admitted 60, 60, 61 and 61 processors. All four revised runs admitted 64 and played cleanly. The failed controls provide no speed comparison. Desktop and 96 modules remain unverified for this change.
2. **Discarded.** A shorter path for common CBOR field names reduced measured main-thread work by about 8% across four desktop pairs. Clean steady runs fell from three to two. Neither build started cleanly at 64 modules. The retained build uses the original codec.

These trials followed the initial comparison. They leave the initial results intact. See [both decisions and raw pairs](https://github.com/sandwichfarm/wubl/blob/feat/standalone-flow/docs/performance/flow/tuning/README.md).

## Authoring costs

The [source inventory](https://github.com/sandwichfarm/wubl/blob/feat/standalone-flow/docs/performance/flow/control-observations.md) counts hand-authored tokens with `gpt-tokenizer` 4.1.2 and `o200k_base`. The gain document includes a slider. Rust uses host controls and a shared manifest costing 152 additional tokens once.

| Example | HTML tokens | Rust tokens | HTML / Wasm gzip bytes |
| --- | ---: | ---: | ---: |
| Gain | 630 | 326 | 972 / 31,725 |
| Note-driven sine | 557 | 592 | 849 / 37,928 |

HTML requires one editable document and zero guest build commands. Each Rust example used one build command with a compiler and SDK already installed. Token counts alone do not measure ease of editing. Try the [single-file example](./author.md) or [compiled workflow](./compiled.md).

## Historical comparisons

The matrix did not include INC with the current Wasm guests. The [earlier Acid trials](https://github.com/sandwichfarm/wubl/blob/b77c1c45f827f990c494a2d0ea09f4d902c6d54f/docs/bench-wasm.json) compared an iframe and a Wasm worker using INC. Both the implementation and the execution boundary changed. The [Rust port results](https://github.com/sandwichfarm/wubl/blob/fcdf6ae9cbc81a6f779fda3492bb398bd56f8ae2/docs/performance/rust/workload.md) used the earlier integration.
