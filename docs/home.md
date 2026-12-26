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

At 48 kHz, 512 frames of stereo Float32 audio occupy 4,096 bytes. An iframe Result with no metadata adds a 32-byte header. The corresponding Wasm Work call returns 4,096 raw sample bytes. The browser host may wrap those bytes for transport from a worker.

## Count four bytes

For hex input `00 07 07 ff`, histogram bins 0 and 255 contain one each. Bin 7 contains two. The other 253 bins are zero. [Compare both implementations](guide/histogram.md).
