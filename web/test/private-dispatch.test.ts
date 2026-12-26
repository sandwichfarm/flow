import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { bindPort, SignalBudget } from '../src/channel.ts'
import { currentEvent, hideCurrentEvent } from '../src/event-guard.ts'
import { installGuest } from '../src/guest.ts'
import { packNative } from '../src/native.ts'
import { privateDispatch } from '../src/private-dispatch.ts'
import { Op, type FlowRecord } from '../src/types.ts'
import { encodeRecord } from '../src/wire.ts'

const generation = 7
const description = { name: 'Probe', role: 'probe', profile: 'probe/1' }
const offer = { profile: 'probe/1', rate: 48000, capacity: 1, maxBytes: 32, minor: 0, carrier: 'native' }
const open = () => encodeRecord({ op: Op.Open, generation, id: 0, meta: offer })
const work: FlowRecord = { op: Op.Work, generation, id: 1, carrier: 'native', start: 5, count: 2, outputBytes: 2 }

test('a later clock substitution cannot mint signal credit', t => {
  const descriptor = Object.getOwnPropertyDescriptor(performance, 'now')
  t.after(() => {
    if (descriptor) Object.defineProperty(performance, 'now', descriptor)
    else Reflect.deleteProperty(performance, 'now')
  })
  let time = 0
  Object.defineProperty(performance, 'now', { value: () => time, configurable: true })
  const budget = new SignalBudget(1, 1)
  assert.equal(budget.take(1), true)
  Object.defineProperty(performance, 'now', { value: () => 10_000, configurable: true })
  assert.equal(budget.take(1), false)
  time = 100
  assert.equal(budget.take(1), true)
})

test('packed Work and Signal snapshots never delegate a wire subview to the guest slice method', t => {
  const { port1, port2 } = new MessageChannel()
  t.after(() => { port1.close(); port2.close() })
  const api = installGuest(port1)
  const exposed: number[] = []
  api.define(description, {
    process({ input }) { exposed.push(input.byteOffset, input.buffer.byteLength, input[0]) },
    signal(_meta, data) { exposed.push(data.byteOffset, data.buffer.byteLength, data[0]) },
  })
  const { carrier: _carrier, ...legacy } = offer
  const records = [
    encodeRecord({ op: Op.Open, generation, id: 0, meta: legacy }),
    encodeRecord({ op: Op.Work, generation, id: 1, start: 0, count: 1, data: Uint8Array.of(5), meta: { outputBytes: 1 } }),
    encodeRecord({ op: Op.Signal, generation, id: 2, data: Uint8Array.of(7), meta: 'probe' }),
  ]
  const slice = Uint8Array.prototype.slice
  t.mock.method(Uint8Array.prototype, 'slice', function(...args) {
    assert.equal(this.byteOffset, 0)
    return Reflect.apply(slice, this, args)
  })
  for (const data of records) port1.dispatchEvent(new MessageEvent('message', { data }))
  assert.deepEqual(exposed, [0, 1, 5, 0, 1, 7])
})

test('the guarded realm removes own and inherited event accessors before freezing the global mask', () => {
  const native = { get event() { return this.value } }
  const parent = Object.create(native)
  const scope = Object.create(parent)
  scope.value = 'private'
  assert.equal(currentEvent(scope)(), 'private')
  Object.defineProperty(scope, 'event', { value: 'alias', configurable: true })
  assert.equal(currentEvent(scope)(), 'alias')
  hideCurrentEvent(scope)
  assert.equal(currentEvent(scope)(), undefined)
  assert.equal(Reflect.set(scope, 'event', {}), false)
  assert.equal(Reflect.deleteProperty(scope, 'event'), false)
  assert.equal(Object.hasOwn(native, 'event'), false)
  assert.equal(currentEvent({})(), undefined)
})

test('a protected or reappearing legacy event descriptor denies launch', t => {
  const fixed = Object.defineProperty({}, 'event', { value: 'visible', configurable: false })
  assert.throws(() => hideCurrentEvent(Object.create(fixed)), /Cannot remove/)
  const parent = {}
  const interrupted = new Proxy(Object.create(parent), {
    defineProperty(target, key, field) {
      Object.defineProperty(parent, 'event', { get() { return false } })
      return Reflect.defineProperty(target, key, field)
    },
  })
  assert.throws(() => hideCurrentEvent(interrupted), /Inherited/)
  const subject = {}
  const get = Reflect.get
  t.mock.method(Reflect, 'get', (target, key, receiver) =>
    target === subject && key === 'event' ? 'visible' : get(target, key, receiver))
  assert.throws(() => hideCurrentEvent(subject), /still visible/)
})

function tasks(t: TestContext) {
  const next: (() => void)[] = []
  const state = { now: 0, denied: false, event: false, stale: false }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'event')
  Object.defineProperty(globalThis, 'event', {
    configurable: true, get() {
      if (state.stale) throw new Error('inaccessible event')
      return state.event ? 'private' : undefined
    },
  })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'event', original)
    else Reflect.deleteProperty(globalThis, 'event')
  })
  t.mock.method(performance, 'now', () => state.now)
  t.mock.method(globalThis, 'setTimeout', (task: () => void) => {
    if (state.denied) throw new Error('scheduler unavailable')
    return next.push(task)
  })
  return {
    state, next,
    run() {
      assert.ok(next.length)
      next.shift()!()
    },
  }
}

function deferred(t: TestContext) {
  const clock = tasks(t)
  const trace: (number | string)[] = []
  const queue = privateDispatch<number>(value => trace.push(value),
    () => trace.push('revoke'), reason => trace.push(reason))
  return { ...clock, ...queue, trace }
}

test('one FIFO drain runs at most sixteen callbacks per future task in arrival order', t => {
  const q = deferred(t)
  q.state.event = true
  for (let i = 0; i < 17; i++) q.accept(i, 1)
  assert.equal(q.next.length, 1)
  assert.deepEqual(q.trace, [])
  q.state.event = false
  q.run()
  assert.deepEqual(q.trace, Array.from({ length: 16 }, (_, i) => i))
  assert.equal(q.next.length, 1)
  q.run()
  assert.equal(q.trace[16], 16)
  q.accept(17, 1)
  q.stop()
  q.accept(18, 1)
  q.reject('unexpected')
  q.run()
  assert.equal(q.trace.length, 17)
  assert.equal(q.next.length, 0)
})

for (const limit of ['records', 'bytes']) {
  test('deferred ' + limit + ' exhaustion revokes immediately and reports only after unwinding', t => {
    const q = deferred(t)
    q.state.event = true
    const count = limit === 'records' ? 256 : 1
    for (let i = 0; i < count; i++) q.accept(i, limit === 'records' ? 1 : 16 * 1024 * 1024)
    assert.deepEqual(q.trace, [])
    q.accept(900, 1)
    q.accept(901, 1)
    q.reject('extra')
    assert.deepEqual(q.trace, ['revoke'])
    q.state.event = false
    q.run()
    assert.deepEqual(q.trace, ['revoke', 'dispatch-limit'])
    assert.equal(q.next.length, 0)
  })
}

for (const condition of ['denied', 'event', 'stale']) {
  test('no callback if a safe task cannot be established because of ' + condition, t => {
    const q = deferred(t)
    q.state[condition] = true
    q.accept(1, 1)
    if (condition !== 'denied') q.run()
    assert.deepEqual(q.trace, ['revoke'])
    assert.equal(q.next.length, 0)
  })
}

test('the original arrival sets the deferred deadline, including behind a partial drain', t => {
  const q = deferred(t)
  for (let i = 0; i < 18; i++) q.accept(i, 1)
  q.state.now = 999
  q.run()
  q.state.now = 1000
  q.run()
  assert.equal(q.trace[16], 'revoke')
  q.run()
  assert.equal(q.trace[17], 'dispatch-timeout')
})

function binding(t: TestContext) {
  const clock = tasks(t)
  const { port1, port2 } = new MessageChannel()
  const trace: unknown[] = []
  const release = t.mock.method(port1, 'close')
  const channel = bindPort(port1, {
    receive(record, bytes) { trace.push([record.op, record.meta, bytes]) },
    fail(reason) { trace.push(reason) },
  }, 'deferred')
  function receive(data: unknown, ports: MessagePort[] = []) {
    port1.dispatchEvent(new MessageEvent('message', { data, ports }))
  }
  t.after(() => { channel.close(); port2.close() })
  return { ...clock, ...channel, port1, release, trace, receive }
}

test('the listener captures intrinsic event access and owns only the checked record until its task', t => {
  const q = binding(t)
  const packet = packNative({ ...work, meta: { nested: { n: 1 } } })
  const sent = new MessageEvent('message', { data: packet.body })
  for (const key of ['data', 'ports']) {
    Object.defineProperty(sent, key, { get() { assert.fail('event alias was consulted') } })
  }
  q.state.event = true
  q.port1.dispatchEvent(sent)
  assert.deepEqual(q.trace, [])
  q.state.event = false
  q.run()
  assert.deepEqual(JSON.parse(JSON.stringify(q.trace)), [[Op.Work, { nested: { n: 1 } }, packet.byteLength]])
})

test('source work cannot overbook deferred bytes by promising large output without an input', t => {
  const q = binding(t)
  for (let id = 1; id <= 4; id++) {
    q.receive(packNative({ ...work, id, outputBytes: 4 * 1024 * 1024 }).body)
  }
  assert.equal(q.release.mock.callCount(), 1)
  q.run()
  assert.deepEqual(q.trace, ['dispatch-limit'])
})

for (const condition of ['malformed', 'ports', 'messageerror', 'close', 'decode']) {
  test('deferred ' + condition + ' never enters a guest in a private message event', t => {
    const q = binding(t)
    const extra = new MessageChannel()
    t.after(() => { extra.port1.close(); extra.port2.close() })
    q.state.event = true
    if (condition !== 'decode') q.receive(open())
    if (condition === 'malformed') q.receive({ invalid: true })
    if (condition === 'ports') q.receive(open(), [extra.port1])
    if (condition === 'messageerror') q.port1.dispatchEvent(new MessageEvent('messageerror'))
    if (condition === 'close') q.port1.dispatchEvent(new Event('close'))
    if (condition === 'decode') q.receive(new ArrayBuffer(3))
    q.state.event = false
    if (condition === 'decode') q.run()
    assert.equal(q.release.mock.callCount(), 1)
    assert.equal(q.send(open()), false)
    assert.deepEqual(q.trace, [])
    q.run()
    assert.deepEqual(q.trace, [condition === 'close' ? 'port-closed' : 'malformed-record'])
  })
}

test('deferred Open, stale Work, native Work, Signal and guest cleanup use the same safe task', t => {
  const clock = tasks(t)
  const { port1, port2 } = new MessageChannel()
  t.after(() => { port1.close(); port2.close() })
  const trace: string[] = []
  const api = installGuest(port1, reason => trace.push(reason), 'deferred')
  const send = (data: unknown) => port1.dispatchEvent(new MessageEvent('message', { data }))
  api.define(description, {
    open() { trace.push('open') },
    process() { trace.push('work') },
    signal() { trace.push('signal') },
    close() { trace.push('cleanup') },
  })
  clock.state.event = true
  send(open())
  send(packNative({ ...work, generation: generation + 1 }).body)
  send(packNative(work).body)
  send(encodeRecord({ op: Op.Signal, generation, id: 2, meta: 'probe' }))
  send(encodeRecord({ op: Op.Close, generation, id: 0 }))
  send(packNative(work).body)
  assert.deepEqual(trace, [])
  clock.state.event = false
  clock.run()
  assert.deepEqual(trace, ['open', 'work', 'signal', 'cleanup', 'closed'])
})
