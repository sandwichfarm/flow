import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { basename } from 'node:path'
import test from 'node:test'
import { build } from 'esbuild'
import { plugins, root } from '../../scripts/assets.mjs'
import { collectCoverage, serve } from './server.mjs'
import { admissionCases, histogram, probe, section, spin, vectors } from './wasm-guest.mjs'
import { checkLifecycle } from './wasm-lifecycle.mjs'
import { nativeWork } from './wasm-native.mjs'
import {
  assemble, engines, evaluateWorkers, launchBrowser, unexpectedRequests, workerTests, workerTraffic,
} from './wasm-fixtures.mjs'

// This harness is evaluated inside a disposable browser page. All requests
// after setup are private port transfers or direct worker supervision.
async function installHarness(vectors) {
  const raw = await fetch('/target/wasm32-unknown-unknown/release/flow_histogram.wasm')
  if (!raw.ok) throw new Error('Missing built Rust fixture')
  const rust = new Uint8Array(await raw.arrayBuffer())
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', rust))
  const digest = Array.from(hash, b => b.toString(16).padStart(2, '0')).join('')

  async function mount(source, options = {}) {
    const { pin = true, timeoutMs = 8000, override = {} } = options
    const original = source ? Uint8Array.from(atob(source.bytes), c => c.charCodeAt(0)) : rust
    const bytes = new Uint8Array(original.byteLength + 2)
    bytes.set(original, 1)
    const expected = source?.digest ?? digest
    const revoked = []
    const policy = {
      bytes: bytes.subarray(1, -1), digest: expected,
      applicationPin: pin === true ? expected : pin || undefined,
      execution: options.execution, timeoutMs, onRevoked: reason => revoked.push(reason), ...override,
    }
    const launch = Flow.mountWasm(policy)
    bytes.fill(0)
    policy.applicationPin = policy.digest = '0'.repeat(64)
    const binding = await launch
    return { binding, revoked }
  }

  async function waitFor(state, key, count = 1) {
    const end = performance.now() + 10000
    while (state[key].length < count) {
      if (performance.now() > end) {
        const { ready, closed, revoked } = state
        throw new Error('Timed out waiting for ' + key + ' ' + JSON.stringify({ ready, closed, revoked }))
      }
      await new Promise(resolve => setTimeout(resolve, 5))
    }
  }

  async function open(source, options = {}) {
    const state = await mount(source, options)
    for (const key of ['ready', 'results', 'retired', 'signals', 'closed', 'verified']) state[key] = []
    const host = state.binding.port
    const port = options.transfer ? structuredClone(host, { transfer: [host] }) : host
    state.session = Flow.connect(port, {
      offer: options.offer ?? vectors.offer, generation: 7,
      onReady: ready => state.ready.push(ready),
      validateResult: options.checkResult ? ({ elapsedMs, meta }) => {
        const valid = Number.isFinite(elapsedMs) && elapsedMs >= 0 && meta === undefined
        state.verified.push(valid)
        return valid
      } : undefined,
      onResult: result => state.results.push(result),
      onRetired: id => state.retired.push(id),
      onSignal: (meta, data) => state.signals.push({ meta, bytes: data?.length ?? 0 }),
      onClosed: reason => state.closed.push(reason),
    })
    await waitFor(state, options.failOpen ? 'revoked' : 'ready')
    return state
  }

  const input = Uint8Array.from({ length: 4096 }, (_, index) => (index * 27 + 17) & 255)
  const block = { start: 1, count: 512, input, outputBytes: input.length }
  globalThis.harness = { mount, open, waitFor, block, vectors }
}

async function repeatAdmission(source) {
  const recorded = []
  const Original = globalThis.Worker
  globalThis.Worker = class extends Original {
    postMessage(launch, transfers) {
      recorded.push([launch.execution, launch.preflight?.digest === launch.digest])
      super.postMessage(launch, transfers)
    }
  }
  const opened = []
  try {
    async function launch(options) {
      const { binding } = await harness.mount(source, options)
      opened.push(binding)
      return binding
    }
    const a = await launch()
    const original = a.description.name
    a.description.name = 'host edit'
    const b = await launch()
    const corrupt = await launch({ override: { bytes: Uint8Array.of(1, 2, 3) } }).then(
      () => 'accepted', error => error.message,
    )
    await launch({ pin: false })
    await launch({ pin: true, execution: 'interpreter' })
    const mismatch = await launch({ pin: '0'.repeat(64) }).then(() => 'accepted', error => error.message)
    const c = await launch()
    return { names: [original, b.description.name, c.description.name], corrupt, mismatch, recorded,
      distinct: a.port !== b.port && b.port !== c.port }
  } finally {
    for (const guest of opened) guest.dispose()
    globalThis.Worker = Original
  }
}

async function checkHistogram({ source, ...policy }) {
  const { open, waitFor, vectors } = harness
  const state = await open(source, policy)
  const { binding, session, ready, retired, signals, results, closed, revoked } = state
  const submit = index => {
    const { start, count, inputHex, outputBytes } = vectors.blocks[index]
    const input = Uint8Array.from(inputHex.match(/../g), byte => parseInt(byte, 16))
    const id = session.work({ start, count, input, outputBytes })
    input.fill(255)
    return id
  }
  const first = submit(0)
  const second = submit(1)
  const full = submit(2) === undefined
  const cancelled = session.cancel(first)
  const holdsCredit = session.available === 0
  await waitFor(state, 'retired')
  await waitFor(state, 'results')
  submit(0)
  submit(2)
  const sent = session.signal(vectors.signal.value)
  await waitFor(state, 'signals')
  await waitFor(state, 'results', 3)
  const counts = results.map(({ data, start }) => {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const bins = Array.from({ length: 256 }, (_, i) => [i, view.getUint32(i * 4, true)])
    return { start, nonzero: bins.filter(([, count]) => count > 0) }
  })
  session.drain()
  await waitFor(state, 'closed')
  binding.dispose()
  binding.dispose()
  return { descriptor: binding.description, first, second, full, cancelled, holdsCredit,
    ready, retired, counts, sent, signals, closed, revoked }
}

async function refusal({ source, options }) {
  try {
    const { binding } = await harness.mount(source, options)
    binding.dispose()
    return 'accepted'
  } catch (error) {
    return error.message
  }
}

async function abortDuringConstruction(source) {
  const Native = globalThis.Worker
  const controller = new AbortController()
  let url
  globalThis.Worker = class extends Native {
    constructor(...args) {
      super(...args)
      url = args[0]
      controller.abort()
    }
  }
  try {
    const launch = harness.mount(source, { override: { signal: controller.signal } })
    const [outcome] = await Promise.allSettled([launch])
    return { url, error: outcome.reason?.name }
  } finally {
    globalThis.Worker = Native
  }
}

async function faults({ good, cases }) {
  const { open, block, waitFor } = harness
  const sibling = await open(good, { pin: false, execution: 'metered' })
  const outcomes = []
  for (const { source, action, options } of cases) {
    const bad = await open(source, options)
    if (action === 'signal') bad.session.signal('ping')
    else if (action === 'malformed') bad.binding.port.postMessage('bad record')
    else if (action === 'close') bad.session.close()
    else if (!options?.failOpen) bad.session.work(block)
    await waitFor(bad, 'revoked')
    bad.session.close()
    bad.binding.dispose()
    sibling.session.work(block)
    await waitFor(sibling, 'results', outcomes.length + 1)
    const answer = sibling.results.at(-1).data
    const exact = answer.length === 4096 && answer.every((b, i) => b === block.input[i])
    outcomes.push({ exact, results: bad.results.length, revoked: bad.revoked })
  }
  sibling.session.close()
  sibling.binding.dispose()
  return outcomes
}

function invocationCases() {
  const infinite = probe({ work: spin })
  return [
    { source: probe({ length: 4095 }), reason: 'invalid-length' },
    { source: probe({ work: '(unreachable)' }), reason: 'trap' },
    { source: probe({ work: '(drop (memory.grow (i32.const 0)))' }), reason: 'memory-replaced' },
    { source: probe({ work: '(global.set $delta (i64.const 8))' }), reason: 'region-changed' },
    { source: probe({ length: -123 }), reason: 'unknown-status' },
    { source: probe({ signal: '(return (i32.const -2))' }), action: 'signal', reason: 'invalid-input' },
    { source: probe({ signal: '(return (i32.const 8))' }), action: 'signal', reason: 'invalid-signal' },
    { source: probe({ close: '(unreachable)' }), action: 'close', reason: 'trap' },
    { source: probe(), action: 'malformed', reason: 'malformed-record' },
    { source: probe({ input: '0x00000008_00000000' }), options: { failOpen: true }, reason: 'insufficient-space' },
    { source: probe({ descriptor: section.replace('Histogram', 'Unknown') }),
      options: { failOpen: true }, reason: 'descriptor-mismatch' },
    { source: infinite, options: { pin: false }, reason: 'exhaustion' },
    { source: infinite, options: { execution: 'metered' }, reason: 'exhaustion' },
    { source: infinite, options: { execution: 'interpreter' }, reason: 'exhaustion' },
    { source: infinite, options: { pin: false, execution: 'metered' }, reason: 'exhaustion' },
    { source: probe({ work: '(drop (memory.grow (i32.const 0)))' }),
      options: { pin: false, execution: 'metered' }, reason: 'memory-replaced' },
    { source: probe({ work: '(drop (memory.grow (i32.const 0)))' }),
      options: { pin: false }, reason: 'memory-replaced' },
    { source: probe({ work: '(global.set $delta (i64.const 8))' }),
      options: { pin: false, execution: 'metered' }, reason: 'region-changed' },
    { source: infinite, options: { timeoutMs: 500 }, reason: 'call-timeout' },
  ]
}

async function expireQueue({ stalled, good }) {
  const { mount } = harness
  const stuck = Array.from({ length: 4 }, () => mount(stalled, { timeoutMs: 300 }))
  const queued = mount(good, { pin: false, timeoutMs: 20 })
  const results = await Promise.allSettled([...stuck, queued])
  return results.map(result => {
    if (result.status === 'rejected') return result.reason.message
    result.value.binding.dispose()
    return 'accepted'
  })
}

async function fillAllowance(good, { mount } = harness) {
  const launches = Array.from({ length: 16 }, () => mount(good, { pin: false }))
  let active
  try {
    active = await Promise.all(launches)
  } catch (error) {
    // A sibling may still be starting. Retire each successful binding once,
    // even if cleanup itself fails, and preserve the first launch failure.
    await Promise.allSettled(launches.map(async launch => (await launch).binding.dispose()))
    throw error
  }
  try {
    const { binding } = await mount(good, { pin: false })
    binding.dispose()
    return 'accepted'
  } catch (error) {
    return error.message
  } finally {
    active.forEach(state => state.binding.dispose())
  }
}

test('Launch fixture retires early and late siblings without replacing a failed admission', async () => {
  const failure = new Error('admission failed')
  const late = Promise.withResolvers()
  const retired = []
  let count = 0
  const attempt = fillAllowance(null, {
    async mount() {
      const index = count++
      if (index === 15) throw failure
      if (index === 2) await late.promise
      const dispose = () => {
        retired.push(index)
        if (index === 3) throw new Error('cleanup failed')
      }
      return { binding: { dispose } }
    },
  })
  assert.equal(count, 16)
  const original = assert.rejects(attempt, error => error === failure)
  await Promise.resolve()
  late.resolve()
  await original
  assert.equal(count, 16)
  assert.deepEqual(retired.sort((a, b) => a - b), Array.from({ length: 15 }, (_, i) => i))
})

test('Launch fixture reports only bounded per-worker coverage positions on failure', async () => {
  const urls = ['blob:first', 'blob:second', 'blob:third']
  const page = Object.assign(new EventEmitter(), { evaluate: async () => urls.map(url => ({ url, events: [] })) })
  const traffic = workerTraffic(page, 'private')
  function emit(index, text) {
    page.emit('console', {
      type: () => 'debug', text: () => text, worker: () => index === 1 ? null : { url: () => urls[index] },
      location: () => ({ url: urls[index] }),
    })
  }
  for (let i = 1; i <= 10; i++) emit(0, 'private|worker|0|' + i)
  emit(1, 'private|worker|8|2')
  emit(0, 'private|worker|8|2|extra')
  emit(1, 'private|page|8|2')
  emit(2, 'wrong|worker|8|2')
  const trace = await traffic.diagnostics()
  assert.deepEqual(trace.map(row => row.coverage), [
    { count: 10, tail: Array.from({ length: 8 }, (_, i) => [0, i + 3]) },
    { count: 1, tail: [[8, 2]] }, { count: 0, tail: [] },
  ])
  assert.doesNotMatch(JSON.stringify(trace), /blob:|private|extra/)
})

async function esmAssets() {
  const { outputFiles } = await build({
    absWorkingDir: root,
    entryPoints: ['web/src/index.ts', 'web/src/wasm.ts', 'web/src/session.ts'],
    outdir: 'static', bundle: true, write: false, format: 'esm', target: 'es2022',
    platform: 'browser', splitting: true, minify: !process.env.FLOW_COVERAGE,
    plugins: await plugins(),
  })
  return new Map(outputFiles.map(file => [basename(file.path), Buffer.from(file.contents)]))
}

const modules = await esmAssets()

async function cancelColdStarts() {
  const active = new AbortController()
  const immediate = new AbortController()
  const revoked = []
  const start = signal => harness.mount(null, {
    pin: false, override: { signal, onRevoked: reason => revoked.push(reason) },
  })
  const pending = [start(AbortSignal.abort()), start(immediate.signal)]
  immediate.abort()
  for (let i = 0; i < 5; i++) pending.push(start(active.signal))
  globalThis.withdraw = () => active.abort('private caller detail')
  const results = await Promise.allSettled(pending)
  return { errors: results.map(entry => entry.reason?.name), revoked }
}

async function checkLazyModule(browser, site) {
  const page = await browser.newPage()
  await collectCoverage(page)
  const meter = [...modules.keys()].find(name => /^meter-.*\.js$/.test(name))
  assert.ok(meter)
  const loaded = []
  const route = site.url + '/static/*.js'
  const resume = Promise.withResolvers()
  await page.route(route, async request => {
    const name = basename(request.request().url())
    loaded.push(name)
    if (name === meter) await resume.promise
    return request.fulfill({ contentType: 'text/javascript', body: modules.get(name) })
  })
  await page.goto(site.url)
  await page.evaluate(async () => {
    globalThis.Flow = await import(new URL('/static/index.js', location.href))
  })
  await page.evaluate(installHarness, vectors)
  assert.ok(!loaded.includes(meter))
  const waiting = page.waitForRequest(site.url + '/static/' + meter)
  const interrupted = page.evaluate(cancelColdStarts)
  await waiting
  await page.evaluate(() => globalThis.withdraw())
  try {
    assert.deepEqual(await interrupted, { errors: Array(7).fill('AbortError'), revoked: [] })
    assert.equal(page.workers().length, 0)
  } finally {
    resume.resolve()
  }
  await evaluateWorkers(page, async () => {
    const launches = await Promise.all([harness.mount(null), harness.mount(null, { pin: false })])
    for (const { binding } of launches) binding.dispose()
  })
  assert.equal(loaded.filter(name => name === meter).length, 1)
  await page.unroute(route)
  await page.context().setOffline(true)
  const outcome = await evaluateWorkers(page, checkHistogram, { source: null, pin: false })
  assert.deepEqual(outcome.closed, ['drained'])
  await page.close()
}

for (const engine of engines) {
  test('Isolated Wasm worker in ' + engine.name(), { timeout: 120000 }, async t => {
    const site = await serve()
    t.after(() => site.close())
    const browser = await launchBrowser(engine)
    t.after(() => browser.close())
    await t.test('Split modules load one local interpreter on first use and reuse it offline',
      () => checkLazyModule(browser, site))
    const check = workerTests(t, browser, site.url, page => page.evaluate(installHarness, vectors))
    await nativeWork(check)

    await check('P01 Rust and WAT histogram guests across all policies, including pin overrides', async page => {
      for (const source of [null, assemble(histogram)]) {
        for (const policy of [
          { pin: true }, { pin: false }, { pin: true, execution: 'interpreter' },
          { pin: false, execution: 'interpreter' },
          { pin: false, execution: 'metered' }, { pin: true, execution: 'metered' },
        ]) {
          const outcome = await evaluateWorkers(page, checkHistogram, { source, ...policy })
          const counts = [1, 0, 2].map(i => {
            const { start, nonzero } = vectors.blocks[i]
            return { start, nonzero }
          })
          assert.deepEqual(outcome, {
            descriptor: vectors.descriptor, ready: [vectors.ready], first: 1, second: 2,
            full: true, cancelled: true, holdsCredit: true, retired: [1], counts, sent: true,
            signals: [{ meta: 'ping', bytes: 0 }], closed: ['drained'], revoked: [],
          })
        }
      }
    })

    await check('A repeated digest keeps private instances and never authorizes other policies', async page => {
      const result = await evaluateWorkers(page, repeatAdmission, assemble(histogram))
      assert.deepEqual(result, {
        names: Array(3).fill(vectors.descriptor.name), distinct: true,
        corrupt: 'Wasm launch failed (digest-verification-failed)',
        mismatch: 'Invalid Wasm application pin',
        recorded: [['direct', false], ['direct', true], ['direct', true], ['metered', false],
          ['interpreter', false], ['direct', true]],
      })
    })

    await check('W01 static and dynamic admission refusals', async page => {
      for (const { reason, source, options } of admissionCases()) {
        const message = await evaluateWorkers(page, refusal, { source, options })
        assert.match(message, new RegExp(reason), 'Expected ' + reason + ' for ' + source.digest)
      }
    })

    await check('W01 startup traps reach the host on every execution path', async page => {
      const source = probe({ version: '(unreachable)' })
      for (const options of [{ pin: true }, { pin: false }, { execution: 'interpreter' }]) {
        const reason = await evaluateWorkers(page, refusal, { source, options })
        assert.equal(reason, 'Wasm launch failed (trap)', JSON.stringify(options))
      }
    })

    await check('W01 the real deadline terminates a pinned loop during admission', async page => {
      const source = probe({ version: spin })
      const reason = await evaluateWorkers(page, refusal, { source, options: { timeoutMs: 500 } })
      assert.equal(reason, 'Wasm launch failed (launch-timeout)')
    })

    await check('A launch canceled in the constructor authorizes only its actual worker Blob', async page => {
      const { url, error } = await evaluateWorkers(page, abortDuringConstruction, probe())
      assert.equal(error, 'AbortError')
      const { trusted } = await page.evaluate(() => workerAudit())
      assert.deepEqual(trusted, [url])
      const unrelated = ['blob:' + site.url + '/other', site.url + '/wasm.js', 'blob:https://example.invalid/foo']
      assert.deepEqual(unexpectedRequests(site.url, trusted, [url, ...unrelated]), unrelated)
    })

    await check('W02 failures are terminal while a sibling returns exact 4096-byte results', async page => {
      const cases = invocationCases()
      const outcomes = await evaluateWorkers(page, faults, { cases, good: probe() })
      const expected = cases.map(({ reason }) => ({ exact: true, results: 0, revoked: [reason] }))
      assert.deepEqual(outcomes, expected)
    })
    await check('W02 native Work rejects stale regions, traps and incorrect output before delivery', async page => {
      const offer = { ...vectors.offer, carrier: 'native' }
      const cases = invocationCases().filter(({ reason }) =>
        ['invalid-length', 'memory-replaced', 'region-changed', 'unknown-status', 'exhaustion'].includes(reason))
        .map(row => ({ ...row, options: { ...row.options, offer } }))
      cases.push({ source: probe({ work: '(unreachable)' }), options: { offer }, reason: 'trap' })
      const outcomes = await evaluateWorkers(page, faults, { cases, good: probe() })
      assert.deepEqual(outcomes, cases.map(({ reason }) => ({ exact: true, results: 0, revoked: [reason] })))
    })
    await check('A queued launch expires independently and the full metered allowance recovers', async page => {
      const good = probe()
      const reasons = await evaluateWorkers(page, expireQueue, { stalled: probe({ version: spin }), good })
      assert.deepEqual(reasons, [...Array(4).fill('Wasm launch failed (launch-timeout)'), 'Wasm queue timeout'])
      assert.equal(await evaluateWorkers(page, fillAllowance, good), 'Wasm admission budget exceeded')
    })
    await checkLifecycle(check, probe(), probe({ version: spin }))
  })
}
