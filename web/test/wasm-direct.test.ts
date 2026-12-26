import assert from 'node:assert/strict'
import test from 'node:test'
import wabt from 'wabt'
import { Op, type Work } from '../src/types.ts'
import { directProcessor } from '../src/wasm/direct.ts'

const assembler = await wabt()
const size = 5 * 65536
const start = 64
const output = 147456
const inputBits = '0x00020018_00000040'
const outputBits = '0x00020018_00024000'
const native = { carrier: 'native', start: 17, count: 512, outputBytes: 4096 } as const

// Each guest call copies a byte-exact input to the disjoint output or fills a
// source result. The host can inspect both stores only in this test fixture.
function fixture({ version = '65536', region = '', before = '', after = '', input = inputBits, target = outputBits } = {}) {
  const module = assembler.parseWat('probe.wat', `(module
    (memory (export "memory") 5 5)
    (global $queries (export "queries") (mut i32) (i32.const 0))
    (global $calls (export "calls") (mut i32) (i32.const 0))
    (global $delta (mut i64) (i64.const 0))
    (func (export "flow_version") (result i32) (i32.const ${version}))
    (func (export "flow_region") (param $kind i32) (result i64)
      (global.set $queries (i32.add (global.get $queries) (i32.const 1)))
      ${region}
      (select (i64.add (global.get $delta) (i64.const ${target})) (i64.const ${input}) (local.get $kind)))
    (func (export "flow_call") (param i32) (param $length i32) (result i32)
      (local $raw i32) (local $expected i32)
      (global.set $calls (i32.add (global.get $calls) (i32.const 1)))
      ${before}
      (local.set $raw (i32.load (i32.const 80)))
      (local.set $expected (i32.load (i32.const 84)))
      (if (i32.eq (local.get $raw) (local.get $expected))
        (then (memory.copy (i32.const ${output})
          (i32.sub (i32.add (i32.const ${start}) (local.get $length)) (local.get $raw)) (local.get $raw)))
        (else (memory.fill (i32.const ${output}) (i32.const 91) (local.get $expected))))
      ${after}
      (local.get $expected)))`)
  try {
    module.validate()
    const bytes = new Uint8Array(module.toBinary({}).buffer)
    const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes))
    const processor = directProcessor(instance, size)
    const { memory, queries, calls } = instance.exports
    assert.ok(memory instanceof WebAssembly.Memory)
    assert.ok(queries instanceof WebAssembly.Global)
    assert.ok(calls instanceof WebAssembly.Global)
    return { processor, memory, queries, calls }
  } finally {
    module.destroy()
  }
}

test('A source and an insert acquire exact results, with no view into either guest region', () => {
  const { processor, memory, queries, calls } = fixture()
  assert.equal(queries.value, 4)
  const source = processor.work(native)
  assert.equal(source.buffer.byteLength, 4096)
  assert.notEqual(source.buffer, memory.buffer)
  assert.ok(source.every(byte => byte === 91))
  assert.equal(queries.value, 8)
  const samples = Uint8Array.from({ length: 4096 }, (_, index) => index & 255)
  const expected = samples.slice()
  const input = structuredClone(samples, { transfer: [samples.buffer] })
  assert.equal(samples.byteLength, 0)
  const result = processor.work({ ...native, input, meta: { rate: 17, events: [] } })
  assert.equal(result, input)
  assert.equal(queries.value, 12)
  assert.equal(calls.value, 2)
  new Uint8Array(memory.buffer).fill(0)
  assert.deepEqual(result, expected)
  assert.ok(source.every(byte => byte === 91))
  const transferred = structuredClone(result, { transfer: [result.buffer] })
  assert.equal(input.byteLength, 0)
  assert.deepEqual(transferred, expected)
})

test('Separate inputs join in declared order without surrendering the auxiliary or adjacent memory', () => {
  const { processor, memory } = fixture()
  const input = Uint8Array.of(1, 2)
  const auxiliary = Uint8Array.of(3, 4)
  new Uint8Array(memory.buffer).fill(0xfe)
  const result = processor.work({ ...native, input, auxiliary, outputBytes: 4, meta: 'v' })
  assert.deepEqual(result, Uint8Array.of(1, 2, 3, 4))
  assert.deepEqual(input, Uint8Array.of(1, 2))
  assert.deepEqual(auxiliary, Uint8Array.of(3, 4))
  assert.deepEqual(new Uint8Array(memory.buffer, start + 24, 13), Uint8Array.of(0x61, 118, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 0xfe))
  assert.equal(processor.work({ ...native, outputBytes: 0 }).byteLength, 0)
})

test('The original disjoint and bounded regions stay mandatory before and after each Work', () => {
  for (const [options, code] of [
    [{ target: inputBits }, 'overlapping-regions'],
    [{ target: '0x00020018_00024001' }, 'invalid-region'],
    [{ target: '0x00020018_0004fff8' }, 'invalid-region'],
    [{ input: '0x00000000_00000008' }, 'invalid-region'],
    [{ version: '65537' }, 'version-mismatch'],
  ] as const) assert.throws(() => fixture(options), new RegExp(code))
  const change = '(global.set $delta (i64.const 8))'
  const before = fixture({ region: '(if (i32.eq (global.get $queries) (i32.const 5)) (then ' + change + '))' })
  assert.throws(() => before.processor.work(native), /region-changed/)
  assert.equal(before.calls.value, 0)
  for (const [after, code] of [
    [change, 'region-changed'],
    ['(drop (memory.grow (i32.const 0)))', 'memory-replaced'],
    ['(return (i32.const 4095))', 'invalid-length'],
    ['(return (i32.const 131097))', 'invalid-length'],
    ['(return (i32.const -8))', 'unknown-status'],
  ]) {
    const { processor } = fixture({ before: '(i32.store (i32.const 80) (i32.const 0))', after })
    const input = new Uint8Array(4096).fill(99)
    assert.throws(() => processor.work({ ...native, input }), new RegExp(code!))
    assert.ok(input.every(byte => byte === 99))
  }
  const short = fixture({ input: '0x00000040_00000040' })
  assert.throws(() => short.processor.work({ ...native, input: new Uint8Array(41) }), /insufficient-space/)
  assert.throws(() => short.processor.call(Op.Signal, new Uint8Array(65)), /insufficient-space/)
  assert.equal(short.calls.value, 0)
})

test('A warmed native insert allocates no PCM backing and has exactly two private-memory moves', () => {
  const { memory, processor } = fixture()
  const input = new Uint8Array(4096).fill(0xab)
  const request: Work = { ...native, input, meta: 120 }
  processor.work(request)
  const Bytes = Uint8Array
  const set = Bytes.prototype.set
  const slice = Bytes.prototype.slice
  const moves: string[] = []
  const allocated: number[] = []
  const observed = new Proxy(Bytes, {
    construct(Target, args) {
      if (typeof args[0] === 'number') allocated.push(args[0])
      return Reflect.construct(Target, args)
    },
  })
  try {
    globalThis.Uint8Array = observed
    Bytes.prototype.set = function (source, offset) {
      if (source.length >= 4096) moves.push(this.buffer === memory.buffer ? 'in' : 'out')
      return set.call(this, source, offset)
    }
    Bytes.prototype.slice = function (...args) {
      moves.push('slice')
      return slice.apply(this, args)
    }
    processor.work(request)
    processor.work({ ...request, input: undefined })
  } finally {
    globalThis.Uint8Array = Bytes
    Bytes.prototype.set = set
    Bytes.prototype.slice = slice
  }
  assert.deepEqual(moves, ['in', 'out', 'out'])
  assert.deepEqual(allocated, [4096])
})
