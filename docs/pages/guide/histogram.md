# Compare both guests

The `flow.histogram/1` profile counts unsigned bytes. Its result has 256 counters, each four bytes wide. The same calculation works on a row of grayscale pixels, binary data or a small test array.

## One shared input

The first block in the [histogram fixtures](/examples/histogram/vectors.json) has start `0`, count `4`, input `00 07 07 ff` and an exact result length of `1024`. Omit profile metadata. One tick represents one input byte.

| Bin | Offset in the result | Four bytes in hex |
| ---: | ---: | --- |
| 0 | 0 | `01 00 00 00` |
| 7 | 28 | `02 00 00 00` |
| 255 | 1020 | `01 00 00 00` |

Every other counter is zero. Read each counter as unsigned little-endian. Check that the counters sum to four. Also compare the distribution against the input. A sum alone cannot detect two exchanged bins.

## Complete HTML guest

This is the editable half of the <a href="/lab/" target="_self" rel="external">lab comparison</a>. It accepts one to 65,536 input bytes and checks the requested output shape. The [compiled half](./compiled.md#complete-processor) implements the same profile in Rust.

<!-- source examples/histogram/index.html html -->

## Follow the bytes

![A packed iframe Work record contains a 32-byte header, 16 bytes of metadata and 4 input bytes. A Wasm Work input contains a 24-byte prefix and the same 4 input bytes.](/diagrams/bytes.svg)

**Packed browser record.** The Work record carries a 32-byte prefix. The metadata map `{ outputBytes: 1024 }` encodes to 16 bytes, already aligned. Four input bytes follow, for **52 bytes** total. The Result has no metadata and carries 1,024 raw output bytes after its 32-byte prefix, for **1,056 bytes**.

**Native browser message.** Work has a four-byte input and an `outputBytes` field. Result returns a 1,024-byte destination. The [browser contract](../spec/wire.md#native-work-and-result) fixes the fields and the charge against session limits. The browser chooses the physical representation of the surrounding message. These are payload sizes only.

**Wasm.** The module receives a 24-byte Work prefix. It holds the expected output length directly, so the profile can omit metadata. Add four input bytes for **28 bytes** total. The return value `1024` gives the exact output length in the guest's second memory region.

The browser host also communicates with the Wasm worker. For a cost comparison, account for that transfer, validation, copies, scheduling and startup.

## Check another implementation

1. Replay the [fixture's Open, Ready and Signal values](/examples/histogram/vectors.json). Hex strings encode bytes, including zero padding where required.
2. Run the four-byte example and the cases above the 32-bit tick range. Compare every counter and check the request identity.
3. Run a block of 65,536 identical values. The one occupied bin must contain `00 00 01 00`. A 16-bit counter would overflow.
4. Test failure cases such as a missing byte, repeated Open and an unsupported control. Start a fresh instance after a terminal fault.

See the [record validation algorithm](../spec/wire.md#validation-algorithm), [Wasm invocation rules](../spec/wasm.md) and [conformance criteria](../spec/conformance.md).
