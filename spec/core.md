# The FLOW 1.0 core

A **host** authorizes processors, supplies a timeline and schedules work. A **processor** computes a result from explicit inputs and private state. A **binding** connects one host to one live instance. The trusted part of the binding can validate and translate commands on behalf of the processor.

A **profile** specifies the inputs, permitted state changes, exact output shape and how the host uses them. A **projection** maps these operations to a particular execution environment. FLOW defines neither the application graph nor an application permission system.

## Identity and authority

The host MUST distinguish the logical processor name, the admitted artifact and the live binding. Before execution, verify the artifact's exact bytes, identity, projection and policy, including which profile the host will allow. A description discovered during isolated initialization still requires validation against this decision. A signature, a matching name or a shared digest does not authorize another binding. A publisher MAY describe several equivalent builds. The host MUST authorize each selected build separately.

Each binding has one fresh, host-chosen, nonzero 32-bit **generation**. A request is identified by the tuple of binding, generation and work ordinal. The tuple MUST remain unique while any matching traffic, callbacks or resources can survive. An old instance MUST NOT acquire the authority of a new one. The host MUST check the binding as well as the generation, even for two instances of identical bytes.

Only the host can create edges, route results, access application resources and revoke an instance. A processor MUST receive only its defined inputs. It MUST NOT obtain a peer handle or choose a recipient. See the [isolation requirements](./isolation.md) for admission, limits and containment.

## Lifecycle

| State | Entry | Permitted progress |
| --- | --- | --- |
| Admitted | Artifact and binding verified | Host sends Open exactly once |
| Opening | Offer sent | Guest accepts with one Ready or fails. Host may abort |
| Active | Host validated Ready | Issue Work or Signal, accept results, cancel work or begin drain |
| Draining | Host stops new commands that start processing | Settle outstanding work, handle in-flight traffic, then close |
| Closed | Completion, abort, timeout, withdrawal or fault | No new processing, output or authority |

The host can revoke from **any** live state. It MUST be able to enforce a timeout without guest cooperation. If registration and Open occur independently, the binding MUST wait for both. Initialize once and deliver Ready before any queued guest signals. The host MUST validate Ready, including the profile-specific description if required, before activating the processor.

Drain is a host decision. It stops admissions immediately and preserves the deadlines on existing work. With nothing outstanding the host can close immediately. A clean host close MAY deliver a final Close. Cleanup is best effort. A failure MUST NOT depend on further calls into a failed processor. Closed handles remain closed. Repeated disposal MUST be safe.

### Negotiate one session

The enclosing projection identifies **major 1**. Open proposes the minor range from zero to the specified maximum inclusive. FLOW 1.0 selects **minor 0**. Reject an unsupported major, no common minor, profile mismatch, malformed map or unsupported required option. Never select a second protocol after a refusal. A future optional feature needs an explicit agreement before use. An incompatible change requires a new major.

The following maps have exactly the listed fields. A question mark indicates an optional field. Each complete metadata value, including either map, MUST fit in 65,536 bytes in its projection and contain at most 16,384 items. Count each container, key and scalar once. The root has depth zero. Keys, values and array elements are one level deeper than their container. The maximum depth is 24. A projection specifies how to represent these values and account for their bytes.

| Field | Open from host | Ready from guest |
| --- | --- | --- |
| `profile` | Versioned profile identifier | Exact offered string |
| `minor` | Integer 0 through 65,535 | Integer 0 |
| `rate` | Integer 1 through 4,294,967,295 ticks per second | Absent. The offered rate applies |
| `capacity` | Integer 1 through 256 outstanding work slots | Integer 1 through offered capacity |
| `maxBytes` | Integer 1 through 4,194,304 bytes per raw data field | Integer 1 through offered limit |
| `config?` | Profile-defined initial data | Absent |
| `description?` | Absent | Processor description |

A profile ID MUST match the entire ASCII pattern `[a-z][a-z0-9._-]*/[1-9][0-9]*` and fit in 128 bytes. The suffix names a profile version. Compare the entire identifier exactly. For example, `flow.histogram/1` and `flow.histogram/2` require separate agreements.

A description is a map containing the negotiated `profile`, a `name` of 1–128 UTF-8 bytes and a `role` of 1–64 UTF-8 bytes. Additional fields are profile data. Hosts MUST check them under the selected profile before use. Treat labels as untrusted text.

Each label MUST consist of Unicode scalar values and exclude U+0000–U+001F and U+007F–U+009F. After that check, each label MUST include at least one scalar outside the following set of blank characters. Preserve the entire label, including any leading and trailing spaces.

| Blank characters | Code points |
| --- | --- |
| Spaces | U+0020, U+00A0, U+1680, U+2000–U+200A, U+202F, U+205F, U+3000 |
| Line and paragraph separators | U+2028, U+2029 |
| Zero width no-break space | U+FEFF |

### Time and order

A Work names the half-open interval `[start, start + count)` in host ticks. `start` is an integer from zero through 9,007,199,254,740,991. `count` is an integer from 1 through 4,294,967,295. Reject the interval if `start > 9007199254740991 - count`. Check before adding. A profile MAY require smaller counts, contiguous intervals or specific step sizes.

The host owns the monotonic timeline and dispatches dependent work in timeline order. Within a generation the host orders Work and Signal on one stream. Each consumes the next positive unsigned 32-bit ordinal, starting at 1. Guest Signals have their own stream starting at 1. Replies, cancellation and retirement identify the original work without advancing either stream. A projection MAY keep these numbers implicit if it preserves the same correlation and ordering. Never wrap or reuse an ordinal. Exhaustion requires a fresh session.

Same-tick changes MUST preserve command order, then list order within each command. A Signal carries one profile value and optionally up to `maxBytes` of raw data. It has no inherent tick. A profile MUST specify how any time-sensitive change enters the ordered timeline. Presentation, delivery timing and wall time MUST NOT change computed data.

A stateful processor MUST observe preceding inputs in order. Hosts MUST preserve that order for dependent results. Independent work MAY finish out of order. Consumers commit in timeline order according to the profile. For a fixed artifact, initial state, configuration and ordered input, repeated computation MUST satisfy the profile's numeric equivalence rules. Randomness requires an explicit deterministic seed.

## Work and credit

1. **Check.** Validate the active state, interval, profile input, optional metadata, raw input length and exact required output length. Both lengths MUST be integers from zero through negotiated `maxBytes`. A zero-byte result is possible even though the tick count is positive.
2. **Reserve.** Before handing work to the guest, reserve one slot, its identifiers, all byte charges and a finite deadline. When a slot or byte reservation is unavailable, report backpressure without consuming an ordinal or queueing unbounded data.
3. **Dispatch.** Snapshot the command or lend immutable input for a bounded lifetime. The trusted binding MUST prevent reentrant processor calls. Changes made by a caller after dispatch cannot alter the accepted command.
4. **Receive.** Validate the representation, binding, generation, direction, state, pending ordinal, exact interval, length, profile shape, budgets and deadline before exposing data. A successful answer supplies exactly the reserved number of bytes and any permitted result metadata.
5. **Commit.** Resolve the request once. Update the ledger before notifying the application. The application can cancel work or revoke the binding. Recheck liveness before delivering another staged answer or scheduling more work.

A slot can return when execution has ended and ownership is accounted for. A result held for ordered delivery still consumes byte credit. The host MAY hold its slot too. Count backing allocations, padding, staging, copies, metadata, runtime memory and presentation queues. A small view can retain a much larger buffer. A transferred allocation has one owner. A sender MUST NOT read or recycle it until it owns it again. A loan expires when the agreed call ends. Fan-out requires isolated snapshots or provably safe immutable reads.

## Cancel, retire and reset

Accept cancellation only for an unresolved, uncancelled request. Once the host accepts an answer, cancellation is too late, even if the answer is staged for ordered delivery. A host that needs to suppress already staged output can revoke the whole binding.

Accepted cancellation immediately prevents delivery. Keep a running executor's credit reserved. The host MAY send Cancel for that work. A guest that skips it returns Retired. A guest that executed it returns the ordinary matching Result, including when Cancel arrives too late. In the latter case the host validates and discards the result. A guest MUST NOT issue both terminal replies. Retired is legal only for cancelled work.

| Event in an independent session | Host action | Free slots |
| --- | --- | ---: |
| Ready selects capacity two | Start with no pending work | 2 |
| Send Work 1 and Work 2 | Reserve both | 0 |
| Cancel 1 | Mark 1 ineligible | 0 |
| Accept Result 2 | Transfer its bytes to the consumer's budget | 1 |
| Receive a late Result 1 | Discard and account for retirement | 2 |
| Repeat Result 2 | No second delivery or refund | 2 |

Cancellation cannot rewind state. If skipped input leaves history undefined, invalidate all dependent work and reset from a known boundary. Seeking, replacing the processor or changing a configuration that affects history requires a fresh binding and generation. A profile MAY define an explicitly versioned checkpoint. Validate it against the implementation, clock and state schema before restoring. Core 1.0 defines no implicit state transfer.

## Failure and finality

A request ends once as completed, cancelled, expired or failed. The host arbitrates the first valid terminal transition. An expired request cannot succeed because a timer fired late. Expiry MUST stop an unresponsive executor. Retain the resource charge until execution and storage have actually been retired, including across generations.

Ignore well-formed stale generations on a live binding. Never apply a duplicate reply twice. A bounded recent-history check MAY discard known duplicates. An unrecognized reply, malformed command, unauthorized operation, invalid result, trap or limit violation MUST terminate the affected session. A host MUST make failure visible, revoke authority, invalidate stale downstream data and preserve unrelated paths. Any missing-output policy belongs to the profile.

The guest binding MAY issue a Fault. Each Fault carries a bounded diagnostic for the session or one pending request and ends the session either way. Treat peer text as untrusted. Keep local causes such as configuration refusal, malformed input, resource exhaustion, trap, timeout and revocation distinguishable from a clean close. Recovery begins with new admission.
