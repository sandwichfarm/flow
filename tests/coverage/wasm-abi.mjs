import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { exercise, exerciseCodec } from '../../examples/histogram/tests/abi.mjs'
import { directProcessor } from '../../web/src/wasm/direct.ts'
import { meteredProcessor } from '../../web/src/wasm/fuel.ts'

// The SDK and meter are probed independently. Injecting counters changes a
// guest's export set and binary size. Admission always sees unmodified input.
export function guest(module, observe) {
  exercise(module, observe)
  exerciseCodec(module, observe)
}

function processor(mode, api, bytes, original) {
  const size = api.meter_memory_bytes()
  if (mode === 1) return directProcessor(new WebAssembly.Instance(new WebAssembly.Module(original)), size)
  if (mode === 2) {
    const length = api.meter_program_len()
    assert.ok(length > 0 && length <= 16 * 1024 * 1024)
    const program = new Uint8Array(api.memory.buffer, api.meter_program() >>> 0, length)
    const verified = new WebAssembly.Module(program)
    assert.deepEqual(WebAssembly.Module.imports(verified), [])
    return meteredProcessor(new WebAssembly.Instance(verified), size)
  }
  return {
    maxBytes: api.meter_max_bytes(),
    call(op, payload) {
      bytes(payload.length).set(payload)
      const result = api.meter_call(op, payload.length)
      assert.ok(result >= 0)
      return bytes(result)
    },
  }
}

function transcript(guest, fixture) {
  assert.equal(guest.maxBytes, 65536)
  const call = (op, hex) => Buffer.from(guest.call(op, Buffer.from(hex, 'hex')))
  assert.equal(call(1, fixture.openHex).toString('hex'), fixture.readyHex)
  for (const block of fixture.blocks) {
    const expected = Buffer.alloc(block.outputBytes)
    for (const [index, count] of block.nonzero) expected.writeUInt32LE(count, index * 4)
    assert.deepEqual(call(3, block.workHex), expected)
  }
  assert.equal(call(5, fixture.signal.inputHex).toString('hex'), fixture.signal.outputHex)
  assert.equal(call(9, '').length, 0)
}

export function meter(module, observe) {
  const root = process.env.CARGO_TARGET_DIR ?? 'target'
  const wasm = readFileSync(resolve(root, 'wasm32-unknown-unknown/release/flow_histogram.wasm'))
  const fixture = JSON.parse(readFileSync('examples/histogram/vectors.json', 'utf8'))
  for (const mode of [0, 1, 2]) {
    const instance = new WebAssembly.Instance(module)
    const api = instance.exports
    const start = api.meter_buffer()
    const bytes = size => Buffer.from(api.memory.buffer, start, size)
    bytes(wasm.length).set(wasm)
    const length = api.meter_load(wasm.length, mode)
    assert.ok(length > 0, 'Meter admission mode ' + mode + ' returned ' + length)
    assert.deepEqual(JSON.parse(bytes(length).toString()), fixture.descriptor)
    assert.equal(api.meter_memory_bytes(), 4 * 1024 * 1024)
    transcript(processor(mode, api, bytes, wasm), fixture)
    observe(instance)
  }
}
