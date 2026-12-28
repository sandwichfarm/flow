import assert from 'node:assert/strict'
import test from 'node:test'
import { startSupervisor } from '../src/iframe-supervisor.ts'
import { prepareIframe } from '../src/iframe-document.ts'
import { createHash } from 'node:crypto'

function realm(t: test.TestContext) {
  class Element {
    content = ''
    set innerHTML(content: string) { this.content = content }
    set outerHTML(content: string) { this.content = content }
    insertAdjacentHTML(_position: string, text: string) { this.content += text }
  }
  class Document {
    readyState = 'loading'
    createElement() { return new Element() }
    createElementNS() { return new Element() }
    currentScript = {
      getAttribute() {
        return encodeURIComponent(JSON.stringify({ title: 'Example', source: 'source', surface: [] }))
      },
    }
  }
  const parents: MessagePort[] = []
  const replacements: string[] = []
  const document = new Document()
  const window = Object.assign(new EventTarget(), {
    RTCTest: class {},
    parent: {
      postMessage(data: object, target: string, ports: MessagePort[]) {
        assert.deepEqual(data, { type: 'napplet.hello' })
        assert.equal(target, '*')
        assert.equal(ports.length, 1)
        parents.push(...ports)
      },
    },
    location: { replace: (target: string) => replacements.push(target) },
    setTimeout, clearTimeout,
  })
  const environment = { Element, Document, document, window }
  Object.assign(globalThis, environment)
  t.after(() => {
    for (const port of parents) port.close()
    for (const name of Object.keys(environment)) Reflect.deleteProperty(globalThis, name)
  })
  return { window, document, parents, replacements }
}

test('direct bootstrap exposes the frozen API after locking the fresh realm', async t => {
  const { window, document, parents, replacements } = realm(t)
  await import('../src/bootstrap.ts')
  assert.equal(parents.length, 1)
  assert.deepEqual(Object.keys(window.flow), ['define', 'signal'])
  assert.ok(Object.isFrozen(window.flow))
  assert.equal(window.RTCTest, undefined)
  const guest = t.mock.fn()
  window.addEventListener('message', guest)
  const unsolicited = new MessageChannel()
  const close = t.mock.method(unsolicited.port1, 'close')
  window.dispatchEvent(new MessageEvent('message', { ports: [unsolicited.port1] }))
  assert.equal(guest.mock.callCount(), 0)
  assert.equal(close.mock.callCount(), 1)
  unsolicited.port2.close()
  assert.equal(Reflect.set(window, 'mozRTCPeerConnection', class {}), false)
  assert.throws(() => document.createElement('link'), /Forbidden/)
  assert.throws(() => document.createElementNS('', 'a:iframe'), /Forbidden/)
  const el = document.createElement('div')
  el.outerHTML = '<div>ok</div>'
  el.insertAdjacentHTML('beforeend', '!')
  assert.equal(el.content, '<div>ok</div>!')
  assert.throws(() => { el.innerHTML = '<frame>' }, /Forbidden/)
  assert.throws(() => el.insertAdjacentHTML('afterbegin', '<link>'), /Forbidden/)
  window.dispatchEvent(new Event('error'))
  window.dispatchEvent(new Event('error'))
  assert.deepEqual(replacements, [])
  window.dispatchEvent(new Event('load'))
  assert.deepEqual(replacements, ['about:blank'])
})

test('inert strict code enters only the encoded model after complete admission', async () => {
  const source = 'const text = "<iframe>"'
  const html = '<title>Inert text</title><script type="application/flow">' + source + '</script>'
  const digest = createHash('sha256').update(html).digest('hex')
  const result = await prepareIframe({ html, digest, onRevoked() {} })
  assert.ok(!result.includes(source))
  assert.match(result, /worker-src blob:/)
  const data = /<script data-document="([^"]+)">/.exec(result)
  assert.equal(JSON.parse(decodeURIComponent(data[1])).source, source)
})

const model = { title: 'Meter', source: 'source', surface: [] }

function supervisor(t: test.TestContext) {
  const frame = realm(t)
  frame.document.readyState = 'complete'
  const released = t.mock.method(URL, 'revokeObjectURL')
  let instance: Worker
  let blocked = false
  let startup: MessagePort[] = []
  class Worker {
    onmessage?: (event: {data: string}) => void
    terminated = false
    constructor() {
      if (blocked) throw new Error('Unsupported Worker policy')
      instance = this
    }
    postMessage(data: { port: MessagePort, uiPort: MessagePort }, transfer: MessagePort[]) {
      assert.deepEqual(transfer, [data.port, data.uiPort])
      startup = transfer
    }
    terminate() { this.terminated = true }
  }
  Object.assign(globalThis, { Worker })
  t.after(() => {
    for (const port of startup) port.close()
    Reflect.deleteProperty(globalThis, 'Worker')
  })
  return {
    ...frame, block() { blocked = true },
    emit(data: string) { instance.onmessage?.({ data }) },
    stopped: () => instance.terminated, released: () => released.mock.callCount(),
  }
}

test('strict bootstrap revokes the blob URL if worker construction fails', t => {
  const state = supervisor(t)
  state.block()
  assert.throws(() => startSupervisor(model), /Unsupported Worker/)
  assert.equal(state.released(), 1)
  assert.equal(state.parents.length, 0)
})

test('strict launch cannot hand off after a failed initialization', t => {
  const state = supervisor(t)
  startSupervisor(model)
  state.emit('failure')
  state.emit('ready')
  assert.equal(state.released(), 1)
  assert.ok(state.stopped())
  assert.equal(state.parents.length, 0)
  assert.deepEqual(state.replacements, ['about:blank'])
})

test('a hung guest is terminated independently after a second of uninterrupted work', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const state = supervisor(t)
  await import('../src/strict-bootstrap.ts')
  assert.equal(state.released(), 0)
  state.emit('ready')
  assert.equal(state.released(), 1)
  assert.equal(state.parents.length, 1)
  state.emit('busy')
  state.emit('idle')
  t.mock.timers.tick(1001)
  assert.equal(state.stopped(), false)
  state.emit('busy')
  t.mock.timers.tick(1000)
  assert.ok(state.stopped())
  assert.deepEqual(state.replacements, ['about:blank'])
})

test('a late idle notification cannot overtake the interpreter deadline', t => {
  let now = 1
  t.mock.method(performance, 'now', () => now)
  const state = supervisor(t)
  startSupervisor(model)
  state.emit('ready')
  state.emit('busy')
  now += 1000
  state.emit('idle')
  assert.ok(state.stopped())
  assert.deepEqual(state.replacements, ['about:blank'])
})
