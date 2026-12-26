import { deepStrictEqual, equal, ok, throws } from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { installGuest } from '../web/src/guest.ts'
import { decodeNative, packNative } from '../web/src/native.ts'
import { readOffer, readReady } from '../web/src/negotiation.ts'
import { connect } from '../web/src/session.ts'
import { decodeRecord, encodeRecord } from '../web/src/wire.ts'
import example from './examples.json' with { type: 'json' }
import layout from './layout.json' with { type: 'json' }
import schema from './metadata.schema.json' with { type: 'json' }
import vectors from '../vectors/native.json' with { type: 'json' }

const { generation, work } = example
const { id, start, count, outputBytes } = work
const carrier = 'native'
const offer = { ...example.offer, carrier }
const ready = { ...example.ready, carrier }
const expected = new Uint8Array(outputBytes)
for (const [i, n] of work.nonzeroBins) new DataView(expected.buffer).setUint32(i * 4, n, true)

function input() {
  return Uint8Array.from(Buffer.from(work.inputHex, 'hex'))
}

// Build one independent peer literally from the published operation table.
function body(op, data) {
  return {
    op, generation, id, start, count, outputBytes: op === 3 ? outputBytes : undefined,
    elapsedMs: undefined, data, auxiliary: undefined, meta: undefined,
    signals: undefined, receipt: undefined,
  }
}

function control(port, op, meta) {
  const packed = encodeRecord({ op, generation, id: 0, meta })
  port.postMessage(packed, [packed])
  equal(packed.byteLength, 0)
}

function channel(t) {
  const { port1, port2 } = new MessageChannel()
  t.after(() => { port1.close(); port2.close() })
  return [port1, port2]
}

test('the published native vectors match the independent transcript and byte charges', () => {
  const request = { ...vectors.session, op: 3, data: input(), outputBytes }
  const reply = { ...vectors.session, op: 4, data: expected }
  deepStrictEqual(vectors.session, { carrier, generation, id, start, count })
  equal(vectors.inputHex, work.inputHex)
  equal(vectors.outputBytes, outputBytes)
  equal(packNative(request).byteLength, vectors.workCharge)
  equal(packNative(reply).byteLength, vectors.resultCharge)
  for (const { name, value, bytes, hex } of vectors.validMetadata) {
    const packet = packNative({ ...request, meta: value })
    equal(packet.byteLength, vectors.workCharge + bytes, name)
    equal(packet.transfers.length, hex ? 1 : 0, name)
    if (hex) equal(Buffer.from(packet.body.meta).toString('hex'), hex, name)
    const record = decodeNative(structuredClone(packet.body, { transfer: packet.transfers }))
    deepStrictEqual(JSON.parse(JSON.stringify(record.meta)), value, name)
    deepStrictEqual(record.data, input(), name)
  }
})

test('each native rejection vector fails independently of profile validation', () => {
  for (const { name, replace } of vectors.rejectWork) {
    throws(() => decodeNative({ ...body(3, input().buffer), ...replace }), name)
  }
  for (const { name, replace } of vectors.rejectResult) {
    throws(() => decodeNative({ ...body(4, expected.slice().buffer), ...replace }), name)
  }
})

test('the native negotiation schema, field inventory and effective credits agree', () => {
  for (const map of ['Open', 'Ready']) equal(schema.$defs[map].properties.carrier.const, carrier)
  equal(schema.$defs.Ready.allOf[0].then.properties.capacity.maximum, layout.native.capacity)
  equal(layout.native.capacity, 51)
  deepStrictEqual(Object.keys(body(3, input().buffer)), layout.native.fields)
  const high = readOffer({ ...offer, capacity: 256 })
  equal(readReady({ ...ready, capacity: 51 }, high).capacity, 51)
  throws(() => readReady({ ...ready, capacity: 52 }, high))
  throws(() => readReady(example.ready, offer))
  throws(() => readReady(ready, example.offer))
  const packet = packNative({ op: 3, generation, id, start, count, outputBytes, data: input(), carrier }, true)
  equal(packet.byteLength, layout.native.charge.frame + count)
  equal(packet.transfers.length, 1)
  deepStrictEqual(packet.body, body(3, input().buffer))
  equal(decodeNative(body(4, expected.slice().buffer)).data.byteLength, outputBytes)
})

test('a literal peer receives only the declared input and transfers the exact histogram', { timeout: 5000 }, async t => {
  const [host, peer] = channel(t)
  const source = input()
  const done = Promise.withResolvers()
  const session = connect(host, {
    generation, offer,
    onReady() { equal(session.work({ start, count, outputBytes, input: source, moveInput: true }), id) },
    onResult: done.resolve,
    onSignal() { throw new Error('unexpected signal') },
    onClosed: done.reject,
  })
  t.after(() => session.close())
  const [open] = await once(peer, 'message')
  equal(decodeRecord(open).meta.carrier, carrier)
  control(peer, 2, ready)
  const [request] = await once(peer, 'message')
  deepStrictEqual(request, body(3, input().buffer))
  equal(source.buffer.byteLength, 0)
  const result = expected.slice()
  peer.postMessage(body(4, result.buffer), [result.buffer])
  equal(result.buffer.byteLength, 0)
  const accepted = await done.promise
  deepStrictEqual(accepted.data, expected)
  equal(accepted.data.buffer.byteLength, outputBytes)
})

test('an independent host observes a fresh zeroed destination, exact counters and no retained output', { timeout: 5000 }, async t => {
  const [host, port] = channel(t)
  const guest = installGuest(port)
  let held
  guest.define(ready.description, {
    process(block) {
      deepStrictEqual(block.input, input())
      deepStrictEqual(block.output, new Uint8Array(outputBytes))
      held = block.output
      const bins = new DataView(held.buffer, held.byteOffset, held.byteLength)
      for (const value of block.input) {
        const offset = value * 4
        bins.setUint32(offset, bins.getUint32(offset, true) + 1, true)
      }
    },
  })
  control(host, 1, offer)
  const [setup] = await once(host, 'message')
  equal(decodeRecord(setup).meta.carrier, carrier)
  const borrowed = input()
  host.postMessage(body(3, borrowed.buffer))
  borrowed.fill(0)
  const [result] = await once(host, 'message')
  ok(Number.isFinite(result.elapsedMs) && result.elapsedMs >= 0)
  deepStrictEqual(result, { ...body(4, expected.buffer), elapsedMs: result.elapsedMs })
  equal(held.buffer.byteLength, 0)
  equal(borrowed.byteLength, count)
  port.close()
})
