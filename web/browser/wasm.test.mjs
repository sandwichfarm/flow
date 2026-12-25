import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import test from 'node:test'
import { build } from 'esbuild'
import { plugins, root } from '../../scripts/assets.mjs'
import { collectCoverage, serve } from './server.mjs'
import { assemble, engines, evaluateWorkers, launchBrowser, unexpectedRequests, workerTests } from './wasm-fixtures.mjs'

const vectors = JSON.parse(await readFile(new URL('../../examples/histogram/vectors.json', import.meta.url)))
const histogram = await readFile(new URL('../../examples/wat/histogram.wat', import.meta.url), 'utf8')

const section = JSON.stringify(vectors.descriptor)
const copy = '(memory.copy (i32.const 147456) (i32.const 24) (i32.const 4096))'
const spin = '(loop (br 0))'
const output = '0x00020018_00024000'

function probe({
  declarations = '', memory = '5 5', descriptor = section, version = '', versionNumber = 65536,
  input = '0x00020018_00000000', target = output, work = copy, length = 4096,
  ready = vectors.readyHex, close = '', signal = '',
} = {}) {
  const header = descriptor ? `(@custom "flow.descriptor" ${JSON.stringify(descriptor)})` : ''
  const data = ready.replace(/../g, byte => '\\' + byte)
  return assemble(`(module ${header} ${declarations}
    (memory (export "memory") ${memory})
    (global $delta (mut i64) (i64.const 0))
    (data (i32.const 147456) "${data}")
    (func (export "flow_version") (result i32) ${version} (i32.const ${versionNumber}))
    (func (export "flow_region") (param $kind i32) (result i64)
      (select (i64.add (i64.const ${target}) (global.get $delta))
              (i64.const ${input}) (local.get $kind)))
    (func (export "flow_call") (param $op i32) (param $n i32) (result i32)
      (if (i32.eq (local.get $op) (i32.const 1)) (then (return (i32.const ${ready.length / 2}))))
      (if (i32.eq (local.get $op) (i32.const 5)) (then ${signal} (return (i32.const 0))))
      (if (i32.eq (local.get $op) (i32.const 9)) (then ${close} (return (i32.const 0))))
      ${work} (i32.const ${length})))`)
}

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
    for (const key of ['ready', 'results', 'retired', 'signals', 'closed']) state[key] = []
    const host = state.binding.port
    const port = options.transfer ? structuredClone(host, { transfer: [host] }) : host
    state.session = Flow.connect(port, {
      offer: options.offer ?? vectors.offer, generation: 7,
      onReady: ready => state.ready.push(ready),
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

function admissionCases() {
  const invalid = [
    { declarations: '(import "env" "clock" (func))' },
    { declarations: '(func $start) (start $start)' },
    { declarations: '(table 1 funcref)' },
    { memory: '513 513' },
    { memory: '5 6' },
    { descriptor: '' },
    { descriptor: section.replace('65536', '65537') },
    { descriptor: section.replace('{', '{"abi":65536,') },
    { declarations: '(@custom "flow.descriptor" "{}")' },
  ]
  const cases = invalid.map((options, i) => ({
    source: probe(options), options: { pin: i % 2 === 0 }, reason: 'invalid-module',
  }))
  return [...cases,
    { source: probe({ target: '0x00000008_ffffffF8' }), reason: 'invalid-region' },
    { source: probe({ target: '0x00000008_00024001' }), reason: 'invalid-region' },
    { source: probe({ target: '0x00000008_00000008' }), reason: 'overlapping-regions' },
    { source: probe({ versionNumber: 65537 }), reason: 'version-mismatch' },
    { source: probe(), options: { override: { digest: 'c'.repeat(64) } }, reason: 'digest-verification-failed' },
    { source: probe(), options: { override: { digest: 'bad' } }, reason: 'Invalid Wasm options' },
    { source: probe(), options: { override: { signal: {} } }, reason: 'Invalid Wasm options' },
    { source: probe(), options: { execution: 'direct' }, reason: 'Invalid Wasm execution policy' },
    { source: probe(), options: { pin: false, execution: 'other' }, reason: 'Invalid Wasm execution policy' },
    { source: probe(), options: { timeoutMs: -1 }, reason: 'Invalid Wasm timeout' },
  ]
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
    { source: infinite, options: { pin: 'a'.repeat(64) }, reason: 'exhaustion' },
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

async function saturation({ stalled, good }) {
  const { mount } = harness
  const stuck = Array.from({ length: 4 }, () => mount(stalled, { timeoutMs: 300 }))
  const queued = mount(good, { pin: false, timeoutMs: 20 })
  const results = await Promise.allSettled([...stuck, queued])
  const active = await Promise.all(Array.from({ length: 16 }, () => mount(good, { pin: false })))
  try {
    results.push(...await Promise.allSettled([mount(good, { pin: false })]))
  } finally {
    active.forEach(state => state.binding.dispose())
  }
  return results.map(result => {
    if (result.status === 'rejected') return result.reason.message
    result.value.binding.dispose()
    return 'accepted'
  })
}

async function lifecycle({ source, stalled }) {
  const { open, mount, waitFor } = harness
  const Native = globalThis.Worker
  const created = []
  const terminated = []
  const notifications = []
  let unavailable
  globalThis.Worker = class extends Native {
    constructor(...args) {
      super(...args)
      created.push(this)
    }

    terminate() {
      terminated.push(this)
      super.terminate()
    }
  }
  try {
    for (const event of [new ErrorEvent('error'), new MessageEvent('messageerror')]) {
      const { binding, revoked } = await mount(source)
      const worker = created.at(-1)
      worker.dispatchEvent(event)
      worker.dispatchEvent(new MessageEvent('messageerror'))
      binding.dispose()
      notifications.push(revoked)
    }
    const interrupt = new AbortController()
    const blocked = mount(stalled, { override: { signal: interrupt.signal } })
    await waitFor({ created }, 'created', 3)
    interrupt.abort()
    const [outcome] = await Promise.allSettled([blocked])
    const controller = new AbortController()
    const group = await Promise.all(Array.from({ length: 8 }, (_, i) => open(source, {
      pin: i % 2 === 0, transfer: i < 4, override: { signal: controller.signal },
    })))
    controller.abort()
    for (const state of group) state.session.close()
    await waitFor({ terminated }, 'terminated', created.length)
    for (const state of group) state.binding.dispose()
    globalThis.Worker = undefined
    try {
      await mount(source)
    } catch (error) {
      unavailable = error.message
    }
    return {
      aborted: outcome.reason?.name, notifications, unavailable,
      count: terminated.length, unique: new Set(terminated).size,
      clean: group.every(state => state.revoked.length === 0),
    }
  } finally {
    globalThis.Worker = Native
  }
}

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
    await check('A queued launch expires independently and the full metered allowance recovers', async page => {
      const reasons = await evaluateWorkers(page, saturation, { stalled: probe({ version: spin }), good: probe() })
      assert.deepEqual(reasons, [
        ...Array(4).fill('Wasm launch failed (launch-timeout)'),
        'Wasm queue timeout', 'Wasm admission budget exceeded',
      ])
    })
    await check('Lifecycle errors and duplicate disposal release each worker exactly once', async page => {
      const result = await evaluateWorkers(page, lifecycle, { source: probe(), stalled: probe({ version: spin }) })
      assert.deepEqual(result, {
        notifications: [['worker-error'], ['worker-message-error']],
        unavailable: 'Wasm launch failed (worker-unavailable)', aborted: 'AbortError',
        count: 11, unique: 11,
        clean: true,
      })
    })
  })
}
