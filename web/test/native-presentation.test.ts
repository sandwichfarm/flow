import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { GuestEndpoint, type Executor } from '../src/executor.ts'
import { installControlledGuest } from '../src/guest.ts'
import { connect, requireSynchronous } from '@sandwichfarm/flow/session'
import { Op, type ConnectOptions, type Result } from '../src/types.ts'
import { encodeRecord } from '../src/wire.ts'

const profile = 'graphics.paint/1'
const description = { profile, name: 'Preview', role: 'filter' }
const generation = 11
const ready = { profile, minor: 0, capacity: 1, maxBytes: 32, carrier: 'native' } as const
const offer = { ...ready, rate: 24 }
const request = { start: 17, count: 1, outputBytes: 1 }
const timeout = { timeout: 3000 }

test('host adapters can reject a deferred observer before converting its decision to a boolean', () => {
  function accepted(decision: unknown) {
    requireSynchronous(decision)
    return decision !== false
  }
  assert.equal(accepted(false), false)
  assert.equal(accepted(undefined), true)
  assert.equal(accepted({ then: 0 }), true)
  assert.throws(() => accepted(Promise.resolve(false)), /Asynchronous FLOW decision/)
  assert.throws(() => accepted(Promise.reject(new Error('private'))), /Asynchronous FLOW decision/)
})

function fixture(t: TestContext, overrides: Partial<Executor> = {}) {
  const { port1, port2 } = new MessageChannel()
  const closed: string[] = []
  const staged: boolean[] = []
  const endpoint = new GuestEndpoint(port1, value => closed.push(value))
  endpoint.define({
    open: () => ready,
    process(work) {
      endpoint.stage(value => staged.push(value))
      return { data: new Uint8Array(work.outputBytes), elapsedMs: 0 }
    },
    signal() {},
    close() {},
    ...overrides,
  })
  t.after(() => { port1.close(); port2.close() })

  function receive(data: unknown) {
    port1.dispatchEvent(new MessageEvent('message', { data }))
  }

  function send(id: number, patch: Record<string, unknown> = {}) {
    receive({
      op: Op.Work, generation, id, ...request, data: undefined, auxiliary: undefined,
      meta: undefined, elapsedMs: undefined, signals: undefined, receipt: undefined, ...patch,
    })
  }
  function ack(id: number, op: typeof Op.Cancel | typeof Op.Retired = Op.Retired, which = generation) {
    receive(encodeRecord({ op, generation: which, id }))
  }
  receive(encodeRecord({ op: Op.Open, generation, id: 0, meta: offer }))
  return { receive, send, ack, endpoint, closed, staged }
}

test('trusted effects run only after a live, exact, single host acknowledgement', t => {
  const p = fixture(t)
  assert.throws(() => p.endpoint.stage(() => undefined), /invalid-presentation/)
  p.send(1)
  p.ack(1, Op.Retired, generation - 1)
  assert.deepEqual(p.staged, [])
  p.ack(1)
  p.send(2)
  p.ack(2, Op.Cancel)
  p.ack(2, Op.Cancel)
  assert.deepEqual(p.staged, [true, false])
  assert.deepEqual(p.closed, [])
  p.ack(2)
  assert.deepEqual(p.closed, ['invalid-command'])
  assert.deepEqual(p.staged, [true, false])
})

test('one reentrant replacement is bounded and teardown attempts every pending discard', t => {
  const p = fixture(t, { process() {
    p.endpoint.stage(accepted => {
      p.staged.push(accepted)
      if (p.staged.length === 1) throw new Error('faulty cleanup')
    })
    return { data: Uint8Array.of(1) }
  } })
  p.send(1)
  p.send(2)
  assert.deepEqual(p.staged, [])
  p.send(3)
  assert.deepEqual(p.staged, [false, false])
  assert.deepEqual(p.closed, ['presentation-limit'])
})

test('second effect for one ordinal, malformed output and executor failure discard staged display', t => {
  for (const action of ['duplicate', 'length', 'throw']) {
    const p = fixture(t, { process() {
      p.endpoint.stage(accepted => p.staged.push(accepted))
      if (action === 'duplicate') p.endpoint.stage(accepted => p.staged.push(accepted))
      if (action === 'throw') throw new Error('private')
      return { data: new Uint8Array(0) }
    } })
    p.send(1)
    assert.deepEqual(p.staged, [false])
    const reason = action === 'duplicate' ? 'presentation-limit' : action === 'length' ? 'invalid-output' : 'processor-error'
    assert.deepEqual(p.closed, [reason])
  }
})

test('the executor rejects packed Work after negotiation and enforces combined native input size', t => {
  const p = fixture(t)
  p.receive(encodeRecord({
    op: Op.Work, generation, id: 1, start: 1, count: 2, meta: { outputBytes: 1 },
  }))
  assert.deepEqual(p.closed, ['invalid-input'])
  const forged = fixture(t)
  forged.receive(encodeRecord({ op: Op.Result, generation, id: 1, start: 17, count: 2 }))
  assert.deepEqual(forged.closed, ['invalid-command'])
  for (const bad of [{ data: new ArrayBuffer(17), auxiliary: new ArrayBuffer(16) }, { outputBytes: 33 }]) {
    const q = fixture(t)
    q.send(1, bad)
    assert.deepEqual(q.closed, ['invalid-input'])
  }
})

test('a presentation receipt cannot itself queue an effect on an unrelated Work', t => {
  const p = fixture(t, { process() {
    p.endpoint.stage(() => p.staged.push(p.endpoint.signal('must not escape')))
    return { data: Uint8Array.of(1) }
  } })
  p.send(1)
  p.ack(1)
  assert.deepEqual(p.staged, [false])
  assert.deepEqual(p.closed, ['reentrant-command'])
})

test('result metadata cannot submit extra effects from a synchronous inspection hook', t => {
  let accepted: boolean | undefined
  const p = fixture(t, { process() {
    const meta = new Proxy({}, { ownKeys() {
      accepted = p.endpoint.signal('cannot escape')
      return []
    } })
    return { data: Uint8Array.of(11), meta }
  } })
  p.send(1)
  assert.equal(accepted, false)
  assert.deepEqual(p.closed, ['reentrant-command'])
})

test('the trusted binding reduces a large Offer before the executor observes it', timeout, async t => {
  for (const capacity of [51, 52, 256]) {
    const { port1, port2 } = new MessageChannel()
    t.after(() => { port1.close(); port2.close() })
    const seen: number[] = []
    const endpoint = new GuestEndpoint(port2)
    endpoint.define({
      open(request) {
        seen.push(request.capacity)
        return { ...ready, capacity: request.capacity }
      },
      process() { return { data: Uint8Array.of(1) } },
      signal() {},
      close() {},
    })
    const reason = await new Promise<string>(onClosed => {
      const session = connect(port1, {
        generation, offer: { ...offer, capacity },
        onReady(value) {
          seen.push(value.capacity, session.available)
          session.drain()
        },
        onResult() {},
        onSignal() {},
        onClosed,
      })
    })
    assert.deepEqual(seen, [51, 51, 51])
    assert.equal(reason, 'drained')
  }
})

test('a cancelled callback is validated and suppressed, the next effect precedes its live result', timeout, async t => {
  const { port1, port2 } = new MessageChannel()
  t.after(() => { port1.close(); port2.close() })
  const trace: string[] = []
  const displays: boolean[] = []
  const retained: Uint8Array[] = []
  const closing = Promise.withResolvers<string>()
  const { api, stage } = installControlledGuest(port2, closing.resolve)
  api.define(description, {
    process(block) {
      retained.push(block.output)
      block.output[0] = block.input[0]! + block.auxiliary![0]!
      api.signal('stroke-' + block.start, block.output)
      stage(accepted => displays.push(accepted))
      return { ok: true }
    },
  })
  const reason = await new Promise<string>(onClosed => {
    const session = connect(port1, {
      generation, offer: { ...offer, capacity: 2 },
      onReady() {
        for (const start of [20, 21]) {
          const input = Uint8Array.of(start)
          const auxiliary = Uint8Array.of(9)
          session.work({ ...request, start, input, auxiliary, moveInput: true, moveAuxiliary: true })
          trace.push('detached-' + (input.byteLength + auxiliary.byteLength))
        }
        session.cancel(1)
        session.drain()
      },
      validateResult(result) {
        trace.push('checked-' + result.start)
        return result.signals?.length === 1 && result.signals[0]?.data?.[0] === result.data[0]
      },
      onSignal: () => trace.push('early'),
      onResult(result) {
        trace.push(String(result.signals?.[0]?.meta), 'result-' + result.data[0])
      },
      onRetired: id => trace.push('retired-' + id),
      onClosed,
    })
  })
  assert.equal(reason, 'drained')
  assert.equal(await closing.promise, 'closed')
  assert.deepEqual(trace, [
    'detached-0', 'detached-0', 'checked-20', 'retired-1',
    'checked-21', 'stroke-21', 'result-30',
  ])
  assert.deepEqual(displays, [false, true])
  assert.deepEqual(retained.map(view => view.byteLength), [0, 0])
})

test('profile refusal and host callbacks that throw or revoke produce no display acceptance', timeout, async t => {
  for (const action of ['refuse', 'exception', 'withdraw']) {
    const { port1, port2 } = new MessageChannel()
    t.after(() => { port1.close(); port2.close() })
    const closing = Promise.withResolvers<string>()
    const { api, stage } = installControlledGuest(port2, closing.resolve)
    const display: boolean[] = []
    const seen: Result[] = []
    const standalone: unknown[] = []
    api.define(description, { process() {
      api.signal('attached')
      stage(accepted => display.push(accepted))
    } })
    const reason = await new Promise<string>(onClosed => {
      const options: ConnectOptions = {
        generation, offer,
        onReady() { session.work(request) },
        validateResult: () => action !== 'refuse',
        onSignal: meta => standalone.push(meta),
        onResult(result) {
          seen.push(result)
          if (action === 'exception') throw new Error('private callback')
          session.close('withdrawn')
        },
        onClosed,
      }
      const session = connect(port1, options)
    })
    assert.equal(await closing.promise, 'closed')
    assert.deepEqual(display, [false])
    assert.deepEqual(standalone, [])
    assert.equal(seen.length, action === 'refuse' ? 0 : 1)
    assert.equal(reason, action === 'refuse' ? 'invalid-result' : action === 'exception' ? 'callback-error' : 'withdrawn')
  }
})

test('an earlier application deadline suppresses a display without revoking later work', timeout, async t => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const { port1, port2 } = new MessageChannel()
  t.after(() => { port1.close(); port2.close() })
  const closing = Promise.withResolvers<string>()
  const { api, stage } = installControlledGuest(port2, closing.resolve)
  const display: boolean[] = []
  const published: number[] = []
  api.define(description, { process() { stage(accepted => display.push(accepted)) } })
  const reason = await new Promise<string>(onClosed => {
    const session = connect(port1, {
      generation, offer, timeoutMs: 15000,
      onReady() { session.work(request); now = 5001 },
      onSignal() {},
      onResult(result) {
        if (result.id === 1 && now > 5000) {
          session.work({ ...request, start: 18 })
          session.drain()
          return false
        }
        published.push(result.start)
      },
      onClosed,
    })
  })
  assert.equal(reason, 'drained')
  assert.equal(await closing.promise, 'closed')
  assert.deepEqual(published, [18])
  assert.deepEqual(display, [false, true])
})

test('a display never receives an affirmative receipt from a deferred callback or expired slot', timeout, async t => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  for (const action of ['resolve', 'reject', 'thenable', 'late']) {
    const { port1, port2 } = new MessageChannel()
    t.after(() => { port1.close(); port2.close() })
    const closing = Promise.withResolvers<string>()
    const { api, stage } = installControlledGuest(port2, closing.resolve)
    const display: boolean[] = []
    const seen: unknown[] = []
    api.define(description, { process(block) {
      if (block.start === request.start) stage(accepted => display.push(accepted))
    } })
    const reason = await new Promise<string>(onClosed => {
      const session = connect(port1, {
        generation, offer, timeoutMs: 1000,
        onReady() { session.work(request) },
        validateResult(result) { seen.push(result.receipt); return true },
        onSignal() {},
        onResult(result) {
          seen.push(result.receipt)
          if (action === 'resolve') return Promise.resolve(false)
          if (action === 'reject') return Promise.reject(new Error('private'))
          if (action === 'thenable') return { then(done: () => void) { done() } }
          now += 900
          session.work({ ...request, start: 18 })
          now += 100
          return true
        },
        onClosed,
      })
    })
    assert.equal(reason, action === 'late' ? 'timeout' : 'callback-error')
    assert.equal(await closing.promise, 'closed')
    assert.deepEqual(seen, [true, true])
    assert.deepEqual(display, [false])
  }
})
