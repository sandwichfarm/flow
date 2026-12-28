# Executable line coverage after validation reuse

[Linux CI](https://github.com/sandwichfarm/flow/actions/runs/51823394751/job/160215340525) and local macOS arm64 each covered **3,438 of 3,438 executable lines** at [7187499](https://github.com/sandwichfarm/flow/commit/71874992069f69f76759d7f5665f0b3f2ef11838). [Wubl pins that SDK](https://github.com/sandwichfarm/wubl/blob/5b374dabab54bd3254b82b632c8b513c2dad89ee/vendor/flow.json). The [initial comparison](../0d125fb/) used the earlier SDK.

| Target | Lines covered | Unmapped |
| --- | ---: | ---: |
| Web | 1,739 / 1,739 | 0 |
| Rust | 1,478 / 1,478 | 0 |
| WAT | 62 / 62 | 0 |
| Documentation lab | 159 / 159 | 0 |

All 64 file entries have identical source hashes, mapped locations and aggregate coverage on both systems. Coverage counts a line once across its execution targets. For example, 21 lines of the native validation CLI ran outside the Wasm tests. Each report retains per-target misses. See the [inventory and exclusions](../../scripts/coverage/README.md).

| Platform | Original SHA-256 |
| --- | --- |
| [macOS arm64](./macos-arm64.json) | `b82daa8fd07033ecd039240c7d4e5320e9528da63e84ecf4dedead39430ae072` |
| [Ubuntu 24.04 x64](./ubuntu-x64.json) | `00519c285f94b11a5d19d2a62281f7ca10cc1d347d83c29c932fb03feaee6d1e` |

The repository stores each source entry on a single line. Restore the original indentation when checking the digests.

```sh
for report in macos-arm64.json ubuntu-x64.json
do
  node -e 'console.log(JSON.stringify(require("./" + process.argv[1]), null, 2))' "$report" | shasum -a 256
done
```
