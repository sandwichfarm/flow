import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { chromium, firefox, webkit } from 'playwright'
import { collectCoverage, serve } from './server.mjs'

const device = [
  'window.flow.define({name:"Copy",role:"effect",profile:"copy/1"}, {',
  '  process({input, output}) { output.set(input) }',
  '})',
].join('\n')
const documentFor = code => '<!doctype html><html><head><title>Copy</title></head>' +
  '<body><script>' + code + '</script></body></html>'
const direct = documentFor(device)
const strict = '<title>Copy</title><template><span>Ready</span></template>' +
  '<script type="application/flow">' + device + '</script>'

function artifact(html, trusted = true) {
  const digest = createHash('sha256').update(html).digest('hex')
  return { html, digest, applicationPin: trusted ? digest : undefined }
}

async function setup(t, engine, url) {
  const browser = await engine.launch({
    headless: true,
    args: engine === chromium ? ['--mute-audio'] : [],
    ...(engine === firefox ? { firefoxUserPrefs: { 'media.volume_scale': '0.0' } } : {}),
  })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await collectCoverage(page)
  const blocked = []
  await page.route('**/*', route => {
    const target = route.request().url()
    if (target.startsWith('blob:') || [url + '/', url + '/iframe.js', url + '/session.js'].includes(target)) return route.continue()
    blocked.push(target)
    return route.abort()
  })
  t.after(() => assert.deepEqual(blocked, []))
  await initialize(page, url)
  return page
}

async function initialize(page, url) {
  await page.goto(url)
  for (const script of ['iframe', 'session']) await page.addScriptTag({ url: url + '/' + script + '.js' })
  await page.evaluate(() => {
    window.revoked = []
    window.messages = []
    window.addEventListener('message', event => {
      if (event.source === document.querySelector('iframe')?.contentWindow) {
        messages.push([event.data, event.ports.length, event.origin])
      }
    })
    window.mount = options => Flow.mountIframe({
      container: document.querySelector('#host'), title: 'Copy',
      onRevoked: reason => revoked.push(reason), ...options,
    })
  })
}

async function addPolicy(page, content) {
  await page.evaluate(value => {
    const policy = document.createElement('meta')
    policy.httpEquiv = 'Content-Security-Policy'
    policy.content = value
    document.head.append(policy)
  }, content)
}

async function roundtrip(page, options) {
  return page.evaluate(async opts => {
    const binding = await mount(opts)
    const { frame, port } = binding
    const attributes = [frame.getAttribute('sandbox'), frame.hasAttribute('src'), frame.referrerPolicy]
    return new Promise((resolve, reject) => {
      window.binding = binding
      const session = Flow.connect(port, {
        generation: 1, offer: { profile: 'copy/1', rate: 48000, capacity: 1, maxBytes: 32, minor: 0 },
        onClosed: reason => reject(new Error(reason)),
        onReady() {
          session.work({ start: 5, count: 2, outputBytes: 2, input: Uint8Array.of(7, 42) })
        },
        onResult({ data }) { resolve({ attributes, output: [...data], messages, revoked }) },
        onSignal() { reject(new Error('Unexpected signal')) },
      })
      window.session = session
    })
  }, options)
}

async function verifyPrivateRealm(page) {
  const denied = ['camera', 'microphone', 'accelerometer', 'gyroscope', 'magnetometer', 'fullscreen']
  const permissions = await page.locator('iframe').getAttribute('allow')
  assert.deepEqual(permissions.split('; '), denied.map(feature => feature + " 'none'"))
  const result = await page.frames()[1].evaluate(features => {
    const hidden = name => {
      const field = Object.getOwnPropertyDescriptor(window, name)
      return field && field.value === undefined && !field.configurable && !field.writable
    }
    const rtc = Object.getOwnPropertyNames(window).filter(n => /^(?:RTC|webkitRTC|mozRTC)/.test(n))
    const portVisible = [window, window.flow, ...Object.values(window.flow)].some(target =>
      Object.values(Object.getOwnPropertyDescriptors(target)).some(field => field.value instanceof MessagePort))
    let storage
    try { storage = typeof localStorage } catch (error) { storage = error.name }
    return {
      policy: document.head.firstElementChild.httpEquiv,
      granted: features.filter(name => document.featurePolicy?.allowsFeature(name)),
      opaque: window.origin === 'null', storage, portVisible,
      api: Object.keys(window.flow).sort(), frozen: Object.isFrozen(window.flow),
      removed: rtc.length >= 6 && [...rtc, 'fetch', 'Worker', 'nostr', 'crypto'].every(hidden),
      napplet: typeof window.napplet, captured: window.captured,
    }
  }, denied)
  assert.deepEqual(result, {
    policy: 'Content-Security-Policy', granted: [], opaque: true, storage: 'SecurityError', portVisible: false,
    api: ['define', 'signal'], frozen: true, removed: true, napplet: 'undefined', captured: false,
  })
}

async function guardedMarkup(page) {
  const results = await page.frames()[1].evaluate(() => {
    const box = document.createElement('div')
    box.innerHTML = '<span>ok</span>'
    box.firstChild.outerHTML = '<b>ok</b>'
    box.insertAdjacentHTML('beforeend', '!')
    const attempts = [
      () => document.createElement('iframe'),
      () => document.createElementNS('http://www.w3.org/1999/xhtml', 'link'),
      () => { box.innerHTML = '<object>' },
      () => box.insertAdjacentHTML('afterbegin', '<frame>'),
    ]
    return [box.textContent, ...attempts.map(run => {
      try { run(); return false } catch (error) { return error.message.startsWith('Forbidden') }
    })]
  })
  assert.deepEqual(results, ['ok!', true, true, true, true])
}

async function rejected(page, options) {
  return page.evaluate(async opts => {
    try {
      const binding = await mount(opts)
      binding.dispose()
      return 'unexpected success'
    } catch (error) {
      return error.message
    }
  }, options)
}

async function expectRevoked(page, pattern) {
  await page.waitForFunction(() => revoked.length > 0, undefined, { timeout: 5000 })
  const { reasons, count } = await page.evaluate(() => {
    window.binding?.dispose()
    return { reasons: revoked, count: document.querySelectorAll('iframe').length }
  })
  assert.equal(count, 0)
  assert.equal(reasons.length, 1)
  assert.match(reasons[0], pattern)
}

async function reset(page) {
  await page.evaluate(() => {
    window.binding?.dispose()
    window.session?.close()
    window.revoked.length = window.messages.length = 0
  })
}

async function transfer(page) {
  return page.evaluate(async options => {
    const binding = window.binding = await mount(options)
    const source = [
      'onmessage = ({ports}) => {',
      '  const [port] = ports',
      '  postMessage("returned", [port])',
      '}',
    ].join('\n')
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
    const worker = new Worker(url)
    try {
      const port = await new Promise((resolve, reject) => {
        worker.onmessage = event => resolve(event.ports[0])
        worker.onerror = reject
        worker.postMessage(null, [binding.port])
      })
      return await new Promise((resolve, reject) => {
        window.session = Flow.connect(port, {
          generation: 3, offer: { profile: 'copy/1', rate: 1, capacity: 1, maxBytes: 32, minor: 0 },
          onClosed: reject, onReady: ready => resolve(ready.description.name),
          onSignal: reject, onResult: reject,
        })
      })
    } finally {
      worker.terminate()
      URL.revokeObjectURL(url)
    }
  }, artifact(direct))
}

for (const engine of [chromium, webkit, firefox]) {
  test(engine.name() + ' authenticated iframe', { timeout: 90000 }, async t => {
    const server = await serve()
    t.after(() => server.close())
    const page = await setup(t, engine, server.url)
    const probe = 'window.captured=false;MessagePort.prototype.postMessage=()=>{window.captured=true};'
    const expected = {
      attributes: ['allow-scripts', false, 'no-referrer'], output: [7, 42],
      messages: [[{ type: 'napplet.hello' }, 1, 'null']], revoked: [],
    }
    await t.test('one outward handoff, private port and opaque application realm', async () => {
      assert.deepEqual(await roundtrip(page, artifact(documentFor(probe + device))), expected)
      await verifyPrivateRealm(page)
      await guardedMarkup(page)
      await reset(page)
    })
    await t.test('the reviewed binding accepts a compact loop while rejecting actual base elements', async () => {
      const code = 'const BASE=3;let sum=0;for(let i=0;i<BASE;i++)sum+=i;if(sum===3)' + device
      const html = documentFor(code)
      assert.deepEqual(await roundtrip(page, artifact(html)), expected)
      await reset(page)
      assert.match(await rejected(page, artifact(html + '<bAse href="/">')), /Forbidden/)
    })
    await t.test('strict by default with a private interpreter and a rendered template', async () => {
      await addPolicy(page, "worker-src blob:; script-src 'unsafe-inline' 'wasm-unsafe-eval'")
      assert.deepEqual(await roundtrip(page, artifact(strict, false)), expected)
      const frame = page.frames()[1]
      assert.deepEqual(await frame.evaluate(() => [document.querySelector('span').textContent, typeof window.flow]),
        ['Ready', 'undefined'])
      await reset(page)
    })
    await t.test('pending strict reservations cancel without attaching late frames', async () => {
      const outcomes = await page.evaluate(async opts => {
        const cancellation = new AbortController()
        const jobs = Array.from({ length: 17 }, () => mount({ ...opts, signal: cancellation.signal }))
        cancellation.abort()
        const results = await Promise.allSettled(jobs)
        return results.map(job => job.reason?.name === 'AbortError' ? 'aborted' : job.reason?.message)
      }, artifact(strict, false))
      assert.deepEqual(outcomes.slice(0, 16), Array(16).fill('aborted'))
      assert.match(outcomes[16], /admission budget/)
      assert.deepEqual(await roundtrip(page, artifact(strict, false)), expected)
      assert.equal(await page.locator('iframe').count(), 1)
      await reset(page)
    })
    await t.test('no retry on malformed source, unauthorized active markup or pin mismatch', async () => {
      assert.match(await rejected(page, artifact(direct, false)), /Invalid FLOW/)
      assert.match(await rejected(page, { ...artifact(direct), applicationPin: '0'.repeat(64) }), /Invalid FLOW/)
      assert.match(await rejected(page, { ...artifact(direct), html: direct + ' ' }), /mismatch/)
      assert.match(await rejected(page, artifact('<link rel="preconnect" href="/forbidden">')), /Forbidden/)
      assert.equal(await page.locator('iframe').count(), 0)
    })
    await t.test('an extra window message revokes even after transfer to another trusted realm', async () => {
      assert.equal(await transfer(page), 'Copy')
      await page.frames()[1].evaluate(() => parent.postMessage({ type: 'another' }, '*'))
      await expectRevoked(page, /handoff/)
      await reset(page)
    })
    await t.test('local replacement and nested contexts invalidate even an idle frame', async () => {
      for (const action of ['replace', 'nest']) {
        await page.evaluate(async opts => { window.binding = await mount(opts) }, artifact(direct))
        await page.frames()[1].evaluate(kind => {
          if (kind === 'replace') location.replace('about:blank')
          else document.body.append(document.createRange().createContextualFragment('<iframe></iframe>'))
        }, action)
        await expectRevoked(page, /reloaded|nested/)
        await reset(page)
      }
    })
    await t.test('a fatal script error revokes without a second window message', async () => {
      await page.evaluate(async opts => { window.binding = await mount(opts) }, artifact(direct))
      await page.frames()[1].evaluate(() => {
        window.dispatchEvent(new ErrorEvent('error', { message: 'terminal' }))
      })
      await expectRevoked(page, /reloaded|failed/)
      assert.equal(await page.evaluate(() => messages.length), 1)
      await reset(page)
    })
    await t.test('the embedding and guest policies stop navigation and resource requests', async () => {
      for (const action of ['navigate', 'image']) {
        await page.evaluate(async opts => { window.binding = await mount(opts) }, artifact(direct))
        await page.frames()[1].evaluate(({ target, action }) => {
          if (action === 'navigate') location.assign(target)
          else {
            const image = document.createElement('img')
            document.body.append(image)
            image.src = target
          }
        }, { target: server.url + '/forbidden', action })
        await expectRevoked(page, /reloaded|failed/)
        await reset(page)
      }
    })
    await t.test('inherited worker and script restrictions fail closed without handoff', async () => {
      await addPolicy(page, "worker-src 'none'")
      const worker = await rejected(page, { ...artifact(strict, false), timeoutMs: 750 })
      assert.match(worker, /reloaded|failed|timed out/)
      await addPolicy(page, "script-src 'none'")
      assert.match(await rejected(page, { ...artifact(direct), timeoutMs: 250 }), /timed out/)
      assert.equal(await page.locator('iframe').count(), 0)
      assert.equal(await page.evaluate(() => messages.length), 0)
      await initialize(page, server.url)
    })
    await t.test('an invalid first message prevents the real bootstrap from claiming a binding', async () => {
      await page.addInitScript(() => {
        if (window === window.top) return
        const first = new MessageChannel()
        parent.postMessage({ type: 'unsolicited' }, '*', [first.port1, first.port2])
      })
      assert.match(await rejected(page, artifact(direct)), /handoff/)
      assert.equal(await page.locator('iframe').count(), 0)
    })
    await t.test('missing embedding CSP rejects before frame creation', async () => {
      await page.evaluate(() => document.querySelector('meta[http-equiv]').remove())
      assert.match(await rejected(page, artifact(direct)), /frame-src/)
    })
  })
}
