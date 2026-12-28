# A minimal browser host

The host decides which bytes to admit and owns the clock, work queue and teardown. This guide uses the same one-block host that runs the <a href="/lab/" target="_self" rel="external">processor lab</a>.

## Install the browser host

The [repository](https://github.com/sandwichfarm/flow/pull/1) builds a standalone archive. Run `pnpm build` and `pnpm pack:browser`, or unpack the `flow-browser` CI artifact. In your own project install the resulting archive once.

```sh
npm install --offline --ignore-scripts /path/to/flow-browser.tgz
```

```js
import { connect } from '@sandwichfarm/flow/session'
import { mountIframe } from '@sandwichfarm/flow/iframe'
import { mountWasm } from '@sandwichfarm/flow/wasm'
```

Bundle the ES modules and all referenced chunks with your application. They include the validator and the restricted interpreter. These imports let you implement the [binding and scheduling steps](../spec/host.md) yourself. The walkthrough below runs from a source checkout and uses the lab’s existing host.

## Prepare a page

Use a secure browser context over HTTPS or loopback. The reference loader requires a connected container and an explicit content security policy in the embedding head. Install the policy before creating any guest.

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="frame-src 'none'; connect-src 'none'; worker-src blob:; object-src 'none'; base-uri 'none'">
  <title>Histogram host</title>
  <script type="module" src="./host.js"></script>
</head>
<body>
  <div id="binding" hidden></div>
  <output id="result">Waiting for the local guest</output>
</body>
</html>
```

Save this as `index.html` in a new directory in your checkout. The policy must be effective from the initial response, before any frame is created. The loader inspects the live DOM for a direct child of the head. Inserting or changing that element later cannot prove what the browser enforced. Refuse launch if enforcement is uncertain.

The policy constrains the embedding page. The loader installs an additional guest policy. Read the [browser requirements](../spec/isolation.md#browser-policy) before combining it with existing response headers. Every applicable policy must permit the trusted bootstrap, blob worker and Wasm compilation. Avoid broadening script access to `'unsafe-eval'`.

## Send one request

Save the following as `host.mjs` beside the page. These relative paths assume the new directory sits immediately below the repository root. The bundler embeds the reviewed HTML fixture as text.

```js
import html from '../examples/histogram/index.html'
import { dispatch } from '../docs/lab/dispatch.mjs'

const input = Uint8Array.of(0, 7, 7, 255)
const result = document.getElementById('result')
try {
  const data = await dispatch(html, 'flow.histogram/1', {
    start: 0, count: input.length, input, outputBytes: 1024
  })
  const bins = new DataView(data.buffer, data.byteOffset, data.byteLength)
  for (let i = 0; i < 256; i++) {
    const expected = input.filter(byte => byte === i).length
    if (bins.getUint32(i * 4, true) !== expected) throw Error('Wrong histogram')
  }
  result.textContent = 'Verified all 256 bins.'
} catch (error) {
  result.textContent = 'Stopped. ' + String(error)
}
```

From the repository root, complete the [build prerequisites](./deploy.md#build-locally). Assuming you named the directory `demo`, bundle and serve the page locally.

```sh
pnpm exec esbuild demo/host.mjs --bundle --format=esm --loader:.html=text --outfile=demo/host.js
python3 -m http.server 8080 --bind 127.0.0.1 --directory demo
```

Open `http://127.0.0.1:8080/`. Expect **Verified all 256 bins.** No server processing is involved. A static HTTPS host works too.

## Read the complete dispatch code

This host accepts locally selected text or module bytes. It calculates a digest for the exact selection and uses the restricted path. In a distribution system, verify the expected digest against an independently authorized record before launch. A digest calculated from untrusted bytes alone cannot identify a publisher.

<!-- source docs/lab/dispatch.mjs js -->

The lab requests the [native browser carrier](../spec/wire.md#native-work-and-result) on each binding. It compares two processors on the same input. It lets the first borrow the pixels and grants the final reader ownership. The original tone stays in the lab for repeat playback and remains borrowed. An exclusive transfer would detach that reusable buffer.

The returned bytes still need a profile check. The lab rejects undeclared signals and declines all guest paints. The example verifies every bin before updating the display. The audio version checks finite stereo samples and bounds before constructing a preview.

## Move beyond one block

- **Session ownership.** Preserve the binding and one session across successive blocks. Allocate fresh authority after a seek or replacement. Dispose on terminal failure, including when a callback throws.
- **Credit.** Check the return value of `work`. A missing ordinal means the request was not admitted. Keep bounded scheduling responsibility in your host and retry only after a release.
- **Clock.** Preserve the order of same-tick controls. Commit dependent output in timeline order even when independent processors finish in a different order.
- **Supervision.** Track startup, progress and profile handshakes independently. The lab enforces a five-second deadline after binding. A playback scheduler also needs much shorter deadlines for individual blocks.
- **Provenance.** Use the [signed hosting conventions](../spec/isolation.md#optional-signed-hosting-conventions) only if your application supports them. Leave `applicationPin` unset for external, locally edited and agent-created code.

The [host walkthrough](../spec/host.md) covers an independent implementation and an exact six-byte transcript. The [JavaScript API](../api/javascript.md) lists the available entry points.
