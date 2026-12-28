import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { installDeferredGuest, type DeferredCallbacks } from '@sandwichfarm/flow/deferred'
import { forward } from '@sandwichfarm/flow/forward'
import { connect } from '../src/session.ts'
import { Op, type FlowRecord, type Result } from '../src/types.ts'
import { decodeRecord, encodeRecord } from '../src/wire.ts'
import { packNative } from '../src/native.ts'

const profile = 'example.bulk/1'
const description = { profile, name: 'Bytes', role: 'transform' }
const offer = { profile, capacity: 4, maxBytes: 512, minor: 2, rate: 24000, carrier: 'native' } as const
const generation = 33
const work = { start: 17, count: 2, outputBytes: 2 }
const bounded = { timeout: 5000 }

function pair(t: TestContext, timeout?: number) {
  const { port1: local, port2: remote } = new MessageChannel()
  const ended = Promise.withResolvers<string>()
  const api = installDeferredGuest(local, ended.resolve, timeout)
  t.after(() => { api.close(); remote.close() })
  return { local, remote, api, closed: ended.promise }
}

function session(t: TestContext, port: MessagePort) {
  const ready = Promise.withResolvers<void>()
  const received = Promise.withResolvers<Result>()
  const retired = Promise.withResolvers<number>()
  const closed = Promise.withResolvers<string>()
  const controls: unknown[] = []
  const results: Result[] = []
  const stage: Result[] = []
  const active = connect(port, {
    generation, offer,
    onReady(value) {
      assert.deepEqual(value, { profile, minor: 0, carrier: 'native', maxBytes: 512, capacity: 1, description })
      ready.resolve()
    },
    onSignal(meta, data) { controls.push(meta, data && [...data]) },
    validateResult(result) {
      stage.push(result)
      return true
    },
    onResult(result) { results.push(result); received.resolve(result) },
    onRetired(id) { retired.resolve(id) },
    onClosed(reason) { closed.resolve(reason) },
  })
  t.after(() => active.close())
  return { active, controls, results, stage, ready: ready.promise,
    received: received.promise, retired: retired.promise, closed: closed.promise }
}

test('deferred adapter snapshots registration and commits original output with ordered reports', bounded, async t => {
  const { api, remote } = pair(t)
  assert.equal(api.signal('before-open'), false)
  const relay = forward(remote, () => api.close())
  t.after(relay.close)
  const client = session(t, relay.port)
  const inputs: unknown[] = []
  const identity = { ...description }
  let original!: Uint8Array
  const callbacks: DeferredCallbacks = {
    open(options) {
      assert.deepEqual({ ...options }, { ...offer, capacity: 1 })
      options.maxBytes = 1
      assert.equal(api.signal('starting'), true)
    },
    signal(meta, data) {
      inputs.push(meta, [...data!], data!.buffer.byteLength)
      api.signal('configured', data)
    },
    async process(block, report) {
      original = block.output
      original.set(block.input)
      block.output = Uint8Array.of(99, 99)
      assert.equal(block.carrier, 'native')
      assert.deepEqual(block.auxiliary, Uint8Array.of(4))
      const reportData = Uint8Array.of(5)
      assert.equal(report('first', reportData), true)
      reportData[0] = 90
      await delay(12)
      assert.equal(api.signal('independent'), true)
      assert.equal(report('second'), true)
      return { result: 2 }
    },
  }
  api.define(identity, callbacks)
  identity.role = 'other'
  callbacks.process = () => { throw Error('replaced callback') }
  await client.ready
  const input = Uint8Array.of(2, 3)
  assert.equal(client.active.signal('prepare', Uint8Array.of(7)), true)
  assert.equal(client.active.work({ ...work, input, auxiliary: Uint8Array.of(4), moveInput: true }), 2)
  assert.equal(input.byteLength, 0)
  assert.equal(client.active.available, 0)
  assert.equal(client.active.work(work), undefined)
  const result = await client.received
  assert.deepEqual(inputs, ['prepare', [7], 1])
  assert.deepEqual(client.controls, ['starting', undefined, 'configured', [7], 'independent', undefined])
  assert.equal(result.id, 2)
  assert.equal(result.start, work.start)
  assert.equal(result.count, work.count)
  assert.deepEqual(result.data, Uint8Array.of(2, 3))
  assert.equal(original.byteLength, 0)
  assert.deepEqual(result.meta, { __proto__: null, result: 2 })
  assert.ok(Number.isFinite(result.elapsedMs))
  assert.deepEqual(result.signals?.map(({ meta, data }) => [meta, data && [...data]]),
    [['first', [5]], ['second', undefined]])
  assert.equal(client.active.available, 1)
})

test('cancellation keeps credit, suppresses the delayed result and flushes commands in order', bounded, async t => {
  const { api, remote } = pair(t)
  const client = session(t, remote)
  const start = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const observed: unknown[] = []
  let stale: Parameters<DeferredCallbacks['process']>[1] | undefined
  api.define(description, {
    process(block, report) {
      if (stale) {
        assert.equal(stale('too late'), false)
        block.output.fill(3)
        return
      }
      stale = report
      start.resolve()
      assert.equal(report('suppressed'), true)
      return resume.promise
    },
    signal(meta, data) {
      observed.push(meta, data && [...data])
      api.signal(meta)
    },
  })
  await client.ready
  const id = client.active.work(work)!
  await start.promise
  assert.equal(client.active.cancel(id), true)
  assert.equal(client.active.cancel(id), false)
  assert.equal(client.active.signal('one', Uint8Array.of(1)), true)
  assert.equal(client.active.signal('two'), true)
  await delay(25)
  assert.deepEqual(observed, [])
  assert.equal(client.active.available, 0)
  resume.resolve()
  assert.equal(await client.retired, id)
  assert.deepEqual(client.results, [])
  assert.equal(client.stage[0]?.signals?.[0]?.meta, 'suppressed')
  assert.equal(client.active.work(work), 4)
  assert.deepEqual((await client.received).data, Uint8Array.of(3, 3))
  assert.deepEqual(observed, ['one', [1], 'two', undefined])
  assert.deepEqual(client.controls, ['one', undefined, 'two', undefined])
  assert.equal(client.results.length, 1)
})

test('host revocation and adapter shutdown are final even during unresolved Work', bounded, async t => {
  for (const local of [false, true]) {
    const { api, remote, closed } = pair(t)
    const client = session(t, remote)
    const started = Promise.withResolvers<void>()
    const late = Promise.withResolvers<void>()
    let cleaned = 0
    api.define(description, {
      process() { started.resolve(); return late.promise },
      close() { cleaned++; throw new Error('cleanup failure') },
    })
    await client.ready
    client.active.work(work)
    await started.promise
    if (local) api.close()
    else client.active.close()
    // A native close event can preempt the pending private dispatch of Close.
    const reason = await closed
    if (local) assert.equal(reason, 'closed')
    else assert.ok(reason === 'closed' || reason === 'port-closed')
    assert.equal(await client.closed, local ? 'peer-closed' : 'closed')
    api.close()
    late.resolve()
    await delay(5)
    assert.equal(cleaned, 1)
    assert.equal(api.signal('stale'), false)
    assert.deepEqual(client.stage, [])
  }
})

test('a late timer cannot authorize overdue Work or the controls behind it', bounded, async t => {
  for (const stall of [false, true]) {
    const { api, remote, closed } = pair(t, 12)
    const client = session(t, remote)
    const controls: unknown[] = []
    api.define(description, {
      process() {
        if (stall) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
        else return delay(35)
      },
      signal(meta) { controls.push(meta) },
    })
    await client.ready
    client.active.work(work)
    client.active.signal('late')
    assert.equal(await closed, 'timeout')
    assert.equal(await client.closed, 'fault-timeout')
    assert.deepEqual(controls, [])
    assert.deepEqual(client.results, [])
  }
})

type Input = Omit<FlowRecord, 'generation'> & { generation?: number }
function raw(t: TestContext) {
  const peer = pair(t)
  const ready = Promise.withResolvers<void>()
  const first = Promise.withResolvers<void>()
  const packets: FlowRecord[] = []
  peer.remote.onmessage = ({ data }) => {
    if (data instanceof ArrayBuffer) {
      const row = decodeRecord(data)
      packets.push(row)
      if (row.op === Op.Ready) ready.resolve()
    } else first.resolve()
  }
  function send(value: Input) {
    const row = { generation, ...value }
    if (row.carrier) {
      const packet = packNative(row)
      peer.remote.postMessage(packet.body, packet.transfers)
    } else {
      const packet = encodeRecord(row)
      peer.remote.postMessage(packet, [packet])
    }
  }
  function open(meta: unknown = offer) { send({ op: Op.Open, id: 0, meta }) }
  return { ...peer, ready: ready.promise, first: first.promise, send, open, packets }
}

const native = { ...work, op: Op.Work, id: 1, carrier: 'native' } as const

test('Open and registration can arrive in either order. Ignore stale generations and late Cancel', bounded, async t => {
  const peer = raw(t)
  peer.open()
  await delay(20)
  assert.deepEqual(peer.packets, [])
  let count = 0
  peer.api.define(description, { process() { count++ } })
  await peer.ready
  peer.send({ ...native, generation: generation + 1 })
  peer.send(native)
  await peer.first
  peer.send({ op: Op.Cancel, id: 1 })
  peer.send({ op: Op.Close, id: 0 })
  assert.equal(await peer.closed, 'closed')
  assert.equal(count, 1)
})

test('only one valid definition and authenticated native negotiation are accepted', bounded, async t => {
  const callbacks = { process() {} }
  for (const timeout of [-10, 0, 15_001, NaN]) {
    const { port1, port2 } = new MessageChannel()
    assert.throws(() => installDeferredGuest(port1, undefined, timeout), /wait limit/)
    port1.close()
    port2.close()
  }
  for (const invalid of [{}, { process: 123 }, { process() {}, open: true }]) {
    const peer = raw(t)
    assert.throws(() => Reflect.apply(peer.api.define, null, [description, invalid]), /Invalid deferred callbacks/)
    assert.equal(await peer.closed, 'invalid-definition')
  }
  const p = raw(t)
  p.api.define(description, callbacks)
  assert.throws(() => p.api.define(description, callbacks), /definition unavailable/)
  assert.equal(await p.closed, 'invalid-definition')
  for (const meta of [{ ...offer, profile: 'other/1' }, { ...offer, carrier: undefined }, { ...offer, capacity: 0 }]) {
    const peer = raw(t)
    peer.api.define(description, callbacks)
    if (!meta.carrier) delete meta.carrier
    peer.open(meta)
    assert.equal(await peer.closed, meta.capacity ? 'invalid-setup' : 'invalid-input')
  }
})

test('invalid input, credit and order faults cannot dispatch a second callback', bounded, async t => {
  const commands: Input[] = [
    { ...native, id: 2 },
    { op: Op.Retired, id: 1 },
    { op: Op.Cancel, id: 1 },
    { op: Op.Work, id: 1, start: 2, count: 1, meta: { outputBytes: 1 } },
  ]
  for (const command of commands) {
    const peer = raw(t)
    peer.api.define(description, { process() { throw new Error('must not execute') } })
    peer.open()
    await peer.ready
    peer.send(command)
    assert.equal(await peer.closed, 'invalid-command')
  }
  const early = raw(t)
  early.send(native)
  assert.equal(await early.closed, 'not-ready')
  const over = raw(t)
  const held = Promise.withResolvers<void>()
  over.api.define(description, { process() { return held.promise } })
  over.open()
  await over.ready
  over.send(native)
  over.send({ ...native, id: 2 })
  assert.equal(await over.closed, 'invalid-command')
  held.resolve()
})

test('report count, control backlog, metadata and external Signal limits fail closed', bounded, async t => {
  const flood = raw(t)
  let accepted = 0
  flood.api.define(description, { process(_block, report) {
    while (accepted < 65 && report('a')) accepted++
  } })
  flood.open()
  await flood.ready
  flood.send(native)
  assert.equal(await flood.closed, 'invalid-report')
  assert.equal(accepted, 64)

  const waiting = raw(t)
  const held = Promise.withResolvers<void>()
  waiting.api.define(description, { process() { return held.promise } })
  waiting.open({ ...offer, maxBytes: 4 << 20 })
  await waiting.ready
  waiting.send(native)
  for (let id = 2; id <= 5; id++) {
    waiting.send({ op: Op.Signal, id, meta: 'large', data: new Uint8Array(4 << 20) })
    await delay(18)
  }
  assert.equal(await waiting.closed, 'control-limit')
  held.resolve()

  const external = raw(t)
  external.api.define(description, { process() {} })
  external.open({ ...offer, maxBytes: 4 << 20 })
  await external.ready
  assert.equal(external.api.signal('oversize', new Uint8Array(256 << 10)), false)
  assert.equal(await external.closed, 'invalid-signal')
})

test('rejections, thrown callbacks, synchronous-only actions and emission reentry revoke the session', bounded, async t => {
  for (const process of [
    () => { throw new Error('private data') },
    () => Promise.reject(new Error('private data')),
    () => ({ invalid: undefined }),
  ]) {
    const peer = raw(t)
    peer.api.define(description, { process })
    peer.open()
    await peer.ready
    peer.send(native)
    assert.equal(await peer.closed, 'processor-error')
  }
  for (const signal of [() => 3, () => Promise.reject(new Error('late'))]) {
    const peer = raw(t)
    peer.api.define(description, { process() {}, signal })
    peer.open()
    await peer.ready
    peer.send({ op: Op.Signal, id: 1, meta: 'invoke' })
    assert.equal(await peer.closed, 'invalid-input')
  }
  const peer = raw(t)
  peer.api.define(description, { process() {} })
  peer.open()
  await peer.ready
  const recursive = new Proxy({}, { ownKeys() { peer.api.signal('nested'); return [] } })
  assert.equal(peer.api.signal(recursive), false)
  assert.equal(await peer.closed, 'invalid-signal')
})

test('trusted payloads cannot reconfigure the binding or use the control path to bypass the rate budget', bounded, async t => {
  const opening = raw(t)
  const nested = new Proxy(description, { ownKeys() {
    opening.api.define(description, { process() {} })
    return Reflect.ownKeys(description)
  } })
  assert.throws(() => opening.api.define(nested, { process() {} }), /definition unavailable/)
  assert.equal(await opening.closed, 'invalid-definition')

  const peer = raw(t)
  peer.api.define(description, { process() {} })
  peer.open({ ...offer, maxBytes: 4 << 20 })
  await peer.ready
  const payload = new Uint8Array((256 << 10) - 40)
  assert.equal(peer.api.signal(1, payload), true)
  assert.equal(peer.api.signal(2, payload), false)
  assert.equal(peer.api.signal(3, new Uint8Array(256 << 10)), false)
  assert.equal(await peer.closed, 'invalid-signal')
})

test('setup and signal callback failures discard their entire batches and absorb later rejections', bounded, async t => {
  const peer = raw(t)
  peer.api.define(description, {
    process() {},
    open() { peer.api.signal('never'); return Promise.reject(Error('not supported')) },
  })
  peer.open()
  assert.equal(await peer.closed, 'invalid-input')
  await delay(5)
  assert.deepEqual(peer.packets.map(packet => packet.op), [Op.Fault])
  const control = raw(t)
  control.api.define(description, {
    process() {},
    signal() { control.api.signal('never'); throw Error('abort') },
  })
  control.open()
  await control.ready
  control.send({ op: Op.Signal, id: 1, meta: 'invalid' })
  assert.equal(await control.closed, 'invalid-input')
  await delay(5)
  assert.deepEqual(control.packets.map(packet => packet.op), [Op.Ready, Op.Fault])
})

test('rejects malformed or oversized input and a detached output before transfer', bounded, async t => {
  for (const shape of [{ ...native, outputBytes: 513 }, { ...native, data: new Uint8Array(513) }, native]) {
    const peer = raw(t)
    let calls = 0
    peer.api.define(description, {
      process({ output }) {
        calls++
        structuredClone(output, { transfer: [output.buffer] })
      },
    })
    peer.open()
    await peer.ready
    peer.send(shape)
    assert.equal(await peer.closed, 'processor-error')
    assert.equal(calls, shape === native ? 1 : 0)
  }
  const peer = raw(t)
  peer.api.define(description, { process() {} })
  peer.remote.postMessage({ op: Op.Open })
  assert.equal(await peer.closed, 'malformed-record')
})
