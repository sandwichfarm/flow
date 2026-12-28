# Author checklist

**Task.** Produce one processor for an explicitly selected versioned profile. Preserve existing source and pins until the user accepts a separate replacement.

1. Read the [core](../spec/core.md), [isolation rules](../spec/isolation.md) and target profile. Use the [histogram profile](../spec/conformance.md#the-histogram-profile) for a portable non-audio test.
2. Choose a projection. For HTML return one complete UTF-8 document with a title, optional validated template and one inert `application/flow` script. Start from [gain](/examples/gain.html.txt) or [histogram](/examples/histogram/index.html.txt). Register exactly once with `window.flow.define`.
3. For Rust use the [complete project](../guide/compiled.md). Check the descriptor and exports, link one fixed memory and run `flow-validate`. Keep source and compiled artifact together.
4. Implement synchronous callbacks. Use borrowed views within their call, preserve offsets and fill the exact output. Apply same-tick events in order. Never derive output from wall time, input arrival, UI updates or ambient randomness.
5. Keep network, storage, permissions, signing, installation and publication outside the guest. Route state through validated profile messages. Treat generated code as untrusted.
6. Run the [matching fixtures](../spec/conformance.md), including malformed inputs, state transitions and cleanup. For the histogram, `00 07 07 ff` yields 1,024 bytes with bins 0, 7 and 255 equal to 1, 2 and 1 respectively.
7. Return the artifact, source, digest, profile, projection, supported controls, commands and exact outcomes. Flag missing sources and compatibility changes. Obtain explicit consent before switching an existing project or publishing a fork.
