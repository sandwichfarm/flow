# Write one HTML file

A processor can be a plain UTF-8 document. Paste it into the <a href="/lab/" target="_self" rel="external">processor lab</a> and run it without a compiler, package manager or account.

<a href="/flow-lab.html" download="flow-lab.html" target="_self">Save the lab as a single offline file</a> to keep running both examples without a connection.

## Start with a tiny processor

Select **Byte histogram**, replace the editor contents with this document and press **Compare HTML and Wasm**.

```html
<!doctype html>
<title>Tiny histogram</title>
<script type="application/flow">
window.flow.define({
  profile: 'flow.histogram/1', name: 'Tiny histogram', role: 'analysis'
}, {
  process({ input, output }) {
    const bins = new DataView(output.buffer, output.byteOffset, output.byteLength)
    for (const byte of input) {
      const offset = byte * 4
      bins.setUint32(offset, bins.getUint32(offset, true) + 1, true)
    }
  }
})
</script>
```

Each input byte chooses a counter. The binding supplies a zeroed result buffer. For the default input `0 7 7 255`, the three nonzero counters contain 1, 2 and 1. This short version assumes the lab's fixed block shape. The [complete histogram example](./histogram.md) also checks the setup, lengths and control message.

The program lives in an inert `application/flow` script. Opening the document as an ordinary page leaves the program inactive. A FLOW host admits the document and supplies a restricted `window.flow` interface.

## Hear a change

Switch to **Stereo gain**. Use **Reset example** to restore the complete document below. Set the gain to `0.50`, then press **Run HTML**. The host generates a test tone at 48 kHz, sends one control event and displays the result.

The dashed line is the input. The solid line is the output. The peak should fall from `0.250` to `0.125`. Press play to hear one second of repeated output at reduced volume. Move the control to `1.00` and run again. Both traces should coincide. Playback always requires a separate action.

To try a source edit, change `source[i] * gain` to `source[i] * gain * 0.5`. At unity gain the edited output peaks at `0.125`. Reset restores the original source. Copy any edits you want to keep before leaving the page.

## Complete gain document

[Open the exact source as text](/examples/gain.html.txt). The editor and this listing use the same file.

<!-- source examples/gain.html html -->

## How the host calls it

1. **Register once.** The description names the `wubl.audio/1` profile, role and control range. The profile supplies the other fields. Use `open(offer)` for optional initialization.
2. **Finish setup.** The binding handles FLOW Open and Ready. This audio profile then sends a configure signal. The example accepts stereo Float32 and reports that it is ready.
3. **Record input.** In an interactive host the template's range sends a parameter gesture through `control`. The host chooses a tick. The lab uses its own accessible slider and a single scheduled event at tick zero.
4. **Fill the block.** In `process`, apply events at their tick in authored order. Use the actual view offset and length. Write output synchronously, then release the views. The sample loop clamps values to the audio profile's range.
5. **Leave state with the application.** Local values survive between calls in one live instance. The host can request a snapshot and restore compatible state via profile signals. The lab starts fresh for each run.

## When a document is refused

Use a plain title, at most one optional control template and exactly one program. Remove external resources, event attributes, arbitrary styles, unsupported markup and direct DOM calls. Keep callbacks synchronous. The interpreter can stop a guest that exceeds its allowance.

Read the [strict grammar and callbacks](../spec/iframe.md) for all allowed tags, controls, drawing commands and limits. The [host policy](../spec/isolation.md) applies to edits even when the previous version shipped with the application.
