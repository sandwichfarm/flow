# Measure performance

Measure useful output under a fixed workload. A faster kernel can coexist with slower startup, more memory or a late result. Record each dimension separately. The [results page](./results.md) distinguishes observations from historical controls.

## Define the comparison

Wubl's matched experiment uses six placements. The original, Rust pilot and Rust port are separate revisions. The last three placements share one application build.

| Arm | Application and processor placement |
| --- | --- |
| A | [Original JavaScript with INC](https://github.com/sandwichfarm/wubl/tree/7023da45137667b2fc06129a4b33eb51a95f6f21) |
| B | [Rust pilot with INC](https://github.com/sandwichfarm/wubl/tree/a156c42bf0063e6f0444003263940ca2ffe05460) |
| C | [Rust port with the earlier NAP-FLOW experiment](https://github.com/sandwichfarm/wubl/tree/fcdf6ae9cbc81a6f779fda3492bb398bd56f8ae2) |
| D | Rust with standalone iframe processors |
| E | Rust with standalone Wasm processors |
| F | Rust with the four source and effect pairings in equal rotation |

Compare A with D and C with D for the application change. Compare D with E and F for placement. Revisions A through C contain other changes. To isolate causes, also replay an identical planner trace, pass the same bytes through a no-op processor and measure equivalent DSP with and without transport.

## Keep the workload fixed

1. Pin revisions, build hashes, guest bytes, seeds, score, automation, browser or desktop runtime, driver, hardware, power state and host load. Use fresh profiles. Keep one measurement job active at a time.
2. Build equal Acid → Saturate chains at 48 kHz with 512-frame stereo Float32 blocks. Check PCM and event order before timing. Use the same UI load, validation, audio settings and 40 ms lead policy.
3. For each host run 16, 32, 64 and 96 modules. Rotate counts and use four arm orders, `ABCDEF`, `FEDCBA`, `DEFABC` and `CBAFED`. Separate launch and drain from the 15-second capacity window.
4. Run editing, capture, live input, scene exports and startup separately. Keep the representative five-minute workload at 64 modules. Preserve exact exported WAV comparisons and check first scheduled samples independently.
5. Record whether each guest is an immutable application asset or a restricted external processor. For Wasm, distinguish interpreter, verified instrumentation and direct execution. Measure startup and delivery separately. Claims apply only to the measured execution path.

A muted browser audio sink and a paced desktop driver measure different systems. Neither measures physical soundcard latency. Report the two hosts independently.

## Read the evidence

Publish the raw rows, interruption log, failures and sample sizes. Include medians, p95, p99, observed maxima, missed deadlines, onset, launch time, CPU per process, resident and graphics memory, allocations, collections and artifact sizes. Keep process membership stable between pairs.

A clean capacity point needs at least three consistent clean trials with no contradictory result, valid signals and receipts, and no lost, skipped, late or degraded audio. Require the 40 ms horizon and measured lead of at most 2,432 frames on Web or 2,560 native frames. Treat masked intervals as unverified. Report the highest clean point and the next tested failure. A pass at the largest tested count gives a lower bound.

For the primary comparison, require at least 5% paired improvement and consistent direction in three of four capacity pairs, matching output and preserved clean capacity and latency margin. Show smaller changes and regressions too. Keep failed or incomplete rows visible. A correctness or isolation failure disqualifies a performance win.

## Reproduce the controls

The [capacity harness](https://github.com/sandwichfarm/wubl/tree/fcdf6ae9cbc81a6f779fda3492bb398bd56f8ae2/tests/bench/sweep) and [Acid comparison](https://github.com/sandwichfarm/wubl/blob/b77c1c45f827f990c494a2d0ea09f4d902c6d54f/docs/bench-wasm.md) document earlier methods. Use the recorded revision, settings and workload for each result. A new measurement needs its own artifacts and provenance.
