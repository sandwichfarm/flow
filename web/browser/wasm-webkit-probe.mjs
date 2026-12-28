// Run after pnpm build. Both drivers load the release modules unmodified.
// The native Linux WPE run omits the Playwright inspector.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { webkit } from 'playwright'
import { artifact, assemble, launchBrowser } from './wasm-fixtures.mjs'
import { admissionCases, histogram, probe } from './wasm-guest.mjs'

// Preserve the launch order that reproduced WebKit's lost startup response.
// Each launch gets a fresh worker in the same page. Never retry a failure.
async function sequence() {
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
  const trap = probe({ version: '(unreachable)' })
  assert.equal(trap.digest, '6cfa1208975589eda3a69933509a3c92935a25a24c3917722208356d814f4306')
  for (const policy of ['direct', 'metered', 'interpreter']) {
    steps.push({ fixture: trap, policy, expected: 'trap' })
  }
  assert.equal(steps.length, 28)
  return steps
}

// Runs in the browser. The released host owns the worker and its deadline.
async function exercise(steps) {
  let index = 0
  let report
  try {
    const { mountWasm } = await import('./wasm.js')
    for (const step of steps) {
      const { fixture, policy, pin, execution, expected } = step
      const { digest } = fixture
      const bytes = Uint8Array.from(atob(fixture.bytes), byte => byte.charCodeAt(0))
      let actual
      try {
        const binding = await mountWasm({
          bytes, digest, applicationPin: (pin ?? policy === 'direct') ? digest : undefined,
          execution: execution ?? (policy === 'interpreter' ? policy : undefined),
          timeoutMs: 8000, onRevoked: reason => { throw Error(reason) },
        })
        binding.dispose()
        actual = 'ready'
      } catch (error) {
        actual = error.message.match(/^Wasm launch failed \(([a-z-]+)\)$/)?.[1] ?? error.message
      }
      if (actual !== expected) throw Error(JSON.stringify({ policy, expected, actual, digest }))
      index++
    }
    report = { passed: index }
  } catch (error) {
    report = { index, error: error.message }
  }
  await fetch('./result', { method: 'POST', body: JSON.stringify(report) })
}

async function serveRelease(done) {
  const prefix = '/' + randomUUID() + '/'
  const files = new Map([
    ['', '<!doctype html><script type="module" src="exercise.js"></script>'],
    ['exercise.js', '(' + exercise + ')(' + JSON.stringify(await sequence()) + ')'],
  ])
  for (const name of await readdir('dist')) {
    if (name.endsWith('.js')) files.set(name, await readFile(join('dist', name)))
  }
  assert.ok(files.has('wasm.js'), 'Build the browser release before running this check')
  const server = createServer((request, response) => {
    const name = request.url.startsWith(prefix) ? request.url.slice(prefix.length) : null
    if (request.method === 'GET' && files.has(name)) {
      return response.writeHead(200, {
        'Content-Type': name ? 'text/javascript' : 'text/html',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src blob:; connect-src 'self'",
      }).end(files.get(name))
    }
    if (request.method !== 'POST' || name !== 'result') return response.writeHead(404).end()
    let text = ''
    request.on('data', chunk => {
      if (text.length + chunk.length > 4096) return request.destroy()
      text += chunk
    })
    request.on('end', () => {
      response.writeHead(204).end()
      done.resolve(text)
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { server, url: 'http://127.0.0.1:' + server.address().port + prefix }
}

async function attached(url, done) {
  const browser = await launchBrowser(webkit)
  try {
    const page = await browser.newPage()
    page.on('pageerror', error => done.resolve(JSON.stringify({ error: error.message })))
    await page.goto(url)
    return await done.promise
  } finally {
    await browser.close()
  }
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

async function nativeWebKit(url, done) {
  const profile = await mkdtemp(join(tmpdir(), 'flow-wpe-'))
  let child
  let stderr = ''
  try {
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
    return await done.promise
  } finally {
    try {
      await stopNative(child)
    } finally {
      await rm(profile, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}

const native = process.argv[2] === '--native'
assert.equal(process.argv.length, native ? 3 : 2)
if (native) assert.equal(process.platform, 'linux', 'Headless WPE requires Linux')
const done = Promise.withResolvers()
const { server, url } = await serveRelease(done)
const timer = setTimeout(() => done.resolve('{"error":"WebKit did not report a result"}'), 45000)
try {
  const run = native ? nativeWebKit : attached
  const report = JSON.parse(await run(url, done))
  assert.deepEqual(report, { passed: 28 })
  console.log('28/28 consecutive release worker launches passed in ' + (native ? 'headless WPE' : 'Playwright WebKit'))
} finally {
  clearTimeout(timer)
  server.close()
  server.closeAllConnections()
}
