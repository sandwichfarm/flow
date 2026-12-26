import assert from 'node:assert/strict'
import test from 'node:test'
import { runProcessor } from '../src/processor-realm.ts'
import type { FlowAPI } from '../src/types.ts'

function workerRealm(t: test.TestContext) {
  const events = new Map<string, (event: object) => void>()
  const traffic: number[] = []
  const ports: MessagePort[] = []
  let terminations = 0
  let failPosts = false
  class WorkerRealm {
    DedicatedWorkerGlobalScope = WorkerRealm
    origin = 'null'
    Math = { random() { throw new Error('Entropy should be disabled') } }
    RTCProbe = class {}
    declare flow: FlowAPI
    declare window: { flow: FlowAPI }
    get navigator() { throw new Error('Avoid invoking inherited capability getters') }
    addEventListener(name: string, handler: (event: object) => void) { events.set(name, handler) }
    postMessage(data: number, options?: { transfer: MessagePort[] }) {
      if (failPosts) throw new Error('Synthetic send refusal')
      traffic.push(data)
      if (options) ports.push(...structuredClone(options.transfer, options))
    }
    close() { terminations++ }
  }
  const scope = new WorkerRealm()
  const register = () => scope.flow.define({ profile: 'copy/1', name: 'Test', role: 'insert' }, { process() {} })
  function emit(data: number, extras: MessagePort[] = [], isTrusted = true) {
    const stopImmediatePropagation = t.mock.fn()
    events.get('message')!({ data, ports: extras, isTrusted, stopImmediatePropagation })
    assert.equal(stopImmediatePropagation.mock.callCount(), 1)
  }
  t.after(() => {
    events.get('messageerror')?.({})
    for (const port of ports) port.close()
  })
  return {
    scope, register, traffic, ports, emit,
    stopped: () => terminations,
    blockPosts: () => { failPosts = true },
    rejectTask: () => events.get('unhandledrejection')!({}),
  }
}

test('require an opaque dedicated realm before installing a private endpoint', t => {
  const { scope } = workerRealm(t)
  const entry = t.mock.fn()
  scope.origin = 'https://example.invalid'
  assert.throws(() => runProcessor(scope, entry), /opaque dedicated/)
  assert.throws(() => runProcessor({}, entry), /opaque dedicated/)
  assert.equal(entry.mock.callCount(), 0)
})

test('register before handoff and deny ambient authority on the worker and its prototypes', t => {
  const w = workerRealm(t)
  runProcessor(w.scope, () => {
    assert.equal(w.traffic.length, 0)
    assert.equal(w.scope.window.flow, w.scope.flow)
    assert.ok(Object.isFrozen(w.scope.window) && Object.isFrozen(w.scope.flow))
    assert.deepEqual(Object.keys(w.scope.flow), ['define', 'signal'])
    for (const name of ['event', 'Worker', 'navigator', 'postMessage', 'RTCProbe', 'SharedArrayBuffer', 'WebAssembly']) {
      assert.equal(Reflect.get(w.scope, name), undefined)
      assert.equal(Reflect.set(w.scope, name, 1), false)
      assert.equal(Reflect.get(Object.getPrototypeOf(w.scope), name), undefined)
    }
    assert.equal(w.scope.Math.random, undefined)
    w.register()
  })
  assert.equal(w.ports.length, 1)
  assert.deepEqual(w.traffic, [0])
  w.emit(1)
  w.emit(2)
  w.emit(2)
  assert.deepEqual(w.traffic, [0, 1, 2, -1])
  w.rejectTask()
  assert.equal(w.stopped(), 1)
})

test('failure to remove ambient event denies the reviewed entry', t => {
  const w = workerRealm(t)
  Object.defineProperty(w.scope, 'event', { value: 'blocked', configurable: false })
  const entry = t.mock.fn()
  runProcessor(w.scope, entry)
  assert.equal(entry.mock.callCount(), 0)
  assert.deepEqual(w.traffic, [-1])
  assert.equal(w.stopped(), 1)
})

test('missing, failed, asynchronous and duplicate definitions cannot expose the port', t => {
  for (const mode of ['missing', 'failed', 'async', 'duplicate', 'closed']) {
    const w = workerRealm(t)
    runProcessor(w.scope, () => {
      if (mode === 'missing') return
      if (mode === 'failed') throw new Error('registration failed')
      w.register()
      if (mode === 'duplicate') w.register()
      if (mode === 'async') return Promise.resolve()
      if (mode === 'closed') w.rejectTask()
    })
    assert.deepEqual(w.traffic, [-1])
    assert.equal(w.ports.length, 0)
    assert.equal(w.stopped(), 1)
  }
})

test('refuse unexpected or synthetic supervisor traffic and close every transferred authority', t => {
  const channel = new MessageChannel()
  const closed = t.mock.method(channel.port1, 'close')
  const w = workerRealm(t)
  runProcessor(w.scope, w.register)
  w.emit(1, [channel.port1])
  assert.equal(closed.mock.callCount(), 1)
  channel.port2.close()
  assert.equal(w.stopped(), 1)
  const other = workerRealm(t)
  runProcessor(other.scope, other.register)
  other.emit(1, [], false)
  assert.deepEqual(other.traffic, [0, -1])
})

test('failure to announce even a terminal result still closes the worker', t => {
  const w = workerRealm(t)
  w.blockPosts()
  assert.throws(() => runProcessor(w.scope, w.register), /Synthetic send refusal/)
  assert.equal(w.stopped(), 1)
  assert.equal(w.ports.length, 0)
})
