import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, firefox, webkit } from 'playwright'
import { addPolicy, rejected, setup } from './iframe-host.mjs'
import { serve } from './server.mjs'

const sha = text => createHash('sha256').update(text).digest('hex')
const html = '<!doctype html><script>window.originalProgram = true</script>'
const digest = sha(html)

function fixture(source = '(' + reviewed.toString() + ')()') {
  const scriptHash = sha(source)
  return {
    html, digest, applicationPin: digest,
    processor: { source, digest: scriptHash, applicationPin: scriptHash, documentPin: digest },
  }
}

// Self-contained application fixture. Exercise the worker realm from inside
// registration, Open, Signal and Work. The HTML binding has a different entry.
function reviewed() {
  const services = [
    'fetch', 'WebSocket', 'WebTransport', 'EventSource', 'XMLHttpRequest', 'BroadcastChannel',
    'Worker', 'SharedWorker', 'importScripts', 'SharedArrayBuffer', 'WebAssembly', 'navigator',
    'crypto', 'caches', 'indexedDB', 'postMessage', 'close', 'event', 'Date', 'eval',
  ]
  function verify() {
    if (self.origin !== 'null' || self.document || self.parent || window.flow !== self.flow ||
        Math.random || !Object.isFrozen(self.flow) || !Object.isFrozen(window)) {
      throw new Error('Processor realm restrictions unavailable')
    }
    for (let target = self; target; target = Object.getPrototypeOf(target)) {
      if (services.some(key => Object.getOwnPropertyDescriptor(target, key)?.get ||
        Object.getOwnPropertyDescriptor(target, key)?.value !== undefined)) {
        throw new Error('Ambient processor capability')
      }
    }
  }
  verify()
  let previous
  let gain = 0
  flow.define({ profile: 'copy/1', name: 'Isolated', role: 'insert' }, {
    open(offer) {
      verify()
      if (offer.carrier !== 'native') throw new Error('Unexpected carrier')
      let blocked = false
      try { Function('return 0')() } catch { blocked = true }
      flow.signal({ blocked, private: typeof __flowReviewedEntry === 'undefined' })
    },
    signal(value) {
      verify()
      if (value === 'stall') {
        // A bounded CPU-only pause leaves no pending Work. The independently
        // scheduled supervisor must notice the loss of progress in this case.
        const end = performance.now() + 3500
        while (performance.now() < end) Math.sqrt(end)
      } else {
        gain = value
      }
    },
    process({ input, auxiliary, output, carrier }) {
      verify()
      if (previous?.byteLength || output.some(Boolean) || carrier !== 'native') throw new Error('Invalid lifetime')
      previous = output
      for (let i = 0; i < input.length; i++) output[i] = input[i] * gain + auxiliary[i]
      return gain
    },
  })
}

async function start(page, label) {
  return page.evaluate(async ({ label, options }) => {
    const binding = await mount(options)
    const result = []
    const signals = []
    let response
    let startFrame = 0
    const session = await new Promise((resolve, reject) => {
      const connection = Flow.connect(binding.port, {
        generation: 1,
        offer: { profile: 'copy/1', rate: 48000, capacity: 2, maxBytes: 4096, minor: 0, carrier: 'native' },
        onClosed(code) { if (response) response.reject(new Error(code)); reject(new Error(code)) },
        onSignal(value) { signals.push(value) },
        onReady(ready) {
          if (ready.carrier !== 'native' || ready.description.name !== 'Isolated') reject(new Error('Invalid Ready'))
          else resolve(connection)
        },
        onRetired(id, context) {
          if (context !== response.token) throw new Error('Retirement lost the private context')
          response.resolve(id)
        },
        onResult({ data, meta }) {
          result.push([meta, ...data])
          response.resolve()
        },
      })
    })
    async function render(gain, cancel = false) {
      const input = Uint8Array.of(7, 42)
      const auxiliary = Uint8Array.of(1, 2)
      response = { ...Promise.withResolvers(), token: Symbol() }
      if (!session.signal(gain)) throw new Error('Unexpected control refusal')
      const id = session.work({
        start: startFrame, count: 2, outputBytes: 2, input, auxiliary, moveInput: true,
        moveAuxiliary: true, context: response.token,
      })
      if (!id) throw new Error('Unexpected admission refusal')
      startFrame += 2
      if (input.byteLength || auxiliary.byteLength) throw new Error('Caller retained donated input')
      if (cancel && !session.cancel(id)) throw new Error('Cannot withdraw work')
      const retired = await response.promise
      if (cancel && id !== retired) throw new Error('Withdrawal published a result')
      response = undefined
      return { result, signals }
    }
    window[label] = { dispose: binding.dispose, session, render }
    return render(2)
  }, { label, options: fixture() })
}

async function retire(page) {
  await page.evaluate(() => {
    for (const label of ['first', 'sibling']) {
      window[label]?.dispose()
      delete window[label]
    }
    revoked.length = messages.length = 0
  })
  await Promise.all(page.workers().map(worker => worker.waitForEvent('close', { timeout: 8000 })))
  assert.equal(await page.locator('iframe').count(), 0)
}

const firstResult = { result: [[2, 15, 86]], signals: [{ blocked: true, private: true }] }
const incremented = { result: [[2, 15, 86], [3, 22, 128]], signals: firstResult.signals }

async function inspectSupervisor(page) {
  const supervisor = await page.frames()[1].evaluate(() => ({
    opaque: window.origin === 'null',
    sterile: !window.flow && !window.originalProgram && !window.Worker && !window.fetch,
    removed: !document.querySelector('[data-program]'),
    policies: [...document.head.querySelectorAll('meta')].map(element => element.content),
  }))
  assert.ok(supervisor.opaque && supervisor.sterile && supervisor.removed)
  assert.equal(supervisor.policies.length, 2)
  assert.match(supervisor.policies[0], /worker-src blob:/)
  assert.doesNotMatch(supervisor.policies[0], /unsafe/)
  assert.equal(supervisor.policies[1], "worker-src 'none'; script-src 'none'")
  assert.equal(await page.locator('iframe').getAttribute('sandbox'), 'allow-scripts')
  assert.deepEqual(await page.evaluate(() => messages), [[{ type: 'napplet.hello' }, 1, 'null']])
  assert.equal(page.workers().length, 1)
  assert.match(page.workers()[0].url(), /^blob:/)
}

for (const engine of [chromium, firefox, webkit]) {
  test(engine.name() + ' reviewed JS processor', { timeout: 90000 }, async t => {
    const server = await serve()
    t.after(() => server.close())
    const page = await setup(t, engine, server.url)
    t.diagnostic(engine.name() + ' ' + page.context().browser().version())

    await t.test('a sterile opaque supervisor hands off a single private endpoint', async () => {
      assert.deepEqual(await start(page, 'first'), firstResult)
      await inspectSupervisor(page)
      await delay(1650)
      assert.deepEqual(await page.evaluate(() => first.render(8, true)), firstResult)
      assert.deepEqual(await page.evaluate(() => first.render(3)), incremented)
      assert.deepEqual(await page.evaluate(() => revoked), [])
      await retire(page)
    })

    await t.test('two independent pins and explicit placement are required before launch', async () => {
      const options = fixture()
      const processor = options.processor
      const count = []
      const observe = worker => count.push(worker.url())
      page.on('worker', observe)
      for (const sample of [
        { ...options, applicationPin: undefined }, { ...options, dispatch: 'guarded' },
        { ...options, processor: { ...processor, documentPin: sha('new') } },
        { ...options, processor: { ...processor, source: processor.source + ' ' } },
      ]) assert.notEqual(await rejected(page, sample), 'unexpected success')
      page.off('worker', observe)
      assert.deepEqual(count, [])
      assert.deepEqual(await page.evaluate(() => messages), [])
    })

    await t.test('four live supervisors exhaust the allowance until disposal', async () => {
      await page.evaluate(async options => {
        window.group = await Promise.all(Array.from({ length: 4 }, () => mount(options)))
      }, fixture())
      assert.equal(page.workers().length, 4)
      assert.match(await rejected(page, fixture()), /budget|limit/i)
      await page.evaluate(() => group.forEach(binding => binding.dispose()))
      await retire(page)
    })

    await t.test('a lost worker cannot block or deliver to a separate live binding', async () => {
      assert.deepEqual(await start(page, 'first'), firstResult)
      assert.deepEqual(await start(page, 'sibling'), firstResult)
      assert.equal(await page.evaluate(() => first.session.signal('stall')), true)
      await page.waitForFunction(() => revoked.length > 0, undefined, { timeout: 3000 })
      assert.equal(await page.evaluate(() => revoked.length), 1)
      assert.deepEqual(await page.evaluate(() => sibling.render(3)), incremented)
      await retire(page)
    })

    await t.test('invalid registration and inherited denial have no fallback', async () => {
      assert.match(await rejected(page, { ...fixture('void 0'), timeoutMs: 1200 }), /failed|reloaded|timed out/)
      await addPolicy(page, "worker-src 'none'")
      assert.match(await rejected(page, { ...fixture(), timeoutMs: 1200 }), /failed|reloaded|timed out/)
      assert.deepEqual(await page.evaluate(() => messages), [])
      await retire(page)
    })
  })
}
