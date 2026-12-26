import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { nextOrdinal } from '../src/channel.ts'
import { readDescription, readOffer, readReady } from '../src/negotiation.ts'
import { connect } from '../src/session.ts'
import { Op, type ConnectOptions, type FlowRecord, type Result } from '../src/types.ts'
import { encodeRecord, MAX_DATA_BYTES } from '../src/wire.ts'

const generation = 9
const ready = { profile: 'demo/1', minor: 0, capacity: 2, maxBytes: 32 }
const offer = { ...ready, rate: 48000 }
const work = { start: 5, count: 2, outputBytes: 1 }
const result = { op: Op.Result, id: 1, start: 5, count: 2, data: Uint8Array.of(12) }

function fixture(t: TestContext, options: Partial<ConnectOptions> = {}) {
  const { port1: local, port2: remote } = new MessageChannel()
  const answers: Result[] = []
  const signals: unknown[] = []
  const closed: string[] = []
  const session = connect(local, {
    generation, offer,
    onReady: () => undefined,
    onResult: value => answers.push(value),
    onSignal: value => signals.push(value),
    onClosed: reason => closed.push(reason),
    ...options,
  })

  t.after(() => {
    session.close()
    remote.close()
  })

  function receive(record: Omit<FlowRecord, 'generation'>, gen = generation) {
    const data = encodeRecord({ ...record, generation: gen })
    local.dispatchEvent(new MessageEvent('message', { data }))
  }

  return {
    session, local, remote, answers, signals, closed, receive,
    ready: (meta = ready) => receive({ op: Op.Ready, id: 0, meta }),
  }
}

test('negotiation accepts bounded subsets and data properties only', () => {
  const full = { ...offer, rate: 0xffff_ffff, minor: 0xffff, capacity: 256, maxBytes: MAX_DATA_BYTES, config: null }
  assert.deepEqual(readOffer(full), full)
  assert.deepEqual(readReady(ready, full), ready)
  for (const bad of [null, [], new Date(), new Uint8Array(), { ...offer, extra: true }]) {
    assert.throws(() => readOffer(bad), RangeError)
  }
  const access = Object.defineProperty({ ...offer }, 'rate', { get: () => assert.fail('getter invoked') })
  assert.throws(() => readOffer(access), RangeError)
  for (const key of ['minor', 'rate', 'capacity', 'maxBytes']) {
    for (const value of [-1, 0.1, null, '1', Infinity, 2 ** 32]) {
      assert.throws(() => readOffer({ ...offer, [key]: value }), RangeError)
    }
  }
  for (const profile of ['A/1', 'demo', 'demo/0', 'demo/01', 'demo/1\n', 'x'.repeat(127) + '/1']) {
    assert.throws(() => readOffer({ ...offer, profile }), RangeError)
  }
  for (const change of [{ rate: 0 }, { capacity: 257 }, { maxBytes: MAX_DATA_BYTES + 1 }, { minor: 65536 }]) {
    assert.throws(() => readOffer({ ...offer, ...change }), RangeError)
  }
  for (const change of [{ profile: 'other/1' }, { minor: 1 }, { maxBytes: 33 }, { capacity: 0 }, { config: true }]) {
    assert.throws(() => readReady({ ...ready, ...change }, offer), RangeError)
  }
})

test('descriptions bind the advertised profile and check UTF-8 bytes for display text', () => {
  const descriptor = { name: 'é'.repeat(64), role: '🍏'.repeat(16), profile: offer.profile, custom: 3 }
  assert.deepEqual(readDescription(descriptor, offer.profile), descriptor)
  assert.throws(() => readDescription(descriptor, 'other/1'), RangeError)
  for (const change of [
    { name: '' }, { name: ' \ufeff\n' }, { name: '\ufeff' }, { role: 'x\u0085' }, { name: '\ud800' },
    { role: 'x\u001f' }, { name: descriptor.name + 'a' }, { role: descriptor.role + 'a' }, { name: 123 },
  ]) assert.throws(() => readDescription({ ...descriptor, ...change }), RangeError)
})

test('reject invalid local options before the first transfer', t => {
  const { port1, port2 } = new MessageChannel()
  t.after(() => { port1.close(); port2.close() })
  const options = {
    generation, offer, onReady() {}, onSignal() {}, onResult() {}, onClosed() {},
  }
  for (const timeoutMs of [0, -1, NaN, 0.5, 2 ** 31]) {
    assert.throws(() => connect(port1, { ...options, timeoutMs }), RangeError)
  }
  assert.throws(() => connect(port1, { ...options, generation: 0 }), RangeError)
  assert.throws(() => connect(port1, { ...options, offer: { ...offer, maxBytes: 0 } }), RangeError)
})

test('Ready is the only activation path and local mutation cannot widen negotiated limits', t => {
  const localOffer = { ...offer }
  const p = fixture(t, {
    offer: localOffer,
    onReady(value) {
      value.capacity = 99
      value.maxBytes = MAX_DATA_BYTES
    },
  })
  const { session } = p
  localOffer.maxBytes = 1
  assert.equal(session.available, 0)
  assert.equal(session.work(work), undefined)
  assert.equal(session.signal('blocked'), false)
  p.receive({ op: Op.Ready, id: 0, meta: ready }, generation - 1)
  assert.equal(session.available, 0)
  p.ready({ ...ready, capacity: 1, maxBytes: 2 })
  assert.equal(session.available, 1)
  assert.throws(() => session.work({ ...work, input: new Uint8Array(3) }), RangeError)
  assert.throws(() => session.work({ ...work, outputBytes: 3 }), RangeError)
  assert.throws(() => session.work({ ...work, start: Number.MAX_SAFE_INTEGER }), RangeError)
  assert.throws(() => session.work({ ...work, count: 0 }), RangeError)
  assert.throws(() => session.signal(null, new Uint8Array(3)), RangeError)
  assert.throws(() => session.signal(null, new Uint8Array(new SharedArrayBuffer(1))), TypeError)
  assert.equal(session.signal('control'), true)
  assert.equal(session.work({ ...work, meta: false, outputBytes: 0 }), 2)
  p.receive({ ...result, id: 2, data: undefined })
  assert.deepEqual(p.answers[0]?.data, new Uint8Array())
  assert.equal(session.available, 1)
  p.ready()
  assert.deepEqual(p.closed, ['invalid-command'])
})

test('a session stops on unsolicited, wrong interval, wrong length, and out-of-direction records', t => {
  const invalid: [Omit<FlowRecord, 'generation'>, string][] = [
    [{ ...result, count: 1 }, 'invalid-result'],
    [{ ...result, start: 0 }, 'invalid-result'],
    [{ ...result, data: undefined }, 'invalid-result'],
    [{ ...result, data: Uint8Array.of(1, 2) }, 'invalid-result'],
    [{ ...result, id: 2 }, 'unknown-work'],
    [{ op: Op.Retired, id: 1 }, 'invalid-retirement'],
    [{ op: Op.Cancel, id: 1 }, 'invalid-command'],
    [{ op: Op.Fault, id: 12, meta: 'forged' }, 'invalid-fault'],
    [{ op: Op.Fault, id: 0, meta: 'closed' }, 'fault-closed'],
    [{ op: Op.Close, id: 0 }, 'peer-closed'],
    [{ op: Op.Signal, id: 2, meta: true }, 'invalid-signal'],
    [{ op: Op.Signal, id: 1, meta: true, data: new Uint8Array(33) }, 'invalid-signal'],
  ]
  for (const [record, reason] of invalid) {
    const p = fixture(t)
    p.ready()
    p.session.work(work)
    p.receive(record)
    assert.deepEqual(p.closed, [reason])
    assert.equal(p.session.available, 0)
    assert.deepEqual(p.answers, [])
  }
  const early = fixture(t)
  early.receive(result)
  assert.deepEqual(early.closed, ['not-ready'])
})

test('drain rejects new commands, accepts pending results, then revokes once', t => {
  const p = fixture(t)
  const { session } = p
  p.ready()
  session.work(work)
  session.work(work)
  session.drain()
  assert.equal(session.available, 0)
  assert.equal(session.work(work), undefined)
  assert.equal(session.signal('late'), false)
  assert.equal(session.cancel(3), false)
  p.receive({ ...result, id: 2 })
  assert.equal(session.cancel(2), false)
  p.receive(result)
  assert.deepEqual(p.answers.map(answer => answer.id), [1, 2])
  assert.deepEqual(p.closed, ['drained'])
  session.close()
  session.drain()
  p.receive(result)
  assert.equal(p.closed.length, 1)
  const unopened = fixture(t)
  unopened.session.drain()
  assert.deepEqual(unopened.closed, ['drained'])
})

test('revocation from a callback prevents delivery of staged answers and frees no authority', t => {
  const p = fixture(t, {
    onResult(answer) {
      p.answers.push(answer)
      p.session.close('revoked')
    },
  })
  p.ready()
  p.session.work(work)
  p.session.work(work)
  p.receive({ ...result, id: 2 })
  p.receive(result)
  assert.deepEqual(p.answers.map(answer => answer.id), [1])
  assert.deepEqual(p.closed, ['revoked'])
  assert.equal(p.session.available, 0)
})

test('application callback faults are terminal and stay local to their session', t => {
  const fail = () => { throw new Error('private application detail') }
  for (const name of ['onReady', 'onSignal', 'onResult', 'onRetired']) {
    const p = fixture(t, { [name]: fail })
    p.ready()
    if (name === 'onSignal') p.receive({ op: Op.Signal, id: 1, meta: null })
    if (name === 'onResult' || name === 'onRetired') {
      p.session.work(work)
      if (name === 'onRetired') p.session.cancel(1)
      p.receive(result)
    }
    assert.deepEqual(p.closed, ['callback-error'])
  }
})

test('host alarms expire stalled Open, Work, and cancelled jobs even during drain', { timeout: 3000 }, async t => {
  for (const phase of ['opening', 'working', 'cancelled']) {
    const stopped = new Promise<string>(onClosed => {
      const { session, ready } = fixture(t, { timeoutMs: 15, onClosed })
      if (phase !== 'opening') {
        ready()
        session.work(work)
        if (phase === 'cancelled') session.cancel(1)
        session.drain()
      }
    })
    assert.equal(await stopped, 'timeout')
  }
})

test('the monotonic deadline wins when delivery and the timer are both late', t => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const p = fixture(t, { timeoutMs: 100 })
  now = 8
  p.ready()
  now = 101
  t.mock.timers.tick(100)
  assert.equal(p.session.work(work), 1)
  now = 201
  p.receive(result)
  assert.deepEqual(p.closed, ['timeout'])
  assert.deepEqual(p.answers, [])
})

test('one alarm follows the oldest remaining reservation without extending it', t => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const p = fixture(t, { timeoutMs: 100 })
  p.ready()
  now = 30
  p.session.work(work)
  now = 50
  p.session.work(work)
  p.receive(result)
  now = 100
  t.mock.timers.tick(100)
  assert.deepEqual(p.closed, [])
  now = 150
  t.mock.timers.tick(50)
  assert.deepEqual(p.closed, ['timeout'])
})

test('control credit accounts for raw bytes, count, refill and one validated acknowledgement', t => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const p = fixture(t, { offer: { ...offer, maxBytes: MAX_DATA_BYTES } })
  p.ready({ ...ready, maxBytes: MAX_DATA_BYTES })
  const chunk = new Uint8Array(MAX_DATA_BYTES)
  assert.equal(p.session.signal('chunk', chunk), true)
  assert.equal(p.session.signal('second', chunk), false)
  p.receive({ op: Op.Signal, id: 1, meta: 'ack' })
  assert.deepEqual(p.signals, ['ack'])
  assert.equal(p.session.signal('second', chunk), true)
  now = 100
  for (let i = 0; i < 256; i++) assert.equal(p.session.signal(i), true)
  assert.equal(p.session.signal(257), false)
  now = 101
  assert.equal(p.session.signal(258), true)
  p.receive({ op: Op.Signal, id: 2, meta: 'oversized', data: new Uint8Array(256 * 1024) })
  assert.deepEqual(p.closed, ['signal-limit'])
})

test('an independently flooding peer has a finite signal window', t => {
  t.mock.method(performance, 'now', () => 0)
  const p = fixture(t)
  p.ready()
  for (let id = 1; id <= 257; id++) p.receive({ op: Op.Signal, id, meta: id })
  assert.equal(p.signals.length, 256)
  assert.deepEqual(p.closed, ['signal-limit'])
})

test('byte pressure applies even with free slots and a blocked request takes no ordinal', t => {
  const limits = { capacity: 32, maxBytes: MAX_DATA_BYTES }
  const p = fixture(t, { offer: { ...offer, ...limits } })
  p.ready({ ...ready, ...limits })
  const request = { ...work, input: new Uint8Array(MAX_DATA_BYTES), outputBytes: MAX_DATA_BYTES }
  assert.equal(p.session.work(request), 1)
  assert.equal(p.session.work(request), undefined)
  assert.equal(p.session.available, 31)
  p.receive({ ...result, data: request.input })
  assert.equal(p.session.work(request), 2)
})

test('ordinals never wrap and completed request history stays bounded', t => {
  const reasons: string[] = []
  const fail = (reason: string) => reasons.push(reason)
  assert.equal(nextOrdinal(0xffff_fffe, fail), 0xffff_ffff)
  assert.equal(nextOrdinal(0xffff_ffff, fail), 0)
  assert.deepEqual(reasons, ['ordinal-exhausted'])
  const p = fixture(t)
  p.ready()
  for (let id = 1; id <= 257; id++) {
    assert.equal(p.session.work(work), id)
    p.receive({ ...result, id })
  }
  p.receive({ ...result, id: 2 })
  assert.equal(p.session.available, 2)
  p.receive(result)
  assert.deepEqual(p.closed, ['unknown-work'])
  assert.equal(p.answers.length, 257)
})

test('invalid transports and side ports are revoked before any dispatch', { timeout: 3000 }, async t => {
  const p = fixture(t)
  const extra = new MessageChannel()
  const closed = new Promise<void>(resolve => extra.port2.addEventListener('close', () => resolve()))
  const data = encodeRecord({ op: Op.Ready, generation, id: 0, meta: ready })
  p.remote.postMessage(data, [data, extra.port1])
  await closed
  assert.deepEqual(p.closed, ['malformed-record'])
  extra.port2.close()
  const broken = fixture(t)
  broken.local.dispatchEvent(new MessageEvent('messageerror'))
  assert.deepEqual(broken.closed, ['malformed-record'])
  const noPayload = fixture(t)
  noPayload.local.dispatchEvent(new Event('messageerror'))
  assert.deepEqual(noPayload.closed, ['malformed-record'])
  const lost = fixture(t)
  lost.local.dispatchEvent(new Event('close'))
  assert.deepEqual(lost.closed, ['port-closed'])
})

test('a failing transport retires the endpoint even if final notification also fails', t => {
  const { port1, port2 } = new MessageChannel()
  t.after(() => port2.close())
  const closed: string[] = []
  t.mock.method(port1, 'postMessage', () => { throw new Error('unavailable') })
  const session = connect(port1, {
    generation, offer, onReady() {}, onSignal() {}, onResult() {}, onClosed: reason => closed.push(reason),
  })
  assert.deepEqual(closed, ['port-error'])
  assert.equal(session.available, 0)
})

test('a late callback does not expire an answer already accepted on time', t => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const p = fixture(t, {
    timeoutMs: 100,
    onResult(result) {
      p.answers.push(result)
      now = 150
    },
  })
  p.ready()
  p.session.work(work)
  p.session.work(work)
  now = 40
  p.receive({ ...result, id: 2 })
  now = 80
  p.receive(result)
  assert.deepEqual(p.closed, [])
  assert.deepEqual(p.answers.map(answer => answer.id), [1, 2])
})

test('withdrawal during a caller snapshot stops dispatch and prevents ordinal reuse', t => {
  const p = fixture(t)
  p.ready()
  const request = {
    ...work,
    get start() {
      p.session.close('withdrawn')
      return work.start
    },
  }
  assert.equal(p.session.work(request), undefined)
  assert.deepEqual(p.closed, ['withdrawn'])
  const q = fixture(t)
  q.ready()
  const withdrawing = new Proxy({}, { ownKeys() {
    q.session.close('withdrawn')
    return []
  } })
  assert.equal(q.session.signal(withdrawing), false)
  const r = fixture(t)
  r.ready()
  const recursive = new Proxy({}, { ownKeys() {
    r.session.signal('inner')
    return []
  } })
  assert.equal(r.session.work({ ...work, meta: recursive }), undefined)
  assert.equal(r.session.work(work), 2)
  assert.equal(r.session.available, 1)
})

test('the public Work contract requires an explicit start even at tick zero', t => {
  const p = fixture(t)
  p.ready()
  assert.throws(() => Reflect.apply(p.session.work, p.session, [{ count: 1, outputBytes: 1 }]), RangeError)
  assert.equal(p.session.work({ ...work, start: 0 }), 1)
})

test('option callbacks keep their receiver without gaining access to the private session snapshot', t => {
  class Observer implements ConnectOptions {
    generation = 74
    offer = { ...offer }
    ready = false
    closed = false
    onReady() { this.ready = true; this.generation++ }
    onClosed() { this.closed = true }
    onResult() {}
    onSignal() {}
  }
  const options = new Observer()
  const { port1, port2 } = new MessageChannel()
  const session = connect(port1, options)
  t.after(() => { session.close(); port2.close() })
  const data = encodeRecord({ op: Op.Ready, generation: options.generation, id: 0, meta: ready })
  port1.dispatchEvent(new MessageEvent('message', { data }))
  assert.ok(options.ready)
  const close = encodeRecord({ op: Op.Close, generation: 74, id: 0 })
  port1.dispatchEvent(new MessageEvent('message', { data: close }))
  assert.ok(options.closed)
})

test('C04 a new binding can reuse the interval without accepting a pre-seek result', t => {
  const prior = fixture(t)
  prior.ready()
  assert.equal(prior.session.work(work), 1)
  assert.equal(prior.session.cancel(1), true)
  prior.session.close('seek')
  const current = fixture(t, { generation: generation + 1 })
  current.receive({ op: Op.Ready, id: 0, meta: ready }, generation + 1)
  assert.equal(current.session.work(work), 1)
  prior.receive(result)
  current.receive(result, generation)
  assert.equal(prior.answers.length, 0)
  assert.equal(current.answers.length, 0)
  assert.equal(current.session.available, 1)
  current.receive({ ...result, data: Uint8Array.of(82) }, generation + 1)
  assert.deepEqual(current.answers.map(reply => reply.data[0]), [82])
  assert.equal(current.session.available, 2)
})

test('one local port binds once, including after final teardown', t => {
  const { port1, port2 } = new MessageChannel()
  const options = { generation, offer, onReady() {}, onSignal() {}, onResult() {}, onClosed() {} }
  const session = connect(port1, options)
  t.after(() => { session.close(); port2.close() })
  const rebind = () => connect(port1, { ...options, generation: generation + 1 })
  assert.throws(rebind, /already bound/)
  const data = encodeRecord({ op: Op.Ready, generation, id: 0, meta: ready })
  port1.dispatchEvent(new MessageEvent('message', { data }))
  assert.equal(session.available, ready.capacity)
  session.close()
  assert.throws(rebind, /already bound/)
})
