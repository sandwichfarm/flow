import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import vectors from '../../vectors/session.json' with { type: 'json' }
import { installControlledGuest, installGuest } from '../src/guest.ts'
import { connect } from '../src/session.ts'
import { Op, type Callbacks, type FlowRecord, type Ready, type Result } from '../src/types.ts'
import { encodeRecord } from '../src/wire.ts'

const generation = 14
const profile = 'demo.counter/1'
const description = { profile, name: 'Counter', role: 'counter' }
const offer = { profile, rate: 30, minor: 2, maxBytes: 32, capacity: 2 }
const work = { op: Op.Work, id: 1, start: 5, count: 2, meta: { outputBytes: 1 } }

function guest(t: TestContext) {
  const { port1: local, port2: remote } = new MessageChannel()
  const closed: string[] = []
  const api = installGuest(local, reason => closed.push(reason))
  t.after(() => { local.close(); remote.close() })
  function receive(record: Omit<FlowRecord, 'generation'>, gen = generation) {
    const data = encodeRecord({ ...record, generation: gen })
    local.dispatchEvent(new MessageEvent('message', { data }))
  }
  return {
    api, local, remote, closed, receive,
    open: (meta: unknown = offer) => receive({ op: Op.Open, id: 0, meta }),
    define: (changes: Partial<Callbacks> = {}) => api.define(description, { process() {}, ...changes }),
  }
}

for (const order of ['definition first', 'Open first']) {
  test('private MessageChannel interop with ' + order, { timeout: 3000 }, async t => {
    const p = guest(t)
    const trace: unknown[] = []
    const published: Ready[] = []
    const observed: Result[] = []
    const barriers: boolean[] = []
    const guestData = Uint8Array.of(0, 5, 6, 0)
    const hostData = Uint8Array.of(90, 7, 8, 99)
    const registration = { ...description }
    const callbacks: Callbacks = {
      open(selected) {
        trace.push(['open', selected.rate, selected.config])
        selected.capacity = 127
        selected.maxBytes = 99999
        barriers.push(p.api.signal('hello', guestData.subarray(1, 3)))
        guestData.fill(0)
      },
      signal(meta, data) {
        trace.push(['control', meta, data?.buffer.byteLength])
        barriers.push(p.api.signal('ack', data))
        data?.fill(0)
      },
      process(block) {
        trace.push(['work', block.meta, block.input.buffer.byteLength, block.start, block.count])
        block.output.set(block.input)
        queueMicrotask(() => block.output.fill(255))
        return { sum: block.output.reduce((a, b) => a + b, 0) }
      },
      close() { trace.push('cleanup') },
    }
    assert.ok(Object.isFrozen(p.api))
    assert.equal(p.api.signal('early'), false)
    const opened = new Promise<void>(resolve => {
      p.local.addEventListener('message', () => resolve(), { once: true })
    })
    if (order === 'definition first') p.api.define(registration, callbacks)
    const finished = new Promise<void>(resolve => {
      p.local.addEventListener('close', () => resolve(), { once: true })
    })
    const session = connect(p.remote, {
      generation, offer: { ...offer, config: 'seed' },
      onReady(value) {
        published.push(value)
        trace.push('ready')
        barriers.push(session.signal('change', hostData.subarray(1, 3)))
        const id = session.work({ start: 3, count: 1, outputBytes: 2, input: hostData.subarray(1, 3), meta: 7 })
        barriers.push(id === 2)
        hostData.fill(0)
      },
      onSignal(meta, data) {
        trace.push([meta, ...data ?? []])
      },
      onResult(result) {
        observed.push(result)
        session.drain()
      },
      onClosed(reason) { trace.push(reason) },
    })
    if (order === 'Open first') {
      await opened
      assert.equal(session.available, 0)
      p.api.define(registration, callbacks)
    }
    registration.name = 'replaced'
    callbacks.process = () => assert.fail('callbacks changed after definition')
    await finished
    assert.deepEqual(p.closed, ['closed'])
    assert.equal(p.api.signal('late'), false)
    assert.deepEqual(barriers, [true, true, true, true])
    assert.deepEqual(published, [{ profile, capacity: 2, maxBytes: 32, minor: 0, description }])
    assert.deepEqual(structuredClone(observed), [
      { id: 2, start: 3, count: 1, data: Uint8Array.of(7, 8), meta: { sum: 15 } },
    ])
    const inGuest = trace.filter(event => Array.isArray(event) && ['open', 'control', 'work'].includes(event[0]))
    const inHost = trace.filter(event => !inGuest.includes(event))
    assert.deepEqual(inGuest, [['open', 30, 'seed'], ['control', 'change', 2], ['work', 7, 2, 3, 1]])
    assert.deepEqual(inHost, [
      'ready', ['hello', 5, 6], ['ack', 7, 8], 'drained', 'cleanup',
    ])
  })
}

test('C05 same-tick controls, checkpoint and replay on a fresh instance', { timeout: 3000 }, async t => {
  const { start, count, profile, cases } = vectors.replay
  const checkpoints: number[] = []
  for (const { generation, signals, seed, restore, output, checkpoint } of cases) {
    const p = guest(t)
    const config = restore === undefined ? seed : checkpoints[restore]
    assert.ok(config !== undefined)
    let value = 0
    p.define({
      open(selected) { value = Number(selected.config) },
      signal(control) { value = 2 * value + Number(control) },
      process({ output }) {
        output[0] = value++
        return value
      },
    })
    const results: number[] = []
    const closed = await new Promise<string>(onClosed => {
      const session = connect(p.remote, {
        generation, offer: { ...offer, profile, config },
        onReady() {
          for (const control of signals) session.signal(control)
          session.work({ start, count, outputBytes: 1 })
          session.drain()
        },
        onSignal: () => assert.fail('Unexpected signal'),
        onResult(result) { results.push(...result.data, Number(result.meta)) },
        onClosed,
      })
    })
    assert.equal(closed, 'drained')
    assert.deepEqual(results, [output, checkpoint])
    checkpoints.push(results[1]!)
  }
})

test('cancel after entry suppresses the answer but preserves completed state', { timeout: 3000 }, async t => {
  const p = guest(t)
  let state = 0
  p.define({ process({ output }) { output[0] = ++state } })
  const results: number[] = []
  const retired: number[] = []
  const reason = await new Promise<string>(onClosed => {
    const session = connect(p.remote, {
      generation, offer,
      onReady() {
        session.work({ start: 0, count: 1, outputBytes: 1 })
        session.cancel(1)
        session.work({ start: 1, count: 1, outputBytes: 1 })
        session.drain()
      },
      onRetired: id => retired.push(id),
      onResult: result => results.push(...result.data),
      onSignal() {}, onClosed,
    })
  })
  assert.equal(reason, 'drained')
  assert.deepEqual(results, [2])
  assert.deepEqual(retired, [1])
})

test('one registration with plain bounded data and callable hooks is mandatory', t => {
  const p = guest(t)
  p.define()
  assert.throws(() => p.define(), /unavailable/)
  assert.deepEqual(p.closed, ['duplicate-definition'])
  const q = guest(t)
  q.open()
  const getter = Object.defineProperty({ ...description }, 'role', { get: () => assert.fail('read getter') })
  assert.throws(() => q.api.define(getter, { process() {} }), /own data/)
  assert.deepEqual(q.closed, ['invalid-definition'])
  const invalid = guest(t)
  assert.throws(() => Reflect.apply(invalid.api.define, null, [description, { process() {}, open: true }]), TypeError)
  assert.deepEqual(invalid.closed, ['invalid-definition'])
})

test('reject unsupported or malformed setup, early commands and repeated Open', t => {
  const mismatch = guest(t)
  mismatch.define()
  mismatch.open({ ...offer, profile: 'other/1' })
  assert.deepEqual(mismatch.closed, ['unsupported-profile'])
  const incompatible = guest(t)
  incompatible.open({ ...offer, requires: ['missing'] })
  assert.deepEqual(incompatible.closed, ['invalid-input'])
  const early = guest(t)
  early.open()
  early.receive(work)
  assert.deepEqual(early.closed, ['not-ready'])
  const repeated = guest(t)
  repeated.define()
  repeated.open()
  repeated.open()
  assert.deepEqual(repeated.closed, ['invalid-command'])
})

test('the guest discards other generations and rejects jumps, invalid work and forged direction', t => {
  const invalid: [Omit<FlowRecord, 'generation'>, string][] = [
    [{ op: Op.Signal, id: 3, meta: 1 }, 'invalid-command'],
    [{ op: Op.Cancel, id: 1 }, 'invalid-command'],
    [{ op: Op.Retired, id: 1 }, 'invalid-command'],
    [{ ...work, meta: { outputBytes: offer.maxBytes + 1 } }, 'invalid-input'],
    [{ ...work, data: new Uint8Array(offer.maxBytes + 1) }, 'invalid-input'],
    [{ op: Op.Signal, id: 1, meta: 'large', data: new Uint8Array(offer.maxBytes + 1) }, 'invalid-input'],
  ]
  for (const [command, code] of invalid) {
    const p = guest(t)
    p.define()
    p.open()
    p.receive(work, generation - 1)
    p.receive({ op: Op.Close, id: 0 }, generation - 1)
    assert.deepEqual(p.closed, [])
    p.receive(command)
    assert.deepEqual(p.closed, [code])
  }
})

test('errors and rejected promises end the guest without exposing their messages', async t => {
  const p = guest(t)
  p.define({ process() { throw new Error('confidential') } })
  p.open()
  p.receive(work)
  assert.deepEqual(p.closed, ['processor-error'])
  const asyncProcessor = guest(t)
  asyncProcessor.define({ process: () => Promise.reject(new Error('later rejection')) })
  asyncProcessor.open()
  asyncProcessor.receive(work)
  await Promise.resolve()
  assert.deepEqual(asyncProcessor.closed, ['async-callback'])
  const asyncOpen = guest(t)
  asyncOpen.define({ open: () => Promise.resolve() })
  asyncOpen.open()
  assert.deepEqual(asyncOpen.closed, ['async-callback'])
})

test('a guest cannot reflect a private port by patching methods after installation', t => {
  const p = guest(t)
  const patched = () => assert.fail('used a replaced channel method')
  const post = t.mock.method(p.local, 'postMessage', patched)
  const close = t.mock.method(p.local, 'close', patched)
  const remove = t.mock.method(p.local, 'removeEventListener', patched)
  p.define({ close() { throw new Error('cleanup failed') } })
  p.open()
  p.receive({ op: Op.Close, id: 0 })
  assert.deepEqual(p.closed, ['closed'])
  assert.equal(post.mock.callCount(), 0)
  assert.equal(close.mock.callCount(), 0)
  assert.equal(remove.mock.callCount(), 0)
  t.mock.restoreAll()
})

test('signal faults are terminal after a synchronous callback unwinds, never reentrant', t => {
  const p = guest(t)
  const trace: (boolean | string)[] = []
  p.define({
    open() {
      for (let i = 0; i < 64; i++) p.api.signal(i)
      trace.push(p.api.signal('excess'))
      trace.push(p.api.signal('also excess'))
      trace.push('return')
    },
    close() { trace.push('cleanup') },
  })
  p.open()
  assert.deepEqual(trace, [false, false, 'return', 'cleanup'])
  assert.deepEqual(p.closed, ['signal-limit'])
  const aggregate = guest(t)
  aggregate.define({ process() {
    aggregate.api.signal(1, new Uint8Array(160000))
    aggregate.api.signal(2, new Uint8Array(160000))
  } })
  aggregate.open({ ...offer, maxBytes: 300000 })
  aggregate.receive(work)
  assert.deepEqual(aggregate.closed, ['signal-limit'])
})

for (const mode of ['packed', 'native'] as const) {
  test(mode + ' Work charges header and padded metadata for every queued Signal', { timeout: 3000 }, async t => {
    // Both six-byte labels occupy eight bytes after CBOR encoding and alignment.
    const half = 131032
    for (const [label, length, fits] of [
      ['part-b', half - 1, true],
      ['part-b', half, true],
      ['part-b', half + 1, false],
      ['part-end', half, false],
    ] as const) {
      const p = guest(t)
      const admitted: boolean[] = []
      const delivered: unknown[] = []
      p.define({ process({ output }) {
        admitted.push(p.api.signal('part-a', new Uint8Array(half).fill(1)))
        admitted.push(p.api.signal(label, new Uint8Array(length).fill(2)))
        output[0] = 3
      } })
      const reason = await new Promise<string>(onClosed => {
        const selected = { ...offer, maxBytes: 262144 }
        const session = connect(p.remote, {
          generation, offer: mode === 'native' ? { ...selected, carrier: mode } : selected,
          onReady() {
            session.work({ start: 0, count: 1, outputBytes: 1 })
            session.drain()
          },
          onSignal(meta, data) { delivered.push(['standalone', meta, data?.length, data?.at(-1)]) },
          onResult({ signals, data }) {
            for (const entry of signals ?? []) {
              delivered.push(['attached', entry.meta, entry.data?.length, entry.data?.at(-1)])
            }
            delivered.push(data[0])
          },
          onClosed,
        })
      })
      const kind = mode === 'native' ? 'attached' : 'standalone'
      assert.deepEqual(admitted, [true, fits])
      assert.equal(reason, fits ? 'drained' : 'fault-signal-limit')
      assert.deepEqual(delivered, fits ? [[kind, 'part-a', half, 1], [kind, label, length, 2], 3] : [])
    }
  })
}

test('external guest signals use bounded rate, size, negotiated bytes and plain metadata', t => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const p = guest(t)
  p.define()
  p.open({ ...offer, maxBytes: 300000 })
  for (let i = 0; i < 64; i++) assert.equal(p.api.signal(i), true)
  assert.equal(p.api.signal('too fast'), false)
  now = 100
  assert.equal(p.api.signal('next'), true)
  assert.equal(p.api.signal('oversize', new Uint8Array(256 * 1024)), false)
  assert.deepEqual(p.closed, ['signal-limit'])
  const invalid = guest(t)
  invalid.define()
  invalid.open()
  assert.equal(invalid.api.signal(Symbol('bad')), false)
  assert.deepEqual(invalid.closed, ['invalid-signal'])
})

test('a callback with unusable output cannot publish its queued signals', { timeout: 3000 }, async t => {
  const p = guest(t)
  p.define({
    process() {
      p.api.signal('must not commit')
      return Symbol('invalid metadata')
    },
  })
  const signals: unknown[] = []
  const reason = await new Promise<string>(onClosed => {
    const session = connect(p.remote, {
      generation, offer,
      onReady() { session.work({ start: 0, count: 1, outputBytes: 1 }) },
      onSignal: signal => signals.push(signal),
      onResult() {},
      onClosed,
    })
  })
  assert.deepEqual(signals, [])
  assert.equal(reason, 'fault-invalid-output')
})

test('registration rejects inherited hooks, accessors and unlisted callbacks before invoking them', t => {
  const ordinary = { process() {} }
  let reads = 0
  const accessor = Object.defineProperty({ ...ordinary }, 'open', {
    enumerable: true, get() { reads++; return () => undefined },
  })
  for (const callbacks of [
    Object.create(ordinary), accessor, { ...ordinary, change() {} }, { async process() {} },
    { *process() { yield 1 } }, { ...ordinary, [Symbol('extra')]: true },
  ]) {
    const p = guest(t)
    assert.throws(() => p.api.define(description, callbacks))
    assert.deepEqual(p.closed, ['invalid-definition'])
  }
  assert.equal(reads, 0)
})

test('only process may return a value to the binding', t => {
  const p = guest(t)
  p.define({ open: () => false })
  p.open()
  assert.deepEqual(p.closed, ['invalid-return'])
  const q = guest(t)
  q.define({ signal: () => ({}) })
  q.open()
  q.receive({ op: Op.Signal, id: 1, meta: 7 })
  assert.deepEqual(q.closed, ['invalid-return'])
})

test('a cancel cannot target a control ordinal', t => {
  const p = guest(t)
  p.define()
  p.open()
  p.receive({ op: Op.Signal, id: 1, meta: true })
  p.receive({ op: Op.Cancel, id: 1 })
  assert.deepEqual(p.closed, ['invalid-command'])
})

for (const fault of ['invalid-signal', 'signal-limit', 'reentrant-command']) {
  test('trusted UI callbacks commit complete batches only on ' + fault, { timeout: 3000 }, async t => {
    t.mock.method(performance, 'now', () => 0)
    const { port1, port2 } = new MessageChannel()
    t.after(() => { port1.close(); port2.close() })
    const { api, control } = installControlledGuest(port1)
    api.define(description, { process() {} })
    const calls: string[] = []
    const signals: unknown[] = []
    const count = fault === 'signal-limit' ? 63 : 2
    control(() => { calls.push('before Ready') })
    const closed = await new Promise<string>(onClosed => {
      connect(port2, {
        generation, offer,
        onReady() {
          control(() => {
            calls.push('first')
            for (let i = 0; i < count; i++) api.signal(i)
          })
          control(() => {
            calls.push('second')
            api.signal('discard')
            if (fault === 'reentrant-command') control(() => { calls.push('nested') })
            if (fault === 'signal-limit') api.signal('exhausted')
            if (fault === 'invalid-signal' && !api.signal('too large', new Uint8Array(33))) {
              throw new Error('Cannot send')
            }
          })
        },
        onResult() {},
        onSignal(meta) { signals.push(meta) },
        onClosed,
      })
    })
    control(() => { calls.push('after close') })
    assert.deepEqual(calls, ['first', 'second'])
    assert.deepEqual(signals, Array.from({ length: count }, (_, i) => i))
    assert.equal(closed, 'fault-' + fault)
  })
}

test('a nested signal during snapshot cannot duplicate a command ordinal', t => {
  const p = guest(t)
  p.define()
  p.open()
  const recursive = new Proxy({}, { ownKeys() {
    p.api.signal('inner')
    return []
  } })
  assert.equal(p.api.signal(recursive), false)
  assert.equal(p.api.signal('next'), true)
})
