# Host checklist

**Task.** Bind one authorized artifact, process one known interval and prove failure isolation before scaling to a graph.

1. Choose [iframe](../spec/iframe.md) or [Wasm](../spec/wasm.md) under a trusted policy. Check exact bytes, artifact pin and selector. Refuse ambiguous or unsupported bindings. Preserve legacy selections.
2. Apply the [threat model](../spec/isolation.md) during parsing, initialization, every call and teardown. Keep the port, memory and executor private. Bound the total number of instances and retained bytes. Do not retry under weaker limits.
3. Create a fresh binding and generation. Offer a specific profile, rate, capacity and byte limit. Select the [port representation](../spec/wire.md#native-work-and-result) from the binding's capabilities. Require an exact carrier echo and check every profile field. Start [the packed reference transcript](/spec/examples.json) with generation 9.
4. Reserve a slot, bytes and a deadline before dispatch. Preserve input order. Transfer only exact allocations with an exclusive last-reader grant. Keep validation evidence private and charged. Check the reply, correlation, shape, numeric content and staged signals before delivering any effect.
5. Cancel delivery immediately on withdrawal. Keep resources charged until real retirement. Expire stalls independently and stop the affected path. Close and dispose even on failure. Restore only compatible state in a fresh session.
6. Replay [record cases](/vectors/wire.json), [session cases](/vectors/session.json) and [guest fixtures](/examples/histogram/vectors.json). Compare raw output against an independent oracle. Verify unrelated instances continue when one fails.
7. Report exact commands, revisions, cases, host limits, supported projections and observed failures. Separate correctness, containment and timing evidence.

The [reference host](../guide/host.md) and [independent implementation guide](../spec/host.md) show how these checks fit together.
