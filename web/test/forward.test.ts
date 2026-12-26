import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { forward } from '../src/forward.ts'
import { bindPort } from '../src/channel.ts'
import { decodeNative, packNative } from '../src/native.ts'
import { Op } from '../src/types.ts'
import { decodeRecord, encodeRecord } from '../src/wire.ts'

function fixture(t: TestContext) {
  const { port1: page, port2: processor } = new MessageChannel()
  const observations: { data: ArrayBuffer, signals: ArrayBuffer[] }[] = []
  page.addEventListener('message', event => { observations.push(event.data) }, true)
  const failed = t.mock.fn()
  const bridge = forward(page, failed)
  const host = structuredClone(bridge.port, { transfer: [bridge.port] })
  t.after(() => { bridge.close(); host.close(); processor.close() })
  return { page, processor, host, failed, observations, bridge }
}

test('the original page still sees every answer after the host transfers its endpoint', { timeout: 3000 }, async t => {
  const { page, processor, host, failed, observations } = fixture(t)
  assert.throws(() => forward(page, failed), /bound/)
  assert.throws(() => bindPort(page, { receive() {}, fail() {} }), /bound/)
  const fields = { op: Op.Open, generation: 1, id: 0, meta: { profile: 'demo' } }
  const bytes = encodeRecord(fields)
  const intro = once(processor, 'message')
  host.postMessage(bytes, [bytes])
  assert.equal(bytes.byteLength, 0)
  assert.equal(decodeRecord((await intro)[0]).op, Op.Open)
  const interval = { generation: 1, start: 5, count: 2, id: 1, carrier: 'native' } as const
  const work = packNative({ ...interval, op: Op.Work, outputBytes: 2, data: Uint8Array.of(1, 2),
    auxiliary: Uint8Array.of(4, 8), meta: { embedded: Uint8Array.of(5) } }, true, true)
  const request = once(processor, 'message')
  host.postMessage(work.body, work.transfers)
  assert.deepEqual(work.transfers.map(x => x.byteLength), [0, 0, 0])
  const incoming = decodeNative((await request)[0])
  assert.deepEqual(incoming.auxiliary, Uint8Array.of(4, 8))
  assert.deepEqual(incoming.data, Uint8Array.of(1, 2))
  assert.deepEqual((incoming.meta as { embedded: Uint8Array }).embedded, Uint8Array.of(5))
  const signal = encodeRecord({ op: Op.Signal, generation: 1, id: 1, meta: 'ok' })
  const reply = packNative({ ...interval, op: Op.Result, data: Uint8Array.of(5, 10), signals: [signal] })
  const result = once(host, 'message')
  processor.postMessage(reply.body, reply.transfers)
  const received = decodeNative((await result)[0])
  assert.deepEqual(received.data, Uint8Array.of(5, 10))
  assert.equal(decodeRecord(received.signals![0]!).meta, 'ok')
  assert.equal(observations.length, 1)
  assert.equal(observations[0]!.data.byteLength, 0)
  assert.equal(observations[0]!.signals[0]!.byteLength, 0)
  assert.equal(failed.mock.callCount(), 0)
})

test('guarded rejection prevents forwarding and closes all additional ports', t => {
  const { page, failed } = fixture(t)
  const { port1: extra, port2 } = new MessageChannel()
  const close = t.mock.method(extra, 'close')
  page.dispatchEvent(new MessageEvent('message', { ports: [extra] }))
  assert.equal(close.mock.callCount(), 1)
  assert.equal(failed.mock.callCount(), 1)
  page.dispatchEvent(new Event('close'))
  assert.equal(failed.mock.callCount(), 1)
  port2.close()
})

for (const data of [{ op: Op.Work }, new ArrayBuffer(16)]) {
  test('malformed forward data is terminal', t => {
    const { page, failed } = fixture(t)
    page.dispatchEvent(new MessageEvent('message', { data }))
    assert.equal(failed.mock.callCount(), 1)
  })
}

test('message errors and explicit teardown cannot notify twice', t => {
  const { page, failed, bridge } = fixture(t)
  page.dispatchEvent(new Event('messageerror'))
  bridge.close()
  assert.equal(failed.mock.callCount(), 1)
})

test('a stale failure callback cannot revoke a replacement or report the old port twice', t => {
  const pair = new MessageChannel()
  const add = t.mock.method(pair.port1, 'addEventListener')
  const failed = t.mock.fn()
  const bridge = forward(pair.port1, failed)
  const listener = add.mock.calls.find(call => call.arguments[0] === 'messageerror')!.arguments[1]
  assert.equal(typeof listener, 'function')
  const extra = new MessageChannel()
  const close = t.mock.method(extra.port1, 'close')
  pair.port1.dispatchEvent(new MessageEvent('messageerror', { ports: [extra.port1] }))
  assert.equal(close.mock.callCount(), 1)
  Reflect.apply(listener as EventListener, pair.port1, [new Event('close')])
  assert.equal(failed.mock.callCount(), 1)
  bridge.close()
  extra.port2.close()
  pair.port2.close()
})
