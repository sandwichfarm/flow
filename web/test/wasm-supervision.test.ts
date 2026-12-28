import assert from 'node:assert/strict'
import test from 'node:test'
import { encodeValue } from '../src/cbor.ts'
import { GuestFault } from '../src/executor.ts'
import { Op } from '../src/types.ts'
import { asExecutor, type CompiledProcessor } from '../src/wasm/mailbox.ts'
import { supervised } from '../src/wasm/supervision.ts'

const descriptor = { name: 'Probe', role: 'analysis', profile: 'lab/1' }
const ready = { profile: 'lab/1', minor: 0, capacity: 2, maxBytes: 65536 }
const offer = { ...ready, rate: 1 }
const native = { ...offer, carrier: 'native' } as const
const work = { start: 0, count: 1, outputBytes: 2, carrier: 'native' } as const

function watch(processor: CompiledProcessor) {
  const notices: string[] = []
  const adapter = supervised(processor, 100, event => notices.push(event.type))
  const guest = asExecutor(adapter, descriptor, reason => notices.push(reason))
  return { notices, guest }
}

test('Only the trusted worker negotiates native transfer and reports elapsed execution', t => {
  let time = 0
  t.mock.method(performance, 'now', () => time)
  const data = Uint8Array.of(12, 13)
  const { guest, notices } = watch({
    maxBytes: 65536,
    call(op, bytes) {
      if (op === Op.Open) {
        assert.deepEqual(bytes, encodeValue(offer))
        return encodeValue(ready)
      }
      assert.equal(op, Op.Close)
      return new Uint8Array()
    },
    work(request) {
      assert.deepEqual(request, work)
      time += 6.25
      return data
    },
  })
  assert.deepEqual(guest.open(native), { ...ready, carrier: 'native' })
  assert.deepEqual(guest.process(work), { data, elapsedMs: 6.25 })
  guest.close('closed')
  assert.deepEqual(notices, ['begin', 'end', 'begin', 'end', 'begin', 'end', 'closed'])
})

test('An absent adapter or a guest trying to select the carrier cannot activate native Work', () => {
  const old = asExecutor({ maxBytes: 65536, call: () => assert.fail() }, descriptor, () => assert.fail())
  assert.throws(() => old.open(native), /unsupported-configuration/)
  const { guest } = watch({
    maxBytes: 65536,
    call: () => encodeValue({ ...ready, carrier: 'native' }),
    work: () => assert.fail(),
  })
  assert.throws(() => guest.open(native), /Invalid FLOW negotiation/)
})

test('A delayed supervisor cannot release late native results and a coarse zero remains observable', t => {
  let time = 100
  t.mock.method(performance, 'now', () => time)
  for (const delay of [0, 99.5, 100, 100.5, -1, NaN, Infinity]) {
    time = 100
    const data = Uint8Array.of(1, 2)
    const { guest, notices } = watch({
      maxBytes: 65536,
      call: () => assert.fail(),
      work() {
        time += delay
        return data
      },
    })
    if (delay === 0 || delay === 99.5) assert.deepEqual(guest.process(work), { data, elapsedMs: delay })
    else assert.throws(() => guest.process(work), /call-timeout/)
    assert.deepEqual(notices, ['begin', 'end'])
  }
})

test('Traps and explicit faults end supervision, hide diagnostics and skip guest cleanup', () => {
  for (const [error, reason] of [
    [new GuestFault('exhaustion'), 'exhaustion'],
    [new WebAssembly.RuntimeError('private detail'), 'trap'],
    [new Error('private detail'), 'processor-error'],
  ] as const) {
    const { guest, notices } = watch({
      maxBytes: 65536,
      call: () => assert.fail(),
      work() { throw error },
    })
    assert.throws(() => guest.process(work), { message: reason })
    guest.close(reason)
    assert.deepEqual(notices, ['begin', 'end', reason])
  }
})
