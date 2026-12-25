# Isolation and failure handling

Assume every externally supplied artifact is hostile. A valid signature ties a publisher to a statement about bytes. A digest identifies bytes. The host still decides whether, where and with which inputs they may run.

## Threat model

The trusted base consists of the host, its verifier, loader, private bindings and supervisor, the selected interpreter or engine, browser and operating system. Guest source, modules, declarations, messages, visible labels, drawing instructions and outputs are untrusted. Protect the host, other instances, unrelated input data, user credentials and availability of the remaining graph.

| Threat | Required defense |
| --- | --- |
| A replacement artifact claims the same name | Verify exact bytes and selected binding, pin each variant independently and reject mismatches before execution |
| A guest requests a service or addresses a peer | Expose only the processing interface. Treat nested instructions as ordinary profile data |
| An input or reply claims huge lengths | Enforce byte, depth, count, alignment and allocation bounds before walking or copying it |
| A callback loops, traps or stops replying | Budget each entry, watch deadlines independently and retire the affected executor |
| A result crosses a seek or revocation | Check binding, generation, pending ordinal, interval, profile shape and deadline before commit |
| A renderer requests an external asset or another context | Validate inert source first, render only bounded local data and prevent guest access to the browser environment |

Processing MUST work locally. A binding MUST NOT grant network, relay, signing, key access, encryption services, persistent storage, device access, arbitrary host calls, raw permission prompts or transferable authority. A host MUST NOT dispatch a guest value as a privileged command. Download, saving, publication and permission decisions stay outside the binding. Explicitly selected inputs and private processor state are the only application data a guest needs. Minimize even these inputs. A processor can reproduce anything it receives in its authorized output.

## Select the artifact before launch

Freeze the expected digest, provenance, projection, profile policy and trust tier before guest execution. Verify the exact selected byte span against its trusted 64-character lowercase hexadecimal SHA-256 digest. Enforce an incremental size ceiling while obtaining bytes. Snapshot mutable caller-owned input before asynchronous use. Verify original bytes before decoding, normalization, injection or compilation. If the interface accepts an HTML string, require well-formed UTF-8 round-trip equality, preserving even an initial byte order mark for verification. The strict grammar can subsequently reject a verified document.

A local editor can explicitly authorize a new digest for preview under the untrusted policy. It MUST NOT relabel a failed signed artifact as a local import. Reopening or switching variants requires a matching pin and authorization for the selected projection. A signature, a guest-supplied digest or an author name MUST NOT activate the application-only path.

### Optional signed hosting conventions

These conventions apply only when the host elects the indicated publication format. They are experimental FLOW choices. Neither convention is a prerequisite for implementing the [core](./core.md).

**Web.** The hosting model follows the [NIP-5D split proposal at 501b802f](https://github.com/dskvr/nips/blob/501b802fe1c8ec953f510ff8652bbbff3d1425b9/5D.md). FLOW proposes `flow` as a case-sensitive identifier. The cited draft does not assign that identifier.

1. Verify the signed manifest and its kind. Apply the draft's [manifest rules](https://github.com/dskvr/nips/blob/501b802fe1c8ec953f510ff8652bbbff3d1425b9/5D.md#manifest) for 5129, 15129 or 35129. Require exactly one `x` digest for the self-contained HTML. The named kind 35129 has one `d` identifier. The other kinds omit it.
2. Select exactly one binding before creating a frame. A single `["T","flow"]` selects FLOW. Missing `T` and a single `["T","napplet"]` both select Napplet. A FLOW-only host refuses the latter two cases. Reject repeated, malformed, unknown, unsupported or ambiguous selectors, including a competing Wasm declaration. A topic tag, HTML inspection or greeting cannot select a binding.
3. Obtain and verify the bytes, then apply the selected loader's checks. Anchor Web identity to the manifest identifier where present and verified artifact hash. Keep the signed event, selected protocol and live binding distinct. Never carry grants across protocols or retry a refusal under a weaker policy. The [strict iframe projection](./iframe.md) constructs a trusted document from an inert model, keeping the originally verified bytes separate.

**Compiled files.** Use a distinct signed [NIP-94 file event](https://github.com/nostr-protocol/nips/blob/master/94.md) of kind 1063. Pin the verified immutable event ID. Require descriptive content and exactly one two-element tag apiece for `["flow","wasm/1"]`, `["m","application/wasm"]`, `["x", digest]` and `["url", url]`. The `flow` tag is this convention's selector. Reject any `T`, duplicates or conflicting declarations. Require a canonical HTTPS file URL without credentials or fragment. Resolve outside the guest without redirects, credentials or referrer. Check the delivered bytes against `x` before inspecting the [module](./wasm.md).

## Execution boundaries

**Strict iframe.** A bounded, non-fetching scanner MUST consume the entire [document grammar](./iframe.md) before the trusted renderer constructs any elements. Keep author code in a metered interpreter within a separately terminable execution context. Expose data copies and the virtual facade. No actual DOM, browser imports, clocks, ambient randomness or live host objects cross that boundary, even during exception handling. Bound source parsing, initialization, execution, allocation, stack, controls and display. A worker alone still has browser APIs.

**Untrusted Wasm.** Require the [static checks](./wasm.md), private fixed memory, no imports and an independently supervised execution context. Meter instantiation and every guest entry, including version and region queries. Charge variable-cost instructions as well as loops and calls. Limit parsing and compilation independently. A browser's [WebAssembly interface](https://www.w3.org/TR/wasm-js-api-2/) provides no portable fuel control. Use an interpreter with accounting or an equivalently enforced limit. If instrumentation is used, validate both the original and the private execution copy.

**Reviewed application assets.** A host MAY run immutable code shipped and reviewed as part of the application in a direct engine. Require an independent application build pin matching the admitted digest. The reviewed code joins the trusted base. Keep the same private binding, byte verification, profile checks and authority restrictions. A full DOM page needs separate review. This path makes no claim to contain arbitrary page scripts or meter every instruction. An edit, download, agent suggestion or publisher declaration cannot establish that trust.

If an essential restriction is unavailable, the host MUST refuse that execution path. It MUST NOT retry as a direct guest. Report the denied capability or exhausted budget without exposing sensitive data.

### Browser policy

Require the [HTML sandbox](https://html.spec.whatwg.org/multipage/iframe-embed-object.html#attr-iframe-sandbox) with only `allow-scripts` and an opaque origin. Enforce `frame-src 'none'` on the embedding document before frame creation, including for self-navigation. Use a host-controlled response header or a static policy in the embedding head. The reference loader additionally requires the head meta element. Inspecting its current DOM value cannot establish which policy the browser applied earlier. Refuse launch if enforcement is uncertain.

Apply a guest CSP as the first element in the injected head. Honor all [inherited and additional policies](https://www.w3.org/TR/CSP3/#security-inherit-csp). A blocked bootstrap is a launch failure.

The following is the reference strict guest policy. The inline code and blob worker belong to trusted bootstrap code. The interpreter receives the author's source solely as data.

```text
default-src 'none'; connect-src 'none'; child-src 'none'; frame-src 'none';
media-src 'none'; object-src 'none'; manifest-src 'none'; base-uri 'none';
form-action 'none'; style-src 'unsafe-inline'; worker-src blob:;
script-src 'unsafe-inline' 'wasm-unsafe-eval'
```

Reviewed direct pages use `worker-src 'none'` and may allow `img-src data: blob:` and `font-src data:`. Never broaden script policy to `'unsafe-eval'` for Wasm. Prohibit nested browsing contexts, external resource hints and navigation. The [draft security considerations](https://github.com/dskvr/nips/blob/501b802fe1c8ec953f510ff8652bbbff3d1425b9/5D.md#security-considerations) cover paths outside ordinary fetch rules. Before guest code, disable WebRTC at the engine or make every own window property starting with `RTC` and the `webkit` and `moz` aliases of `RTCPeerConnection`, `RTCSessionDescription` and `RTCIceCandidate` non-writable, non-configurable and undefined.

## Reference implementation limits

The following settings describe the reference runtime. Protocol ceilings still apply. Other hosts MUST set, enforce and disclose finite limits, including aggregate instance, pending memory, compilation, presentation and cleanup budgets.

| Scope | Reference allowance |
| --- | --- |
| Browser session | Up to 256 slots. At most 16 MiB combined encoded outstanding Work records plus promised output bytes. Charge result metadata and retained buffers separately |
| Progress | 8,000 ms default for launch, Open and each Work, configurable as an integer from 1 through 2,147,483,647 ms. Check monotonic deadlines on receipt as well as by timer |
| Frame | 1 MiB strict HTML or up to 16 MiB for reviewed pages. Inspect registered frames on activity and every 250 ms |
| Strict iframe pool | Up to 16 pending or live instances per module. Reserve 56 MiB per slot, at most 896 MiB. Reviewed application pages use separate budgets |
| Strict interpreter | 32 MiB fixed Wasm memory, 16 MiB guest heap, 256 KiB stack limit. Interrupt by 1,024 polls or 250 ms on initialization and 256 polls or 100 ms per callback. Separate 1,000 ms worker watchdog for active calls |
| Strict display | At most 64 changes and 256 KiB per callback. One paint packet in flight plus at most 64 pending targets within 256 KiB. One control event in flight plus 32 queued |
| Metered Wasm | 64 MiB outer interpreter memory including at most 32 MiB of guest linear memory. Recursion depth 512 and 1 MiB value stack |
| Wasm execution | 1,000,000 fuel for instantiation and initial checks. Allow 8,000,000 each for Open, Signal and Close. Work gets `min(96000000, max(8000000, 24000 × count))` using the host's validated tick count. Include both region checks and charge four bytes copied per fuel unit |
| Browser Wasm pool | At most 128 reserved, queued or active instances in total, 16 metered, four concurrent launches, 128 MiB queued artifacts and 512 MiB guest linear memory. Reserve 32 MiB per launch then charge actual memory |

The strict iframe reservation includes 32 MiB for the interpreter, 1 MiB for original UTF-8 bytes, 2 MiB for input text, 20 MiB for the prepared document and 1 MiB of canvas pixels. Charge browser overhead, workers and transport separately.

The strict interpreter uses [QuickJS memory limits and interruption](https://bellard.org/quickjs/quickjs.html#Memory-handling). It bounds temporary reply serialization across the return value, emitted Signals and display values at 65,536 nested values and 655,360 units per invocation. Text and keys cost their UTF-16 lengths, byte strings cost their byte lengths and other scalars cost one unit each. The ordinary CBOR limits still apply to every transmitted metadata item.

The Wasm runner uses [wasmi fuel and stack limits](https://docs.rs/wasmi/latest/wasmi/struct.Config.html), eager translation and [strict parser limits](https://docs.rs/wasmi/latest/wasmi/struct.EnforcedLimits.html). Each browser pool belongs to one module instance. Up to 16 metered instances can reserve 1 GiB of interpreter memory including guest memory, with up to 256 MiB more for four transient direct-path preflights. The pool does not coordinate across tabs. Hosts must budget runtime overhead, staging allocations, HTML instances and simultaneous pools separately.

Fuel and interrupt polls are engine-specific. Record the engine revision and limits with any measurements.

### Signals

Signals have separate count and byte limits. The reference browser binding charges the entire encoded record. A guest may emit at most 64 Signals totaling at most 256 KiB in one callback. A guest Signal is at most 256 KiB. A strict `control` callback also consumes the guest's external event allowance, as one batch. The following token buckets apply independently.

| Bucket | Record capacity | Byte capacity |
| --- | ---: | ---: |
| Guest outside a callback and strict `control` emissions | 64 | 256 KiB |
| Host receiving Signals | 256 | 1 MiB |
| Host sending Signals | 256 | 4 MiB + 256 KiB |

Start full. Refill each dimension continuously by its capacity per 100 ms, capped at capacity. A send requires both credits. On work release, restore up to 64 records and 256 KiB to the host's receive budget. A validated guest Signal can restore one host send credit and the largest host Signal charge since the previous such refund. No refund can exceed a bucket's capacity. Profiles moving bulk resources SHOULD use explicit chunk acknowledgement and a separate deadline.

## Residual risks and revocation

A browser can delay even an independent supervisor. A [terminable worker](https://html.spec.whatwg.org/multipage/workers.html#dom-worker-terminate) limits continued execution when the supervisor runs. It cannot provide a process-wide memory bound or hard real-time deadline. An idle, silently lost peer may produce no observable port close. Use progress deadlines, explicit disposal and a bounded lifetime policy. Inspecting a frame after navigation cannot prevent a request that already left. Keep active content out of the strict browser realm.

On a violation, revoke before invoking callbacks. Invalidate pending results and dependent staged data, close all endpoints, dispose of the frame or executor, retain charges until safe retirement and surface the failure. Preserve unrelated work. No silent bypass or automatic switch of implementation is allowed. Test the actual target. Observing no requests in a log provides evidence for that run only. A compromised trusted component, physical isolation, side channels and social engineering remain outside this model.
