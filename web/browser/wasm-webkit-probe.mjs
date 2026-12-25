// Run from the FLOW checkout after pnpm build.
// node web/browser/wasm-webkit-probe.mjs [--native] [--wave]
// A fixed matrix, never a retry. Each row has an independent page and a real
// eight-second deadline. Keep the original result even if another row passes.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const local = file => import(pathToFileURL(resolve(file)))
const require = createRequire(resolve('package.json'))
const { build } = require('esbuild')
const { webkit } = require('playwright')
const { artifact, assemble, launchBrowser } = await local('web/browser/wasm-fixtures.mjs')
const { browserSource } = await local('scripts/assets.mjs')
const { admissionCases, histogram, probe } = await local('web/browser/wasm-guest.mjs')
const args = new Set(process.argv.slice(2))
const native = args.delete('--native')
const wave = args.delete('--wave')
assert.deepEqual([...args], [])
if (native) assert.equal(process.platform, 'linux', 'The no-inspector probe requires headless WPE on Linux')

// Inject markers in memory only. Refuse source drift instead of silently
// dropping a checkpoint. The host supervisor never receives a probe marker.
const anchors = {
  'worker.ts': [
    ['globalThis.onmessage = null', 'received'],
    ["finish(failure(error, 'admission-failed').message)", 'caught'],
  ],
  'engine.ts': [
    ['await verifyDigest(bytes, digest)', 'digest', 'digest-ok'],
    ['const instance = await WebAssembly.instantiate(interpreter)', 'validator', 'validator-ok'],
    ['const result = meter.meter_load(bytes.byteLength, MODE[execution])', 'preflight', 'preflight-ok'],
    ['const processor = await processorFor(meter, memoryBytes, launch)', 'guest', 'guest-ok'],
  ],
  'direct.ts': [
    ['const buffer = guest.memory.buffer', 'instantiated'],
    ['const version = guest.flow_version()', 'version', 'version-ok'],
    ['const bits = guest.flow_region(kind)', 'region', 'region-ok'],
  ],
}
function marker(kind, stage) {
  if (!stage || kind === 'sync-plain') return ''
  if (kind === 'delayed') return 'globalThis.launchStage="' + stage + '";'
  return 'globalThis.postMessage({checkpoint:"' + stage + '"});'
}

function bootstrap(kind) {
  const first = marker(kind, 'script')
  if (kind !== 'delayed') return first
  // Avoid intermediate posts on healthy launches. An outstanding async task
  // leaves the worker's event loop free to report where it stopped making progress.
  return first + 'setTimeout(() => postMessage({checkpoint:"pending-" + globalThis.launchStage}), 1000);'
}

// Compare separately selected worker builds. Every case keeps the same
// validation, checked input bytes, private worker and wall deadline.
function compileVariant(text, kind) {
  function change(before, after) {
    assert.equal(text.split(before).length, 2, 'Expected exactly one ' + before)
    text = text.replace(before, after)
  }
  const all = kind === 'sync-all' || kind === 'sync-plain'
  if (kind === 'sync-guest' || all) {
    for (const name of ['bytes', 'program']) {
      change('(await WebAssembly.instantiate(' + name + ')).instance',
        'new WebAssembly.Instance(new WebAssembly.Module(' + name + '))')
    }
  }
  if (all) {
    change('await WebAssembly.instantiate(interpreter)', 'new WebAssembly.Instance(interpreter)')
  }
  return text
}

async function tracedWorker(kind) {
  const result = await build({
    entryPoints: ['web/src/wasm/worker.ts'], bundle: true, minify: true,
    write: false, format: 'iife', target: 'es2022', banner: { js: bootstrap(kind) },
    plugins: [{
      name: 'launch-checkpoints',
      setup(builder) {
        builder.onLoad({ filter: /\/wasm\/(worker|engine|direct)\.ts$/ }, async ({ path }) => {
          let contents = await readFile(path, 'utf8')
          const checkpoints = kind === 'sync-plain' ? [] : anchors[basename(path)]
          for (const [needle, before, after] of checkpoints) {
            assert.equal(contents.split(needle).length, 2, 'Expected exactly one ' + needle)
            contents = contents.replace(needle, marker(kind, before) + needle + ';' + marker(kind, after))
          }
          if (basename(path) === 'engine.ts') contents = compileVariant(contents, kind)
          return { loader: 'ts', contents }
        })
      },
    }],
  })
  return result.outputFiles[0].text
}

// The reduced worker has no verifier, compiler wrapper, imports or FLOW ABI
// checks. Only the two built-in, fixed diagnostic binaries are used here.
function reducedWorker() {
  const say = checkpoint => postMessage({ checkpoint })
  say('script')
  onmessage = async ({ data }) => {
    say('received')
    let phase = 'instantiate'
    try {
      const { instance } = await WebAssembly.instantiate(data)
      say('instantiated')
      phase = 'version'
      say(phase)
      instance.exports.flow_version()
      postMessage({ outcome: 'ready' })
    } catch (error) {
      say('caught')
      const trap = phase === 'version' && error instanceof WebAssembly.RuntimeError
      postMessage({ outcome: trap ? 'trap' : phase + '-' + error.name })
    }
  }
}

async function exercise({ kind, policy, fixture, traced, reduced, pin, execution }) {
  const started = performance.now()
  const events = []
  const note = stage => events.push([Math.round(performance.now() - started), stage])
  const bytes = Uint8Array.from(atob(fixture.bytes), c => c.charCodeAt(0))
  const Native = globalThis.Worker
  const original = URL.createObjectURL
  const create = original.bind(URL)
  if (traced) URL.createObjectURL = () => create(new Blob([traced], { type: 'text/javascript' }))
  globalThis.Worker = class extends Worker {
    constructor(...args) {
      super(...args)
      note('created')
      this.addEventListener('message', event => {
        if (event.data.checkpoint) {
          event.stopImmediatePropagation()
          note(event.data.checkpoint)
        } else note(event.data.reason ?? event.data.outcome ?? event.data.type)
      })
      this.addEventListener('error', () => note('worker-error'))
      this.addEventListener('messageerror', () => note('message-error'))
    }
    postMessage(...args) {
      super.postMessage(...args)
      note('posted')
    }
    terminate() {
      note('terminated')
      super.terminate()
    }
  }
  async function bare() {
    const url = create(new Blob([reduced], { type: 'text/javascript' }))
    const worker = new Worker(url)
    let timer
    try {
      return await new Promise(resolve => {
        timer = setTimeout(() => resolve('launch-timeout'), 8000)
        worker.onmessage = event => resolve(event.data.outcome)
        worker.onerror = () => resolve('worker-error')
        worker.postMessage(bytes, [bytes.buffer])
      })
    } finally {
      clearTimeout(timer)
      worker.terminate()
      URL.revokeObjectURL(url)
    }
  }
  async function full() {
    const { digest } = fixture
    try {
      const binding = await Flow.mountWasm({
        bytes, digest, applicationPin: (pin ?? policy === 'direct') ? digest : undefined,
        execution: execution ?? (policy === 'interpreter' ? policy : undefined),
        timeoutMs: 8000, onRevoked: reason => note('revoked-' + reason),
      })
      binding.dispose()
      return 'ready'
    } catch (error) {
      return error.message.match(/^Wasm launch failed \(([a-z-]+)\)$/)?.[1] ?? error.message
    }
  }
  try {
    const outcome = await (kind === 'bare' ? bare() : full())
    return { outcome, events }
  } finally {
    URL.createObjectURL = original
    globalThis.Worker = Native
  }
}

async function runPlan(input) {
  if (input.repro) return workerCompilationProbe(input.repro)
  if (!input.steps) return exercise(input)
  const { kind, steps, traced } = input
  const started = performance.now()
  let slowest = 0
  let previous
  for (const [index, step] of steps.entries()) {
    const result = await exercise({ ...step, kind, traced })
    const { policy, expected, fixture } = step
    const elapsed = result.events.at(-1)?.[0]
    const row = { index, policy, expected, sha256: fixture.digest, elapsed }
    if (result.outcome !== expected) return { ...result, ...row, previous }
    slowest = Math.max(slowest, elapsed)
    previous = row
  }
  return { outcome: 'passed', launches: steps.length, slowest, elapsed: Math.round(performance.now() - started) }
}

const trap = probe({ version: '(unreachable)' })
const valid = probe()
assert.equal(trap.digest, '6cfa1208975589eda3a69933509a3c92935a25a24c3917722208356d814f4306')
const tiny = assemble('(module (func (export "flow_version") (result i32) unreachable))')
const isolated = [
  ['traced', 'direct', trap], ['stock', 'direct', trap],
  ['bare', 'direct', tiny], ['bare', 'direct', trap],
  ['traced', 'direct', valid], ['traced', 'metered', trap], ['traced', 'interpreter', trap],
].map(([kind, policy, fixture]) => ({
  kind, policy, fixture, expected: fixture === valid ? 'ready' : 'trap',
  label: [kind, policy, fixture === tiny ? 'tiny' : fixture === trap ? 'W01' : 'normal'].join('/'),
}))
async function waves() {
  const file = join(process.env.CARGO_TARGET_DIR ?? 'target', 'wasm32-unknown-unknown/release/flow_histogram.wasm')
  const rust = artifact(await readFile(file))
  const steps = []
  for (const fixture of [rust, assemble(histogram)]) {
    for (const [pin, execution] of [
      [true], [false], [true, 'interpreter'], [false, 'interpreter'], [false, 'metered'], [true, 'metered'],
    ]) {
      const policy = execution ?? (pin ? 'direct' : 'metered')
      steps.push({ fixture, pin, policy, execution, expected: 'ready' })
    }
  }
  for (const { source, options, reason } of admissionCases()) {
    if (options?.override) break
    const policy = options?.pin === false ? 'metered' : 'direct'
    steps.push({ fixture: source, policy, expected: reason })
  }
  assert.equal(steps.length, 25)
  assert.equal(steps[23].fixture.digest, '542a147c74f463c92c5147cae6676e981ccfa10403521650b8dba26a8fea153a')
  for (const policy of ['direct', 'metered', 'interpreter']) {
    steps.push({ fixture: trap, policy, expected: 'trap' })
  }
  const builds = ['traced', 'stock', 'sync-plain', 'delayed', 'sync-guest', 'sync-all'].map(kind => ({
    kind, label: kind + '/sequential', expected: 'passed', steps,
  }))
  const independent = ['async', 'sync'].map(repro => ({
    repro, label: 'standalone/' + repro, expected: 'passed',
  }))
  return [...builds, ...independent]
}

const rows = wave ? await waves() : isolated
const builds = new Map()
for (const { kind } of rows) {
  if (kind && kind !== 'stock' && kind !== 'bare' && !builds.has(kind)) builds.set(kind, await tracedWorker(kind))
}
function plan(row) {
  if (row.repro) return row
  return { ...row, traced: builds.get(row.kind), reduced }
}

const reduced = '(' + reducedWorker.toString() + ')()'
const host = await browserSource('wasm', true)
const standalone = await readFile('web/browser/wasm-worker-repro.js', 'utf8')
const outcomes = []
function record(index, result) {
  assert.equal(index, outcomes.length)
  const { label, expected } = rows[index]
  outcomes.push(result.outcome)
  console.log(JSON.stringify({ label, expected, ...result }))
}

async function attached() {
  const browser = await launchBrowser(webkit)
  const { serve } = await local('web/browser/server.mjs')
  const site = await serve()
  try {
    console.log('Playwright WebKit ' + browser.version() + ', worker inspector enabled')
    for (const [index, row] of rows.entries()) {
      const page = await browser.newPage()
      let timer
      try {
        await page.goto(site.url)
        await page.addScriptTag({ content: row.repro ? standalone : host })
        await page.context().setOffline(true)
        const expiry = Promise.withResolvers()
        timer = setTimeout(() => expiry.reject(Error('Browser deadline in ' + row.label)), 14000)
        if (!row.repro) await page.addScriptTag({ content: exercise.toString() })
        const result = await Promise.race([
          page.evaluate(runPlan, plan(row)), expiry.promise,
        ])
        record(index, result)
      } finally {
        clearTimeout(timer)
        await page.close()
      }
    }
  } finally {
    await browser.close()
    await site.close()
  }
}

// Headless Linux WPE from the same package as Playwright, without its
// inspector pipe. Each page reports only fixed diagnostic stages to the
// ephemeral loopback server and navigates to the next independent case.
async function reportNative(index, input, total) {
  let result
  try {
    result = await runPlan(input)
  } catch (error) {
    result = { outcome: error.message, events: [] }
  }
  const response = await fetch('result/' + index, { method: 'POST', body: JSON.stringify(result) })
  if (response.ok && index + 1 < total) location.replace(String(index + 1))
}

function loopback(done) {
  const path = '/' + randomUUID() + '/'
  const server = createServer((request, response) => {
    const send = (type, text) => response.writeHead(200, {
      'Content-Type': type, 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src blob:; connect-src 'self'",
    }).end(text)
    const index = outcomes.length
    if (request.method === 'GET' && request.url === path + 'host.js') {
      return send('text/javascript', rows[index].repro ? standalone : host)
    }
    if (request.method === 'GET' && request.url === path + 'exercise.js') {
      const input = JSON.stringify(plan(rows[index]))
      const runner = rows[index].repro ? '' : exercise.toString()
      return send('text/javascript', runner + '\n' + runPlan.toString() + '\n;(' + reportNative + ')(' + index + ',' + input + ',' + rows.length + ')')
    }
    if (request.method === 'GET' && request.url === path + index) {
      return send('text/html', '<!doctype html><script src="host.js"></script><script src="exercise.js"></script>')
    }
    if (request.method !== 'POST' || request.url !== path + 'result/' + index) return response.writeHead(404).end()
    let text = ''
    request.on('data', chunk => {
      if (text.length + chunk.length > 8192) return request.destroy()
      text += chunk
    })
    request.on('end', () => {
      try {
        record(index, JSON.parse(text))
        response.writeHead(204).end()
        if (outcomes.length === rows.length) done.resolve()
      } catch (error) {
        response.writeHead(400).end()
        done.reject(error)
      }
    })
  })
  server.listen(0, '127.0.0.1')
  return { server, path }
}

async function stopNative(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode) return
  const closed = once(child, 'close')
  // The headless wrapper and MiniBrowser are in this child's own process group.
  function signal(name) {
    try {
      process.kill(-child.pid, name)
    } catch (error) {
      if (error.code !== 'ESRCH') throw error
    }
  }
  signal('SIGTERM')
  const timeout = Promise.withResolvers()
  const timer = setTimeout(timeout.resolve, 1500)
  const exited = await Promise.race([closed, timeout.promise])
  clearTimeout(timer)
  if (!exited) {
    signal('SIGKILL')
    await closed
  }
}

async function nativeWebKit() {
  const profile = await mkdtemp(join(tmpdir(), 'flow-wpe-'))
  const done = Promise.withResolvers()
  const { server, path } = loopback(done)
  let child
  let stderr = ''
  const timer = setTimeout(() => done.reject(Error('WPE deadline at row ' + outcomes.length)), 90000)
  try {
    await once(server, 'listening')
    const url = 'http://127.0.0.1:' + server.address().port + path + '0'
    console.log('Linux WebKit WPE, no Playwright inspector')
    child = spawn(webkit.executablePath(), ['--headless', url], {
      detached: true, cwd: profile, stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        ...process.env, HOME: profile, XDG_CONFIG_HOME: profile, XDG_CACHE_HOME: profile,
        XDG_DATA_HOME: profile, DISPLAY: '', WAYLAND_DISPLAY: '', PULSE_SERVER: 'unix:/nonexistent',
      },
    })
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000) })
    child.once('error', done.reject)
    child.once('exit', code => done.reject(Error('WPE exited ' + code + ' ' + stderr)))
    await done.promise
  } finally {
    clearTimeout(timer)
    server.close()
    server.closeAllConnections()
    try {
      await stopNative(child)
    } finally {
      await rm(profile, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}

if (native) await nativeWebKit()
else await attached()
assert.deepEqual(outcomes, rows.map(row => row.expected))
