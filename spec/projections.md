# Add a projection or profile

A new profile changes what work means. A new projection changes how an isolated instance receives and returns it. A native application calling the existing [Wasm ABI](./wasm.md) already implements that projection. A processor that computes a different statistic over the same pixels may need only a new profile.

This guide is informative. It describes how to propose an extension and verify that it preserves the [core contract](./core.md).

## Define the profile first

Write the smallest useful request and answer on paper. Choose a versioned identifier, give one tick a precise meaning and specify how an interval becomes bytes. Resolve the following questions before choosing a runtime.

| Decision | What an independent implementation needs |
| --- | --- |
| Identity | Exact profile ID, version, roles and mandatory description fields |
| Clock | Units, permitted rates, tick range, block sizes, contiguity and seek behavior |
| Setup | Required and optional configuration, defaults, unsupported features and limit selection |
| Data | Dimensions, signedness, endianness, ordering, offsets, padding, valid values and exact lengths |
| Controls | Event order, same-tick ties, effects of late input, Signal vocabulary and reply deadlines |
| State | Dependencies between intervals, initialization, seeds, reset and any checkpoint format |
| Equivalence | Integer overflow policy, floating-point rounding, permitted tolerance and reference outputs |
| Failure | Validation errors, missing output, dependency cancellation, recovery and what the user sees |

For interoperability, use features every target projection can express. Compute the limits for each supported representation independently. A [native port](./wire.md#native-work-and-result) can carry two input spans and a separate output length. A packed message needs room for its envelope and metadata map. A [Wasm invocation](./wasm.md#operations) uses private memory and its own byte layout. The browser can return optional result metadata. Wasm Work returns raw bytes only. If the profile needs summary data in both, define a bounded result structure or an ordered Signal exchange that fits each projection. Specify the exact output length before dispatch. Include setup and diagnostic traffic in the resource budget.

### Example of a profile decision

Consider a preview editor that displays a 64 × 64 grayscale thumbnail. It can reuse [the histogram profile](./conformance.md) by counting one pixel per tick. For 30 thumbnails per second it chooses 122,880 ticks per second. Thumbnail 8 starts at tick 32,768 and spans 4,096 ticks. The next starts at 36,864. The host can skip a preview using the profile's independent intervals.

| Reservation | One Work | Two outstanding |
| --- | ---: | ---: |
| Input pixels | 4,096 bytes | 8,192 bytes |
| Output counters | 1,024 bytes | 2,048 bytes |
| Raw payload | 5,120 bytes | 10,240 bytes |

Add framing, metadata, copies and retained results to those numbers. Changing to one tick per video frame while retaining 4,096 bytes of input per frame changes the meaning of `count`. Give that different contract its own profile identifier. A seek requires a new generation even when the editor asks for thumbnail 8 again.

## Specify a projection

Describe an artifact an independent author can actually produce. Include byte verification, a deterministic loader selection rule, a version discriminator and an admission algorithm. Identify the trust boundary for parsing, initialization, processing, display and release. A new projection must keep the [isolation properties](./isolation.md) even when a test processor ignores its contract.

Write a translation table for the entire lifecycle. A projection may encode fields implicitly, as the Wasm ABI does with the current work ID. Document where each omitted field lives and how a forged or late reply is recognized.

| Transition | Required design decision |
| --- | --- |
| Admit → Open | Establish one private instance and the only authority permitted to submit work |
| Open → Ready | Exchange every required setup field, enforce version and resource bounds, and identify the first legal Work |
| Work → Result | Specify complete byte diagrams, integer ranges, validation order, memory ownership and correlation |
| Signal in either direction | Preserve ordinal order, identify allowed emissions, bound count and bytes, and reject capability transfers |
| Cancel → retirement | Distinguish skipped input from executed work whose result is now unwanted |
| Drain → Close | Stop new admissions, bound the wait, release storage and close the handle once |
| Any state → fault | Revoke without cooperation, reject stale replies, handle executor loss and define recovery |

### Design precedents

Four existing systems illustrate decisions a projection needs to make.

- [Reactive Streams 1.0.4](https://github.com/reactive-streams/reactive-streams-jvm/blob/v1.0.4/README.md#1-publisher-code) limits delivery to expressed demand and allows outstanding signals to arrive after cancellation. For FLOW, track both outstanding count and bytes, and separate suppression from retirement.
- [PipeWire's scheduler](https://docs.pipewire.org/page_scheduling.html) starts graph cycles at a driver and checks which dependencies have completed. A FLOW host can apply the same readiness test while keeping routing entirely outside the guest.
- [WebCodecs resource management](https://www.w3.org/TR/webcodecs/) distinguishes cloning a reference from transferring and closing its source. State which entity owns storage after each step and when the host can reclaim it.
- [ONNX Runtime I/O binding](https://onnxruntime.ai/docs/performance/tune-performance/iobinding.html) shows how moving inputs and outputs can dominate an invocation. Include the cost of staging and validation in any end-to-end comparison.

## Worked transport sketch

Suppose an offline editor already runs isolated helper processes. It wants a processor connected by private, ordered byte streams. This sketch reuses [browser record bytes](./wire.md) inside a length-delimited stream. It introduces no assigned binding identifier.

1. Start a fresh supervised process from an authorized executable. Apply platform confinement, remove inherited authority and give it only two dedicated unidirectional streams. Isolate each processor. A process with ordinary ambient filesystem and network access would fail admission.
2. Keep the stream pair bound to one instance and generation. Prepend each complete FLOW record with its length as a little-endian u32, excluding the length word. Charge the four additional bytes. The first 32 record bytes are still the record prefix.
3. Read exactly four bytes using a bounded partial-read loop. Reject lengths outside 32 through 4,259,872 before allocating. Reserve memory and a deadline, then read the exact body. Reject a premature end, illegal direction, malformed frame or unexpected handle. Preserve leftover bytes for the next length word within the queue limit.
4. Send Open and await Ready. Use the same ordinal streams, Work reservations, correlation and ordered commits. A partial write retains ownership of unsent bytes. Only one writer may advance a stream at a time. A stalled reader cannot block the host's scheduling thread.
5. On cancellation, record ineligibility before sending Cancel. Continue charging the executor until Result, Retired or confirmed termination. Preserve any dependent state only when its history remains valid.
6. On clean drain, finish admitted work and close. On fault or timeout, close both streams, stop the helper and reclaim the ledger after actual retirement. A reused operating-system descriptor number cannot revive an earlier binding.

For the six-pixel [transcript](./examples.json), the Work record contains 54 bytes. This stream would send `36 00 00 00` followed by those bytes. The corresponding 1,056-byte Result starts with `20 04 00 00`. Split either record after every possible byte and verify the same output. End the stream one byte early and verify a single failure.

## Demonstrate interchange

Use a guest and host that do not share their only encoder or oracle. Run [C01 through C06 and P01](./conformance.md), then add cases for the new boundary. Compare the same inputs and accepted outputs against an existing projection. Keep the profile fixtures unchanged while varying the transport.

Measure cold launch, retained memory, copying, processing, return validation and teardown separately. Recording only the time inside the processor omits queueing and data movement. Publish limits and unsupported cases alongside the measurements. If an extension changes the meaning of a command for existing peers, use the core's versioning rules before deployment.
