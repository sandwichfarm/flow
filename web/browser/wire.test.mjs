import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium, firefox, webkit } from 'playwright'
import cbor from '../../vectors/cbor.json' with { type: 'json' }
import wire from '../../vectors/wire.json' with { type: 'json' }
import { collectCoverage, serve } from './server.mjs'

function checkExamples({ cbor, wire }) {
  const bytes = hex => Uint8Array.from(hex.match(/../g), pair => Number.parseInt(pair, 16))
  function compare(actual, expected, name) {
    if (actual.length !== expected.length || !expected.every((byte, i) => actual[i] === byte)) {
      throw new Error('Byte mismatch for ' + name)
    }
  }
  function check(vectors, item, encode, decode) {
    for (const row of vectors.valid) {
      const expected = bytes(row.hex)
      compare(encode(item(row)), expected, row.name)
      compare(encode(decode(expected)), expected, row.name)
    }
    for (const row of vectors.invalid) {
      const input = bytes(row.hex)
      try {
        decode(input)
      } catch (error) {
        if (error instanceof TypeError || error instanceof RangeError) continue
        throw error
      }
      throw new Error('Unexpected acceptance of ' + row.name)
    }
  }
  const value = row => 'value' in row ? row.value : Uint8Array.of(0, 255, 16, 128)
  const record = row => row.dataHex ? { ...row.record, data: bytes(row.dataHex) } : row.record
  check(cbor, value, Flow.encodeValue, Flow.decodeValue)
  check(wire, record, r => new Uint8Array(Flow.encodeRecord(r)), b => Flow.decodeRecord(b.buffer))
}

function crossRealm() {
  const frame = document.createElement('iframe')
  document.body.append(frame)
  try {
    const realm = frame.contentWindow
    const map = new realm.Object()
    map.x = new realm.Uint8Array([0, 7]).subarray(1)
    const close = Flow.encodeRecord({ op: 9, generation: 1, id: 0 })
    const foreign = new realm.Uint8Array(new Uint8Array(close))
    return { value: [...Flow.encodeValue(map)], generation: Flow.decodeRecord(foreign.buffer).generation }
  } finally {
    frame.remove()
  }
}

function storage() {
  const backing = new Uint8Array(65_535).fill(37)
  const encoded = Flow.encodeValue(backing.subarray(1, -1))
  backing.fill(0)
  const decoded = Flow.decodeValue(encoded)
  encoded.fill(0)
  const resizable = new ArrayBuffer(1, { maxByteLength: 2 })
  const rejected = [new Uint8Array(resizable), new Uint8ClampedArray(1)].map(view => {
    try {
      Flow.encodeValue(view)
      return false
    } catch (error) {
      return error instanceof TypeError
    }
  })
  return {
    size: encoded.byteLength,
    snapshot: decoded.byteLength === 65_533 && decoded.every(byte => byte === 37),
    rejected,
  }
}

async function transfer() {
  const { port1, port2 } = new MessageChannel()
  try {
    const record = { op: 4, generation: 1, id: 2, count: 512, data: new Uint8Array(4096) }
    const buffer = Flow.encodeRecord(record)
    const received = new Promise(resolve => { port2.onmessage = event => resolve(event.data) })
    port1.postMessage(buffer, [buffer])
    const sent = buffer.byteLength
    const incoming = await received
    const { data } = Flow.decodeRecord(incoming)
    return { sent, received: incoming.byteLength, offset: data.byteOffset, size: data.length }
  } finally {
    port1.close()
    port2.close()
  }
}

for (const engine of [chromium, firefox, webkit]) {
  test('FLOW wire and CBOR in ' + engine.name(), { timeout: 30000 }, async t => {
    const site = await serve()
    t.after(() => site.close())
    const browser = await engine.launch({
      headless: true,
      ...(engine === chromium ? { args: ['--mute-audio'] } : {}),
      ...(engine === firefox ? { firefoxUserPrefs: { 'media.volume_scale': '0.0' } } : {}),
    })
    t.after(() => browser.close())
    const page = await browser.newPage({ serviceWorkers: 'block' })
    await collectCoverage(page)
    const blocked = []
    const allowed = new Set(['/', '/wire.js', '/cbor.js'].map(path => site.url + path))
    await page.route('**/*', route => {
      const url = route.request().url()
      if (allowed.has(url)) return route.continue()
      blocked.push(url)
      return route.abort()
    })
    await page.goto(site.url)
    await page.addScriptTag({ url: site.url + '/wire.js' })
    await page.addScriptTag({ url: site.url + '/cbor.js' })
    await page.context().setOffline(true)
    await page.evaluate(checkExamples, { cbor, wire })
    assert.deepEqual(await page.evaluate(crossRealm), { value: [0xa1, 0x61, 0x78, 0x41, 7], generation: 1 })
    assert.deepEqual(await page.evaluate(storage), { size: 65_536, snapshot: true, rejected: [true, true] })
    assert.deepEqual(await page.evaluate(transfer), { sent: 0, received: 4128, offset: 32, size: 4096 })
    assert.deepEqual(blocked, [])
  })
}
