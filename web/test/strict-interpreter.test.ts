import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { parseStrictDocument } from '../src/strict.ts'
import { createInterpreter } from '../src/strict/interpreter.ts'

const info = "{ name: 'Probe', profile: 'probe/1', role: 'test' }"
const guest = (callbacks: string) => 'flow.define(' + info + ', {' + callbacks + '})'
const work = () => ({
  name: 'process' as const,
  meta: { start: 0, count: 2, meta: { hasInput: true, events: [{ kind: 'param', id: 'gain', t: 1, value: 0.5 }] } },
  input: new Uint8Array(new Float32Array([1, -2, 0.5, 1]).buffer),
  output: new Uint8Array(16),
})

test('the editable gain effect handles ordered automation and exact state restore', async t => {
  const html = await readFile(new URL('../../examples/gain.html', import.meta.url), 'utf8')
  const vm = await createInterpreter(parseStrictDocument(html).source)
  t.after(() => vm.dispose())
  assert.equal(vm.description.profile, 'wubl.audio/1')
  assert.deepEqual(vm.call({ name: 'open', meta: { rate: 48000 } }), [[], [], []])
  const signal = (meta: unknown) => vm.call({ name: 'signal', meta })
  assert.deepEqual(signal({ type: 'configure', encoding: 'f32', channels: 2 })[1], [[{ type: 'ready' }]])
  const job = work()
  assert.deepEqual(vm.call(job)[2], [['set', 'gain', 0.5], ['set', 'level', '0.50']])
  assert.deepEqual([...new Float32Array(job.output.buffer)], [1, -2, 0.25, 0.5])
  const state = { params: { gain: 0.5 }, device: null }
  assert.deepEqual(signal({ type: 'state.get', id: 7 })[1], [[{ type: 'state', id: 7, state }]])
  assert.deepEqual(signal({ type: 'state.set', state: { params: { gain: 10 } } })[2][0], ['set', 'gain', 2])
  const meta = { ...job.meta, meta: { hasInput: true, events: [] } }
  vm.call({ ...job, meta })
  assert.deepEqual([...new Float32Array(job.output.buffer)], [2, -4, 1, 2])
  meta.meta.hasInput = false
  vm.call({ ...job, meta })
  assert(job.output.every(sample => sample === 0))
  assert.throws(() => signal({ type: 'configure', encoding: 'i16', channels: 1 }))
})

test('split input becomes one private metered span and the destination starts at zero', async t => {
  const vm = await createInterpreter(guest(`
    process({input, output, auxiliary}) {
      if (auxiliary !== undefined || output.some(x => x)) throw Error('private layout exposed')
      output.set(input)
      input.fill(255)
      return input.length
    }
  `))
  t.after(() => vm.dispose())
  const storage = Uint8Array.of(99, 1, 2, 3, 4, 99)
  const first = storage.subarray(1, 3)
  const second = storage.subarray(3, 5)
  const output = new Uint8Array(4).fill(17)
  const invoke = (input: Uint8Array, auxiliary?: Uint8Array) =>
    vm.call({ name: 'process', input, auxiliary, output })[0]
  assert.deepEqual(invoke(first, second), [4])
  assert.deepEqual(output, Uint8Array.of(1, 2, 3, 4))
  assert.deepEqual(storage, Uint8Array.of(99, 1, 2, 3, 4, 99))
  assert.deepEqual(invoke(new Uint8Array(0), second), [2])
  assert.deepEqual(output, Uint8Array.of(3, 4, 0, 0))
  const whole = new Uint8Array(new Float32Array([-0]).buffer)
  whole.slice = () => { throw Error('redundant host snapshot') }
  assert.deepEqual(invoke(whole), [4])
  assert(Object.is(new Float32Array(output.buffer)[0], -0))
  assert(Object.is(new Float32Array(whole.buffer)[0], -0))
})

test('only plain data crosses the interpreter boundary, including Uint8Array subviews', async t => {
  const vm = await createInterpreter(`
    let old, state
    const descriptor = ${info}
    if (flow.signal('early')) throw 0
    window.flow.define(descriptor, {
      open(offer) {
        if (arguments.length !== 1) throw 0
        state = offer.config.value
      },
      signal(message, data) {
        if (arguments.length !== 2) throw 0
        flow.signal({ state, message }, data.subarray(1, 3))
        data.fill(0)
      },
      process({ input, output, meta }) {
        if (arguments.length !== 1) throw 0
        if (old) old.fill(255)
        old = output
        output.set(input)
        input.fill(0)
        return { count: meta.events.length, samples: new Uint8Array([0, 255]), status: [true, false, null, 0.25] }
      },
      control(event) {
        if (arguments.length !== 1) throw 0
        flow.draw(event.id, [['clear']])
      },
      close() { if (arguments.length || flow.signal('late')) throw 0 }
    })
    descriptor.name = 'Replacement'
  `)
  t.after(() => vm.dispose())
  assert.equal(vm.description.name, 'Probe')
  const bytes = Uint8Array.of(99, 1, 2, 3, 99)
  vm.call({ name: 'open', meta: { config: { value: bytes.subarray(1, 3) } } })
  const reply = vm.call({ name: 'signal', meta: 'bounded', input: bytes.subarray(1, 4) })
  assert.deepEqual(reply[1], [[{ state: Uint8Array.of(1, 2), message: 'bounded' }, Uint8Array.of(2, 3)]])
  assert.deepEqual(bytes, Uint8Array.of(99, 1, 2, 3, 99))
  const first = work()
  const second = work()
  assert.deepEqual(vm.call(first)[0], [{ count: 1, samples: Uint8Array.of(0, 255), status: [true, false, null, 0.25] }])
  vm.call(second)
  assert.deepEqual(first.output, second.output)
  assert.deepEqual(first.input, work().input)
  assert.deepEqual(first.output, first.input)
  assert.deepEqual(vm.call({ name: 'control', meta: { id: 'preview' } })[2], [['draw', 'preview', [['clear']]]])
  assert.deepEqual(vm.call({ name: 'close' }), [[], [], []])
})

test('caught native serialization errors cannot hide a rejected operation', async () => {
  const detached = 'const v = new Uint8Array(4); v.buffer.transfer();'
  const failed = 'try { flow.define({...' + info + ', field:v}, {process(){}}) } catch (error) { void error }'
  await assert.rejects(createInterpreter(detached + failed + guest('process() {}')), /FLOW/)
  for (const method of ['flow.signal("bad", v)', 'flow.set("x", v)']) {
    const body = detached + 'try { ' + method + ' } catch (error) { return 42 }'
    const vm = await createInterpreter(guest('process() { ' + body + ' }'))
    try {
      assert.throws(() => vm.call(work()), /FLOW/)
    } finally {
      vm.dispose()
    }
  }
})

test('guest references resolve only inside the private JS realm', async t => {
  const vm = await createInterpreter(guest(`
    process() {
      const missing = [
        typeof fetch, typeof document, typeof localStorage, typeof navigator, typeof postMessage,
        typeof Worker, typeof parent, typeof crypto, typeof WebSocket, typeof SharedArrayBuffer,
        typeof MessageChannel, typeof SharedWorker, typeof MessagePort, typeof RTCPeerConnection,
        typeof indexedDB, typeof WebAssembly, typeof process, typeof require, typeof setTimeout,
        typeof Proxy, typeof Function, typeof Math.random, typeof Date, typeof eval,
        typeof (()=>{}).constructor, typeof (async ()=>{}).constructor, typeof performance,
        typeof Promise, typeof RegExp, typeof Atomics, typeof console, typeof nostr,
        typeof globalThis.dispatch, typeof globalThis.method, typeof flow.port,
      ]
      return {
        same: flow === window.flow, frozen: Object.isFrozen(flow), window: Object.keys(window),
        api: Object.keys(flow).sort(), leaked: missing.filter(type => type !== 'undefined')
      }
    }
  `))
  t.after(() => vm.dispose())
  assert.deepEqual(vm.call(work())[0], [{
    same: true, frozen: true, window: ['flow'], api: ['define', 'draw', 'set', 'signal'], leaked: [],
  }])
})

test('initialization is metered, single-use, synchronous and does not run host getters', async () => {
  const valid = guest('process() {}')
  for (const source of [
    '', 'this code is not valid', valid + ';' + valid, 'while(true){}',
    'new Uint8Array(17 * 1024 * 1024)', 'function recurse(){ recurse() } recurse()',
    'throw { get message() { while (true) {} } }', 'import("ignored");' + valid,
    '(async () => { await 0 })();' + valid, 'Object.prototype.toJSON = () => 1;' + valid,
    'flow.define({}, {process(){}})', 'flow.define(' + info + ', null)',
    'flow.define({... ' + info + ', extra:"a".repeat(65536)}, {process(){}})',
    guest(''), guest('process: null'), guest('async process(){}'),
    guest('get process(){ while(true){} }'), guest('process(){}, fetch(){}'),
    guest('process(){}, *open(){}'), 'flow.set("early",0);' + valid,
  ]) await assert.rejects(createInterpreter(source), /FLOW/, source)
})

test('every callback is metered and refuses executable or unbounded results', async () => {
  for (const expression of [
    'while (true) {}', 'new Uint8Array(17 * 1024 * 1024)', 'function f(){ f() } f()',
    'return { get a() { while(true){} } }', 'return { toJSON() { return 1 } }',
    'return new Map()', 'return NaN', 'return Infinity', 'return 1n', 'return 2 ** 53',
    'return { constructor: [0] }', 'return { prototype: 0 }', 'return { ["__proto__"]: 0 }',
    'return { [Symbol()]: 0 }', 'return Object.create({a: 1})', 'return new Array(8)',
    'const v = {}; v.self = v; return v', 'return Array(16385).fill(0)',
    'return new Uint8Array(655361)', 'return "a".repeat(655361)', 'return "a".repeat(65536)',
    'return Object.defineProperty({}, "hidden", { value: 1 })',
    'try { flow.signal("x", {}) } catch (_) { return 1 }',
    'const v = new Float32Array([0.75]); Object.setPrototypeOf(v, Uint8Array.prototype); flow.signal("x", v)',
    'for (let i=0; i<65; i++) flow.signal("flood")',
    'for (let i=0; i<65; i++) flow.set("output", "x")',
    'flow.define({}, {})', 'flow.signal("bad", null)', 'output.buffer.transfer()',
  ]) {
    const vm = await createInterpreter(guest('process({output}) {' + expression + '}'))
    try {
      assert.throws(() => vm.call(work()), /FLOW/, expression)
    } finally {
      vm.dispose()
    }
  }
  for (const name of ['open', 'signal', 'control', 'close'] as const) {
    const vm = await createInterpreter(guest('process(){}, ' + name + '(){ while(true){} }'))
    assert.throws(() => vm.call({ name }), /FLOW/)
    vm.dispose()
  }
})
