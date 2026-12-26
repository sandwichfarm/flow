import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { checkedDocument } from '../src/iframe-budget.ts'
import { mountIframe } from '../src/iframe.ts'
import { prepareIframe, requireEmbeddingPolicy } from '../src/iframe-document.ts'
import { bindPort } from '../src/channel.ts'

function pin(html = '<script>flow</script>') {
  const digest = createHash('sha256').update(html).digest('hex')
  return { html, digest, applicationPin: digest }
}

class Frame extends EventTarget {
  isConnected = false
  contentWindow = { closed: false, length: 0 }
  srcdoc = ''
  title = ''
  sandbox = ''
  setAttribute(name: string, value: string) {
    assert.equal(name, 'sandbox')
    this.sandbox = value
  }
  remove() { this.isConnected = false }
}

function page(t: test.TestContext) {
  const events = new Map<string, (event: object) => void>()
  const timers = new Map<number, () => void>()
  const policy = { httpEquiv: 'content-security-policy', content: "frame-src 'none'" }
  let counter = 0
  let inspect: () => void
  let mutate: () => void
  let append: (frame: Frame) => void
  let missing = false
  const host = {
    addEventListener(name: string, fn: (event: object) => void) { events.set(name, fn) },
    removeEventListener(name: string) { events.delete(name) },
    setInterval(fn: () => void) { inspect = fn; return 42 },
    clearInterval(id: number) { assert.equal(id, 42) },
    setTimeout(fn: () => void) { timers.set(++counter, fn); return counter },
    clearTimeout(id: number) { timers.delete(id) },
  }
  class Observer {
    constructor(fn: () => void) { mutate = fn }
    observe() {}
    disconnect() {}
  }
  const doc = {
    head: { querySelectorAll: () => [{ httpEquiv: 'content-type' }, policy] },
    createElement() { return new Frame() },
  }
  const container = {
    isConnected: true, ownerDocument: doc,
    appendChild(frame: Frame) {
      frame.isConnected = true
      if (missing) Reflect.set(frame, 'contentWindow', null)
      append(frame)
    },
  }
  const globals = { window: host, document: doc, MutationObserver: Observer }
  Object.assign(globalThis, globals)
  t.after(() => {
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key)
    assert.equal(timers.size, 0)
    assert.equal(events.size, 0)
  })
  const revoked: string[] = []
  const options = {
    ...pin(), title: 'test', container,
    onRevoked: (reason: string) => revoked.push(reason),
  }
  function launch(extra = {}) {
    const next = new Promise<Frame>(resolve => { append = resolve })
    const mounted = mountIframe({ ...options, ...extra })
    return { next, mounted }
  }
  function send(source: object | null, ports: MessagePort[], extra = {}) {
    const event = { type: 'message', isTrusted: true, data: { type: 'napplet.hello' }, source, ports, ...extra }
    events.get(event.type)?.(event)
  }
  function channel() {
    const { port1, port2 } = new MessageChannel()
    const close = t.mock.method(port1, 'close')
    t.after(() => { port2.close() })
    return { port: port1, calls: () => close.mock.callCount() }
  }
  return {
    options, launch, send, channel, revoked, policy, container,
    missing() { missing = true },
    mutate: () => mutate(), inspect: () => inspect(),
    expire() { for (const timeout of timers.values()) timeout() },
  }
}

async function active(t: test.TestContext) {
  const host = page(t)
  const { next, mounted } = host.launch()
  const frame = await next
  const { port, calls } = host.channel()
  host.send(frame.contentWindow, [port])
  frame.dispatchEvent(new Event('load'))
  const binding = await mounted
  return { ...host, frame, binding, port, calls }
}

test('the verified document is injected after hashing and policy precedes every script', async t => {
  const { options } = page(t)
  const head = '<!doctype html>\n<html lang="en"><head>'
  const body = '<title>guest</title></head><body>ok</body></html>'
  const html = await prepareIframe({ ...options, ...pin(head + body) })
  assert.ok(html.startsWith(head + '<meta http-equiv="Content-Security-Policy"'))
  assert.ok(html.includes(JSON.stringify(body).replaceAll('<', '\\u003c')))
  assert.ok(!html.includes(body))
  assert.ok(html.includes('data-dispatch="deferred"'))
  assert.match(html, /worker-src 'none'/)
  assert.ok(html.indexOf("connect-src 'none'") < html.indexOf('<script'))
  for (const input of ['', '\uD800', 'a'.repeat(16 * 1024 * 1024 + 1)]) {
    await assert.rejects(prepareIframe({ ...options, html: input }), /bounded/)
  }
  const oversized = 'é'.repeat(1024 * 1024)
  await assert.rejects(prepareIframe({ ...options, applicationPin: undefined, html: oversized }), /byte limit/)
  for (const input of ['<iframe>', '<frame>', '<object>', '<embed>', '<portal>', '<link>', '<meta http-equiv>']) {
    await assert.rejects(prepareIframe({ ...options, ...pin(input) }), /Forbidden/)
  }
  await assert.rejects(prepareIframe({ ...options, html: '<script>edited</script>' }), /mismatch/)
})

test('compact comparisons in reviewed scripts do not form HTML tag names', async t => {
  const { options } = page(t)
  const loop = '<script>const BASE=3;for(let i=0;i<BASE;i++)void i</script>'
  const admitted = await prepareIframe({ ...options, ...pin(loop), dispatch: 'guarded' })
  assert.ok(admitted.includes(JSON.stringify('</head>' + loop).replaceAll('<', '\\u003c')))
  assert.ok(admitted.includes('data-dispatch="guarded"'))
  assert.ok(!admitted.includes(loop))
  for (const tag of ['base', 'IFRAME', 'fencedframe', 'LiNk']) {
    for (const end of ['>', '/>', ' ', '\t', '\f', '\n', '\r', '']) {
      await assert.rejects(prepareIframe({ ...options, ...pin(loop + '<' + tag + end) }), /Forbidden/)
    }
  }
})

test('a valid strict document with a supplied mismatched grant cannot silently launch as strict', async t => {
  const { options, launch } = page(t)
  const html = '<title>Valid</title><script type="application/flow">' +
    'window.flow.define({profile:"probe/1",name:"Probe",role:"probe"},{process(){}})</script>'
  const strict = { ...pin(html), applicationPin: undefined }
  assert.match(await prepareIframe({ ...options, ...strict }), /data-document=/)
  for (const change of [
    { ...strict, applicationPin: 'f'.repeat(64) }, { ...strict, dispatch: 'guarded' },
    { ...strict, dispatch: 'deferred' }, { ...pin(), dispatch: 'from-author' },
  ]) {
    await assert.rejects(prepareIframe({ ...options, ...change }), /pin|dispatch/)
    await assert.rejects(launch(change).mounted, /pin|dispatch/)
  }
})

test('forwarding preserves frame supervision and excludes a second local endpoint', async t => {
  const { binding, port, calls, frame, inspect, revoked } = await active(t)
  const other = binding.forward!()
  assert.ok(other instanceof MessagePort)
  assert.notEqual(other, port)
  assert.throws(() => binding.forward!(), /cannot be forwarded/)
  assert.throws(() => bindPort(port, { receive() {}, fail() {} }), /already bound/)
  frame.contentWindow.length = 1
  inspect()
  binding.dispose()
  assert.equal(calls(), 1)
  assert.equal(revoked.length, 1)
  assert.equal(frame.isConnected, false)
  assert.throws(() => binding.forward!(), /cannot be forwarded/)
})

test('forwarding refuses a disposed, already claimed or already detached frame', async t => {
  const disposed = await active(t)
  disposed.binding.dispose()
  assert.throws(() => disposed.binding.forward!(), /cannot be forwarded/)
  const claimed = await active(t)
  const handler = bindPort(claimed.port, { receive() {}, fail() {} })
  assert.throws(() => claimed.binding.forward!(), /already bound/)
  handler.close()
  claimed.binding.dispose()
  const detached = await active(t)
  detached.frame.isConnected = false
  assert.throws(() => detached.binding.forward!(), /cannot be forwarded/)
  assert.equal(detached.revoked.length, 1)
})

test('embedding requires connected, local, explicitly restricted head', t => {
  const { container, policy } = page(t)
  requireEmbeddingPolicy(container)
  for (const content of ["default-src 'none'", "frame-src 'none' https:", "frame-src *; frame-src 'none'", "frame-src\u00a0'none'"]) {
    policy.content = content
    assert.throws(() => requireEmbeddingPolicy(container), /frame-src/)
  }
  policy.content = "default-src *; FRAME-SRC   'none'; script-src 'unsafe-inline'"
  requireEmbeddingPolicy(container)
  assert.throws(() => requireEmbeddingPolicy({ ...container, isConnected: false }), /connected/)
  assert.throws(() => requireEmbeddingPolicy({ ...container, ownerDocument: {} }), /connected/)
})

test('invalid timeout, timed-out verification and missing window leave no registered frame', async t => {
  const host = page(t)
  await assert.rejects(host.launch({ signal: {} }).mounted, /options/)
  await assert.rejects(host.launch({ timeoutMs: 0 }).mounted, /timeout/)
  const slow = host.launch()
  host.expire()
  await assert.rejects(slow.mounted, /timed out/)
  host.missing()
  const { mounted, next } = host.launch()
  await assert.rejects(mounted, /Missing/)
  assert.equal((await next).isConnected, false)
  assert.deepEqual(host.revoked, [])
})

test('load alone never binds, unknown windows cannot claim or lose ports', async t => {
  const { launch, channel, send, expire } = page(t)
  const { mounted, next } = launch()
  const frame = await next
  frame.dispatchEvent(new Event('load'))
  const other = channel()
  send({}, [other.port])
  send(null, [other.port])
  assert.equal(other.calls(), 0)
  other.port.close()
  expire()
  await assert.rejects(mounted, /timed out/)
  assert.equal(frame.isConnected, false)
})

test('malformed first handoff always closes every supplied port and revokes before retry', async t => {
  const host = page(t)
  for (const [extra, count] of [
    [{}, 0], [{}, 2], [{ isTrusted: false }, 1], [{ type: 'messageerror' }, 1],
    [{ data: null }, 1], [{ data: { type: 'flow.hello' } }, 1],
    [{ data: { type: 'napplet.hello', alias: 'guest' } }, 1],
  ] as const) {
    const { mounted, next } = host.launch()
    const frame = await next
    const channels = Array.from({ length: count }, () => host.channel())
    host.send(frame.contentWindow, channels.map(c => c.port), extra)
    host.send(frame.contentWindow, [])
    await assert.rejects(mounted, /handoff/)
    assert.equal(frame.isConnected, false)
    for (const c of channels) assert.equal(c.calls(), 1)
  }
})

test('first handoff waits for load, duplicate messages close old and incoming ports', async t => {
  const { frame, port, calls, channel, send, binding, revoked } = await active(t)
  assert.equal(binding.port, port)
  assert.equal(binding.frame, frame)
  assert.equal(frame.title, 'test')
  assert.equal(frame.sandbox, 'allow-scripts')
  const later = channel()
  send(frame.contentWindow, [later.port])
  binding.dispose()
  assert.equal(frame.isConnected, false)
  assert.equal(revoked.length, 1)
  assert.equal(calls(), 1)
  assert.equal(later.calls(), 1)
})

test('two active frames never share one endpoint', async t => {
  const { port, binding, launch, send } = await active(t)
  const { mounted, next } = launch()
  const frame = await next
  send(frame.contentWindow, [port])
  await assert.rejects(mounted, /handoff/)
  assert.equal(frame.isConnected, false)
  binding.dispose()
})

test('load then handoff also works and disposal is silent and idempotent', async t => {
  const { launch, send, channel, revoked } = page(t)
  const { next, mounted } = launch()
  const frame = await next
  frame.dispatchEvent(new Event('load'))
  const { port, calls } = channel()
  send(frame.contentWindow, [port])
  const binding = await mounted
  binding.dispose()
  binding.dispose()
  assert.equal(calls(), 1)
  assert.equal(revoked.length, 0)
})

for (const name of ['load', 'error', 'close', 'messageerror', 'mutation', 'detachment', 'nested']) {
  test('terminal lifetime signal on ' + name, async t => {
    const { frame, port, inspect, mutate, revoked, calls, binding } = await active(t)
    if (name === 'load' || name === 'error') frame.dispatchEvent(new Event(name))
    if (name === 'close' || name === 'messageerror') port.dispatchEvent(new Event(name))
    if (name === 'mutation') mutate()
    if (name === 'detachment') { frame.remove(); inspect() }
    if (name === 'nested') { frame.contentWindow.length = 1; inspect() }
    assert.equal(frame.isConnected, false)
    assert.equal(revoked.length, 1)
    assert.equal(calls(), 1)
    binding.dispose()
  })
}

test('child detection stops a queued message and closes additional ports before dispatch', async t => {
  const { frame, port, channel, revoked } = await active(t)
  let delivered = 0
  port.addEventListener('message', () => { delivered++ })
  port.dispatchEvent(new MessageEvent('message'))
  frame.contentWindow.length = 1
  const extra = channel()
  port.dispatchEvent(new MessageEvent('message', { ports: [extra.port] }))
  assert.equal(delivered, 1)
  assert.equal(extra.calls(), 1)
  assert.equal(revoked.length, 1)
})

test('a late handoff cannot overtake the startup deadline', async t => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const host = page(t)
  const { next, mounted } = host.launch({ timeoutMs: 200 })
  const frame = await next
  const channel = host.channel()
  frame.dispatchEvent(new Event('load'))
  now = 200
  host.send(frame.contentWindow, [channel.port])
  await assert.rejects(mounted, /timed out/)
  assert.equal(channel.calls(), 1)
  assert.equal(frame.isConnected, false)
})

test('only pending mounts obey cancellation, including after hello and before load', async t => {
  const host = page(t)
  const early = new AbortController()
  early.abort()
  await assert.rejects(host.launch({ signal: early.signal }).mounted, { name: 'AbortError' })
  for (const beforeLoad of [true, false]) {
    const controller = new AbortController()
    const { mounted, next } = host.launch({ signal: controller.signal })
    const frame = await next
    const channel = host.channel()
    host.send(frame.contentWindow, [channel.port])
    if (!beforeLoad) frame.dispatchEvent(new Event('load'))
    controller.abort()
    if (beforeLoad) await assert.rejects(mounted, { name: 'AbortError' })
    else {
      const binding = await mounted
      assert.equal(frame.isConnected, true)
      binding.dispose()
    }
    assert.equal(channel.calls(), 1)
    assert.equal(frame.isConnected, false)
  }
  assert.deepEqual(host.revoked, [])
})

test('strict admission charges pending and active frames, never application pins', async t => {
  const host = page(t)
  const html = '<title>Probe</title><script type="application/flow">flow.define()</script>'
  const strict = { ...pin(html), applicationPin: undefined }
  const { next, mounted } = host.launch({ ...strict, signal: new AbortController().signal })
  const frame = await next
  const channel = host.channel()
  host.send(frame.contentWindow, [channel.port])
  frame.dispatchEvent(new Event('load'))
  const binding = await mounted

  function queue(options: object) {
    const controller = new AbortController()
    const { mounted } = host.launch({ ...options, signal: controller.signal })
    return { controller, mounted }
  }
  const pending = Array.from({ length: 15 }, () => queue(strict))
  const full = host.launch(strict)
  pending.push(queue(pin()))
  binding.dispose()
  binding.dispose()
  pending.push(queue(strict))
  const fullAgain = host.launch(strict)
  for (const job of pending) job.controller.abort()
  await Promise.all(pending.map(job => assert.rejects(job.mounted, { name: 'AbortError' })))
  await assert.rejects(full.mounted, /budget exceeded/)
  await assert.rejects(fullAgain.mounted, /budget exceeded/)

  // A failed admission must also return its reservation before reporting it.
  await assert.rejects(host.launch({ ...strict, digest: '0'.repeat(64) }).mounted, /mismatch/)
  const all = Array.from({ length: 16 }, () => queue(strict))
  for (const job of all) job.controller.abort()
  await Promise.all(all.map(job => assert.rejects(job.mounted, { name: 'AbortError' })))
  assert.deepEqual(host.revoked, [])
})

test('the assembled srcdoc stays within its UTF-16 staging reservation', () => {
  const maximum = 'x'.repeat(10 * 1024 * 1024)
  assert.equal(checkedDocument(maximum), maximum)
  assert.throws(() => checkedDocument(maximum + 'x'), /staging budget/)
})

test('cancellation wins even after assembly has queued the attachment task', async t => {
  const host = page(t)
  const attach = t.mock.method(host.container, 'appendChild')
  const delivery = Promise.withResolvers<ArrayBuffer>()
  t.mock.method(crypto.subtle, 'digest', () => delivery.promise)
  const cancellation = new AbortController()
  const { mounted } = host.launch({ signal: cancellation.signal })
  const digest = createHash('sha256').update(host.options.html).digest()
  delivery.resolve(Uint8Array.from(digest).buffer)
  // Drain verification, then assembly, leaving the mount callback queued.
  await Promise.resolve()
  await Promise.resolve()
  cancellation.abort()
  await assert.rejects(mounted, { name: 'AbortError' })
  assert.equal(attach.mock.callCount(), 0)
})
