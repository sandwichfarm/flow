# Design principles

A processor should be able to do useful work with only a clock interval, bounded input and a place to write an answer. FLOW separates those needs from the rest of the application.

## Let the host own time

A host can prepare work ahead of playback, run offline or pause a preview. Each request carries the start tick and the number of ticks it covers. The guest sees the same sequence of events in each mode. A progress timer can end a stalled calculation, but it never chooses when a note should begin.

For an interval beginning at frame 48,000 with a note 64 frames in, the first eligible frame is 48,064. That answer stays the same when an editor repaints slowly or a worker finishes early.

## Make the cost visible

A slot limits the number of outstanding requests. A byte budget limits the size of what the host retains. Both matter. Two image thumbnails of 4,096 bytes and two sets of 256 four-byte counters already cost 10,240 bytes before headers, copies, staging and runtime memory.

A host reserves resources before dispatch. If either budget runs out, the caller must decide whether to wait, reduce the work or stop. A cancellation removes permission to use a result immediately. Memory remains charged until the host can reclaim it.

[Walk through cancellation and retirement](./lifecycle.md#when-a-request-is-cancelled).

## Keep a document easy to edit

A short processor can fit in one document with a title, optional controls and an inert JavaScript block. A trusted renderer builds the controls. A metered interpreter runs the program. This makes the same document practical for a person and for a coding agent.

The cost is a closed grammar. A processor that needs browser services must move those decisions to the host and define exactly which data reaches the calculation. An unknown tag or unsupported API is a reason to stop and revise the source.

## Keep compiled execution independent

A compiled processor has fixed input and output regions. Its host calls a small synchronous ABI. A headless histogram has no need for an iframe, renderer or audio engine. A Rust implementation and a handwritten Wasm module can exercise the same cases independently.

The browser reference implementation owns a worker and a private memory for each Wasm instance. Startup, validation and memory can dominate a short calculation. [Measure the full workload](./performance.md) before choosing a placement.

## Let profiles carry meaning

A binary envelope cannot tell whether a value is a plausible sample, an out-of-range color or a perfectly good counter. A profile supplies those rules. The host checks both the envelope and the application-specific data.

The [extension guide](../spec/projections.md) distinguishes a new type of work from a new way to execute it. A new profile can reuse existing projections. A new projection must preserve timing, isolation, ownership and failure semantics.
