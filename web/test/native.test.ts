import assert from 'node:assert/strict'
import test from 'node:test'
import { byteView, exactBuffer, fixedLength, size } from '../src/byte-view.ts'
import { decodeValue, encodeValue, MAX_METADATA_BYTES } from '../src/cbor.ts'
import { decodeNative, inspectNative, packNative } from '../src/native.ts'
import { Op, type FlowRecord } from '../src/types.ts'
import { MAX_DATA_BYTES } from '../src/wire.ts'

const header = { carrier: 'native', generation: 1, id: 1, start: 5, count: 8 } as const
const work: FlowRecord = { ...header, op: Op.Work, outputBytes: 32 }
const result: FlowRecord = { ...header, op: Op.Result, data: Uint8Array.of(12), elapsedMs: 1.5 }
const body = packNative(work).body

test('moving an exact span aliases the original allocation until the actual browser transfer', () => {
  const pcm = new Float32Array([-0, 0, 1, -2])
  const main = new Uint8Array(pcm.buffer)
  const auxiliary = Uint8Array.of(42)
  const packet = packNative({ ...work, data: main, auxiliary, meta: 120 }, true, true)
  assert.equal(packet.byteLength, 128 + 9 + main.byteLength + auxiliary.byteLength)
  assert.equal(packet.body.data, main.buffer)
  assert.equal(packet.body.auxiliary, auxiliary.buffer)
  assert.equal(packet.body.meta, 120)
  assert.deepEqual(packet.transfers, [main.buffer, auxiliary.buffer])
  const clone = structuredClone(packet.body, { transfer: packet.transfers })
  assert.equal(pcm.byteLength, 0)
  assert.equal(auxiliary.byteLength, 0)
  const record = decodeNative(clone)
  assert.equal(record.data.buffer, clone.data)
  assert.equal(record.auxiliary.buffer, clone.auxiliary)
  assert.equal(record.data.byteOffset, 0)
  assert.deepEqual([...new Float32Array(record.data.buffer)], [-0, 0, 1, -2])
  assert.equal(record.auxiliary[0], 42)
  assert.equal(inspectNative(clone).byteLength, packet.byteLength)
})

test('borrowed full buffers need no explicit copy and sibling aliases receive independent snapshots', () => {
  const data = Uint8Array.of(1, 7, 42, 4)
  const loan = packNative({ ...work, data })
  assert.equal(loan.body.data, data.buffer)
  assert.deepEqual(loan.transfers, [])
  const alias = packNative({ ...work, data, auxiliary: data })
  assert.equal(alias.body.data, data.buffer)
  assert.notEqual(alias.body.auxiliary, data.buffer)
  assert.deepEqual(alias.transfers, [alias.body.auxiliary])
  const copied = decodeNative(structuredClone(alias.body, { transfer: alias.transfers }))
  copied.data[0] = 77
  assert.equal(copied.auxiliary[0], 1)
  assert.equal(data[0], 1)
  const auxiliary = data.subarray(1, 3)
  const sub = packNative({ ...work, data, auxiliary })
  assert.equal(sub.body.data, data.buffer)
  assert.notEqual(sub.body.auxiliary, data.buffer)
  assert.deepEqual(sub.transfers, [sub.body.auxiliary])
  assert.deepEqual([...decodeNative(sub.body).auxiliary], [7, 42])
  for (const pair of [{ data, auxiliary: data }, { data, auxiliary }, { data: auxiliary, auxiliary: data }]) {
    for (const moves of [[true, false], [false, true], [true, true]]) {
      assert.throws(() => packNative({ ...work, ...pair }, ...moves))
    }
  }
  assert.deepEqual([...data], [1, 7, 42, 4])
})

test('metadata denial precedes any subrange allocation, movement or ownership grant', () => {
  const source = Uint8Array.of(9, 8, 7, 6)
  const data = source.subarray(1, 3)
  const request = { ...work, data, meta: true }
  assert.equal(packNative(request, true, false, 8), undefined)
  assert.throws(() => packNative(request, true, false, 9), /entire buffer/)
  assert.deepEqual([...decodeNative(packNative(request, false, false, 9).body).data], [8, 7])
  for (const bad of [false, undefined, 'legacy']) {
    assert.throws(() => packNative({ ...work, carrier: bad }))
  }
  assert.throws(() => packNative(work, true))
  assert.throws(() => packNative(work, false, true))
  assert.throws(() => packNative(work, 1))
  assert.throws(() => packNative({ ...work, data: new Uint8Array(MAX_DATA_BYTES + 1) }))
  assert.throws(() => packNative({ ...work, data: new Uint8Array(MAX_DATA_BYTES), auxiliary: source }))
  assert.equal(source.byteLength, 4)
})

test('native byte views use intrinsic length, backing and brand, including zero and detached storage', () => {
  const expected = Uint8Array.of(32, 45, 99)
  const storage = expected.buffer
  const sub = expected.subarray(1, 2)
  function unexpected() { throw new Error('ordinary property read') }
  for (const name of ['byteOffset', 'byteLength', 'length', 'buffer', Symbol.toStringTag]) {
    Object.defineProperty(sub, name, { get: unexpected })
  }
  Object.defineProperty(storage, 'byteLength', { get: unexpected })
  assert.equal(size(sub), 1)
  assert.equal(fixedLength(storage), 3)
  assert.equal(byteView(sub).buffer, storage)
  assert.deepEqual([...new Uint8Array(exactBuffer(sub, false))], [45])
  const detached = new Uint8Array(0)
  assert.equal(size(detached), 0)
  structuredClone(detached.buffer, { transfer: [detached.buffer] })
  const malformed = [
    detached, new Uint8Array(new SharedArrayBuffer(2)), new Uint8Array(new ArrayBuffer(2, { maxByteLength: 4 })),
    new DataView(new ArrayBuffer(2)), new Uint16Array(2), {}, null,
  ]
  for (const invalid of malformed) {
    assert.throws(() => size(invalid), TypeError)
    assert.throws(() => exactBuffer(invalid, false), TypeError)
    assert.throws(() => byteView(invalid), TypeError)
  }
})

test('exact own packet keys reject surplus, missing, inherited and accessor slots without reading getters', () => {
  const fields = Reflect.ownKeys(body)
  assert.equal(fields.length, 12)
  let observed = 0
  for (const key of fields) {
    const altered = { ...body }
    Reflect.deleteProperty(altered, key)
    assert.throws(() => inspectNative(altered))
    assert.throws(() => inspectNative({ ...altered, spare: undefined }))
    const hidden = Object.defineProperty({ ...body }, key, { enumerable: false })
    assert.throws(() => inspectNative(hidden))
    const getter = Object.defineProperty({ ...body }, key, { get() { observed++; return body[key] } })
    assert.throws(() => inspectNative(getter, new MessageEvent('message', { data: getter })))
  }
  for (const bad of [null, Object.create(body), { ...body, [Symbol()]: true }, { ...body, extra: undefined }]) {
    assert.throws(() => inspectNative(bad))
  }
  const proxy = new Proxy(body, { get() { observed++; throw new Error('ordinary property read') } })
  assert.equal(decodeNative(proxy).op, Op.Work)
  assert.equal(inspectNative(proxy, new MessageEvent('message', { data: proxy })).record.id, 1)
  assert.equal(observed, 0)
})

test('native headers are directional and preserve the packed interval and span limits', () => {
  const invalid = [
    { op: Op.Cancel }, { op: Op.Result }, { generation: 0 }, { generation: 2 ** 32 }, { id: 0 },
    { id: -1 }, { id: 0.1 }, { count: 0 }, { count: 2 ** 32 }, { start: -1 }, { start: 1.5 },
    { start: Number.MAX_SAFE_INTEGER }, { outputBytes: undefined }, { outputBytes: MAX_DATA_BYTES + 1 },
    { elapsedMs: 0 }, { signals: [] }, { receipt: true }, { data: Uint8Array.of(1) },
    { auxiliary: new SharedArrayBuffer(1) }, { data: new ArrayBuffer(MAX_DATA_BYTES + 1) },
  ]
  for (const change of invalid) assert.throws(() => decodeNative({ ...body, ...change }))
  const reply = packNative(result).body
  for (const change of [
    { data: undefined }, { auxiliary: new ArrayBuffer(0) }, { receipt: false },
    { outputBytes: 1 }, { elapsedMs: NaN }, { elapsedMs: -1 }, { elapsedMs: Infinity },
  ]) assert.throws(() => decodeNative({ ...reply, ...change }))
  assert.equal(decodeNative({ ...reply, elapsedMs: 0 }).elapsedMs, 0)
  assert.equal(decodeNative({ ...body, outputBytes: 0 }).outputBytes, 0)
  assert.equal(packNative({ ...work, start: -0 }).body.start, 0)
  assert.equal(decodeNative({ ...body, start: -0 }).start, 0)
  const same = new ArrayBuffer(2)
  for (const bad of [{ data: same, auxiliary: same }, { data: same, meta: same }, { auxiliary: same, meta: same }]) {
    assert.throws(() => decodeNative({ ...body, ...bad }))
  }
})

test('staged effects transfer independent bounded storage only on a native completion', () => {
  const data = new Uint8Array(32)
  const signals = Array.from({ length: 64 }, () => new ArrayBuffer(4096))
  const packet = packNative({ ...result, data, signals, receipt: true })
  assert.equal(packet.byteLength, 128 + 32 + 256 * 1024)
  assert.deepEqual(packet.transfers, [data.buffer, ...signals])
  const raw = packNative({ ...result, data }).body
  const hole = Array(1)
  const extra = Object.assign([signals[1]], { extra: true })
  const getter = Object.defineProperty([], 0, { get() { assert.fail() }, enumerable: true })
  for (const invalid of [
    null, [], hole, extra, getter, [...signals, new ArrayBuffer(32)], [signals[0], signals[0]], [data.buffer],
    [new ArrayBuffer(31)], [new ArrayBuffer(256 * 1024 + 1)], [new SharedArrayBuffer(32)],
  ]) assert.throws(() => inspectNative({ ...raw, signals: invalid }))
  assert.throws(() => inspectNative({ ...raw, meta: signals[0], signals: [signals[0]] }))
  const received = decodeNative(structuredClone(packet.body, { transfer: packet.transfers }))
  assert.equal(received.receipt, true)
  assert.equal(received.signals.length, 64)
  assert.equal(data.byteLength, 0)
  assert.ok(signals.every(buffer => buffer.byteLength === 0))
})

test('structured metadata preserves canonical order, numeric zero and snapshot identity', () => {
  const note = { offset: 1, pitch: 60, velocity: 0.5 }
  const meta = { events: [note], playing: true, bpm: 120.5, note: '€🎧', zero: -0, optional: null }
  const expected = decodeValue(encodeValue(meta))
  const packet = packNative({ ...work, meta })
  note.pitch = 17
  meta.bpm = 1
  assert.equal(packet.transfers.length, 0)
  const decoded = decodeNative(structuredClone(packet.body))
  assert.deepEqual(decoded.meta, expected)
  assert.deepEqual(Object.keys(decoded.meta), Object.keys(expected))
  assert.equal(Object.is(decoded.meta.zero, -0), false)
  for (const scalar of [undefined, -0, true, null, 0.25, 1, '', '🚀']) {
    const sent = packNative({ ...work, meta: scalar })
    assert.equal(sent.body.meta, scalar === 0 ? 0 : scalar)
    assert.deepEqual(sent.transfers, [])
    assert.equal(inspectNative(sent.body).byteLength, sent.byteLength)
  }
})

test('complex metadata alone uses the bounded canonical codec', () => {
  const wide = Object.fromEntries(Array.from({ length: 17 }, (_, i) => ['k' + i, true]))
  const large = { notes: Array.from({ length: 65 }, () => false) }
  for (const meta of [
    wide, large, { deep: { more: 2 } }, { 'é': 3 }, { ['a'.repeat(129)]: true }, ['abc'],
    { events: [{ nested: { ok: true } }] }, new Uint8Array([9, 10]), 'a'.repeat(513),
  ]) {
    const data = new Uint8Array(1024)
    const packet = packNative({ ...work, data, meta })
    assert.equal(packet.body.data, data.buffer)
    assert.ok(packet.body.meta instanceof ArrayBuffer)
    assert.deepEqual(packet.transfers, [packet.body.meta])
    assert.equal(inspectNative(packet.body).byteLength, packet.byteLength)
    assert.deepEqual(decodeNative(packet.body).meta, decodeValue(encodeValue(meta)))
  }
})

test('multibyte strings at the canonical metadata limit take exact fallback and excess fails', () => {
  // 4 bytes for {x: 43-element array} plus one additional byte for its length,
  // then 42 strings each using 3 header bytes and 1536 UTF-8 bytes.
  const items = Array.from({ length: 42 }, () => '€'.repeat(512))
  const remaining = MAX_METADATA_BYTES - 5 - 42 * 1539 - 3
  const metadata = (extra: number) => ({ x: [...items, '€'.repeat(Math.floor(remaining / 3)) +
    'a'.repeat(remaining % 3 + extra)] })
  for (const extra of [-1, 0]) {
    const meta = metadata(extra)
    const packet = packNative({ ...work, meta })
    assert.equal(packet.body.meta.byteLength, MAX_METADATA_BYTES + extra)
    assert.deepEqual(decodeNative(packet.body).meta, decodeValue(encodeValue(meta)))
  }
  assert.throws(() => packNative({ ...work, meta: metadata(1) }), /byte limit/)
  assert.throws(() => inspectNative({ ...body, meta: metadata(1) }))
})

test('malformed structured metadata, invalid fallback bytes and unselected fields never reach a guest', () => {
  let invoked = false
  const getter = Object.defineProperty({}, 'field', { enumerable: true, get() { invoked = true } })
  const hole = Array(1)
  const properties = Object.assign([42], { extra: true })
  const bad = [
    getter, { constructor: true }, { prototype: 1 }, { ['__proto__']: 0 }, { [Symbol()]: true },
    { events: hole }, { events: properties }, { events: [Infinity] }, new Map(), NaN, 2 ** 53, '\uD800',
  ]
  for (const meta of bad) {
    assert.throws(() => packNative({ ...work, meta }))
    assert.throws(() => decodeNative({ ...body, meta }))
  }
  for (const meta of [new ArrayBuffer(0), new ArrayBuffer(65537), Uint8Array.of(255).buffer]) {
    assert.throws(() => decodeNative({ ...body, meta }))
  }
  assert.equal(invoked, false)
})
