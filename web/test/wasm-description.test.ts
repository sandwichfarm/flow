import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { readWasmDescription } from '@sandwichfarm/flow/admission'
import { prepareInterpreter } from '../src/wasm/interpreter.ts'

async function histogram() {
  const file = join(process.env.CARGO_TARGET_DIR ?? 'target', 'wasm32-unknown-unknown/release/flow_histogram.wasm')
  return new Uint8Array(await readFile(file))
}

test('build tools inspect an exact view through the public package without instantiating the guest', async t => {
  const bytes = await histogram()
  const buffer = new Uint8Array(bytes.length + 2).fill(0xff)
  buffer.set(bytes, 1)
  const construction = t.mock.method(WebAssembly, 'Instance')
  const pending = readWasmDescription(buffer.subarray(1, -1))
  buffer.fill(0)
  const info = await pending
  assert.equal(info.name, 'Histogram')
  assert.equal(info.role, 'analysis')
  assert.equal(info.profile, 'flow.histogram/1')
  assert.equal(construction.mock.callCount(), 1)
  const meter = construction.mock.calls[0]!.arguments[0]!
  const names = WebAssembly.Module.exports(meter).map(field => field.name)
  assert.ok(names.includes('meter_load'))
  assert.ok(!names.includes('flow_call'))
  const shared = await new Promise<WebAssembly.Module>((resolve, reject) => {
    const withdraw = prepareInterpreter(() => reject(new Error('withdrawn launch ran')), reject)
    withdraw()
    prepareInterpreter(resolve, reject)
  })
  assert.equal(shared, meter)
})

test('one failed launch does not invalidate the verified interpreter for the next one', async () => {
  await new Promise<void>(resolve => {
    prepareInterpreter(() => { throw new Error('worker unavailable') }, resolve)
  })
  const info = await readWasmDescription(await histogram())
  assert.equal(info.role, 'analysis')
})

test('a plausible descriptor cannot bypass static artifact validation', async () => {
  const bytes = await histogram()
  const invalid = new Uint8Array(bytes.byteLength + 1)
  invalid.set(bytes)
  await assert.rejects(readWasmDescription(invalid))
  const unsafe = new Uint8Array(new SharedArrayBuffer(bytes.byteLength))
  unsafe.set(bytes)
  await assert.rejects(readWasmDescription(unsafe), TypeError)
  await assert.rejects(readWasmDescription(new Uint8Array(4 * 1024 * 1024 + 1)), RangeError)
  // The SDK also carries a descriptor in a data segment. Change the custom section.
  const prefix = 'flow.descriptor{"abi":65536'
  const offset = Buffer.from(bytes).indexOf(prefix)
  assert.ok(offset > 0)
  bytes[offset + prefix.length - 1] = '7'.charCodeAt(0)
  await assert.rejects(readWasmDescription(bytes), /invalid-module/)
})
