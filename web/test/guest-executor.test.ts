import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { GuestFault, serveGuest, type Executor } from '../src/executor.ts'
import { connect } from '../src/session.ts'
import { Op, type FlowRecord, type Result } from '../src/types.ts'
import { encodeRecord } from '../src/wire.ts'

const profile = 'example.echo/1'
const offer = { profile, minor: 2, rate: 24000, capacity: 4, maxBytes: 512 }
const ready = { profile, minor: 0, capacity: 1, maxBytes: 8 }
const generation = 25
const open = { op: Op.Open, id: 0, meta: offer }
const work = { op: Op.Work, id: 1, start: 0, count: 1, meta: { outputBytes: 2 } }

function executor(t: TestContext, overrides: Partial<Executor>) {
  const { port1: local, port2: remote } = new MessageChannel()
  const closed: string[] = []
  serveGuest(local, {
    open: () => ready,
    process: request => ({ data: new Uint8Array(request.outputBytes) }),
    signal: () => undefined,
    close: code => closed.push(code),
    ...overrides,
  })
  t.after(() => { local.close(); remote.close() })
  function receive(record: Omit<FlowRecord, 'generation'>) {
    const data = encodeRecord({ ...record, generation })
    local.dispatchEvent(new MessageEvent('message', { data }))
  }
  return { local, remote, closed, receive }
}

test('the executor adapter serves smaller limits, raw bytes and optional control replies', { timeout: 3000 }, async t => {
  const actions: unknown[] = []
  const p = executor(t, {
    open(negotiated) {
      actions.push(negotiated)
      return ready
    },
    signal(meta, data) {
      actions.push(meta)
      if (data) return { meta: 'echo', data }
    },
    process(request) {
      actions.push(request.meta)
      return { data: request.input ?? new Uint8Array(0) }
    },
  })
  const results: Result[] = []
  const controls: unknown[] = []
  const closed = new Promise<void>(resolve => p.local.addEventListener('close', () => resolve()))
  const reason = await new Promise<string>(onClosed => {
    const session = connect(p.remote, {
      generation, offer,
      onReady(selected) {
        controls.push(selected)
        session.signal('prepare')
        session.signal('echo-me', Uint8Array.of(9))
        session.work({ start: 1, count: 2, outputBytes: 2, input: Uint8Array.of(11, 12), meta: 7 })
        session.drain()
      },
      onSignal: (meta, data) => controls.push(meta, data),
      onResult: result => results.push(result),
      onClosed,
    })
  })
  await closed
  assert.equal(reason, 'drained')
  assert.deepEqual(p.closed, ['closed'])
  assert.deepEqual(actions, [offer, 'prepare', 'echo-me', 7])
  assert.deepEqual(controls, [ready, 'echo', Uint8Array.of(9)])
  assert.deepEqual(results, [{ id: 3, start: 1, count: 2, meta: undefined, data: Uint8Array.of(11, 12) }])
})

test('the executor may lower limits but cannot claim authority or rewrite the offer', t => {
  const p = executor(t, { open(request) {
    request.maxBytes = 2048
    return { ...ready, maxBytes: 1024 }
  } })
  p.receive(open)
  assert.deepEqual(p.closed, ['invalid-setup'])
  const q = executor(t, { process: () => ({ data: Uint8Array.of(1) }) })
  q.receive(open)
  q.receive(work)
  assert.deepEqual(q.closed, ['invalid-output'])
  const limited = executor(t, { signal: () => ({ meta: 'too long', data: new Uint8Array(9) }) })
  limited.receive(open)
  limited.receive({ op: Op.Signal, id: 1, meta: 'produce' })
  assert.deepEqual(limited.closed, ['invalid-signal'])
})

test('only bounded adapter fault codes cross the port and reserve clean closure', { timeout: 3000 }, async t => {
  for (const [source, expected] of [
    ['trap', 'trap'], ['ordinal-exhausted', 'ordinal-exhausted'], ['closed', 'processor-error'],
    ['non-public: detail', 'processor-error'], ['x'.repeat(65), 'processor-error'],
  ]) {
    const p = executor(t, { process() { throw new GuestFault(source) } })
    const reason = await new Promise<string>(onClosed => {
      const session = connect(p.remote, {
        generation, offer,
        onReady() { session.work({ start: 0, count: 1, outputBytes: 1 }) },
        onSignal() {}, onResult() {}, onClosed,
      })
    })
    assert.deepEqual(p.closed, [expected])
    assert.equal(reason, 'fault-' + expected)
  }
})

test('executor callbacks cannot synchronously dispatch a nested command or cleanup', t => {
  const trace: string[] = []
  const p = executor(t, {
    process() {
      trace.push('start')
      p.receive({ op: Op.Signal, id: 2, meta: 3 })
      trace.push('end')
      return { data: Uint8Array.of(0, 0) }
    },
    signal() { trace.push('nested') },
    close(code) { trace.push(code) },
  })
  p.receive(open)
  p.receive(work)
  assert.deepEqual(trace, ['start', 'end', 'reentrant-command'])
})
