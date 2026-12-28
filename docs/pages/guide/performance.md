# Measure performance

Measure useful output under a fixed workload. A faster kernel can coexist with slower startup, more memory or a late result. Record each dimension separately. The [results page](./results.md) distinguishes observations from historical controls.

## Compare the two projects

The [28 December iframe trial](./results.md#frozen-iframe-trial-on-28-december-2026) tested Studio and *Where the River Widens* against two historical controls. Each project and host required four eligible pairs against each control. Advancement required at least 5% median CPU savings and three favorable pairs against JavaScript with INC, plus a favorable median against Rust with INC. All usability, audio, input, isolation and latency checks also had to pass.

Count every switch, including the first MIX switch, against the 8 ms limit. Report a UI failure separately when audio delivery and accounting are complete. Keep those comparisons descriptive. Exclude incomplete playback and invalid accounting from CPU comparisons. Check the first and second export separately and require identical audio. Each host contributed one diagnostic live-input comparison.

## Define the comparison

Wubl's earlier capacity and routing study compared the original application, two intermediate migrations, the retained standalone implementation and the redesigned build. Each browser and desktop series stands on its own. The [historical results](./results.md) used an earlier build for the first standalone comparison.

| Arm | Application and processor placement |
| --- | --- |
| A | [Original JavaScript with INC](https://github.com/sandwichfarm/wubl/tree/7023da45137667b2fc06129a4b33eb51a95f6f21) |
| B | [Rust pilot with INC](https://github.com/sandwichfarm/wubl/tree/a156c42bf0063e6f0444003263940ca2ffe05460) |
| C | [Rust port with the earlier NAP-FLOW experiment](https://github.com/sandwichfarm/wubl/tree/fcdf6ae9cbc81a6f779fda3492bb398bd56f8ae2) |
| D, E, F | Retained standalone application [622bcff3](https://github.com/sandwichfarm/wubl/commit/622bcff337c4a3961cfdd46c9473301751502d6d) with [7187499](https://github.com/sandwichfarm/flow/commit/71874992069f69f76759d7f5665f0b3f2ef11838), using iframe, Wasm and mixed guests respectively |
| I, W, M | Corrected application with iframe, Wasm and mixed guests respectively |
| P | Same corrected JavaScript guests with the alternate eligible placement |
| R | Same build and placement as I, with two extra local routing turns |

Compare I with A for the primary application claim and D for the regression. Compare I with R to isolate the practical contribution of the shorter route. Compare I with P to assess moving selected JavaScript work off frame main. F and M rotate all four source and effect combinations equally. A mixed or compiled result cannot qualify the iframe path.

Freeze placement before measurement. Only a separate, independently reviewed processor paired with an exact application document can qualify. The trial permits four workers when a graph has at least 32 eligible effects. Select indices `floor(k * eligible / 4)` for `k` from 0 to 3 in stable order. The alternate at 32 modules tests four at 16 eligible effects. Report ineligible placements and failures. Never change placement after seeing a particular run.

## Keep the workload fixed

1. Pin revisions, build hashes, guest bytes, seeds, score, automation, browser or desktop runtime, driver, hardware, power state and host load. Use fresh profiles. Keep one measurement job active at a time.
2. Build equal Acid → Saturate chains at 48 kHz with 512-frame stereo Float32 blocks. Check PCM and event order before timing. Use the same UI load, validation, audio settings and 40 ms lead policy.
3. For each host run 16, 32, 64 and 96 modules. Use two seeded orders and their reversals per block. Include P and R only at 32 and 64 modules. Separate launch and drain from the 15-second window. Count exactly 720,000 consumed frames, including partial blocks at both edges.
4. Run editing, capture, live input, scene exports and startup separately. Keep the representative five-minute workload at 64 modules. Time the returned, drained WAV before hashing or scanning it. Compare exact samples and check first scheduled events independently.
5. Record whether each guest is an immutable application asset or a restricted external processor. For Wasm, distinguish interpreter, verified instrumentation and direct execution. Measure startup and delivery separately. Claims apply only to the measured execution path.

A muted browser audio sink and a paced desktop driver measure different systems. Neither measures physical soundcard latency. Report the two hosts independently.

## Read the evidence

Publish the raw rows, interruption log, failures and sample sizes. Include medians, p95, p99, observed maxima, missed deadlines, onset, launch time, CPU per process, physical footprint, resident memory, allocations, collections and artifact sizes. Track process identity and lifetime across startup, playback and teardown. Disclose incomplete accounting and shared-page double counting. Keep tracing and allocation diagnostics separate from primary timings.

A clean capacity point needs at least three consistent clean trials with no contradictory result, valid signals and receipts, and no lost, skipped, late or degraded audio. Require the 40 ms horizon and measured lead of at most 2,432 frames on Web or 2,560 native frames. Treat masked intervals as unverified. Report the highest clean point and the next tested failure. A pass at the largest tested count gives a lower bound.

At 64 modules on each host, require four eligible pairs, at least 5% paired median reduction in application CPU per delivered second and consistent direction in three of four pairs. Require matching output, clean playback from Play and preserved capacity and latency margin. For the route claim use the same test on host main-thread CPU with no median increase in total CPU. Keep 32 modules secondary. Compare the second scene export at equal output length, requiring at least 5% median throughput improvement and three favorable pairs out of three. Show smaller changes and regressions too. Keep failed or incomplete rows visible. A correctness or isolation failure disqualifies a performance win.

## Reproduce the controls

The [corrective operator](https://github.com/sandwichfarm/wubl/blob/feat/standalone-flow/tests/bench/standalone/README.md) records the trial order, exact release trees, admission policy and placement for each job. The [endpoint archive](https://github.com/sandwichfarm/wubl/blob/feat/standalone-flow/docs/performance/flow/prototypes/README.md) supports offline replay of the earlier port and processor experiments. The two studies answer different questions. Only the application study observes the mixer, editing, export and live deadlines.

The [capacity harness](https://github.com/sandwichfarm/wubl/tree/fcdf6ae9cbc81a6f779fda3492bb398bd56f8ae2/tests/bench/sweep) and [Acid comparison](https://github.com/sandwichfarm/wubl/blob/b77c1c45f827f990c494a2d0ea09f4d902c6d54f/docs/bench-wasm.md) document earlier methods. Use the recorded revision, settings and workload for each result. A new measurement needs its own artifacts and provenance.
