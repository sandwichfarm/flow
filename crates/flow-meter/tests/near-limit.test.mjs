import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import wabt from 'wabt'
import { meterBase64 } from '../../../web/generated/meter.ts'

// Keep the large binary out of the repository. Eager translation must account
// for the eight cold functions even though no mailbox ever calls them.
async function largeGuest() {
  const assembler = await wabt()
  const source = readFileSync(new URL('./fixtures/copy.wat', import.meta.url), 'utf8')
  const body = '(func ' + 'call 0 '.repeat(64_000) + ')'
  const extra = '(func)' + body.repeat(8) + '(data "' + 'a'.repeat(3_100_000) + '")'
  const guest = source.replace('6 6', '512 512').replace('(module', '(module ' + extra)
  const parsed = assembler.parseWat('copy.wat', guest, { annotations: true })
  try {
    return parsed.toBinary({}).buffer
  } finally {
    parsed.destroy()
  }
}

test('the shipped meter admits a large guest and enforces the outer 64 MiB ceiling', async () => {
  const binary = await largeGuest()
  assert.ok(binary.length > 4_100_000 && binary.length <= 4 * 1024 * 1024)
  const module = new WebAssembly.Module(Buffer.from(meterBase64, 'base64'))
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  const meter = new WebAssembly.Instance(module).exports
  const offset = meter.meter_buffer()
  const staging = length => Buffer.from(meter.memory.buffer, offset, length)
  staging(binary.length).set(binary)
  assert.ok(meter.meter_load(binary.length, 0) > 0)
  assert.equal(meter.meter_memory_bytes(), 32 * 1024 * 1024)
  assert.equal(meter.meter_max_bytes(), 65536)

  // Canonical Open for test.copy/1 at 48 kHz, capacity one, 64 KiB maximum.
  const offer = Buffer.from(
    'a5647261746519bb80656d696e6f72006770726f66696c656b746573742e636f70792f31' +
    '68636170616369747901686d617842797465731a00010000', 'hex')
  staging(offer.length).set(offer)
  assert.equal(meter.meter_call(1, offer.length), 52)
  const bytes = Buffer.alloc(65536)
  for (let i = 0; i < bytes.length; i++) bytes[i] = i * 31
  const frame = staging(24 + bytes.length)
  frame.fill(0, 0, 24)
  frame.writeUInt32LE(8192, 8)
  frame.writeUInt32LE(bytes.length, 16)
  frame.writeUInt32LE(bytes.length, 20)
  frame.set(bytes, 24)
  assert.equal(meter.meter_call(3, frame.length), bytes.length)
  assert.deepEqual(staging(bytes.length), bytes)
  assert.equal(meter.meter_call(9, 0), 0)

  const pages = meter.memory.buffer.byteLength / 65536
  assert.ok(pages <= 1024)
  assert.throws(() => meter.memory.grow(1025 - pages), RangeError)
})
