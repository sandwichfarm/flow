import assert from 'node:assert/strict'
import test from 'node:test'
import { encodeValue } from '../src/cbor.ts'
import type { Work } from '../src/types.ts'
import { readWorkOutput, WorkMailbox } from '../src/wasm/work.ts'

const block = { start: 0x1_ffeeddaa, count: 0x199, outputBytes: 2, carrier: 'native' } as const
const input = Uint8Array.of(9, 8, 7)
const auxiliary = Uint8Array.of(0xee, 0xff)

function packed(writer: WorkMailbox, request: Work) {
  const back = new Uint8Array(131096 + 16).fill(0xbd)
  const target = back.subarray(8, -8)
  const length = writer.write(target, request)
  assert.ok(back.subarray(0, 8).every(byte => byte === 0xbd))
  assert.ok(back.subarray(8 + length).every(byte => byte === 0xbd))
  return target.subarray(0, length)
}

test('Native Work writes ABI bytes, ordered spans and zero padding at a nonzero offset', () => {
  const writer = new WorkMailbox()
  const data = packed(writer, { ...block, input, auxiliary, meta: 'hey', context: { private: 17 } })
  assert.equal(Buffer.from(data).toString('hex'),
    'aaddeeff01000000' + '99010000' + '04000000' + '05000000' + '02000000' + '6368657900000000' + '090807eeff')
  const empty = packed(writer, { ...block, start: 0, count: 1, outputBytes: 0 })
  assert.equal(Buffer.from(empty).toString('hex'), '000000000000000001000000000000000000000000000000')
  assert.deepEqual(packed(writer, { ...block, auxiliary }).subarray(24), auxiliary)
  const exact = new Uint8Array(data.length)
  assert.equal(writer.write(exact, { ...block, input, auxiliary, meta: 'hey' }), exact.length)
  assert.deepEqual(exact, data)
  const short = exact.slice(0, -1).fill(0xff)
  assert.throws(() => writer.write(short, { ...block, input, auxiliary, meta: 'hey' }), /insufficient-space/)
  assert.ok(short.every(byte => byte === 0xff))
})

test('Repeated flat values use one private encoding and rewrite every mutable header byte', t => {
  const writer = new WorkMailbox()
  const target = new Uint8Array(1024)
  const meta = { events: [] as number[], rate: 1.25, active: true, previous: null, channel: 'left' }
  const expected = encodeValue(meta)
  const encode = t.mock.method(TextEncoder.prototype, 'encode')
  const request = { ...block, meta, input }
  const first = writer.write(target, request)
  const bytes = target.slice(0, first)
  assert.equal(encode.mock.callCount(), 6)
  meta.events.push(3)
  target.fill(0xff)
  const repeat = { ...request, meta: { ...meta, events: [] } }
  assert.equal(writer.write(target, repeat), first)
  assert.equal(encode.mock.callCount(), 6)
  assert.deepEqual(target.subarray(0, first), bytes)
  assert.deepEqual(target.subarray(24, 24 + expected.length), expected)
  assert.equal(target[first], 0xff)
  assert.ok(writer.write(target, request) > 0)
  assert.equal(encode.mock.callCount(), 12)
  writer.write(target, repeat)
  assert.equal(encode.mock.callCount(), 12)
  new WorkMailbox().write(target, repeat)
  assert.equal(encode.mock.callCount(), 18)
})

test('Every change, event order and rich value preserves the canonical profile encoding', () => {
  const writer = new WorkMailbox()
  const simple = { events: [], rate: 1 }
  for (const meta of [
    simple, { rate: 1, events: [] }, { ...simple, rate: 2 }, { events: [] }, { changed: [], rate: 1 },
    { events: [{ at: 5, value: true }, { at: 5, value: false }] }, { bytes: Uint8Array.of(0x10, 0x90) },
    { nested: { events: [] } }, { rate: -0 }, { rate: 0 }, [], null, 0.125, 'ok', false, input,
    Object.assign(Object.create(null), simple), Object.fromEntries(Array.from({ length: 17 }, (_, i) => [i, i])),
    { label: 'a'.repeat(300) },
  ]) {
    const bytes = packed(writer, { ...block, meta })
    const expected = encodeValue(meta)
    const length = new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true)
    assert.equal(length, expected.length)
    assert.deepEqual(bytes.subarray(24, 24 + length), expected)
    assert.ok(bytes.subarray(24 + length).every(byte => byte === 0))
  }
})

test('A recurring number uses the canonical integer or float width across sparse metadata changes', () => {
  const writer = new WorkMailbox()
  for (const meta of [120, 120, 120.5, 120.5, -0, 0, -4, 65537, Number.MAX_SAFE_INTEGER]) {
    const request = { ...block, meta }
    const bytes = packed(writer, request)
    const expected = encodeValue(meta)
    assert.deepEqual(bytes.subarray(24, 24 + expected.length), expected)
    packed(writer, { ...block, meta: { events: [{ change: 7 }] } })
    assert.deepEqual(packed(writer, request), bytes)
  }
  for (const meta of [NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => packed(writer, { ...block, meta }), /Invalid FLOW metadata/)
  }
})

test('Invalid and extra fields cannot hit a previously valid encoding', () => {
  const writer = new WorkMailbox()
  const prime = { items: [], rate: 1 }
  packed(writer, { ...block, meta: prime })
  const getter = Object.defineProperty({ items: [] }, 'rate', { enumerable: true, get: () => assert.fail() })
  const hidden = Object.defineProperty({ items: [] }, 'rate', { value: 1 })
  for (const meta of [
    getter, hidden, Object.assign(Object.create({ extra: 1 }), prime), { ...prime, [Symbol()]: 0 },
    { ...prime, rate: NaN }, { ...prime, items: Object.assign([], { extra: 'no' }) },
    { ...prime, rate: undefined },
  ]) assert.throws(() => packed(writer, { ...block, meta }), /Invalid FLOW metadata/)
})

test('Maximum metadata and raw data coexist, and both length limits are checked', () => {
  const writer = new WorkMailbox()
  const input = new Uint8Array(65536).fill(11)
  const meta = new Uint8Array(65533).fill(7)
  const bytes = packed(writer, { ...block, meta, input, outputBytes: 65536 })
  assert.equal(bytes.length, 131096)
  assert.deepEqual(bytes.subarray(24, 27), Uint8Array.of(0x59, 0xff, 0xfd))
  assert.deepEqual(bytes.subarray(-input.byteLength), input)
  assert.throws(() => packed(writer, { ...block, input, meta: new Uint8Array(65534) }), /byte limit/)
  assert.throws(() => packed(writer, { ...block, input, meta, auxiliary: Uint8Array.of(1) }), /insufficient-space/)
})

test('Egress acquires independent exact storage only after the returned shape passes', () => {
  const borrowed = Uint8Array.of(255, 11, 12, 255)
  const result = borrowed.subarray(1, 3)
  const input = Uint8Array.of(3, 5)
  assert.throws(() => readWorkOutput({ ...block, input }, borrowed), /invalid-length/)
  assert.deepEqual(input, Uint8Array.of(3, 5))
  const moved = readWorkOutput({ ...block, input }, result)
  const source = readWorkOutput(block, result)
  const changed = readWorkOutput({ ...block, input: Uint8Array.of(1) }, result)
  borrowed.fill(0)
  assert.equal(moved, input)
  for (const answer of [moved, source, changed]) {
    assert.equal(answer.buffer.byteLength, 2)
    assert.deepEqual(answer, Uint8Array.of(11, 12))
  }
  assert.equal(new Set([moved.buffer, source.buffer, changed.buffer]).size, 3)
})
