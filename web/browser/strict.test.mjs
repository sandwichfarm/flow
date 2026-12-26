import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { chromium, firefox, webkit } from 'playwright'
import { collectCoverage, serve } from './server.mjs'
import { exerciseReceipts, rejectWork } from './strict-receipts.mjs'

const gain = await readFile(new URL('../../examples/gain.html', import.meta.url), 'utf8')
const profile = 'probe/1'
const definition = "{profile:'probe/1',name:'Probe',role:'effect'}"
const guest = (source, surface = '') => '<title>Probe</title>' + surface +
  '<script type="application/flow">flow.define(' + definition + ', {' + source + '})</script>'

function artifact(html, selected = profile) {
  const digest = createHash('sha256').update(html).digest('hex')
  return { html, digest, selected }
}

async function host(t, engine) {
  const server = await serve()
  t.after(() => server.close())
  const browser = await engine.launch({
    headless: true,
    args: engine === chromium ? ['--mute-audio'] : [],
    ...(engine === firefox ? { firefoxUserPrefs: { 'media.volume_scale': '0.0' } } : {}),
  })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await collectCoverage(page)
  page.setDefaultTimeout(7500)
  await page.goto(server.url)
  for (const name of ['iframe', 'session', 'types', 'wire']) await page.addScriptTag({ url: server.url + '/' + name + '.js' })
  const requests = []
  await page.context().route('**/*', route => {
    // WebKit exposes the opaque frame's in-memory worker to the route handler.
    if (/^blob:null\/[\da-f-]+$/i.test(route.request().url())) return route.continue()
    requests.push(route.request().url())
    return route.abort()
  })
  t.after(() => assert.deepEqual(requests, []))
  await page.context().setOffline(true)
  await page.evaluate(() => {
    window.slots = []
    window.start = async ({ html, digest, selected }) => {
      const state = { signals: [], results: [], ready: null, closed: null, revoked: null }
      const binding = await Flow.mountIframe({
        html, digest, title: 'Local processor', container: document.querySelector('#host'), timeoutMs: 4000,
        onRevoked: reason => { state.revoked = reason },
      })
      const session = Flow.connect(binding.port, {
        generation: 1, timeoutMs: 4000,
        offer: { profile: selected, minor: 0, rate: 48000, capacity: 2, maxBytes: 8192 },
        onReady: ready => { state.ready = ready.description },
        onSignal: (meta, data) => state.signals.push({ meta, bytes: data ? [...data] : [] }),
        onResult: ({ data, meta }) => state.results.push({ bytes: [...data], meta }),
        onClosed: reason => { state.closed = reason },
      })
      return slots.push({ session, binding, state }) - 1
    }
  })
  return page
}

async function launch(page, html, selected) {
  const index = await page.evaluate(options => start(options), artifact(html, selected))
  await page.waitForFunction(i => slots[i].state.ready || slots[i].state.closed, index)
  const state = await page.evaluate(i => slots[i].state, index)
  assert.equal(state.closed, null)
  assert.equal(state.ready.profile, selected ?? profile)
  return index
}

async function close(page, index) {
  await page.evaluate(i => slots[i].session.close(), index)
  await page.waitForFunction(i => !slots[i].binding.frame.isConnected, index)
}

async function exerciseGain(page) {
  const index = await launch(page, gain, 'wubl.audio/1')
  const frame = page.frameLocator('#host iframe')
  const control = frame.getByRole('slider', { name: 'Gain' })
  assert.equal(await control.inputValue(), '1')
  const admitted = await page.evaluate(i => {
    const { session } = slots[i]
    const sent = session.signal({ type: 'configure', encoding: 'f32', channels: 2 })
    const events = [0.25, 0.5].map(value => ({ t: 101, kind: 'param', id: 'gain', value }))
    const input = new Uint8Array(new Float32Array([0.75, -0.5, 1, -0.25]).buffer)
    const work = session.work({ start: 100, count: 2, input, outputBytes: 16, meta: { events, hasInput: true } })
    return { sent, work }
  }, index)
  assert.deepEqual(admitted, { sent: true, work: 2 })
  await page.waitForFunction(i => slots[i].state.results.length === 1, index)
  const result = await page.evaluate(i => slots[i].state, index)
  assert.equal(result.ready.role, 'effect')
  assert.equal(result.signals[0].meta.type, 'ready')
  assert.deepEqual([...new Float32Array(Uint8Array.from(result.results[0].bytes).buffer)], [0.75, -0.5, 0.5, -0.125])
  await frame.getByText('0.50', { exact: true }).waitFor()
  assert.equal(Number(await control.inputValue()), 0.5)
  await control.press('ArrowRight')
  await page.waitForFunction(i => slots[i].state.signals.length >= 2, index)
  const gesture = await page.evaluate(i => slots[i].state.signals[1].meta, index)
  assert.deepEqual(gesture, { type: 'param', id: 'gain', value: 0.51 })
  await close(page, index)
}

const meter = guest(`
  process({input, output}) { output.set(input) },
  control({phase}) {
    flow.set('status', '<img src="https://invalid.invalid/">')
    flow.draw('meter', [['clear'], ['rect', 0, 0, 4, 4, '#af0000'], ['line', 6, 0, 6, 7, '#fff']])
    flow.signal({phase, names:Object.keys(window), api:Object.keys(flow).sort()}, new Uint8Array([0,255]))
  }`, `<template>
    <section style="display:flex;gap:8px;color:#0f0">
      <button id="go">Go</button><span>Meter</span>
      <output id="status">Idle</output><canvas id="meter" width="8" height="8"></canvas>
    </section>
  </template>`)

async function exerciseDrawing(page) {
  const index = await launch(page, meter)
  const frame = page.frameLocator('#host iframe')
  await frame.getByRole('button', { name: 'Go' }).click()
  await frame.getByText('<img src="https://invalid.invalid/">', { exact: true }).waitFor()
  assert.equal(await frame.locator('img').count(), 0)
  assert.deepEqual(await frame.locator('canvas').evaluate(canvas =>
    [...canvas.getContext('2d').getImageData(1, 1, 1, 1).data]), [175, 0, 0, 255])
  await page.waitForFunction(i => slots[i].state.signals.length === 1, index)
  const [event] = await page.evaluate(i => slots[i].state.signals, index)
  assert.deepEqual(event, {
    meta: { phase: 'click', names: ['flow'], api: ['define', 'draw', 'set', 'signal'] },
    bytes: [0, 255],
  })
  await close(page, index)
}

async function rejectBeforeReady(page) {
  for (const html of [
    '<title>X</title><link rel="preconnect" href="https://invalid.invalid/">' + gain,
    guest('process() {}', '<template><span style="color:#fff;color:#abc">Bad</span></template>'),
    guest('process() {}', '<template><span style="color:url(https://invalid.invalid/)">Bad</span></template>'),
    '<title>X</title><script type="application/flow">while(true){}</script>',
    guest('process() {}').replace('flow.define', 'fetch("https://invalid.invalid/"); flow.define'),
    guest('process() {}').replace('flow.define', 'import("https://invalid.invalid/"); flow.define'),
  ]) {
    await assert.rejects(page.evaluate(options => start(options), artifact(html)))
    assert.equal(await page.locator('#host iframe').count(), 0)
  }
}

async function rejectControlBatch(page) {
  const source = `
    process() {},
    control() {
      flow.signal('uncommitted')
      flow.signal('over-limit', new Uint8Array(8193))
    }`
  const surface = '<template><button id="submit">Submit</button></template>'
  const index = await launch(page, guest(source, surface))
  await page.frameLocator('#host iframe').getByRole('button', { name: 'Submit' }).click()
  await page.waitForFunction(i => !slots[i].binding.frame.isConnected, index)
  assert.deepEqual(await page.evaluate(i => slots[i].state.signals, index), [])
}

const publishing = artifact(guest(`
  open(offer) {
    if ('carrier' in offer) throw Error('private transport')
  },
  process(block) {
    if ('carrier' in block || 'auxiliary' in block) throw Error('private transport')
    const {input, output, meta} = block
    flow.signal('started')
    if (meta !== 'no display') flow.set('status', meta)
    output.set(input)
    if (meta === 'invalid') new Float32Array(output.buffer)[0] = NaN
    flow.signal('finished')
  },
  signal(label) {
    if (label === 'override') flow.set('status', 'newer control')
    flow.set('progress', 'after ' + label)
  }`, '<template><output id="status">Idle</output><output id="progress"></output></template>'))

async function keepSiblingAlive(page) {
  const good = await launch(page, guest('process({ input, output }) { output.set(input) }'))
  await exerciseReceipts(page, publishing)
  await rejectWork(page, publishing, 'invalid')
  await rejectWork(page, publishing, 'interval')
  for (const source of [
    'while (true) {}', 'new Uint8Array(20 * 1024 * 1024)', "flow.set('foreign', 1)",
    "flow.signal('bad', new Uint8Array(8193))",
    "for (let i=0; i<65; i++) flow.signal({type:'ping'})",
  ]) {
    const bad = await launch(page, guest('process() { ' + source + ' }'))
    const expected = await page.evaluate(([bad, good]) => {
      const work = { start: 21, count: 1, input: Uint8Array.of(42), outputBytes: 1 }
      const expected = slots[good].state.results.length + 1
      slots[bad].session.work(work)
      slots[good].session.work(work)
      return expected
    }, [bad, good])
    await page.waitForFunction(([bad, good, expected]) => {
      const offender = slots[bad]
      return !offender.binding.frame.isConnected && slots[good].state.results.length === expected
    }, [bad, good, expected])
    const [fault, healthy] = await page.evaluate(([a, b]) => [slots[a].state, slots[b].state], [bad, good])
    assert.ok(fault.revoked || fault.closed)
    assert.deepEqual(fault.results, [])
    assert.deepEqual(fault.signals, [])
    assert.equal(healthy.closed, null)
    assert.deepEqual(healthy.results.at(-1).bytes, [42])
  }
  await close(page, good)
}

for (const engine of [chromium, firefox, webkit]) {
  test(engine.name() + ' runs an editable document offline and retires only failed workers', { timeout: 90000 }, async t => {
    const page = await host(t, engine)
    await exerciseGain(page)
    await exerciseDrawing(page)
    await rejectBeforeReady(page)
    await rejectControlBatch(page)
    await keepSiblingAlive(page)
  })
}
