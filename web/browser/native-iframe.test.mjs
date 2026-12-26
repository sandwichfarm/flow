import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { chromium, firefox, webkit } from 'playwright'
import { rejected, setup } from './iframe-host.mjs'
import { serve } from './server.mjs'

function artifact(html, dispatch) {
  const digest = createHash('sha256').update(html).digest('hex')
  return { html, digest, applicationPin: digest, dispatch }
}

// Bundled into a reviewed test document only. Observe every authored entry,
// including callbacks scheduled while a private handler remains on the stack.
function reviewed() {
  const descriptor = Object.getOwnPropertyDescriptor(window, 'event')
  const masked = !!descriptor && !descriptor.get && !descriptor.configurable &&
    !descriptor.writable && descriptor.value === undefined
  const trace = window.trace = {
    calls: [], leaked: [], sequence: window.sequence + 'B', masked, inherited: false,
    supportsEvent: 'event' in window, ui: [], retained: [], zero: [], shape: [], trap: false,
    facade: Object.keys(window.flow), write: typeof document.write,
  }
  for (let proto = Object.getPrototypeOf(window); proto; proto = Object.getPrototypeOf(proto)) {
    if (Object.getOwnPropertyDescriptor(proto, 'event')) trace.inherited = true
  }
  const observe = name => {
    trace.calls.push(name)
    if ([self.event, window.event, globalThis.event].some(value => value != null)) {
      trace.leaked.push(name)
      console.error('private-event-visible')
    }
  }
  const trap = () => {
    trace.trap = true
    throw new Error('Uncaptured private operation')
  }
  MessagePort.prototype.postMessage = trap
  for (const field of ['data', 'ports']) {
    Object.defineProperty(MessageEvent.prototype, field, { get: trap, configurable: true })
  }
  Object.defineProperty(performance, 'now', { value: trap, configurable: true })
  window.setTimeout = trap
  document.querySelector('button').addEventListener('click', event => {
    trace.ui.push([event.type, window.event?.type ?? null])
    if (!flow.signal('clicked', Uint8Array.of(7, 42))) throw new Error('Rejected UI signal')
  })
  observe('define')
  let retained
  window.flow.define({ profile: 'probe/1', name: 'Probe', role: 'probe' }, {
    open(offer) {
      observe('open')
      if (offer.carrier !== 'native') throw new Error('Incorrect negotiation')
      offer.carrier = undefined
      flow.signal('opened')
    },
    signal(meta) {
      observe('signal')
      flow.signal(meta)
    },
    process(block) {
      observe('work')
      if (retained) trace.retained.push(retained.byteLength)
      const { input, auxiliary, output, carrier, meta } = block
      if (carrier !== 'native' || meta !== 120 || 'generation' in block || 'id' in block) {
        throw new Error('Unexpected public block')
      }
      trace.shape.push([input.byteOffset, input.byteLength, input.buffer.byteLength,
        auxiliary?.byteLength ?? null, auxiliary?.buffer.byteLength ?? null,
        output.byteOffset, output.byteLength, output.buffer.byteLength])
      trace.zero.push(output.every(n => n === 0))
      if (input.length) {
        if (new Float32Array(auxiliary.buffer)[0] !== 1) throw new Error('Borrowed snapshot changed')
        output.set(input)
        input.fill(9)
        auxiliary.fill(8)
      } else {
        new Float32Array(output.buffer)[0] = 42
      }
      retained = output
      block.output = new Uint8Array([99])
      flow.signal({ tag: 'effect', start: block.start })
      queueMicrotask(() => {
        observe('reaction')
        trace.retained.push(output.byteLength)
      })
      return { elapsedMs: -100 }
    },
    close() {
      observe('close')
      console.info('private-probe-closed')
    },
  })
}

const pageSource = '<!doctype html><html lang="en"><head><title>Probe</title>' +
  '<script>window.sequence="A"</script></head><body><button>Probe</button><script>(' +
  reviewed.toString() + ')()</script></body></html>'

async function exercise(page, dispatch, relay) {
  return page.evaluate(async ({ options, relay }) => {
    window.revoked.length = window.messages.length = 0
    window.uiSignal = null
    const binding = window.binding = await window.mount(options)
    const port = relay ? binding.forward() : binding.port
    const input = new Float32Array([-0, 3.5])
    const auxiliary = new Float32Array([1, -2])
    const signals = []
    const results = []
    return new Promise((resolve, reject) => {
      const session = window.session = Flow.connect(port, {
        generation: 1, timeoutMs: 3000,
        offer: { profile: 'probe/1', carrier: 'native', rate: 48000, capacity: 1, maxBytes: 32, minor: 0 },
        onClosed: reason => reject(new Error(reason)),
        onReady(ready) {
          if (ready.carrier !== 'native') throw new Error('Unexpected negotiation')
          session.signal('control')
          session.work({ start: 5, count: 2, outputBytes: 8, meta: 120, moveInput: true,
            input: new Uint8Array(input.buffer), auxiliary: new Uint8Array(auxiliary.buffer) })
          auxiliary[0] = 55
        },
        onSignal(meta, data) {
          if (meta === 'clicked') window.uiSignal = [...data]
          else signals.push(meta)
        },
        onResult({ data, start, meta, elapsedMs, signals: effects }) {
          const pcm = new Float32Array(data.buffer)
          results.push({
            start, pcm: [...pcm].map(value => Object.is(value, -0) ? '-0' : value),
            effects: effects.map(effect => effect.meta),
            trusted: Number.isFinite(elapsedMs) && elapsedMs >= 0 && meta.elapsedMs === -100,
          })
          if (results.length === 1) {
            session.work({ start: 7, count: 3, outputBytes: 12, meta: 120 })
            return
          }
          resolve({ signals, results, input: input.byteLength, auxiliary: [...auxiliary],
            handoffs: messages.length, revoked: [...revoked] })
        },
      })
    })
  }, { options: artifact(pageSource, dispatch), relay })
}

async function checkTrace(page, guarded) {
  const trace = await page.frames()[1].evaluate(async () => {
    document.querySelector('button').click()
    await Promise.resolve()
    return window.trace
  })
  assert.equal(trace.masked, guarded)
  if (guarded) assert.equal(trace.inherited, false)
  assert.deepEqual(trace.facade, ['define', 'signal'])
  assert.equal(trace.sequence, 'AB')
  assert.equal(trace.write, 'undefined')
  assert.equal(trace.trap, false)
  assert.deepEqual(trace.leaked, [])
  assert.deepEqual(trace.calls, ['define', 'open', 'signal', 'work', 'reaction', 'work', 'reaction'])
  assert.deepEqual(trace.retained, [0, 0, 0])
  assert.deepEqual(trace.zero, [true, true])
  assert.deepEqual(trace.shape, [[0, 8, 8, 8, 8, 0, 8, 8], [0, 0, 0, null, null, 0, 12, 12]])
  assert.deepEqual(trace.ui, [['click', !guarded && trace.supportsEvent ? 'click' : null]])
  await page.waitForFunction(() => window.uiSignal !== null, undefined, { timeout: 3000 })
  assert.deepEqual(await page.evaluate(() => window.uiSignal), [7, 42])
}

const expected = {
  signals: ['opened', 'control'], input: 0, auxiliary: [55, -2], handoffs: 1, revoked: [],
  results: [
    { start: 5, pcm: ['-0', 3.5], effects: [{ tag: 'effect', start: 5 }], trusted: true },
    { start: 7, pcm: [42, 0, 0], effects: [{ tag: 'effect', start: 7 }], trusted: true },
  ],
}

async function malformed(page, dispatch, extra) {
  await page.evaluate(async ({ options, extra }) => {
    window.revoked.length = 0
    const binding = window.binding = await window.mount(options)
    if (extra) {
      const channel = new MessageChannel()
      binding.port.postMessage({ op: 3 }, [channel.port2])
      channel.port1.close()
    } else {
      binding.port.postMessage({ wrong: true, op: 3 })
    }
  }, { options: artifact(pageSource, dispatch), extra })
  await page.waitForFunction(() => window.revoked.length === 1, undefined, { timeout: 5000 })
  assert.equal(await page.locator('iframe').count(), 0)
}

async function denyGuard(page) {
  await page.addInitScript(() => {
    if (window !== parent) {
      Object.defineProperty(window, 'event', { configurable: false, value: 'blocked' })
      console.info('blocked-guard')
    }
  })
  const markers = []
  page.on('console', message => markers.push(message.text()))
  await page.evaluate(() => { window.messages.length = 0 })
  const html = '<head><script>console.info("entered")</script></head><body>' +
    '<script>parent.postMessage({type:"unexpected"},"*")</script></body>'
  assert.match(await rejected(page, { ...artifact(html, 'guarded'), timeoutMs: 750 }), /failed|timed out/)
  assert.ok(markers.includes('blocked-guard'))
  assert.ok(!markers.includes('entered'))
  assert.deepEqual(await page.evaluate(() => window.messages), [])
  assert.equal(await page.locator('iframe').count(), 0)
}

async function withdrawForwarded(page) {
  await page.evaluate(async options => {
    window.revoked.length = 0
    window.late = 0
    const binding = window.binding = await window.mount(options)
    const forwarded = binding.forward()
    // The returned endpoint has actually left the original realm. Bringing
    // the remote handle back cannot restore listeners on the detached handle.
    const source = 'onmessage=e=>postMessage(null,[e.ports[0]])'
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
    const owner = new Worker(url)
    const remote = await new Promise((resolve, reject) => {
      owner.onmessage = event => resolve(event.ports[0])
      owner.onerror = () => reject(new Error('Failed to transfer the owner port'))
      owner.postMessage(null, [forwarded])
    })
    owner.terminate()
    URL.revokeObjectURL(url)
    await new Promise((resolve, reject) => {
      const session = window.session = Flow.connect(remote, {
        generation: 1, timeoutMs: 3000,
        offer: { profile: 'probe/1', carrier: 'native', rate: 48000, capacity: 1, maxBytes: 32, minor: 0 },
        onClosed: reason => reject(new Error(reason)),
        onSignal() {},
        onResult() { window.late++ },
        onReady() {
          if (!session.work({ start: 5, count: 2, outputBytes: 8, meta: 120 })) throw new Error('Rejected Work')
          binding.frame.setAttribute('allowfullscreen', '')
          resolve()
        },
      })
    })
  }, artifact(pageSource, 'guarded'))
  await page.waitForFunction(() => window.revoked.length === 1, undefined, { timeout: 5000 })
  assert.equal(await page.locator('iframe').count(), 0)
  assert.equal(await page.evaluate(() => { window.session.close(); return window.late }), 0)
}

async function strictControl(page) {
  const html = '<title>Probe</title><script type="application/flow">' +
    'window.flow.define({profile:"probe/1",name:"Probe",role:"probe"},' +
    '{process({input,output}){output.set(input)}})</script>'
  const opts = artifact(html)
  const result = await page.evaluate(async options => {
    const binding = await window.mount({ ...options, applicationPin: undefined })
    return new Promise((resolve, reject) => {
      const session = Flow.connect(binding.port, {
        generation: 1, timeoutMs: 3000,
        offer: { profile: 'probe/1', carrier: 'native', rate: 48000, capacity: 1, maxBytes: 32, minor: 0 },
        onClosed: reason => reject(new Error(reason)),
        onSignal() {},
        onReady() {
          session.work({ start: 5, count: 2, outputBytes: 2, input: Uint8Array.of(7, 42) })
        },
        onResult({ data, elapsedMs }) {
          resolve({ bytes: [...data], timed: Number.isFinite(elapsedMs) && elapsedMs >= 0 })
          session.close()
          binding.dispose()
        },
      })
    })
  }, opts)
  assert.deepEqual(result, { bytes: [7, 42], timed: true })
  assert.match(await rejected(page, { ...opts, applicationPin: 'f'.repeat(64) }), /pin/)
}

function negativeGuest(mode) {
  const observe = name => {
    if ([self.event, window.event, globalThis.event].some(value => value != null)) {
      console.error('private-event-visible')
    }
    console.info('terminal-probe-' + name)
  }
  window.flow.define({ profile: 'probe/1', name: 'Probe', role: 'probe' }, {
    process({ output }) {
      observe('work')
      flow.signal('uncommitted')
      if (mode === 'throw') throw new Error('guest failure')
      if (mode === 'detach') structuredClone(output.buffer, { transfer: [output.buffer] })
      if (mode === 'invalid') new Float32Array(output.buffer)[0] = NaN
    },
    close() { observe('close') },
  })
}

async function negativeSession({ options, mode }) {
  const revoked = []
  const closed = []
  const published = []
  const validated = []
  let session
  const binding = window.binding = await window.mount({
    ...options,
    onRevoked(reason) {
      revoked.push(reason)
      session?.close('revoked')
    },
  })
  const status = await new Promise((resolve, reject) => {
    session = window.session = Flow.connect(binding.port, {
      generation: 1, timeoutMs: 3000,
      offer: { profile: 'probe/1', carrier: 'native', rate: 48000, capacity: 1, maxBytes: 32, minor: 0 },
      onClosed(reason) {
        closed.push(reason)
        resolve(reason)
      },
      onRetired() { resolve('retired') },
      onSignal() { published.push('signal') },
      onResult() { published.push('result'); resolve('unexpected-result') },
      validateResult({ data, signals }) {
        validated.push(signals?.[0]?.meta)
        return Number.isFinite(new Float32Array(data.buffer)[0])
      },
      onReady() {
        const id = session.work({ start: 5, count: 1, outputBytes: 4 })
        if (!id || mode === 'cancel' && !session.cancel(id)) reject(new Error('Admission failure'))
      },
    })
  })
  if (status === 'retired') session.close('after-retirement')
  // Give queued messages an opportunity to expose stale delivery after close.
  await new Promise(resolve => setTimeout(resolve, 20))
  return { status, revoked, closed, published, validated, connected: binding.frame.isConnected,
    available: session.available }
}

async function negative(page, dispatch, mode) {
  const html = '<script>(' + negativeGuest.toString() + ')(' + JSON.stringify(mode) + ')</script>'
  const events = []
  const capture = message => {
    const text = message.text()
    if (text.startsWith('terminal-probe-')) events.push(text)
  }
  page.on('console', capture)
  try {
    const trace = await page.evaluate(negativeSession, { options: artifact(html, dispatch), mode })
    assert.deepEqual(trace.published, [])
    assert.equal(trace.available, 0)
    assert.deepEqual(trace.closed, [mode === 'cancel' ? 'after-retirement' : trace.status])
    assert.deepEqual(trace.validated, mode === 'cancel' || mode === 'invalid' ? ['uncommitted'] : [])
    if (mode === 'cancel') assert.equal(trace.status, 'retired')
    if (mode === 'invalid') assert.equal(trace.status, 'invalid-result')
    if (mode === 'detach' || mode === 'throw') {
      if (trace.status === 'revoked') {
        assert.equal(trace.connected, false)
        assert.equal(trace.revoked.length, 1)
        assert.match(trace.revoked[0], /^(Iframe reloaded|Iframe or private port failed)$/)
      } else {
        assert.equal(trace.status, mode === 'throw' ? 'fault-processor-error' : 'fault-invalid-output')
      }
      assert.deepEqual(events, ['terminal-probe-work', 'terminal-probe-close'])
    }
  } finally {
    page.off('console', capture)
    await page.evaluate(() => { window.session.close(); window.binding.dispose() })
  }
}

for (const engine of [chromium, firefox, webkit]) {
  test('private native iframe in ' + engine.name(), { timeout: 60000 }, async t => {
    const server = await serve()
    t.after(() => server.close())
    const page = await setup(t, engine, server.url)
    const leaks = []
    page.on('console', message => {
      if (message.text() === 'private-event-visible') leaks.push(message.text())
    })
    for (const dispatch of ['guarded', 'deferred']) {
      for (const relay of [false, true]) {
        await t.test(dispatch + (relay ? ' with supervised forwarding' : ' on the original port'), async () => {
          assert.deepEqual(await exercise(page, dispatch, relay), expected)
          await checkTrace(page, dispatch === 'guarded')
          await page.evaluate(() => {
            window.session.close()
            window.binding.dispose()
          })
        })
      }
      await t.test(dispatch + ' refuses malformed and delegated messages', async () => {
        await malformed(page, dispatch, false)
        await malformed(page, dispatch, true)
      })
      await t.test(dispatch + ' keeps effects private across failure, cancellation and profile rejection', async () => {
        for (const mode of ['throw', 'detach', 'invalid', 'cancel']) await negative(page, dispatch, mode)
      })
    }
    await t.test('permission changes revoke an in-flight forwarded Work after actual transfer',
      () => withdrawForwarded(page))
    await t.test('a supplied wrong pin does not reinterpret a working strict document', () => strictControl(page))
    await t.test('guard installation failure leaves every reviewed entry inert', () => denyGuard(page))
    assert.deepEqual(leaks, [])
  })
}
