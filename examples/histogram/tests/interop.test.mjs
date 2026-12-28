import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { resolve } from 'node:path'
import wabtLoader from 'wabt'
import { exercise, exerciseCodec } from './abi.mjs'

const read = path => readFileSync(new URL(path, import.meta.url))

function checkModule(bytes) {
  const module = new WebAssembly.Module(bytes)
  const names = WebAssembly.Module.exports(module)
    .filter(({ name, kind }) => kind !== 'global' || !['__heap_base', '__data_end'].includes(name))
    .map(({ name }) => name).sort()
  assert.deepEqual(names, ['flow_call', 'flow_region', 'flow_version', 'memory'])
  exercise(module)
  const a = new WebAssembly.Instance(module).exports
  const b = new WebAssembly.Instance(module).exports
  assert.notEqual(a.memory.buffer, b.memory.buffer)
  assert.throws(() => a.memory.grow(1), RangeError)
  assert.equal(a.flow_call(9, 0), 0)
  assert.equal(b.flow_version(), 65536)
  return module
}

test('standalone host runs the hand-written WAT guest', async () => {
  const wabt = await wabtLoader()
  const source = read('../../wat/histogram.wat').toString()
  const guest = wabt.parseWat('histogram.wat', source, { annotations: true })
  try {
    guest.validate()
    checkModule(guest.toBinary({}).buffer)
  } finally {
    guest.destroy()
  }
})

test('standalone host runs the Rust SDK guest and shared CBOR vectors', () => {
  const target = resolve(import.meta.dirname, '../../..', process.env.CARGO_TARGET_DIR ?? 'target')
  const bytes = readFileSync(resolve(target, 'wasm32-unknown-unknown/release/flow_histogram.wasm'))
  exerciseCodec(checkModule(bytes))
})
