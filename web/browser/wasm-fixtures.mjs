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
    constructor(url, options) {
      super(url, options)
      active.add(this)
      launches.push({ url, name: options?.name, blob: blobs.get(url) })
    }

    terminate() {
      active.delete(this)
      super.terminate()
    }
  }
  globalThis.workerAudit = async () => {
    const trusted = []
    const unexpected = []
    for (const { url, name, blob } of launches) {
      if (name === 'FLOW Wasm' && blob?.type === 'text/javascript' && await blob.text() === expected) {
        trusted.push(url)
      } else unexpected.push(url)
    }
    return { trusted, unexpected, active: active.size, open: blobs.size }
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
    const requests = []
    page.on('request', request => requests.push(request.url()))
    await run(page)
    const audit = await page.evaluate(() => workerAudit())
    assert.ok(audit.trusted.length > 0)
    assert.deepEqual(audit.unexpected, [])
    assert.equal(audit.active, 0)
    assert.equal(audit.open, 0)
    assert.deepEqual(unexpectedRequests(url, audit.trusted, requests), [])
    assert.equal(page.frames().length, 1)
  })
}

function artifact(bytes) {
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
