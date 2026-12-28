import assert from 'node:assert/strict'
import test from 'node:test'
import { startProcessor } from '../src/processor-supervisor.ts'

function frame(t: test.TestContext, source = 'flow.define()') {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const released = t.mock.method(URL, 'revokeObjectURL')
  const history: string[] = []
  const challenges: number[] = []
  const transfers: MessagePort[] = []
  let denied = ''
  let worker: Worker
  let code = encodeURIComponent(source)
  let clock = 0
  t.mock.method(performance, 'now', () => clock)

  class Element {
    content = ''
    set innerHTML(text: string) { this.content = text }
    set outerHTML(text: string) { this.content = text }
    insertAdjacentHTML(_where: string, text: string) { this.content = text }
  }
  class Document {
    readyState = 'complete'
    currentScript = { getAttribute: () => code, removeAttribute: () => { code = '' } }
    head = { appendChild(meta: Element) { history.push(meta.content) } }
    createElement() { return new Element() }
    createElementNS() { return new Element() }
  }
  class Worker {
    onmessage?: (event: object) => void
    onmessageerror?: () => void
    constructor(url: string) {
      assert.match(url, /^blob:/)
      if (denied === 'construction') throw new Error('Unsupported Worker policy')
      worker = this
      history.push('started')
    }
    postMessage(data: number) {
      if (denied === 'probe') throw new Error('Progress unavailable')
      challenges.push(data)
    }
    terminate() { history.push('stopped') }
  }
  const window = Object.assign(new EventTarget(), {
    setTimeout, clearTimeout, Worker,
    parent: {
      postMessage(data: object, target: string, ports: MessagePort[]) {
        assert.deepEqual(data, { type: 'napplet.hello' })
        assert.equal(target, '*')
        if (denied === 'handoff') throw new Error('No handoff')
        transfers.push(...ports)
        history.push('handoff')
      },
    },
    location: { replace: (target: string) => history.push(target) },
  })
  const globals = { Element, Document, document: new Document(), window, Worker }
  Object.assign(globalThis, globals)
  t.after(() => {
    window.dispatchEvent(new Event('pagehide'))
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key)
  })
  function port() {
    const { port1, port2 } = new MessageChannel()
    t.after(() => { port1.close(); port2.close() })
    return { value: port1, close: t.mock.method(port1, 'close') }
  }
  return {
    port, window, history, challenges, transfers,
    emitted: () => code,
    retired: () => released.mock.callCount(),
    deny: (operation: string) => { denied = operation },
    advance: (elapsed: number) => { clock += elapsed },
    deliver: (data: number, ports: MessagePort[] = [], isTrusted = true) => worker.onmessage?.({ data, ports, isTrusted }),
    lose: () => worker.onmessageerror?.(),
  }
}

const locked = "worker-src 'none'; script-src 'none'"

test('the verified supervisor admits exactly one port after acknowledging worker launch', t => {
  const f = frame(t)
  startProcessor()
  assert.equal(f.window.Worker, undefined)
  assert.equal(f.emitted(), '')
  assert.equal(f.retired(), 0)
  assert.deepEqual(f.history, ['started'])
  const port = f.port()
  f.deliver(0, [port.value])
  assert.deepEqual(f.history, ['started', locked, 'handoff'])
  assert.deepEqual(f.transfers, [port.value])
  assert.equal(f.retired(), 1)
  t.mock.timers.tick(500)
  f.deliver(1)
  t.mock.timers.tick(500)
  f.deliver(2)
  assert.deepEqual(f.challenges, [1, 2])
  f.window.dispatchEvent(new Event('pagehide'))
  t.mock.timers.tick(4000)
  assert.deepEqual(f.history, ['started', locked, 'handoff', 'stopped'])
  assert.equal(f.retired(), 1)
})

for (const [label, source] of [['missing', ''], ['oversize', 'a'.repeat(2 * 1024 * 1024)]]) {
  test('refuse ' + label + ' bootstrap even before a blob URL is created', t => {
    const f = frame(t, source)
    assert.throws(startProcessor, /entry unavailable|byte limit/)
    assert.equal(f.retired(), 0)
    assert.deepEqual(f.history, [])
  })
}

test('failed construction revokes the Blob URL exactly once', t => {
  const f = frame(t)
  f.deny('construction')
  startProcessor()
  assert.equal(f.retired(), 1)
  assert.deepEqual(f.history, ['about:blank'])
})

for (const bad of ['synthetic', 'extra', 'no-port', 'wrong-data', 'late', 'repeat', 'handoff']) {
  test('reject ' + bad + ' handoff and retire every received port', t => {
    const f = frame(t)
    startProcessor()
    const first = f.port()
    const second = f.port()
    if (bad === 'late') f.lose()
    if (bad === 'repeat') f.deliver(0, [f.port().value])
    if (bad === 'handoff') f.deny('handoff')
    const ports = bad === 'extra' ? [first.value, second.value] : bad === 'no-port' ? [] : [first.value]
    f.deliver(bad === 'wrong-data' ? 5 : 0, ports, bad !== 'synthetic')
    assert.equal(first.close.mock.callCount(), bad === 'no-port' ? 0 : 1)
    assert.equal(second.close.mock.callCount(), bad === 'extra' ? 1 : 0)
    assert.equal(f.retired(), 1)
    assert.equal(f.transfers.length, bad === 'repeat' ? 1 : 0)
    assert.deepEqual(f.history.slice(-2), ['stopped', 'about:blank'])
  })
}

for (const issue of ['timeout', 'late', 'repeat', 'wrong-sequence', 'probe', 'unsolicited']) {
  test('external watchdog retires a worker on ' + issue, t => {
    const f = frame(t)
    startProcessor()
    f.deliver(0, [f.port().value])
    if (issue === 'probe') f.deny('probe')
    if (issue !== 'unsolicited') t.mock.timers.tick(500)
    if (issue === 'repeat') f.deliver(1)
    if (issue === 'late') f.advance(1000)
    if (issue === 'timeout') t.mock.timers.tick(1000)
    else f.deliver(issue === 'wrong-sequence' ? 2 : 1)
    assert.equal(f.retired(), 1)
    assert.deepEqual(f.history, ['started', locked, 'handoff', 'stopped', 'about:blank'])
    assert.equal(f.transfers.length, 1)
  })
}
