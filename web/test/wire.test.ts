import assert from 'node:assert/strict'
import { test } from 'node:test'
import vectors from '../../vectors/wire.json' with { type: 'json' }
import { Op, type FlowRecord } from '../src/types.ts'
import { decodeRecord, encodeRecord, MAX_DATA_BYTES } from '../src/wire.ts'

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(Buffer.from(hex, 'hex'))
}

const work: FlowRecord = { op: Op.Work, generation: 1, id: 1, count: 1, meta: { outputBytes: 0 } }
const signal: FlowRecord = { op: Op.Signal, generation: 1, id: 1, meta: null }
const result: FlowRecord = { op: Op.Result, generation: 1, id: 1, count: 1 }

test('wire examples fix all nine opcodes, byte order, padding and data boundaries', () => {
  for (const { name, record, dataHex, hex } of vectors.valid) {
    const op = Object.values(Op).find(code => code === record.op)
    assert.ok(op)
    const expected: FlowRecord = { ...record, op }
    if (dataHex) expected.data = fromHex(dataHex)
    const bytes = fromHex(hex)
    assert.deepEqual(new Uint8Array(encodeRecord(expected)), bytes, name)
    const actual = decodeRecord(bytes.buffer)
    assert.deepEqual(structuredClone(actual), { start: 0, count: 0, ...expected }, name)
    assert.deepEqual(encodeRecord(actual), bytes.buffer, name)
    for (let size = 0; size < bytes.length; size++) {
      assert.throws(() => decodeRecord(bytes.buffer.slice(0, size)), name)
    }
  }
})

test('wire rejects malformed headers, arithmetic, padding, metadata and operation shapes', () => {
  for (const { name, hex } of vectors.invalid) {
    assert.throws(() => decodeRecord(fromHex(hex).buffer), name)
  }
})

test('F03 accepts the exact 512-frame stereo span and rejects a one-byte truncation', () => {
  const pcm = new Uint8Array(512 * 2 * Float32Array.BYTES_PER_ELEMENT)
  const buffer = encodeRecord({ ...result, count: 512, data: pcm })
  assert.equal(buffer.byteLength, 4128)
  const header = fromHex('0104000001000000010000000002000000000000000000000000000000100000')
  assert.deepEqual(new Uint8Array(buffer, 0, 32), header)
  const { data } = decodeRecord(buffer)
  assert.ok(data)
  assert.equal(data.buffer, buffer)
  assert.equal(data.byteOffset, 32)
  assert.deepEqual(data, pcm)
  assert.throws(() => decodeRecord(buffer.slice(0, 4127)), /total length/)
})

test('wire rejects invalid unsigned integers before any narrowing', () => {
  for (const value of [-1, 0.5, 2 ** 32, Infinity, NaN]) {
    assert.throws(() => encodeRecord({ ...work, generation: value }))
    assert.throws(() => encodeRecord({ ...work, id: value }))
    assert.throws(() => encodeRecord({ ...work, count: value }))
  }
  for (const start of [-1, 0.5, Number.MAX_SAFE_INTEGER, Infinity, NaN]) {
    assert.throws(() => encodeRecord({ ...work, start }))
  }
  const max = 0xffff_ffff
  const start = Number.MAX_SAFE_INTEGER - max
  const largest = { ...result, generation: max, id: max, count: max, start }
  assert.deepEqual(decodeRecord(encodeRecord(largest)), largest)
  assert.throws(() => encodeRecord({ ...largest, start: start + 1 }))
})

test('wire reserves zero ordinals and untimed intervals for the correct operations', () => {
  for (const op of [Op.Open, Op.Ready, Op.Close]) {
    assert.throws(() => encodeRecord({ op, generation: 1, id: 1 }), /ordinal/)
  }
  for (const op of [Op.Work, Op.Result, Op.Signal, Op.Cancel, Op.Retired]) {
    assert.throws(() => encodeRecord({ op, generation: 1, id: 0 }), /ordinal/)
  }
  for (const op of [Op.Work, Op.Result]) {
    assert.throws(() => encodeRecord({ ...work, op, count: 0 }), /interval/)
  }
  assert.throws(() => encodeRecord({ ...signal, start: 1 }), /interval/)
  assert.throws(() => encodeRecord({ ...signal, count: 1 }), /interval/)
  assert.throws(() => encodeRecord({ ...signal, generation: 0 }), /generation/)
  const fault = { op: Op.Fault, generation: 1, id: 0, meta: 'withdrawn' }
  assert.equal(decodeRecord(encodeRecord(fault)).id, 0)
})

test('wire checks each operation envelope independently of profile validation', () => {
  const data = Uint8Array.of(1)
  for (const op of [Op.Open, Op.Ready]) {
    for (const meta of [undefined, [], null, 1, false, data]) {
      assert.throws(() => encodeRecord({ op, generation: 1, id: 0, meta }), /setup/)
    }
    assert.throws(() => encodeRecord({ op, generation: 1, id: 0, meta: {}, data }), /setup/)
  }
  for (const op of [Op.Cancel, Op.Retired, Op.Close]) {
    const control = { op, generation: 1, id: op === Op.Close ? 0 : 1 }
    assert.throws(() => encodeRecord({ ...control, meta: null }), /control payload/)
    assert.throws(() => encodeRecord({ ...control, data }), /control payload/)
  }
  for (const outputBytes of [-1, 0.1, null, '1', MAX_DATA_BYTES + 1]) {
    assert.throws(() => encodeRecord({ ...work, meta: { outputBytes } }), /output size/)
  }
  assert.throws(() => encodeRecord({ ...work, meta: { outputBytes: 1, extra: true } }), /work keys/)
  assert.throws(() => encodeRecord({ ...signal, meta: undefined, data }), /signal/)
  assert.deepEqual(structuredClone(decodeRecord(encodeRecord(work)).meta), { outputBytes: 0 })
  assert.equal(decodeRecord(encodeRecord({ ...result, data: new Uint8Array() })).data, undefined)
  assert.equal(decodeRecord(encodeRecord({ ...result, meta: null })).meta, null)
})

test('wire limits fault text by UTF-8 bytes and allows a session or request fault', () => {
  const fault = { op: Op.Fault, generation: 1, id: 42, meta: 'é'.repeat(64) }
  assert.equal(decodeRecord(encodeRecord(fault)).meta, fault.meta)
  for (const meta of ['', null, 0, undefined, 'é'.repeat(65)]) {
    assert.throws(() => encodeRecord({ ...fault, meta }), /fault/)
  }
  assert.throws(() => encodeRecord({ ...fault, data: Uint8Array.of(1) }), /fault/)
})

test('wire snapshots only the submitted views and carries byte data after aligned metadata', () => {
  const source = Uint8Array.of(99, 10, 11, 12, 88)
  const data = source.subarray(1, 4)
  const buffer = encodeRecord({ ...signal, meta: data, data })
  source.fill(0)
  const decoded = decodeRecord(buffer)
  assert.deepEqual(decoded.data, Uint8Array.of(10, 11, 12))
  assert.equal(decoded.data?.byteOffset, 40)
  decoded.data?.fill(1)
  assert.deepEqual(decoded.meta, Uint8Array.of(10, 11, 12))
})

test('wire enforces an independent 4 MiB data cap and 64 KiB metadata cap', () => {
  const data = new Uint8Array(MAX_DATA_BYTES)
  const meta = new Uint8Array(65_533)
  const buffer = encodeRecord({ ...signal, meta, data })
  assert.equal(buffer.byteLength, 32 + 65_536 + MAX_DATA_BYTES)
  const decoded = decodeRecord(buffer)
  assert.equal(decoded.data?.byteLength, MAX_DATA_BYTES)
  assert.deepEqual(decoded.meta, meta)
  assert.throws(() => encodeRecord({ ...signal, data: new Uint8Array(MAX_DATA_BYTES + 1) }))
  assert.throws(() => encodeRecord({ ...signal, meta: new Uint8Array(65_534) }))
})

test('wire rejects shared, resizable, detached and fabricated buffers', () => {
  const resizable = new ArrayBuffer(32, { maxByteLength: 64 })
  const transferred = encodeRecord(signal)
  const owned = structuredClone(transferred, { transfer: [transferred] })
  assert.equal(decodeRecord(owned).meta, null)
  for (const buffer of [new SharedArrayBuffer(32), resizable, transferred, Object.create(ArrayBuffer.prototype)]) {
    assert.throws(() => decodeRecord(buffer))
  }
  const shared = new Uint8Array(new SharedArrayBuffer(1))
  assert.throws(() => encodeRecord({ ...signal, data: shared }))
  Object.defineProperty(owned, 'byteLength', { get: () => assert.fail('shadowed size getter') })
  assert.equal(decodeRecord(owned).meta, null)
})
