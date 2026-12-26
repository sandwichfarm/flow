# FLOW 1.0

FLOW is an experimental local processing protocol. An application sends a bounded interval of work to a processor and validates its answer. The host supplies the clock. A profile defines the data. A projection defines how to run it.

- [Introduction](guide/index.md)
- [Write an HTML processor](guide/author.md)
- [Compile a Rust guest](guide/compiled.md)
- [Build a browser host](guide/host.md)
- [Read the specification](spec/index.md)
- [Get machine-readable resources](agents/index.md)
- [Open the interactive lab](https://flow.wubl.one/lab/)

## Compare one result

At 48 kHz, 512 frames of stereo Float32 audio occupy 4,096 bytes. With the [native browser carrier](spec/wire.md#native-work-and-result), the iframe transfers one 4,096-byte sample buffer. Request fields travel alongside it. The browser determines the size of those fields in transit. With packed records, the same Result without metadata occupies 4,128 bytes including its header. A [Wasm Work call](spec/wasm.md) returns 4,096 raw sample bytes in private memory. Account separately for delivery from the worker.

## Count four bytes

For hex input `00 07 07 ff`, histogram bins 0 and 255 contain one each. Bin 7 contains two. The other 253 bins are zero. [Compare both implementations](guide/histogram.md).
