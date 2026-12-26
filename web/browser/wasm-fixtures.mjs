import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chromium, firefox, webkit } from 'playwright'
import wabt from 'wabt'
import { wasmWorker } from '../generated/wasm-worker.ts'
import { collectCoverage } from './server.mjs'

const assembler = await wabt()
export const engines = [chromium, firefox, webkit]

export function launchBrowser(engine) {
  return engine.launch({
    headless: true,
    ...(engine === chromium ? { args: ['--mute-audio'] } : {}),
    ...(engine === firefox ? { firefoxUserPrefs: { 'media.volume_scale': '0.0' } } : {}),
  })
}

// A Blob request can precede Playwright's worker event. An immediate abort
// can even prevent attachment. Record the actual constructor and script.
function observeWorkers(expected) {
  const create = URL.createObjectURL.bind(URL)
  const revoke = URL.revokeObjectURL.bind(URL)
  const blobs = new Map()
  const launches = []
  const active = new Set()
  const terminations = []
  const started = performance.now()
  const mark = (index, event) => launches[index].events.push([Math.round(performance.now() - started), event])
  URL.createObjectURL = blob => {
    const url = create(blob)
    blobs.set(url, blob)
    return url
  }
  URL.revokeObjectURL = url => {
    blobs.delete(url)
    revoke(url)
  }
  globalThis.Worker = class extends Worker {
    #index = launches.length

    constructor(url, options) {
      super(url, options)
      active.add(this)
      launches.push({ url, name: options?.name, blob: blobs.get(url), events: [] })
      mark(this.#index, 'created')
      this.addEventListener('message', ({ data }) => {
        if (data.type === 'ready') mark(this.#index, 'ready')
        if (data.type === 'stop') mark(this.#index, data.reason)
      })
      this.addEventListener('error', () => mark(this.#index, 'error'))
      this.addEventListener('messageerror', () => mark(this.#index, 'messageerror'))
    }

    postMessage(...args) {
      super.postMessage(...args)
      mark(this.#index, 'posted ' + args[0].execution)
    }

    terminate() {
      terminations.push(this.#index)
      mark(this.#index, 'terminated')
      active.delete(this)
      super.terminate()
    }
  }
  globalThis.workerLifecycle = {
    active, terminations, trace: () => launches.map(({ url, events }) => ({ url, events })),
  }
  globalThis.workerAudit = async () => {
    const trusted = []
    const unexpected = []
    for (const { url, name, blob } of launches) {
      if (name === 'FLOW Wasm' && blob?.type === 'text/javascript' && await blob.text() === expected) {
        trusted.push(url)
      } else unexpected.push(url)
    }
    return { trusted, unexpected, active: active.size, open: blobs.size, terminations }
  }
}

export function unexpectedRequests(origin, trusted, requests) {
  const authorized = new Set(trusted)
  return requests.filter(url => !url.startsWith('blob:' + origin + '/') || !authorized.has(url))
}

// Worker.terminate() starts teardown. Serialize successive independent cases
// through the browser's close event so the inspector can retire each target.
export async function evaluateWorkers(page, run, args) {
  const result = await page.evaluate(run, args)
  await Promise.all(page.workers().map(worker => worker.waitForEvent('close', { timeout: 8000 })))
  return result
}

// Observe the coverage stream already emitted by the instrumented build.
// Blob URLs correlate instances locally. Only numeric source positions leave
// this listener, even if a worker prints unrelated data before it fails.
function coverageTails(page, token) {
  const tails = new Map()
  const prefix = token + '|worker|'
  page.on('console', message => {
    if (message.type() !== 'debug') return
    const text = message.text()
    if (!text.startsWith(prefix)) return
    const hit = /^(0|[1-9]\d{0,7})\|([1-9]\d{0,7})$/.exec(text.slice(prefix.length))
    if (!hit) return
    const url = message.worker()?.url() || message.location().url
    if (!url?.startsWith('blob:')) return
    let trace = tails.get(url)
    if (!trace) {
      trace = { count: 0, tail: [] }
      tails.set(url, trace)
    }
    trace.count++
    if (trace.tail.length === 8) trace.tail.shift()
    trace.tail.push([Number(hit[1]), Number(hit[2])])
  })
  return url => tails.get(url) ?? { count: 0, tail: [] }
}

export function workerTraffic(page, token = process.env.FLOW_COVERAGE_TOKEN) {
  const requests = []
  const targets = new Map()
  const coverage = token && coverageTails(page, token)
  page.on('request', request => requests.push(request.url()))
  page.on('worker', worker => {
    targets.set(worker.url(), 'attached')
    worker.on('close', () => targets.set(worker.url(), 'closed'))
  })
  return {
    requests,
    async diagnostics() {
      const trace = await page.evaluate(() => workerLifecycle.trace())
      return trace.map(({ url, events }) => ({
        requested: requests.includes(url), target: targets.get(url) ?? 'unobserved', events,
        ...(coverage && { coverage: coverage(url) }),
      }))
    },
  }
}

export function workerTests(t, browser, url, prepare) {
  return (name, run) => t.test(name, async subtest => {
    const page = await browser.newPage()
    subtest.after(() => page.close())
    await collectCoverage(page)
    await page.goto(url)
    await page.addScriptTag({ url: url + '/wasm.js' })
    await page.addScriptTag({ url: url + '/session.js' })
    await prepare?.(page)
    await page.context().setOffline(true)
    await page.evaluate(observeWorkers, wasmWorker)
    const traffic = workerTraffic(page)
    try {
      await run(page)
      const audit = await page.evaluate(() => workerAudit())
      assert.ok(audit.trusted.length > 0)
      assert.deepEqual(audit.unexpected, [])
      assert.equal(audit.active, 0)
      assert.equal(audit.open, 0)
      assert.deepEqual(audit.terminations.sort((a, b) => a - b), audit.trusted.map((_, i) => i))
      assert.deepEqual(unexpectedRequests(url, audit.trusted, traffic.requests), [])
      assert.equal(page.frames().length, 1)
    } catch (error) {
      const trace = await traffic.diagnostics().catch(() => 'Worker trace unavailable')
      subtest.diagnostic('Worker events in milliseconds ' + JSON.stringify(trace))
      throw error
    }
  })
}

export function artifact(bytes) {
  return {
    bytes: Buffer.from(bytes).toString('base64'),
    digest: createHash('sha256').update(bytes).digest('hex'),
  }
}

export function assemble(source) {
  const module = assembler.parseWat('probe.wat', source, { annotations: true })
  try {
    module.validate()
    return artifact(module.toBinary({}).buffer)
  } finally {
    module.destroy()
  }
}
