# Wubl audio and routing

Wubl uses the `wubl.audio/1` profile to connect instruments, effects and a mixer on one sample clock. An instrument turns events into stereo samples. An effect takes a previous output and transforms the same interval.

## Open a mixed project

[Download the Acid and vocoder project](https://github.com/sandwichfarm/wubl/blob/feat/standalone-flow/docs/performance/flow/acid-vocoder.wubl.json) using **Download raw file**. In [the matching Wubl build](https://github.com/sandwichfarm/wubl/blob/feat/standalone-flow/docs/performance/flow/interop.md), choose **FILE → Import → Song file**. The project pins its three built-in processors and needs no external samples.

Compiled Acid feeds the HTML Saturate effect. A vocoder on the next track listens to the result. Right-click Saturate in the chain, choose **Engine → WASM**, then undo. Both versions should preserve the automation and render the same audio. The [archived project](https://github.com/sandwichfarm/wubl/blob/feat/standalone-flow/docs/performance/flow/archived.wubl.json) differs only in the three processor hashes. To reopen it offline on the Web, load those bytes online once in the same profile.

## Start a device

A FLOW offer supplies the versioned profile, rate and capacity. The audio profile uses an integer sample rate from 8,000 to 768,000 Hz. A full description carries Wubl's `hello`, including the role and controls. A guest with only a compact description sends the matching introduction once as a signal instead.

The host validates the introduction and then sends a `configure` signal specifying the device protocol, sample rate, block size, two channels and `f32` encoding. Wait for the device's `ready` signal before rendering. Keep this audio handshake separate from the earlier FLOW Ready.

The [complete gain effect](./author.md#complete-gain-document) uses a description with `type: 'hello'`, `protocol: '0.6.0'`, `transport: 'flow'` and `encodings: ['f32']`. Those fields describe a selected session. The [binding decision](./migration.md) already happened.

## Route one interval

At 48 kHz, a 512-frame block spans about 10.67 ms. The host asks the source for `[48000, 48512)` with a note at tick 48,064. The event belongs at offset 64. Apply events with identical ticks in their authored order.

![The host sends events to an instrument, checks its samples and supplies the same interval to an effect. It checks the effect output before mixing. Each guest has its own binding.](/diagrams/routing.svg)

Each stage shares the lead available to the graph. The mixer consumes validated samples at the scheduled time. Run guest code outside the audio driver callback.

| Source → effect | What the host must preserve |
| --- | --- |
| Iframe → iframe | Use one private channel per instance. After validation, transfer to the last reader. |
| Iframe → Wasm | Check the record, then copy only the authorized samples into the effect's input region. |
| Wasm → iframe | Copy the private result into an owned carrier before another call can overwrite it. Transfer that carrier onward. |
| Wasm → Wasm | Check both memory regions independently. Never pass a source pointer to the effect. |

For a shared send, keep independent safe views or copies. Reserve the full backing allocations. A sidechain, recovery path or later mixer read can outlive the main input. A complete array view alone establishes no authority to detach it. An early answer from one branch cannot advance the mixer on its own.

## Send audio

One tick is a stereo sample frame. Ordinary blocks contain 1 through 8,192 frames. A plane stores little-endian Float32 pairs, left then right. Frame `i` starts at byte `8 * i`. A 512-frame output must contain exactly 4,096 bytes. Every sample must be finite.

A main input can contain summed peaks above ±4. Sample uploads, sidechains and newly generated output are bounded to ±4. An effect may bypass an input sample unchanged at the same frame and channel. When the main exceeds the bound, the host keeps a private snapshot for that request until retirement. A returned magnitude above 4 needs an exact match against the original sample. Without a snapshot it fails.

| Field | Audio meaning |
| --- | --- |
| `start`, `count` | First frame and number of frames |
| `meta.events` | Ordered events with absolute frame times |
| `meta.bpm`, `meta.playing` | Positive tempo and transport state |
| `meta.hasInput`, `meta.hasSidechain` | Include a flag with value `true` only for a present plane |
| `input` | First present plane, main before sidechain |
| `auxiliary` | Second plane when the native port carries both |
| `outputBytes` | Exactly `count * 8` |

An instrument has no effect input. A device must declare sidechain support to receive that plane. Wubl can substitute silence for malformed optional sidechain values. A declared plane with missing or extra bytes is a framing error.

The table describes the full metadata form. A current reviewed pair can encode the tempo alone for a playing 512-frame interval with no events, sidechain or extra flags. The negotiated profile reconstructs the omitted constants. Authored documents still receive the full map. Strict scripts, packed peers and compiled guests see contiguous main and sidechain bytes when both are present. A processor never receives another guest's private memory.

The browser session validates and commits reports with their matching audio. A rejected or cancelled block cannot publish its reports. An interpreted document can also stage a display change until the host accepts the current job.

## Keep state and UI separate

A gesture proposes a change. The host validates the parameter and schedules a timed event. The processor applies it at the given frame. A paint pass must leave the sound unchanged. Motion and fullscreen permissions stay with the host.

A host sends sample data in bounded `sample.chunk` signals. Wait for the expected `sample.ack` before sending the next chunk. The acknowledgment identifies the upload and the next frame offset. Expose a sample only after the final acknowledgment.

For saved state, distinguish the application's string length from the [browser Signal budget](../spec/isolation.md#signals). An emoji can occupy two UTF-16 code units. A 131,072-unit value encoded as UTF-16LE needs 262,144 data bytes before any headers. A profile that transfers large state in parts must sequence them across callbacks, bound the whole transfer and check the matching acknowledgement before continuing. Discard incomplete state on timeout or close. Never shorten a saved patch to make the last record fit.

The [current Wubl implementation](https://github.com/sandwichfarm/wubl/blob/5c79ae02247a9dfc27625b35f79a3ab7547bf27c/packages/protocol/README.md) accepts all 131,072 UTF-16 units. For wide text at the longest 44 lengths it sends a 128-unit prefix, waits for a matching acknowledgment and sends the remainder. It commits only a complete value. Older signed HTML retains the limits of its embedded SDK. The archived native SDK can restore the full value but its wide-text saves stop at 131,028 units. The [compatibility checks](https://github.com/sandwichfarm/wubl/blob/f272cd52a5ecdd3dbab35a4b447241e315fdf693/docs/performance/flow/integration/verification.md#compatibility-and-isolation) distinguish restoring a patch from saving a new one.

On export, mark offline work explicitly and silence live inputs. Group consecutive intervals only when the device opted in and all required event, tempo, sidechain and recording conditions hold. Preserve the original call order. On a seek, replace the binding. Stop an affected export if required processing fails and keep other paths independent.

For the full message vocabulary, sample protocol and display commands, see the [Wubl audio profile](https://github.com/sandwichfarm/wubl/blob/feat/standalone-flow/site/dev/protocol/standalone.md).
