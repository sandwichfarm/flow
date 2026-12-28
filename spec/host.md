# Implement a FLOW host

Start with a six-pixel input. The [reference transcript](./examples.json) gives every message a successful round trip needs. You can compare an independent implementation against those bytes without trusting the same encoder on both ends.

## 1. Establish policy before starting a guest

Keep the original bytes, their trusted digest, the chosen projection, profile, artifact identity and execution policy together. The guest cannot supply those decisions. Validate the [admission rules](./isolation.md) on every launch, including a reopen from cache. Pick a fresh generation and reserve enough memory for the whole instance. Reject unsupported restrictions before starting the processor.

| Responsibility | Iframe | Wasm |
| --- | --- | --- |
| Artifact | One verified document | One verified module |
| First check | Inert grammar and embedding policy | Module structure and descriptor |
| Instance | Fresh frame and private channel | Fresh store and private memory |
| Command | One message in the negotiated representation | One private call |
| Correlation | Bound port, generation, ordinal and interval | Private host ledger and the outstanding call |
| Result ownership | Received destination or a view of the packed record | Consume or copy before guest re-entry |
| Forced stop | Revoke, close endpoint, stop worker and remove frame | Revoke and terminate the worker or supervised store |

Keep a separate record of each live binding. Track phase, generation, offer, selected limits, command ordinals, pending work, retained outputs, control budgets and earliest deadline. A scheduler for several processors also needs a global ledger. Limit startup concurrency, idle lifetime and retained bytes across sessions. A closing instance can still occupy resources.

The browser SDK accepts an optional `signal` of type `AbortSignal` on both mount functions. Abort before handoff rejects the mount with `AbortError` and skips the live binding's revocation callback. Release resources as the underlying operations settle. After handoff use the binding's `dispose()` and close its session explicitly.

The reference browser SDK reserves a reviewed [processor worker](./isolation.md#reviewed-processor-worker) slot before checking the document and program digests. A cancelled check that is still running occupies its slot. A replacement can therefore be refused even after the caller received `AbortError`. Keep the refusal visible. Admit a fresh generation only when capacity returns, under the same authorization and startup limits.

The reference browser SDK selects a Wasm policy once per mount. Other hosts can make their own selection under the [isolation rules](./isolation.md). The host supplies `execution` and `applicationPin` independently of the artifact.

| `mountWasm` options | Reference browser behavior |
| --- | --- |
| Omit `execution` and `applicationPin` | Default to [verified instrumentation](./wasm.md#verified-instrumentation) in the browser engine |
| Supply an incorrect `applicationPin` under any policy | Refuse before launch |
| Omit `execution`, exact independent application pin for a reviewed build | Run the verified build directly |
| `execution: 'interpreter'` | Use the reference interpreter, even with a matching pin |
| `execution: 'metered'` | Require verified instrumentation, even with a matching pin |
| Any other explicit value, including `'direct'` | Refuse the option |

Every launch still requires the expected `digest` and matching original bytes. A refusal is terminal. Never retry under another policy.

On the iframe projection an absent application pin selects strict interpretation. An explicit mismatch fails. A reviewed page has no automatic permission to use a processor worker or same-task dispatch. Check those capabilities separately.

## 2. Open and run a block

The example uses the packed compatibility binding. To select separate buffers on a capable browser pair, include `carrier: 'native'` in the offer. Require the exact echo and use its selected capacity. Supply `moveInput: true` only for an exclusive whole buffer with no outstanding reader. On successful dispatch its views detach. A refused reservation leaves them intact. Store a profile witness in the private `context` token and declare its retained byte count. The token can return on completion or retirement and never reaches the guest.

Provide a synchronous `validateResult` callback for whole-result checks before publication. Include staged Signals in those checks. It must return true without exposing the data. A failure closes the binding. Keep later callbacks free of effects after revocation. Any attributes of a previously validated value cease to be reliable after mutation, transfer or a change of binding.

Use the [Open and Ready rules](./core.md) for either projection. The example below is an application-side browser client for the reference SDK. It accepts a trusted launch function and the SDK's `connect` function. Both inputs stay in the host. It checks the histogram role, negotiated limit, result length, lack of metadata and total count. An application that needs independently verified bins must also check them against the pixels.

```js
async function histogram({ mount, connect, generation, input }) {
  if (!(input instanceof Uint8Array) || input.length < 1 || input.length > 65536) {
    throw Error('Expected 1 to 65536 pixels')
  }
  const pixels = Uint8Array.from(input)
  const { promise, resolve, reject } = Promise.withResolvers()
  let session
  const binding = await mount(() => {
    session?.close('revoked')
    reject(Error('Processor revoked'))
  })
  try {
    session = connect(binding.port, {
      generation,
      stateful: false,
      offer: {
        profile: 'flow.histogram/1', minor: 0,
        rate: 1, capacity: 2, maxBytes: 65536
      },
      onReady({ description, maxBytes }) {
        if (description?.role !== 'analysis' || maxBytes < Math.max(pixels.length, 1024)) {
          throw Error('Incompatible histogram')
        }
        const id = session.work({
          start: 4294967298, count: pixels.length, input: pixels, outputBytes: 1024
        })
        if (id === undefined) throw Error('No work credit')
      },
      onResult({ data, meta }) {
        if (data.length !== 1024 || meta !== undefined) throw Error('Unexpected shape')
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
        const bins = Array.from({ length: 256 }, (_, i) => view.getUint32(i * 4, true))
        if (bins.reduce((a, b) => a + b, 0) !== pixels.length) throw Error('Bad total')
        resolve(bins)
        session.drain()
      },
      onSignal() {
        throw Error('No Signal expected for this request')
      },
      onClosed(reason) {
        if (reason !== 'drained') reject(Error('Histogram session stopped'))
      }
    })
    return await promise
  } finally {
    session?.close()
    binding.dispose()
  }
}
```

Here is a caller for an application with an authorized local artifact and a connected frame container. The example assumes a browser bundle of the reference package. An iframe embedding page must already enforce the [browser policy](./isolation.md). The example omits `applicationPin`, so external documents and modules follow the restricted paths. The optional fourth argument comes from the host's own Wasm policy.

```js
import { connect } from '@sandwichfarm/flow/session'
import { mountIframe } from '@sandwichfarm/flow/iframe'
import { mountWasm } from '@sandwichfarm/flow/wasm'

function countSix(artifact, container, generation, execution) {
  const { projection, digest } = artifact
  function mount(onRevoked) {
    if (projection === 'iframe') {
      return mountIframe({
        html: artifact.html, title: 'Histogram', container, digest, onRevoked
      })
    }
    if (projection === 'wasm') {
      return mountWasm({ bytes: artifact.bytes, digest, execution, onRevoked })
    }
    throw Error('Unsupported projection')
  }
  const input = Uint8Array.of(0, 1, 0, 127, 255, 255)
  return histogram({ mount, connect, generation, input })
}
```

With generation 9, the first four records are exactly those in the transcript. The example then drains. The full transcript additionally exercises the optional ping exchange before closing. A nonzero bin at index 255 must have value 2. The [conformance chapter](./conformance.md) lists every other nonzero bin.

## 3. Implement the same host without the SDK

**Browser port.** Register the expected frame window and authenticate the [single handoff](./iframe.md). Keep the port in trusted code. For each command encode the [record prefix and body](./wire.md) into one private allocation. Arm the pending reservation before transferring it. On receipt, validate the entire record before checking it against the ledger. A Result must match the request's generation, ID, start tick, count, byte length and profile. Ignore a valid stale generation. Never complete an ID twice.

**Direct Wasm ABI.** Validate the artifact, create a supervised private instance and obtain both [regions](./wasm.md). Write the 63-byte Open from the transcript and call `flow_call(1, 63)`. Validate the 124-byte Ready. For this Work, the call arguments are `(3, 30)`. Keep the corresponding ID and interval in host memory. Check the returned size 1,024 and copy those bytes immediately. A ping uses `(5, 16)`. Close uses `(9, 0)`. Perform the version, memory, region, fuel and deadline checks even on these small fixtures.

Native implementations can use the `flow-meter` crate's `admit`, `Artifact::descriptor`, `Artifact::instantiate` and `Processor::call`. The application still handles identity, profile validation, timing, overall memory and the lifecycle. The independent test host in `examples/histogram/tests/abi.mjs` exercises reviewed fixtures only. Avoid using an unsupervised test harness with external modules.

## 4. Schedule additional work

The SDK's `available` reports free request slots. An available slot does not guarantee byte credit. If `work(request)` returns `undefined`, retain scheduling responsibility and wait for an actual release. Never spin or enqueue a limitless retry list. `signal(meta, data?)` reports local acceptance. A profile that requires acknowledgement must define its own correlated reply and deadline.

The default SDK mode stages out-of-order results until earlier work settles. Select `stateful: false` only for independent requests, and keep downstream timeline ordering in the host. `cancel(id)` suppresses delivery of pending work. `onRetired(id)` signals release for a cancelled request. An explicit skipped interval in a stateful session requires a reset. Use `drain()` to stop intake while waiting for accepted work and `close()` for immediate withdrawal.

Dispose the binding on every terminal path, including a thrown setup error. Route binding revocation back to the session too. Clear downstream buffers belonging to a stopped generation. If a necessary stage fails, report it and follow the profile's failure policy. Keep unrelated schedules running.

## Deferred profile adapters

Some local processors deliver a reply after their request callback returns. A trusted profile adapter can bind one of these processors to a private [native session](./wire.md#native-work-and-result) with `installDeferredGuest(port, onClosed?, timeoutMs?)` from `@sandwichfarm/flow/deferred`. Install the binding before loading authored code. Keep the port, adapter and callback handles private. The host must authenticate the endpoint, verify the artifact and enforce its isolation policy independently. The [single-document API](./iframe.md#registration-and-callbacks) keeps its synchronous callback contract.

Call `define(description, callbacks)` once. The binding snapshots the description and functions, accepts a matching native Open and selects capacity one. It runs callbacks outside the private message event. `open(offer)`, `signal(meta, data)` and `close()` are optional synchronous actions that return `undefined`. Only the adapter's `process(block, report)` can return a Promise. Fill the supplied output before returning or resolving. The return value or resolved value supplies the optional Result metadata. A throw or rejection closes the binding.

- Call `report(meta, data?)` to stage a Signal for that particular Result. The call snapshots its arguments. The effect batch admits up to 64 packed Signals and 262,144 bytes in total. Completed or revoked requests cannot accept another report.
- Use the adapter's `signal(meta, data?)` for independent events. These have their own rate budget and may arrive during a pending operation. The binding assigns the batch's Signal ordinals when it posts the Result. A cancelled operation still finishes and returns its matching Result. The host validates it, discards the output and reports, and returns credit once.
- Host Signals arriving during processing wait in order as packed records. At most 256 can wait. The native request charge, reserved output and queued control bytes together fit within 16 MiB. Overlap, malformed input or exceeded bounds terminate the binding.
- The operation and commands waiting for it share a finite limit of 1 through 15,000 ms, default 15,000 ms. The host still enforces its own deadline and must revoke an unresponsive instance independently. The adapter's `close()` withdraws authority immediately. Stop any underlying operation on teardown. A late reply cannot publish.

A host that supervises the original port in one realm and owns the session in another can call `forward(pagePort, onFailed)` from `@sandwichfarm/flow/forward`. Register the page's activity guard first. Transfer only the returned `port` to the trusted session owner. The forwarder validates record framing and transfers the authorized buffers. The session owner remains responsible for negotiation, permissions, reservations and complete result validation. On failure revoke the binding. Call the returned `close()` when the binding ends.
