import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { readOffer, readReady } from '../src/negotiation.ts'
import { Reservations } from '../src/reservations.ts'
import { connect } from '../src/session.ts'
import { Op, type ConnectOptions, type Result } from '../src/types.ts'
import { decodeRecord, encodeRecord } from '../src/wire.ts'

const generation = 74
const native = { profile: 'image.filter/1', minor: 0, capacity: 4, maxBytes: 32, carrier: 'native' } as const
const offer = { ...native, rate: 30 }
const work = { start: 17, count: 2, outputBytes: 1 }
const limit = 16 * 1024 * 1024

// A peer that has no dependency on the native serializer or the guest SDK.
function answer(id: number, patch: Record<string, unknown> = {}) {
  return {
    op: Op.Result, generation, id, start: 17, count: 2, outputBytes: undefined, elapsedMs: 1.5,
    data: Uint8Array.of(id).buffer, auxiliary: undefined, meta: { ok: true }, signals: undefined,
    receipt: undefined, ...patch,
  }
}

function control(id: number, patch = {}) {
  return encodeRecord({ op: Op.Signal, generation, id, meta: 'event-' + id, ...patch })
}

function fixture(t: TestContext, overrides: Partial<ConnectOptions> = {}) {
  const { port1: local, port2: peer } = new MessageChannel()
  const answers: Result[] = []
  const signals: unknown[] = []
  const closed: string[] = []
  const retired: [number, unknown][] = []
  const session = connect(local, {
    generation, offer,
    onReady() {},
    onResult: result => answers.push(result),
    onRetired: (id, context) => retired.push([id, context]),
    onSignal: value => signals.push(value),
    onClosed: reason => closed.push(reason),
    ...overrides,
  })
  t.after(() => {
    session.close()
    peer.close()
  })

  function receive(data: unknown) {
    local.dispatchEvent(new MessageEvent('message', { data }))
  }

  function ready(meta: unknown = native) {
    receive(encodeRecord({ op: Op.Ready, generation, id: 0, meta }))
  }
  return { session, receive, ready, local, peer, answers, signals, closed, retired }
}

test('native carriers must be requested, negotiated explicitly and within the common staging allowance', t => {
  const packed = { profile: native.profile, minor: 0, capacity: 4, maxBytes: 32 }
  for (const carrier of ['packed', 'other', 0, false, undefined]) {
    assert.throws(() => readOffer({ ...offer, carrier }), RangeError)
    assert.throws(() => readReady({ ...native, carrier }, offer), RangeError)
  }
  assert.throws(() => readReady(native, { ...packed, rate: 30 }), RangeError)
  assert.throws(() => readReady({ ...packed, carrier: undefined }, { ...packed, rate: 30 }), RangeError)
  for (const capacity of [52, 256]) {
    const p = fixture(t, { offer: { ...offer, capacity } })
    p.ready({ ...native, capacity })
    assert.deepEqual(p.closed, ['invalid-ready'])
  }
  const rejected = fixture(t)
  rejected.ready(packed)
  assert.deepEqual(rejected.closed, ['invalid-ready'])
  const old = fixture(t, { offer: { ...packed, rate: 30 } })
  old.ready(packed)
  for (const extra of [{ carrier: 'native' as const }, { auxiliary: new Uint8Array(0) }, { moveInput: true }]) {
    assert.throws(() => old.session.work({ ...work, ...extra }), RangeError)
  }
  assert.equal(old.session.work(work), 1)
  old.receive(answer(1))
  assert.deepEqual(old.closed, ['invalid-result'])
})

test('the 51st native reservation fits, a 52nd cannot steal its slot or transfer its backing', t => {
  const p = fixture(t, { offer: { ...offer, capacity: 256 } })
  p.ready({ ...native, capacity: 51 })
  for (let id = 1; id <= 51; id++) assert.equal(p.session.work(work), id)
  const input = Uint8Array.of(42)
  assert.equal(p.session.work({ ...work, input, moveInput: true }), undefined)
  assert.equal(input.byteLength, 1)
  assert.equal(p.session.available, 0)
  for (let id = 51; id >= 2; id--) p.receive(answer(id))
  assert.equal(p.session.available, 0)
  assert.deepEqual(p.answers, [])
  p.receive(answer(1))
  assert.equal(p.session.available, 51)
  assert.equal(p.session.work({ ...work, input, moveInput: true }), 52)
  assert.equal(input.byteLength, 0)
  assert.deepEqual(p.answers.map(result => result.id), Array.from({ length: 51 }, (_, i) => i + 1))
})

test('a bounded free list recycles in place after non-sequential release without ordinal aliasing', () => {
  const pool = new Reservations()
  pool.open(3)
  const first = pool.take(1)!
  const second = pool.take(2)!
  const third = pool.take(3)!
  first.id = 1
  second.id = 4
  third.id = 7
  second.context = {}
  second.cancelled = true
  second.receipt = true
  second.result = { id: 4, ...work, data: Uint8Array.of(4) }
  assert.equal(pool.take(1), undefined)
  assert.equal(pool.remaining, limit - 6)
  pool.release(second)
  assert.equal(pool.get(1), first)
  assert.equal(pool.get(4), undefined)
  assert.equal(pool.get(7), third)
  assert.equal(pool.take(limit - 3), undefined)
  const rebound = pool.take(limit - 4)!
  assert.equal(rebound, second)
  assert.equal(rebound.result, undefined)
  assert.equal(rebound.context, undefined)
  assert.equal(rebound.cancelled, false)
  assert.equal(rebound.receipt, false)
  assert.equal(pool.remaining, 0)
  rebound.id = 10
  pool.release(rebound)
  pool.release(first)
  for (let id = 11; id < 1000; id++) {
    const job = pool.take(4)!
    assert.equal(job, first)
    job.id = id
    pool.release(job)
  }
  assert.equal(pool.completed.has(10), false)
  assert.equal(pool.completed.has(744), true)
  assert.equal(pool.completed.has(743), false)
  pool.release(third)
  assert.equal(pool.remaining, limit)
})

test('one-byte boundaries include retained evidence, metadata and both planes, even during cancellation', t => {
  for (const difference of [-1, 0, 1]) {
    const p = fixture(t)
    p.ready()
    const input = Uint8Array.of(1, 2)
    const auxiliary = Uint8Array.of(3, 4)
    // 128 framing + 9 scalar + 4 raw input + 1 promised output.
    const request = { ...work, input, auxiliary, moveInput: true, moveAuxiliary: true, meta: 10,
      retainedBytes: limit - 142 + difference }
    assert.equal(p.session.work(request), difference > 0 ? undefined : 1)
    if (difference > 0) {
      assert.equal(input.byteLength + auxiliary.byteLength, 4)
      assert.equal(p.session.work(work), 1)
      continue
    }
    assert.equal(input.byteLength + auxiliary.byteLength, 0)
    assert.equal(p.session.cancel(1), true)
    assert.equal(p.session.work(work), undefined)
    p.receive(answer(1))
    p.receive(answer(1))
    assert.deepEqual(p.retired, [[1, undefined]])
    assert.equal(p.session.work(work), 2)
  }
})

test('invalid span totals and credit cannot take an ordinal or detach a donor', t => {
  const p = fixture(t)
  p.ready()
  const input = new Uint8Array(28)
  const request = { ...work, input, moveInput: true }
  for (const retainedBytes of [-1, NaN, 0.1, 2 ** 53]) {
    assert.throws(() => p.session.work({ ...request, retainedBytes }), RangeError)
  }
  assert.throws(() => p.session.work({ ...request, auxiliary: new Uint8Array(5) }), RangeError)
  assert.throws(() => p.session.work({ ...request, outputBytes: -1 }), RangeError)
  assert.equal(p.session.work({ ...request, retainedBytes: limit }), undefined)
  assert.equal(input.byteLength, 28)
  assert.equal(p.session.work({ ...request, auxiliary: new Uint8Array(4) }), 1)
  assert.equal(input.byteLength, 0)
  p.receive(encodeRecord({ op: Op.Result, generation, id: 1, start: 17, count: 2, data: Uint8Array.of(1) }))
  assert.deepEqual(p.closed, ['invalid-result'])
})

test('native Work keeps host context private and snapshots borrowed storage before returning', { timeout: 3000 }, async t => {
  const p = fixture(t)
  p.ready()
  const received = new Promise<Record<string, unknown>>(resolve => {
    p.peer.onmessage = ({ data }) => {
      if (!(data instanceof ArrayBuffer)) resolve(data)
    }
  })
  const input = Uint8Array.of(3, 4)
  const auxiliary = Uint8Array.of(8)
  const context = { private() {}, witness: Uint8Array.of(21) }
  const meta = { events: [{ tick: 17 }] }
  assert.equal(p.session.work({ ...work, input, auxiliary, moveAuxiliary: true, meta, context, retainedBytes: 1 }), 1)
  input[0] = 23
  meta.events[0]!.tick = 1
  assert.equal(auxiliary.byteLength, 0)
  const body = await received
  assert.equal(body.op, 3)
  assert.equal(body.id, 1)
  assert.equal(body.generation, generation)
  assert.ok(body.data instanceof ArrayBuffer && body.auxiliary instanceof ArrayBuffer)
  assert.deepEqual(new Uint8Array(body.data), Uint8Array.of(3, 4))
  assert.deepEqual(new Uint8Array(body.auxiliary), Uint8Array.of(8))
  assert.deepEqual(body.meta, { events: [{ tick: 17 }] })
  for (const key of ['context', 'retainedBytes', 'moveInput', 'moveAuxiliary']) assert.ok(!(key in body))
  p.receive(answer(1))
  assert.equal(p.answers[0]!.context, context)
  assert.equal(p.answers[0]!.elapsedMs, 1.5)
})

test('interleaved control ordinals, late suppression and staged duplicates are distinct', t => {
  const observed: number[] = []
  const p = fixture(t, { validateResult(value) { observed.push(value.id); return true } })
  p.ready()
  assert.equal(p.session.work(work), 1)
  for (let n = 0; n < 3; n++) assert.ok(p.session.signal(n))
  const key = {}
  assert.equal(p.session.work({ ...work, context: key }), 5)
  p.receive(answer(5, { signals: [control(1)] }))
  p.receive(answer(5, { signals: [control(1)] }))
  assert.equal(p.session.cancel(5), true)
  assert.equal(p.session.cancel(5), false)
  p.receive(control(2))
  assert.deepEqual(p.signals, [])
  p.receive(answer(1))
  assert.deepEqual(p.answers.map(r => r.id), [1])
  assert.deepEqual(observed, [5, 1])
  assert.deepEqual(p.retired, [[5, key]])
  assert.deepEqual(p.signals, ['event-2'])
  assert.equal(p.session.available, 4)
})

test('F03 checks the exact native payload before the profile observes a result', t => {
  for (const size of [4095, 4096, 4097]) {
    let checks = 0
    const p = fixture(t, {
      offer: { ...offer, maxBytes: 8192 },
      validateResult() { checks++; return true },
    })
    p.ready({ ...native, maxBytes: 8192 })
    assert.equal(p.session.work({ ...work, outputBytes: 4096 }), 1)
    const data = new ArrayBuffer(size)
    p.receive(answer(1, { data, meta: undefined }))
    const exact = size === 4096
    assert.equal(checks, exact ? 1 : 0)
    assert.deepEqual(p.closed, exact ? [] : ['invalid-result'])
    assert.deepEqual(p.answers.map(result => result.data.byteLength), exact ? [4096] : [])
    if (exact) assert.equal(p.answers[0]!.data.buffer, data)
  }
})

test('a stale generation cannot keep a current reservation alive past its deadline', t => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const p = fixture(t, { timeoutMs: 100 })
  p.ready()
  p.session.work(work)
  p.receive(answer(1, { generation: generation - 1 }))
  assert.equal(p.session.available, 3)
  now = 100
  p.receive(answer(1, { generation: generation - 1 }))
  assert.deepEqual(p.closed, ['timeout'])
  assert.deepEqual(p.answers, [])
})

test('a nested control takes the ordinal before admission and never borrows the outer donor', t => {
  const p = fixture(t)
  p.ready()
  const input = Uint8Array.of(12)
  const meta = new Proxy({}, { ownKeys() {
    p.session.signal('inner')
    return []
  } })
  assert.equal(p.session.work({ ...work, input, moveInput: true, meta }), undefined)
  assert.equal(input.byteLength, 1)
  assert.equal(p.session.available, 4)
  assert.equal(p.session.work({ ...work, input, moveInput: true }), 2)
  assert.equal(input.byteLength, 0)
})

test('cancelled output still undergoes complete validation, with no side effects on failure', t => {
  const seen: unknown[] = []
  const witness = Uint8Array.of(0)
  const p = fixture(t, { validateResult(result) {
    seen.push(result.context, result.signals?.[0]?.meta)
    return result.data[0] === witness[0]
  } })
  p.ready()
  assert.equal(p.session.work({ ...work, context: witness, retainedBytes: 1 }), 1)
  assert.equal(p.session.cancel(1), true)
  p.receive(answer(1, { signals: [control(1)] }))
  assert.deepEqual(seen, [witness, 'event-1'])
  assert.deepEqual(p.closed, ['invalid-result'])
  assert.deepEqual([p.answers, p.signals, p.retired], [[], [], []])
})

test('a failed validation, withdrawn session or forged nested reply cannot publish effects', t => {
  for (const action of ['throw', 'close', 'nested']) {
    const p = fixture(t, { validateResult() {
      if (action === 'throw') throw new Error('private')
      if (action === 'close') p.session.close('revoked')
      else p.receive(answer(1))
      return true
    } })
    p.ready()
    p.session.work(work)
    p.receive(answer(1, { signals: [control(1)] }))
    assert.deepEqual(p.closed, [action === 'throw' ? 'invalid-result' : action === 'close' ? 'revoked' : 'reentrant-command'])
    assert.deepEqual([p.answers, p.signals, p.retired], [[], [], []])
  }
})

test('reject malformed or over-budget effect batches before the profile observes any part', t => {
  for (const signals of [
    [control(1), control(3)],
    [control(1, { generation: generation - 1 })],
    [control(1, { data: new Uint8Array(33) })],
    [encodeRecord({ op: Op.Close, id: 0, generation })],
    [new ArrayBuffer(32)],
  ]) {
    let seen = false
    const p = fixture(t, { validateResult() { seen = true; return true } })
    p.ready()
    p.session.work(work)
    p.receive(answer(1, { signals }))
    assert.equal(seen, false)
    assert.deepEqual(p.closed, ['invalid-result'])
    assert.deepEqual([p.answers, p.signals], [[], []])
  }
  t.mock.method(performance, 'now', () => 0)
  const exhausted = fixture(t)
  exhausted.ready()
  exhausted.session.work(work)
  for (let id = 1; id <= 256; id++) exhausted.receive(control(id))
  exhausted.receive(answer(1, { signals: [control(257)] }))
  assert.deepEqual(exhausted.closed, ['invalid-result'])
})

test('revocation, expiry or acknowledgement after an earlier callback cannot release a staged answer', t => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  for (const action of ['cancel', 'close', 'expire']) {
    const p = fixture(t, { timeoutMs: 10, onResult(result) {
      p.answers.push(result)
      if (action === 'cancel') assert.equal(p.session.cancel(2), true)
      if (action === 'close') p.session.close('revoked')
      if (action === 'expire') now += 10
    } })
    p.ready()
    p.session.work(work)
    p.session.work(work)
    p.receive(answer(2, { signals: [control(1)], receipt: true }))
    p.receive(answer(1))
    assert.deepEqual(p.answers.map(r => r.id), [1])
    assert.deepEqual(p.signals, [])
    assert.deepEqual(p.closed, action === 'cancel' ? [] : [action === 'close' ? 'revoked' : 'timeout'])
    if (action === 'cancel') assert.deepEqual(p.retired, [[2, undefined]])
  }
})

test('profile validation counts against the deadline and a late host receipt cannot approve a display', t => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const p = fixture(t, { timeoutMs: 10, validateResult() { now = 11; return true } })
  p.ready()
  p.session.work(work)
  p.receive(answer(1, { receipt: true }))
  assert.deepEqual(p.closed, ['timeout'])
  assert.deepEqual(p.answers, [])
})

test('a suppressed display waiting behind a prior job gets one negative receipt', { timeout: 3000 }, async t => {
  const p = fixture(t)
  p.ready()
  const observed: number[] = []
  const commands = new Promise<void>(resolve => {
    p.peer.onmessage = ({ data }) => {
      if (!(data instanceof ArrayBuffer)) return
      const { op, id } = decodeRecord(data)
      if (op === Op.Cancel) observed.push(id)
      if (op === Op.Close) resolve()
    }
  })
  p.session.work(work)
  p.session.work(work)
  p.receive(answer(2, { receipt: true }))
  assert.equal(p.session.cancel(2), true)
  assert.equal(p.session.cancel(2), false)
  p.session.drain()
  p.receive(answer(1))
  await commands
  assert.deepEqual(observed, [2])
  assert.deepEqual(p.closed, ['drained'])
})

test('standalone controls cannot overtake preceding staged effects across two holes', t => {
  const trace: unknown[] = []
  const p = fixture(t, {
    onResult(result) {
      for (const effect of result.signals ?? []) trace.push(effect.meta)
      trace.push(result.id)
      if (result.id === 4) p.session.drain()
    },
    onSignal(meta) { trace.push(meta) },
  })
  p.ready()
  for (let id = 1; id <= 4; id++) assert.equal(p.session.work(work), id)
  p.receive(answer(2, { signals: [control(1)] }))
  p.receive(control(2))
  p.receive(answer(4, { signals: [control(3)] }))
  p.receive(control(4))
  assert.deepEqual(trace, [])
  p.receive(answer(1))
  assert.deepEqual(trace, [1, 'event-1', 2, 'event-2'])
  p.receive(answer(3))
  assert.deepEqual(trace, [1, 'event-1', 2, 'event-2', 3, 'event-3', 4, 'event-4'])
  assert.deepEqual(p.closed, ['drained'])
})

test('contradictory guest effect order ends a stateful session without publishing', t => {
  const p = fixture(t)
  p.ready()
  p.session.work(work)
  p.session.work(work)
  p.receive(answer(2, { signals: [control(1)] }))
  p.receive(control(2))
  p.receive(answer(1, { signals: [control(3)] }))
  assert.deepEqual(p.closed, ['invalid-effect-order'])
  assert.deepEqual([p.answers, p.signals], [[], []])
})

test('deferred controls recheck liveness after every host callback', t => {
  const p = fixture(t, {
    onSignal(meta) { p.signals.push(meta); p.session.close('revoked') },
  })
  p.ready()
  p.session.work(work)
  p.session.work(work)
  p.receive(answer(2, { signals: [control(1)] }))
  p.receive(control(2))
  p.receive(control(3))
  assert.deepEqual(p.signals, [])
  p.receive(answer(1))
  assert.deepEqual(p.signals, ['event-2'])
  assert.deepEqual(p.closed, ['revoked'])
})

test('control holds charge the whole 1 MiB backing and 256 records independently of rate refill', t => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const maxBytes = 262144
  const full = new Uint8Array(maxBytes - 40)
  for (const dimension of ['bytes', 'count']) {
    for (const excess of [false, true]) {
      const p = fixture(t, { offer: { ...offer, maxBytes } })
      p.ready({ ...native, maxBytes })
      p.session.work(work)
      p.session.work(work)
      p.receive(answer(2, { signals: [control(1)] }))
      const count = dimension === 'bytes' ? 4 : 256
      for (let i = 0; i < count; i++) {
        if (i % 64 === 0) now += 101
        const packet = control(i + 2, { meta: 1, data: dimension === 'bytes' ? full : undefined })
        if (dimension === 'bytes') assert.equal(packet.byteLength, maxBytes)
        p.receive(packet)
      }
      assert.deepEqual(p.signals, [])
      assert.deepEqual(p.closed, [])
      if (excess) {
        now += 101
        p.receive(control(count + 2))
        assert.deepEqual(p.closed, ['signal-limit'])
        assert.deepEqual(p.signals, [])
      } else {
        p.receive(answer(1))
        assert.equal(p.signals.length, count)
        assert.deepEqual(p.closed, [])
      }
    }
  }
})
