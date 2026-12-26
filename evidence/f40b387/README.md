# Executable line coverage for direct audio processing

Wubl [pins f40b3873](https://github.com/sandwichfarm/wubl/blob/47a0d07af09be4a8eae13d9b162fd82712f02100/vendor/flow.json). All four reports have the same 80 file hashes, executable locations and source digest `ae1db6099c5f9fae55e845af6c647b5687ab44ee609f010310e8e8168bd0e33b`. [The follow-up](https://github.com/sandwichfarm/flow/compare/f40b3873dc0a4f5f7e2276b74a4db19bf9ffd71e...a77880bc9c9217cef66e76bb60ebd4f84155fa8c) changed two browser fixtures. It added startup observations and teardown on failure. The eight-second startup limit and production sources stayed fixed.

| Commit | macOS arm64 | Ubuntu x64 |
| --- | --- | --- |
| [f40b3873](https://github.com/sandwichfarm/flow/commit/f40b3873dc0a4f5f7e2276b74a4db19bf9ffd71e) | [Passed](./macos-arm64.json) | [Failed](./ubuntu-x64.json) · [CI log](https://github.com/sandwichfarm/flow/actions/runs/51924857841/job/160540392901) |
| [a77880bc](https://github.com/sandwichfarm/flow/commit/a77880bc9c9217cef66e76bb60ebd4f84155fa8c) | [Passed](./macos-arm64-fixtures.json) | [Passed](./ubuntu-x64-fixtures.json) · [CI log](https://github.com/sandwichfarm/flow/actions/runs/51926948304/job/160546990921) |

**The first Ubuntu job failed despite hitting every line.** Ordinary WebKit passed. In the instrumented run, 15 of 16 simultaneous metered guests reached readiness. The other timed out. A fresh run completed after the fixture changes. That leaves the cause and frequency [unresolved](https://github.com/sandwichfarm/flow/issues/3).

| Scope | Covered | Unmapped |
| --- | ---: | ---: |
| Web, examples and generator | 2,600 / 2,600 | 0 |
| Rust | 1,478 / 1,478 | 0 |
| WAT | 62 / 62 | 0 |
| Documentation lab | 161 / 161 | 0 |
| **Total** | **4,301 / 4,301** | **0** |

The [coverage inventory](../../scripts/coverage/README.md) counts each source line once. Native tests hit 1,449 mapped Rust lines. Wasm hit 1,457 of 1,478. The remaining 21 belong to the native validation CLI. Each report preserves target-specific misses and the command verdict. Run `pnpm coverage --with-site` after the [release build](../../README.md). See the [earlier implementation](../7187499/) for the previous inventory.

## Original report digests

| Report | SHA-256 before compaction |
| --- | --- |
| macOS | `fd8a3ed494fe6afc767f185c2f11ec71e844c4ed0f749e2974738bfb7e774c83` |
| Ubuntu | `c30db76ef072c55a46fdfe5d4053922c9a5976b02974e0e80220f2685d321b67` |
| macOS with updated fixtures | `ebeaea3d9a2b2bf5fdefea1053338673a5c992ba06f7e66d7f0767392be51e3e` |
| Ubuntu with updated fixtures | `bb8bceb644b7e3e117802ff4ae5f25d3412ba084c7463f07a4cdf4e5622bd451` |

From this directory, restore the original indentation for each digest.

```sh
for report in macos-arm64.json ubuntu-x64.json macos-arm64-fixtures.json ubuntu-x64-fixtures.json
do
  node -e 'console.log(JSON.stringify(require("./" + process.argv[1]), null, 2))' "$report" | shasum -a 256
done
```
