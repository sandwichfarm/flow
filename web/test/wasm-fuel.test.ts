import assert from 'node:assert/strict'
import test from 'node:test'
import wabt from 'wabt'
import { Op } from '../src/types.ts'
import { meteredProcessor } from '../src/wasm/fuel.ts'

const assembler = await wabt()
const size = 5 * 65536
const global = '(global $fuel (export "__flow_fuel") (mut i64) (i64.const 0))'

// Simulate the verifier's output to inspect the host counter directly. The
// processor-facing API never hands an original guest access to this global.
function instrumented({ readCost = 5, callCost = 9, finish = '', guard = true } = {}) {
  const trap = '(if (i64.lt_s (global.get $fuel) (i64.const 0)) (then unreachable))'
  const instance = compile(`(module
    (memory (export "memory") 5 5)
    ${global}
    (func $charge (param $units i64)
      (global.set $fuel (i64.sub (global.get $fuel) (local.get $units)))
      ${guard ? trap : ''})
    (func (export "flow_version") (result i32)
      (call $charge (i64.const 37))
      (i32.const 65536))
    (func (export "flow_region") (param $kind i32) (result i64)
      (call $charge (i64.const ${readCost}))
      (select (i64.const 0x00020018_00024000) (i64.const 0x00020018_00000000) (local.get $kind)))
    (func (export "flow_call") (param i32 i32) (result i32)
      (call $charge (i64.const ${callCost}))
      ${finish}
      (i32.const 0)))`)
  const counter = instance.exports.__flow_fuel
  assert.ok(counter instanceof WebAssembly.Global)
  return { counter, processor: meteredProcessor(instance, size) }
}

function compile(source: string) {
  const program = assembler.parseWat('fuel.wat', source)
  try {
    program.validate()
    const bytes = new Uint8Array(program.toBinary({}).buffer)
    return new WebAssembly.Instance(new WebAssembly.Module(bytes))
  } finally {
    program.destroy()
  }
}

test('Reject an absent, incompatible or immutable private fuel counter before entry', () => {
  const missing = compile('(module)')
  const wrong = compile('(module (global (export "__flow_fuel") (mut i32) (i32.const 0)))')
  const immutable = compile('(module (global (export "__flow_fuel") i64 (i64.const 0)))')
  assert.throws(() => meteredProcessor(missing, size), /invalid-meter/)
  assert.throws(() => meteredProcessor(wrong, size), /invalid-meter/)
  assert.throws(() => meteredProcessor(immutable, size), TypeError)
})

test('Admission, control calls and Work use independent bounded allowances', () => {
  const { counter, processor } = instrumented()
  assert.equal(counter.value, 1_000_000n - 37n - 20n)
  const packet = new Uint8Array(32).subarray(3, 27)
  const header = new DataView(packet.buffer, packet.byteOffset)
  for (const [count, allowance] of [
    [1, 8_000_000n], [333, 8_000_000n], [334, 8_016_000n], [512, 12_288_000n],
    [1024, 24_576_000n], [4000, 96_000_000n], [4001, 96_000_000n], [0xffff_ffff, 96_000_000n],
  ] as const) {
    header.setUint32(8, count, true)
    processor.call(Op.Work, packet)
    assert.equal(counter.value, allowance - 29n)
    processor.work({ start: 0, count, outputBytes: 0, carrier: 'native' })
    assert.equal(counter.value, allowance - 29n)
  }
  for (const op of [Op.Open, Op.Signal, Op.Close] as const) {
    processor.call(op, packet)
    assert.equal(counter.value, 8_000_000n - 29n)
  }
})

test('Both admission and final region validation spend the same fuel as the enclosing call', () => {
  assert.throws(() => instrumented({ readCost: 250_000 }), /exhaustion/)
  const exact = instrumented({ callCost: 7_999_980 })
  exact.processor.call(Op.Open, new Uint8Array())
  assert.equal(exact.counter.value, 0n)
  const past = instrumented({ callCost: 7_999_981 })
  assert.throws(() => past.processor.call(Op.Open, new Uint8Array()), /exhaustion/)
  const native = { start: 42, count: 512, outputBytes: 0, carrier: 'native' } as const
  const full = instrumented({ callCost: 12_287_980 })
  full.processor.work(native)
  assert.equal(full.counter.value, 0n)
  const exhausted = instrumented({ callCost: 12_287_981 })
  assert.throws(() => exhausted.processor.work(native), /exhaustion/)
  assert.equal(exhausted.counter.value, -1n)
})

test('Trap classification follows the private counter and a negative balance never succeeds', () => {
  const trap = instrumented({ finish: 'unreachable' })
  assert.throws(() => trap.processor.call(Op.Signal, new Uint8Array()), WebAssembly.RuntimeError)
  const unguarded = instrumented({ callCost: 8_000_000, guard: false })
  assert.throws(() => unguarded.processor.call(Op.Work, new Uint8Array(24)), /exhaustion/)
  const exhausted = instrumented({ callCost: 8_000_000 })
  assert.throws(() => exhausted.processor.call(Op.Signal, new Uint8Array()), /exhaustion/)
})
