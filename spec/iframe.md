# Iframe projection and window.flow

A strict processor is one UTF-8 document. Its script is an [inert data block](https://html.spec.whatwg.org/multipage/scripting.html#the-script-element). A trusted loader reads it as source for a restricted JavaScript interpreter. Opening the document in an ordinary browser leaves the processor inactive. No guest build, account or remote service is required.

## A complete document

Save the following as a single file. It implements the [histogram profile](./conformance.md). Each input byte increments one of 256 counters. Even on a host with a different native byte order, the output uses little-endian counters.

```html
<!doctype html>
<title>Histogram</title>
<script type="application/flow">
window.flow.define({
  profile: 'flow.histogram/1',
  name: 'Histogram',
  role: 'analysis'
}, {
  open(offer) {
    if (offer.config !== undefined || offer.maxBytes < 1024) throw Error('Offer')
  },
  process({ count, input, output, meta }) {
    if (meta !== undefined || input.length !== count ||
        count > 65536 || output.length !== 1024) throw Error('Block')
    const view = new DataView(output.buffer, output.byteOffset, output.byteLength)
    for (let i = 0; i < count; i++) {
      const offset = input[i] * 4
      view.setUint32(offset, view.getUint32(offset, true) + 1, true)
    }
  },
  signal(value, data) {
    if (value !== 'ping' || data?.length) throw Error('Signal')
    if (!window.flow.signal('ping')) throw Error('Backpressure')
  }
})
</script>
```

## Registration and callbacks

The binding MUST provide a frozen `window.flow` before evaluation. In a strict document, `window` is a virtual object containing only this interface. `flow` names the same interface. The application port, instance handle, budgets and host objects remain private.

Call `window.flow.define(description, callbacks)` exactly once at initialization. Pass the plain [processor description](./core.md) and a plain object containing ordinary synchronous functions. The binding snapshots the description and captures the functions. Duplicate registration, invalid properties and a missing `process` fail the launch. The strict callback set is closed.

| Callback | Contract |
| --- | --- |
| `open(offer)` | Optional. Initialize private state from the selected profile, clock, limits and `offer.config`. Throw to refuse. The trusted binding selects minor 0, limits capacity and returns Ready with the description. Strict authors see no transport selector. |
| `process(block)` | Required. Read `start`, `count`, `input` and optional `meta`. Fill `output`. Normal return offers the entire output for validation and can supply a profile value. Returning `undefined` omits metadata. |
| `signal(meta, data)` | Optional. Handle a host Signal at its ordered position. The second argument is an optional byte view. |
| `control(event)` | Optional in strict documents. Receive only validated data about a declared control. |
| `close()` | Optional cleanup. Execution is never guaranteed. The binding can revoke first. |

Only `process` may return data. Other callbacks MUST return `undefined`. Promises, queued jobs, dynamic module loading, asynchronous functions and nested entry are outside the contract. A throw or invalid return is terminal. A profile may reserve Signal messages for state transfer. There is no implicit persistence or save callback.

Strict source runs as a strict-mode JavaScript script. Use ordinary control flow, lexical state, numbers, strings, arrays, plain objects, JSON, typed arrays, DataView, Map, Set and deterministic Math operations. The reference environment excludes the DOM, browser and worker APIs, timers, Date, Math.random, SharedArrayBuffer, Promise, Proxy, RegExp, eval and Function construction. Use a host-supplied seed for repeatable pseudorandom sequences. Code requiring other facilities can fail admission or execution.

The block input and output are private `Uint8Array` views. Missing input is a zero-length view. Input is logically immutable. Output starts zeroed and has exactly the requested byte length. Use each view's offset and length. Views are borrowed for this call alone. A guest retaining data MUST copy it into its own budget. The binding MUST isolate the committed output before reuse.

A reviewed adapter may receive a separate `auxiliary` span on the native carrier. In the strict one-document interface the binding presents a single contiguous input in primary then auxiliary order. With only one span it exposes exactly those bytes. The interpreter copies only the authorized range into its private memory. Neither the carrier nor a presentation acknowledgement changes the author's required code.

`window.flow.signal(meta, data?)` queues a profile value and optional `Uint8Array`. A true return means local acceptance. It does not confirm delivery. False means no admission. The function returns false until the binding has both registration and Open, and again after withdrawal.

Inside `open`, an accepted emission returns true and stays queued. The binding holds emissions during each callback and discards them on failure. On success it sends them in order, after Ready for `open`. The host MUST validate Ready before processing these Signals. For native Work, attach synchronous emissions to the [Result](./wire.md#effects-and-timing) and publish them only after the whole result passes admission. Packed peers retain the historical behavior of sending Signals before Result. A rejected or malformed emission can fault the session. A Signal grants no access to any service.

## Strict document grammar

Validate **all** original bytes with a bounded non-fetching scanner before giving any content to the browser. The reference package exposes `parseStrictDocument(html)` from `@sandwichfarm/flow/strict`. Its return value contains `title`, `surface` and `source`. Parsing alone cannot determine the runtime description or authorize execution.

The following grammar is closed. Every literal matches exactly and case matters, except the optional doctype, whose ASCII letters are case-insensitive. `S` is one or more spaces, tabs, carriage returns or line feeds. `W` is zero or more of the same. Quoted grammar literals exclude the surrounding quotes. Repetition uses `*` and optionality uses `?`.

```text
document  = W doctype? W title W template? W program W end-of-input
doctype   = '<!doctype html>'
title     = '<title>' text '</title>'
template  = '<template>' children '</template>'
program   = '<script type="application/flow">' source '</script>'
children  = W (element W)*
element   = '<section' attrs '>' children '</section>'
          | '<span' attrs '>' text '</span>'
          | '<label' attrs '>' text '</label>'
          | '<button' attrs '>' text '</button>'
          | '<output' attrs '>' text '</output>'
          | '<canvas' attrs '></canvas>'
          | '<input' attrs '>'
attrs     = (S key '="' attribute '"')* W
```

- Limit the file to 1,048,576 bytes of well-formed UTF-8. Reject a leading byte order mark, lone surrogates and U+0000 through U+001F except the allowed whitespace. Preserve original bytes for verification. Text length limits below use UTF-16 code units.
- `text` is 0–256 units without `<`, `>` or `&`. Apply ECMAScript trim to the title, then require 1–128 units. Preserve other text literally.
- `source` runs to the first literal `</script>`. It MUST contain non-whitespace. Reject ASCII case-insensitive occurrences of `<script`, `</script` or `<!--` within source, even inside a string or comment.
- `key` matches `[a-z-]{1,24}`. `attribute` is 0–512 units without a double quote, `<`, `>` or `&`. Require double quotes with no spaces around the equals sign. Attribute order is free. Reject repeats, more than eight attributes, and every unlisted attribute.
- Allow at most 128 elements inside the template and eight nested sections. No other tags, entities, comments, inline event handlers, external scripts, URL attributes or embedded browsing contexts are permitted.

### Template elements

Each element MAY have one `style` attribute. Every other allowed attribute is required as listed.

| Element | Attributes besides style | Meaning |
| --- | --- | --- |
| `section`, `span` | None | Container or text |
| `label` | `for` | Target a declared input or button |
| `button`, `output` | `id` | Action or text readout |
| `input` | `id`, `type="range"`, `min`, `max`, `step`, `value` | One numeric control |
| `canvas` | `id`, `width`, `height` | Bounded drawing surface with empty body |

IDs match `[A-Za-z][A-Za-z0-9_-]{0,31}` and MUST be unique. For a label, compare the entire target exactly, allowing forward references. Authors SHOULD label each control and give buttons useful text.

Numeric tokens match `-?[0-9]{1,7}(\.[0-9]{1,8})?`. Require `min < max`, `min ≤ value ≤ max` and `0 < step ≤ max - min`. Both canvas dimensions must evaluate to integers from 1 through 1,024. The sum of all canvas areas MUST be at most 262,144 pixels.

A valid template, placed before the program, is

```html
<template>
  <section style="display:flex;gap:8px;align-items:center">
    <label for="threshold">Threshold</label>
    <input id="threshold" type="range" min="0" max="255" step="1" value="128">
    <output id="current">128</output>
    <button id="reset">Reset</button>
    <canvas id="preview" width="256" height="64"></canvas>
  </section>
</template>
```

### Allowed style values

Split on `;` and trim each entry with ECMAScript whitespace rules. Ignore empty entries. Require exactly one `:` between a unique, case-sensitive property and a single value after trimming. Reject all CSS functions, escapes, variables, rules and unknown tokens. Lengths use decimal integers without leading zeroes, except zero itself. Color is `#` followed by three or six ASCII hexadecimal digits.

| Property | Entire allowed value |
| --- | --- |
| `color`, `background-color`, `accent-color`, `border-color` | Color |
| `border-width` | `0` or `1px` through `8px` |
| `border-style` | `none`, `solid`, `dashed` |
| `display` | `flex`, `block`, `inline-block` |
| `flex-direction`, `flex-wrap` | Respectively `column` or `row`, and `wrap` or `nowrap` |
| `align-items` | `start`, `center`, `end`, `stretch` |
| `justify-content` | `start`, `center`, `end`, `space-between`, `space-around` |
| `gap`, `padding`, `margin` | `0` or `0px` through `256px` |
| `font-size` | `8px` through `64px` |
| `font-family` | `monospace`, `system-ui`, `sans-serif`, `serif` |
| `font-weight` | `normal`, `bold` or a multiple of 100 from 100 through 900 |
| `text-align` | `left`, `center`, `right` |

### Controls and drawing

Only the trusted renderer constructs actual elements. A button produces `{id, phase: "click"}`. A range produces `{id, phase, value}` with `start`, `input` and `end` phases and a finite in-range value. The host MAY coalesce consecutive input events for one control. A profile MUST route changes that affect computation through ordered host input. Redrawing or losing focus cannot advance the clock.

During an active callback the strict interface adds two methods.

- `flow.set(id, value)` updates a declared range with a finite in-range number or an output with plain text of at most 256 UTF-16 units.
- `flow.draw(id, commands)` replaces a canvas with up to 256 ordered commands. Start each update clear. Accept `["clear"]`, `["rect", x, y, width, height, color]` for a filled rectangle and `["line", x1, y1, x2, y2, color]` for a line. Use the same color grammar as style. Coordinates and extents are nonnegative integers. Endpoints and entire rectangles MUST fit the surface, allowing its boundary.

Validate all targets, values and counts before rendering. Keep at most one paint packet in flight plus the newest pending update per target. The [isolation budget](./isolation.md) also bounds aggregate data, events and callback execution.

During native Work, hold a nonempty strict display batch until its [presentation receipt](./wire.md#presentation-receipt). Assign each callback a local order so an older delayed change cannot overwrite a newer committed value for the same target. Other targets can still advance. Cancellation drops only the held change. Earlier committed paints and private computation are outside this rollback. Check the original batch before coalescing. Charge both pending and staged values until they leave the queue. No display batch means no receipt.

## Bind one document

1. **Authorize.** Select the projection from trusted application policy or the [signed hosting convention](./isolation.md). Verify the original bytes before transforming anything. Require the embedding document to enforce `frame-src 'none'` before frame creation. The reference loader checks for an explicit CSP meta element in the embedding head, even with an HTTP policy.
2. **Construct.** Create a fresh opaque `srcdoc` iframe with `sandbox="allow-scripts"`, no extra permissions and no referrer. Explicitly deny camera, microphone, accelerometer, gyroscope, magnetometer and fullscreen where supported. Install the [guest policy](./isolation.md) first in its head. For strict documents, encode only the validated model as inert data in a trusted bootstrap. The browser MUST NOT parse guest source as markup or run it as a page script.
3. **Hand off.** Before authored code can access any transport, the trusted bootstrap creates a fresh `MessageChannel` and protects its guest endpoint. It sends exactly one outward window message using `window.parent.postMessage({type: 'napplet.hello'}, '*', [hostPort])`. The historical handoff name is shared with the hosting proposal. It selects no protocol.
4. **Authenticate.** Ignore unknown sources. Require a browser-issued message from the registered frame's exact `contentWindow`, exactly the single data property shown, and one fresh unbound port. The opaque origin string alone cannot identify the frame. Wait for both the first load and the valid handoff in either order. Reject a bad first message immediately, close all attached ports and remove the frame.
5. **Operate.** Deliver all further application traffic only on the bound port, with the [negotiated representation](./wire.md). Preserve one order for controls and Work. Never send a port inward from the parent, expose one through the facade or accept an additional delegated capability. Internal trusted renderer and supervisor messages stay private.
6. **Revoke.** A repeated handoff, other window traffic from the frame, another load, a child context, detached or replaced frame, changed launch attributes, port failure, timeout or policy withdrawal ends the binding. Close all owned ports, retire the worker, revoke the session and remove the frame. Never recycle it.

The host MAY offer a distinct [reviewed application path](./isolation.md) for immutable first-party pages that supply their own DOM. That path shares the private binding, Open, Work, Signal and close rules. Its DOM behavior is outside the strict authoring grammar.

### Reviewed execution choices

The host selects dispatch before processing any admitted code. The ordinary reviewed page uses a separate task for dispatch so the private message event has unwound. A microtask does not establish that condition. Same-task dispatch requires a separately approved page and an installed guard that makes the current private event inaccessible, including through inherited accessors. Install and verify the guard before evaluating the page. Refuse on failure. Capture the required browser primitives before calling reviewed code. Preserve the frame checks on each delivery, including a delegated host endpoint.

An application MAY pair a reviewed document with a separate reviewed JavaScript processor under an opaque frame supervisor. Both digests and their pairing require independent application authorization. In this placement the supervisor never evaluates the original page. It starts exactly one private worker from the fixed program and bootstrap. Controls and presentation must have an independently qualified implementation. A signed document, a user edit or a field in a request cannot select this placement.

Keep the supervisor sterile and enforce the [dedicated policy](./isolation.md#reviewed-processor-worker). Close the worker-construction capability immediately. Wait for successful registration from the chosen worker, tighten policy and allow a single outward handoff. No work or result passes through the supervisor after handoff. Keep enforcing progress, revocation and the host's session deadlines. Failures never select another placement.
