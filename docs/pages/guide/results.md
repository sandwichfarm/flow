# Performance results

**Wubl has yet to demonstrate a general CPU advantage over INC.** The studies below used different builds and workloads. Compare paired runs within each study.

## Integrated Rust draft on 28 December 2026

**Product rejected.** [Wubl 5c79ae02](https://github.com/sandwichfarm/wubl/commit/5c79ae02247a9dfc27625b35f79a3ab7547bf27c) pins [FLOW 09d139f5](https://github.com/sandwichfarm/flow/commit/09d139f5f88992b489c5cd81d57917817d850266). It carries the iframe path from the frozen trial into a later Rust application. The editor, guest SDK, offline refill and input handling also differ. This comparison cannot isolate a transport effect.

The [registered order and gates](https://github.com/sandwichfarm/wubl/blob/f272cd52a5ecdd3dbab35a4b447241e315fdf693/docs/performance/flow/integration/registration.md) kept the original controls, 48 kHz stereo signal, 512-frame guest blocks, 128-frame mixer reads and fixed 40 ms horizon. The local browser was muted. The packaged Mac driver simulated I/O. For this comparison only, the observer bound unpinned instruments in the original River score to the registered current iframe programs. Existing songs opened in Studio retain their historical selection.

The integrated build verified 17 of 18 playbacks, including all 16 project runs. All 48 first MIX switches across the three builds exceeded 8 ms. The integrated build also exceeded the budget on 290 later River switches. Zero project pairs qualified against either control. The packaged input run recorded 15 startup xruns and six skipped plans. The Web input set missed the dispatch and headroom margins against Rust + INC.

In descriptive pairs against Rust + INC, warm Studio exports took 34.63% less time on Web and 37.61% less on the Mac (four and three pairs). River took 8.46% and 8.42% longer (four pairs on each host). The two renders in each integrated project run matched exactly. These results do not establish a general CPU advantage. Functional checks covered both projections and all four source and effect orders separately. Linux CI also reported failures. The drafts remain open.

[All positions and exclusions](https://github.com/sandwichfarm/wubl/blob/f272cd52a5ecdd3dbab35a4b447241e315fdf693/docs/performance/flow/integration/measured.md) · [Verification and coverage](https://github.com/sandwichfarm/wubl/blob/f272cd52a5ecdd3dbab35a4b447241e315fdf693/docs/performance/flow/integration/verification.md) · [Independent replay](https://github.com/sandwichfarm/wubl/blob/f272cd52a5ecdd3dbab35a4b447241e315fdf693/docs/performance/flow/integration/replay.md)

## Frozen iframe trial on 28 December 2026

**Transport inconclusive. Product rejected.** The candidate delivered verified audio in all 18 launches. All 16 candidate project runs missed the editor requirement, leaving **zero qualified project pairs** against either control. The first MIX switch exceeded 8 ms in all 48 project launches, including both controls. This shared editor failure blocked acceptance. The trial could not establish its cause.

Wubl `284ed64b` ran the Rust engine with [FLOW f40b3873](https://github.com/sandwichfarm/flow/commit/f40b3873dc0a4f5f7e2276b74a4db19bf9ffd71e) and a private session per iframe. The controls were [JavaScript with INC](https://github.com/sandwichfarm/wubl/tree/7023da45137667b2fc06129a4b33eb51a95f6f21) and [Rust with INC](https://github.com/sandwichfarm/wubl/tree/a156c42bf0063e6f0444003263940ca2ffe05460). Operator `c83bd354` ran 54 serial launches in muted Chromium and packaged macOS with simulated output. Each project used stereo Float32 at 48 kHz, 512-frame guest blocks, 128-frame mixer reads and a fixed 40 ms horizon. The trial covered iframe processing only.

The table is **descriptive**. Each cell gives the median paired saving in whole-application CPU per second of delivered audio, followed by the number of faster pairs over the number with complete audio and process accounting. A negative saving means higher CPU use. Nine control launches lacked usable evidence or complete delivery. None was repeated or scored as a win.

| Project and host | vs JavaScript + INC | vs Rust + INC |
| --- | ---: | ---: |
| Studio · Chromium | +3.73% · 4/4 | +1.73% · 3/4 |
| Studio · macOS | +0.63% · 1/2 | +0.87% · 2/2 |
| Where the River Widens · Chromium | −1.96% · 0/2 | +0.84% · 2/4 |
| Where the River Widens · macOS | +0.31% · 2/3 | −0.55% · 1/2 |

- **Playback and export.** Each candidate project run delivered all 720,000 steady frames and produced two identical WAVs. One Studio run on macOS reached zero headroom. The second export took 8.3–9.0% longer than Rust with INC across the four paired medians.
- **Editing.** The candidate missed 350 of 960 switch deadlines. Studio missed only the first switch per run. River exceeded 8 ms on 342 of 480 switches, including 334 after the first.
- **Live input.** Each host supplied one comparison with Rust under INC. The candidate’s p99 dispatch rose from 0.8 to 1.1 ms in Chromium and from 1.1 to 1.3 ms on macOS. Both missed the allowed margin. These diagnostics cannot establish repeatability or soundcard latency.

The [Wubl integration draft](https://github.com/sandwichfarm/wubl/pull/208) tracks subsequent engineering work separately. The frozen candidate lacked playback for INC-only documents and rejected non-Latin-1 saves above 131,028 UTF-16 units. Its unit and feature suites recorded 3,390 passes, 44 failures and three related unhandled rejections. The sealed report has SHA-256 `484c029e2c44745ca32c9d847ec8ec7092f13794ebbfe85e741e9303cebf235a`.

## What changed in Wubl

The [first standalone implementation](https://github.com/sandwichfarm/wubl/tree/cac64895c5c5715786f154df98d1b1eedc503c88/docs/performance/flow/audit.md) removed the INC loopback, added seven full-buffer moves and lost last-reader ownership. Those measurements cannot settle the relative speed of the protocols. The [browser experiments](https://github.com/sandwichfarm/wubl/tree/cac64895c5c5715786f154df98d1b1eedc503c88/docs/performance/flow/prototypes/) tested native transfers, metadata and placement separately.

The corrected host gives the last reader the input backing when safe. A JavaScript insert writes into its destination. That [ordinary exclusive path](https://github.com/sandwichfarm/wubl/tree/cac64895c5c5715786f154df98d1b1eedc503c88/docs/performance/flow/ownership.md) has zero explicit transport copies. Shared readers, recovery, sidechains and validation of unchanged high-amplitude inputs can require additional storage. A compiled effect uses [two private-memory copies](https://github.com/sandwichfarm/wubl/tree/cac64895c5c5715786f154df98d1b1eedc503c88/docs/performance/flow/verification/wasm-moves/).

## Playback and editing

[Wubl acd831bf](https://github.com/sandwichfarm/wubl/commit/acd831bfd5ab2626ceeefc15d2fcd692cf3ff9c4) pinned [FLOW f40b3873](https://github.com/sandwichfarm/flow/commit/f40b3873dc0a4f5f7e2276b74a4db19bf9ffd71e). The [registered study](https://github.com/sandwichfarm/wubl/tree/cac64895c5c5715786f154df98d1b1eedc503c88/docs/performance/flow/registration/) attempted 590 application and 127 diagnostic positions once each. The 64-processor playback fixture used 32 Acid instruments and 32 Saturate inserts, including four reviewed JavaScript effects on supervised workers. The iframe comparison did not substitute compiled processors.

| Workload | Original INC → corrected iframe FLOW | Limits |
| --- | --- | --- |
| [64 processors, 15 seconds](https://github.com/sandwichfarm/wubl/tree/cac64895c5c5715786f154df98d1b1eedc503c88/docs/performance/flow/capacity/) | Clean from Play in 6/8 → 8/8. Previous standalone iframe had zero verified clean runs. | Neither iframe implementation sustained 96 processors reliably. |
| [Five minutes](https://github.com/sandwichfarm/wubl/tree/cac64895c5c5715786f154df98d1b1eedc503c88/docs/performance/flow/capacity/) | Web passed 4/4 on each build. Median p99 dispatch fell from 13.6 to 11.7 ms. The longest observed interval fell from 21.8 to 19.8 ms. | The low end of Web headroom fell by 256 frames in three pairs. Desktop passed all criteria in 0/4 → 1/4. |
| [CPU per delivered second at 64](https://github.com/sandwichfarm/wubl/tree/cac64895c5c5715786f154df98d1b1eedc503c88/docs/performance/flow/capacity/comparisons.md) | Web used 6.57% more in the one eligible pair. Desktop saved 1.70% over three eligible pairs. | Four eligible pairs per host and at least 5% median savings were required. |
| [24 seconds of editing](https://github.com/sandwichfarm/wubl/tree/cac64895c5c5715786f154df98d1b1eedc503c88/docs/performance/flow/editor-audit/) | Median paired CPU fell 6.37% on Web and 4.92% on desktop. Web editor main CPU fell 19.58%. | Live input differed at Play. Web physical footprint rose 9.16% and RSS fell 3.11%. The first switch exceeded the UI target. |
| [Live note sessions](https://github.com/sandwichfarm/wubl/tree/cac64895c5c5715786f154df98d1b1eedc503c88/docs/performance/flow/editing/) | 12/12 → 8/12 successful. | Two [Web clock incidents](https://github.com/sandwichfarm/wubl/tree/cac64895c5c5715786f154df98d1b1eedc503c88/docs/performance/flow/web-gaps/) and two [desktop failures](https://github.com/sandwichfarm/wubl/tree/cac64895c5c5715786f154df98d1b1eedc503c88/docs/performance/flow/native-gaps/). |
| [Acid](https://github.com/sandwichfarm/wubl/tree/cac64895c5c5715786f154df98d1b1eedc503c88/docs/performance/flow/acid/) | Every live trial was clean. Warm export throughput cleared the secondary improvement threshold at one instrument. | It missed that threshold at 4, 8, 16 and 32. |

Removing two local routing turns at the same placement saved 5.63% whole-application CPU over three eligible desktop pairs. A fourth relay run dropped work. No Web pair qualified and [strict main-thread accounting](https://github.com/sandwichfarm/wubl/tree/cac64895c5c5715786f154df98d1b1eedc503c88/docs/performance/flow/clocks/) was unavailable on both hosts. A practical loopback advantage remains unverified.

The [machine record](https://github.com/sandwichfarm/wubl/tree/cac64895c5c5715786f154df98d1b1eedc503c88/docs/performance/flow/conditions/) covers a 48 GiB M4 Max running muted Chromium and packaged Electron with a simulated native clock. The sink measures software delivery. Physical input and output latency remain unknown. The [complete study](https://github.com/sandwichfarm/wubl/tree/cac64895c5c5715786f154df98d1b1eedc503c88/docs/performance/flow), [raw files](https://github.com/sandwichfarm/wubl/tree/cac64895c5c5715786f154df98d1b1eedc503c88/docs/performance/flow/runs/), [replay](https://github.com/sandwichfarm/wubl/tree/cac64895c5c5715786f154df98d1b1eedc503c88/docs/performance/flow/replay/) and [independent review](https://github.com/sandwichfarm/wubl/tree/cac64895c5c5715786f154df98d1b1eedc503c88/docs/performance/flow/acceptance.md) retain every failed and missing observation.

## An offline export correction

The [next eight Studio runs](https://github.com/sandwichfarm/wubl/tree/028609ae688031175180e6f34d9d91db7dd217ca/docs/performance/flow/round1/) tested the same Web iframe build with and without one planner change. When the offline queue fills, Wubl now waits for room for a full group. A separate count found 23,540 sends instead of 91,510 for the same 104,960 blocks. The peak queue stayed at 33 positions.

| Warm export in the 64-device editor | Four matched pairs |
| --- | --- |
| Median time to return the WAV | 4.30 s → 2.75 s |
| Paired throughput | +56.60%, all four faster |
| Application CPU time | −45.33% |
| Peak resident and physical memory | +76.34 MiB and +52.80 MiB |

All 16 files, including the first export in each session, matched byte for byte. Original INC took 4.18–4.21 s in earlier runs of this scene, outside these pairs. The immediate editor left application startup unverified. Every run exceeded the UI budget once. This change addresses export scheduling. The original playback and routing results stand.

## A faster effect missed a playback deadline

The [next four desktop pairs](https://github.com/sandwichfarm/wubl/tree/7bcbb7dbddc72fc93aba41c76b9f8f3c69fc668a/docs/performance/flow/round2/) tested sharing filter work in Saturate while both channels had identical histories. At 64 processors, p99 dispatch improved in every pair. In the three pairs with complete accounting, application CPU fell 14–15.5%. The fourth candidate missed contributions to 1,664 frames over 34.67 ms after a 52.7 ms dispatch gap. A separate process counter failure excluded its CPU result.

Wubl kept the original effect. The [failed playback interval](https://github.com/sandwichfarm/wubl/tree/7bcbb7dbddc72fc93aba41c76b9f8f3c69fc668a/docs/performance/flow/round2/failure.md) remains in the study. Neither the effect experiment nor the export correction tested INC in the same pairs.

## Historical baseline

In the original isolated pass-through check, 375 blocks took 29.60 ms with NAP-INC, 31.80 ms with NAP-FLOW and 38.85 ms with the first standalone `window.flow`. These are medians. All six rounds put the three implementations in that order. The [control records](https://github.com/sandwichfarm/wubl/blob/feat/standalone-flow/docs/performance/flow/historical/control-observations.md) cannot isolate the cost of the transport.

**The first study found the shortest 64-module replies on mixed FLOW.** Half the processors used compiled Wasm. That graph started cleanly in all eight trials, matching the original INC release. The all-iframe FLOW graph started cleanly once. At 32 Acid instruments the Wasm export took 332 ms and the iframe export took 779 ms with identical PCM.

These are results for one application on one machine. FLOW does not guarantee a module count or execution time. The [full report](https://github.com/sandwichfarm/wubl/blob/feat/standalone-flow/docs/performance/flow/historical/README.md) includes failures, source and build hashes, raw trials and replay instructions.

## Conditions in the first study

The six historical placements ran on a 16-core Apple M4 Max with 48 GiB of RAM. Web used muted Chromium 159. Desktop used packaged Electron 45.7.0 and the simulated native driver. The tests used 48 kHz stereo Float32 audio with 512 frames per block. Physical audio latency remains unknown. The [corrective experiment](./performance.md) separates the retained version from these initial measurements.

The initial standalone build was [Wubl 73fd8bb5](https://github.com/sandwichfarm/wubl/commit/73fd8bb55fecdb7022f3adad8d08d6338d8a3704) with [FLOW 0d125fb](https://github.com/sandwichfarm/flow/commit/0d125fb742f6549a13f739204c9c1024bd5c2527). Its processors had independent application pins. Measurements of downloaded, restricted processors appear separately.

## Historical starts and 15-second playback at 64 modules

Each graph had 32 Acid → Saturate chains. Mixed graphs used all four source and effect placements equally. Each cell gives clean runs from Play out of four and the median of the runs’ p99 reply times. The horizon stayed at 40 ms. Of 48 attempts, 40 reached playback. All eight Wasm-only attempts failed to mount the entire graph and provide no comparable reply time.

| Placement | Web | Desktop |
| --- | ---: | ---: |
| A · JavaScript + INC | 4/4 · 14.05 ms | 4/4 · 20.65 ms |
| B · Rust + INC | 4/4 · 14.00 ms | 4/4 · 21.00 ms |
| C · Rust + NAP-FLOW | 4/4 · 21.00 ms | 1/4 · 30.20 ms |
| D · FLOW iframe | 1/4 · 28.25 ms | 0/4 · 40.40 ms |
| E · FLOW Wasm | Failed to mount | Failed to mount |
| F · FLOW mixed | 4/4 · 8.20 ms | 4/4 · 6.35 ms |

After startup, D sustained clean playback in all four Web trials and one desktop trial. F also played cleanly in eight 96-module trials. Of 48 excluded capacity trials across both counts, 24 entered playback and produced a master peak of zero. The other 24 timed out waiting for processors, including all 16 large all-Wasm trials. The [excluded runs](https://github.com/sandwichfarm/wubl/blob/feat/standalone-flow/docs/performance/flow/historical/limitations.md#playback-at-64-and-96-modules) explain why no valid paired claim is possible at 96. See the [historical trial ledger](https://github.com/sandwichfarm/wubl/blob/feat/standalone-flow/docs/performance/flow/historical/trial-status.csv) for all tested counts.

**Memory and CPU.** The mixed graph used more memory at the end of the run. Median end-only RSS at 64 modules was 2,317 MiB on Web and 1,958 MiB on desktop, compared with 1,667 and 1,296 MiB for A. RSS can double-count shared pages. A renderer exited during every verified capacity interval. That breaks process continuity, so whole-application CPU and paired RSS are unavailable. The measurements do not establish lower CPU use. The [complete static inventory](https://github.com/sandwichfarm/wubl/issues/220) also grew from 4.96 to 8.25 MB compressed compared with the Rust port. That includes all offline assets. A cold visit may fetch only a subset.

## Historical Acid renders

Six alternating pairs per count compared equivalent DSP on Web. Each timed round waited for every instrument. Readiness is the time to initialize the instrument set. Export measures the second in-memory Studio render. Each cell lists median times in milliseconds for iframe then Wasm.

| Instruments | Ready | Mean round | Export |
| ---: | ---: | ---: | ---: |
| 1 | 16.50 / 46.15 | 0.116 / 0.077 | 64.75 / 65.50 |
| 4 | 27.40 / 57.15 | 0.313 / 0.130 | 93.40 / 73.05 |
| 8 | 41.20 / 69.40 | 0.568 / 0.230 | 186.05 / 105.85 |
| 16 | 63.60 / 93.85 | 1.095 / 0.441 | 376.30 / 160.90 |
| 32 | 111.25 / 142.05 | 2.279 / 0.913 | 778.95 / 332.25 |

Wasm took longer to initialize at every count. At one instrument the Wasm export had a slightly higher median, with a shorter time in two of six pairs. At 32 instruments the median of the six paired iframe/Wasm export ratios was 2.35. No live underruns occurred during the separate four-second windows. See the [historical Acid records](https://github.com/sandwichfarm/wubl/blob/feat/standalone-flow/docs/performance/flow/historical/evidence.md#inspect-one-record) to replay the recorded observations.

## Failures in the first study

- **Large Wasm graphs.** The original 64- and 96-module launches stopped with 60–62 active processors. A separate diagnostic observed a failure to allocate guest memory after compilation. The exact runtime limit remains unknown.
- **Editing and immediate playback.** All twelve standalone sessions in those two workloads failed. A finite summed input exceeded the per-processor output bound. [The host correction](https://github.com/sandwichfarm/wubl/issues/215) preserved the input. Short regression checks then matched the original scene WAV on both hosts. The initial five-minute comparison remains incomplete.
- **Diagnostics.** Two Web memory profiles timed out. Eight more profiles had incomplete counters. The five other controls, including iframe pass-through, produced 41 intact records. The overall diagnostic run failed the completeness requirement.

## Changes in the first study

1. **Kept.** [FLOW 7187499](https://github.com/sandwichfarm/flow/commit/71874992069f69f76759d7f5665f0b3f2ef11838) reuses static validation for identical, independently approved application bytes. Each launch still checks the digest and creates a fresh instance. In [four Chromium pairs](https://github.com/sandwichfarm/flow/issues/4#issuecomment-8072731378), the original admitted 60, 60, 61 and 61 processors. All four revised runs admitted 64 and played cleanly. The failed controls provide no speed comparison. Desktop and 96 modules remain unverified for this change.
2. **Discarded.** A shorter path for common CBOR field names reduced measured main-thread work by about 8% across four desktop pairs. Clean steady runs fell from three to two. Neither build started cleanly at 64 modules. The retained build uses the original codec.

These trials followed the initial comparison. They leave the initial results intact. See [both decisions and raw pairs](https://github.com/sandwichfarm/wubl/blob/feat/standalone-flow/docs/performance/flow/historical/limitations.md#wasm-admission-and-the-codec-trial).

## Authoring costs

The [source inventory](https://github.com/sandwichfarm/wubl/blob/feat/standalone-flow/docs/performance/flow/historical/control-observations.md) counts hand-authored tokens with `gpt-tokenizer` 4.1.2 and `o200k_base`. The gain document includes a slider. Rust uses host controls and a shared manifest costing 152 additional tokens once.

| Example | HTML tokens | Rust tokens | HTML / Wasm gzip bytes |
| --- | ---: | ---: | ---: |
| Gain | 630 | 326 | 972 / 31,725 |
| Note-driven sine | 557 | 592 | 849 / 37,928 |

HTML requires one editable document and zero guest build commands. Each Rust example used one build command with a compiler and SDK already installed. Token counts alone do not measure ease of editing. Try the [single-file example](./author.md) or [compiled workflow](./compiled.md).

## Historical comparisons

The matrix did not include INC with the current Wasm guests. The [earlier Acid trials](https://github.com/sandwichfarm/wubl/blob/b77c1c45f827f990c494a2d0ea09f4d902c6d54f/docs/bench-wasm.json) compared an iframe and a Wasm worker using INC. Both the implementation and the execution boundary changed. The [Rust port results](https://github.com/sandwichfarm/wubl/blob/fcdf6ae9cbc81a6f779fda3492bb398bd56f8ae2/docs/performance/rust/workload.md) used the earlier integration.
