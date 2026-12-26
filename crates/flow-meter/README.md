# flow-meter

This crate admits a local [FLOW 1.0 Wasm processor](../../spec/wasm.md) and
can execute it with wasmi. The guest has no imports. It sees its own fixed
memory, a pair of byte regions and four operation numbers.

## Check an artifact offline

From a checkout with the locked dependencies already available, run

```sh
cargo run --locked --offline -p flow-meter --bin flow-validate -- processor.wasm
```

The command reads up to 4 MiB plus one byte from the selected local file.
It checks the descriptor, declarations, code and exact export types. It then
instantiates the interpreter, checks the ABI version and reads both regions
twice under a shared fuel allowance. Success prints the descriptor and exits
with status 0. A rejected file returns 1 and a usage error returns 2.

This checks the guest up to the point where a host would send Open. It does
not attest the publisher, test a profile or establish that a specific browser
can compile a verified execution copy.

## Embed the interpreter

1. Select the artifact and verify its original bytes against host policy.
   Pass an immutable slice to `flow_meter::admit`. No guest function runs
   during this step. Inspect `Artifact::descriptor()` and reserve
   `Artifact::memory_bytes()` plus overhead before instantiating.
2. Consume the artifact with `instantiate()`. Use `Processor::max_bytes()`
   to constrain the offer and Ready reply. A zero allowance cannot support a
   session.
3. Pass the [mailbox bytes](../../spec/wasm.md#invoke-safely) to
   `Processor::call(opcode, input)`. Send Open (1) once, then Work (3) or
   Signal (5) as needed, then Close (9). The reply borrows the processor
   until the caller finishes reading it. Any error ends the instance.
4. The embedding host validates canonical CBOR, the negotiated offer,
   identifiers, work intervals and profile semantics. It enforces
   [isolation and deadlines](../../spec/isolation.md), discards late results
   and destroys the instance on any violation. Fuel cannot interrupt a
   stalled engine or bound the host's own parsing and compilation time.

An [independent WAT guest](tests/fixtures/copy.wat) and
[contract tests](tests/contract/execution.rs) show the byte layout, including
the exact Open and Ready messages for a copy operation.

## Browser execution

The worker owns a fresh validator for each launch and selects a policy
before loading the original bytes. The bridge modes are internal to that
trusted worker.

| Mode | Action after the common admission checks |
| --- | --- |
| 0 | Run the interpreter. Only this mode accepts `meter_call`. |
| 1 | Return the descriptor and fixed memory size for an independently pinned application asset. The worker enforces the pin and performs the dynamic checks. |
| 2 | Derive and verify a private execution copy. The worker snapshots it, instantiates it without imports and meters every guest entry. |

The browser build caps the validator's linear memory at 64 MiB. In mode 0
this contains the guest memory. Modes 1 and 2 allocate the guest separately.
A valid source can exceed the 16 MiB private program limit, for example if
many short control transfers each need their own guard. A failed launch
discards the program and processor, clears the reservation reported by the
bridge and prevents reuse. The worker must also discard its own references
and release the host reservation. No execution policy is a failure fallback.

### Why the verified copy is bounded

The [instrumentation specification](../../spec/wasm.md#verified-instrumentation)
gives the exact guard templates and charges. The implementation separates
three checks.

- [Admission](src/admission.rs) validates the entire source with the original
  globals and functions. The source cannot name a later global. Imports,
  start functions and exported aliases of the counter are excluded.
- [The emitter](src/instrument.rs) retains original instructions and appends
  fuel, scratch and call-depth globals. Each inserted conditional ends before
  a guest instruction. The engine validates the complete result.
- [The independent verifier](src/audit.rs) parses both streams to exhaustion.
  It decodes the size of each payment, consumes the corresponding original
  instructions and checks each permitted insertion. It classifies control
  and bulk operations by raw opcode independently of the emitter. Both
  components use the pinned Wasm decoder. A decoder or engine defect remains
  part of the trusted computing base.

Every path into a function, loop iteration or branch continuation encounters
a prepaid run of at most 64 original instructions. A normal call returns to a
run that was already paid for. A cycle therefore consumes strictly positive
fuel. The unsigned length of each bulk operation is charged before the
operation. The largest debit, `(2^32 - 1) × 16384`, fits in signed i64.
The worker installs at most 96,000,000 units. Subtraction traps on a negative
balance before the affected guest operation can run.

Only the trusted worker can set the initial balance. It must keep that
balance across all region probes and the operation, forbid reentry and
discard the instance on every trap. The depth check permits at most 512
simultaneous guest frames including the initial entry. A failed nested call
can leave that counter unbalanced, which is why the instance is terminal.

The interpreter and verified program have different instruction schedules.
An operation near an allowance can succeed in one and exhaust the other.
Neither policy guarantees a wall-clock duration. The browser manages its own
compiler storage and stack and can trap below the depth ceiling. Its NaN
payload choices can also differ from wasmi's. Profiles must specify observable
numeric behavior and validate outputs.

## Reproduce the checks

```sh
cargo test --locked --offline -p flow-meter
cargo clippy --locked --offline -p flow-meter --all-targets -- -D warnings
node scripts/generate.mjs meter
node --test crates/flow-meter/tests/near-limit.test.mjs
```

The Rust tests exercise original admission, exact guard balances, bulk
lengths, direct and indirect recursion, control transfers and deliberate
corruption of the execution copy. The Node tests assemble their large
fixtures locally and exercise the generated validator, including terminal
refusal of a valid source that expands beyond the program ceiling.
