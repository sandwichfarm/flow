import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { exercise, exerciseCodec } from '../../examples/histogram/tests/abi.mjs'

// The SDK and meter are probed independently. Injecting counters changes a
// guest's export set and binary size. Admission always sees unmodified input.
export function guest(module, observe) {
  exercise(module, observe)
  exerciseCodec(module, observe)
}

export function meter(module, observe) {
  const root = process.env.CARGO_TARGET_DIR ?? 'target'
  const wasm = readFileSync(resolve(root, 'wasm32-unknown-unknown/release/flow_histogram.wasm'))
  const fixture = JSON.parse(readFileSync('examples/histogram/vectors.json', 'utf8'))
  for (const direct of [0, 1]) {
    const instance = new WebAssembly.Instance(module)
    const api = instance.exports
    const start = api.meter_buffer()
    const bytes = size => Buffer.from(api.memory.buffer, start, size)
    bytes(wasm.length).set(wasm)
    const length = api.meter_load(wasm.length, direct)
    assert.ok(length > 0)
    assert.deepEqual(JSON.parse(bytes(length).toString()), fixture.descriptor)
    assert.equal(api.meter_memory_bytes(), 4 * 1024 * 1024)
    if (!direct) {
      assert.equal(api.meter_max_bytes(), 65536)
      const call = (op, hex, expected) => {
        const input = Buffer.from(hex, 'hex')
        bytes(input.length).set(input)
        const result = api.meter_call(op, input.length)
        assert.ok(result >= 0)
        assert.equal(bytes(result).toString('hex'), expected)
      }
      call(1, fixture.openHex, fixture.readyHex)
      const block = fixture.blocks.find(row => row.resultHex)
      call(3, block.workHex, block.resultHex)
      call(5, fixture.signal.inputHex, fixture.signal.outputHex)
      call(9, '', '')
    }
    observe(instance)
  }
}
