import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parseStrictDocument } from '../../../web/src/strict/document.ts'
import { createInterpreter } from '../../../web/src/strict/interpreter.ts'

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const fixture = JSON.parse(read('../vectors.json'))
const { source } = parseStrictDocument(read('../index.html'))

test('strict HTML emits the same counters and ping as both Wasm guests', async t => {
  const guest = await createInterpreter(source)
  t.after(() => guest.dispose())
  assert.deepEqual(guest.description, fixture.ready.description)
  guest.call({ name: 'open', meta: fixture.offer })
  for (const { start, count, inputHex, outputBytes, nonzero } of fixture.blocks) {
    const input = Uint8Array.from(Buffer.from(inputHex, 'hex'))
    const output = new Uint8Array(outputBytes)
    guest.call({ name: 'process', meta: { start, count }, input, output })
    const expected = new Uint8Array(1024)
    for (const [pixel, n] of nonzero) new DataView(expected.buffer).setUint32(pixel * 4, n, true)
    assert.deepEqual(output, expected)
  }
  const input = new Uint8Array(65536).fill(255)
  const output = new Uint8Array(1024)
  guest.call({ name: 'process', meta: { start: 0, count: input.length }, input, output })
  assert.equal(new DataView(output.buffer).getUint32(1020, true), input.length)
  const [, signals] = guest.call({ name: 'signal', meta: 'ping' })
  assert.deepEqual(signals, [['ping']])
  guest.call({ name: 'close' })
})

test('strict HTML rejects unsupported offers, signals and work', async () => {
  for (const request of [
    { name: 'open', meta: { ...fixture.offer, config: null } },
    { name: 'open', meta: { ...fixture.offer, maxBytes: 1023 } },
    { name: 'signal', meta: 'pong' },
    { name: 'signal', meta: 'ping', input: Uint8Array.of(1) },
    { name: 'process', meta: { count: 2 }, input: Uint8Array.of(1), output: new Uint8Array(1024) },
  ]) {
    const guest = await createInterpreter(source)
    try {
      if (request.name !== 'open') guest.call({ name: 'open', meta: fixture.offer })
      assert.throws(() => guest.call(request), /FLOW script failed/)
    } finally {
      guest.dispose()
    }
  }
})
