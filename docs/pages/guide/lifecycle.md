# Follow one block

Suppose an editor wants a histogram of the four bytes `00 07 07 ff`. It chooses the artifact and the projection before it starts a session.

![A host verifies an artifact and sends Open. The processor answers Ready. Work and Result repeat until the host drains or aborts the session and closes the binding.](/diagrams/lifecycle.svg)

## Open the session

The host checks the original artifact, creates a fresh binding and chooses a generation. It sends one Open with `profile: "flow.histogram/1"`, `minor: 0`, a rate, a slot limit and a byte limit. The processor responds with Ready. The host checks the profile, selected limits and description.

Registration can happen before or after Open. Both must finish before Ready. A profile can require additional setup before the first block. The audio example uses a configure signal and a profile-level ready reply.

For a compatible browser pair, the host can add `carrier: 'native'` to Open. Ready must echo this choice. Then each Work and Result carries its own fields and separate transferable buffers. An omitted carrier keeps the packed representation. A compiled guest can still use its private memory layout in either case.

## Send four ticks

The host reserves a slot and memory for the work, input, 1,024-byte result and associated overhead. It issues a request for `[0, 4)`. This interval includes tick 0 and excludes tick 4.

```js
const work = {
  start: 0,
  count: 4,
  input: Uint8Array.of(0, 7, 7, 255),
  outputBytes: 1024
}
```

The processor may read the input and write the output during this call. It may keep private state. It cannot keep using a borrowed view after the call returns.

This example keeps the host input. With the native carrier a host that has finished reading those four bytes can instead [grant exclusive ownership](../api/javascript.md#send-an-owned-buffer). Successful transfer detaches the sender's views. Inputs needed for retries, validation or another consumer still need independent protection.

## Accept exactly one answer

The host checks the binding, generation, request, interval, deadline and length. It then applies the histogram rules. Bins 0 and 255 each contain one. Bin 7 contains two. Every other bin is zero. A duplicate cannot advance the timeline or release the same reservation twice.

Validate any signals produced inside native Work before exposing the result. A cancelled interval loses those signals. A pending display change can require a [separate acknowledgment](../spec/wire.md#presentation-receipt). Ordinary blocks have no extra acknowledgment.

The [two projections](./histogram.md) carry this operation differently. The host can use the same expected result bytes.

## When a request is cancelled

Take an independent, stateless processor with two slots. Requests 1 and 2 can complete in either order.

| Event | Deliverable work | Free slots |
| --- | --- | ---: |
| Send both requests | 1 and 2 | 0 |
| Cancel 1 | 2 | 0 |
| Result 2 arrives and passes checks | None | 1 |
| The executor retires 1 or its late answer is checked and discarded | None | 2 |

The host still accounts for any result retained downstream. If a skipped interval affects future state, stop the dependent path and restore from a known boundary. A seek or history-changing configuration requires a fresh binding. A late reply from the old timeline cannot fill a new request for the same ticks.

## Finish or stop

**Drain** when existing work can finish. Stop admitting work, preserve deadlines and close once every outstanding request has settled.

**Abort** on revocation, terminal faults or a missed watchdog. Invalidate the binding, stop the executor and release its resources. Cleanup callbacks are best effort. Recovery starts with new authority.

Read the [core lifecycle](../spec/core.md#lifecycle) and [isolation requirements](../spec/isolation.md) before building a host.
