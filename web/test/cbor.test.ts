import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import vectors from '../../vectors/cbor.json' with { type: 'json' }
import { decodeValue, encodeValue, MAX_METADATA_BYTES } from '../src/cbor.ts'

test('CBOR matches independent examples in both directions and rejects every truncation', () => {
  for (const row of vectors.valid) {
    const expected = 'value' in row ? row.value : Uint8Array.of(0, 255, 16, 128)
    const bytes = Uint8Array.from(Buffer.from(row.hex, 'hex'))
    assert.deepEqual(encodeValue(expected), bytes, row.name)
    const actual = decodeValue(bytes)
    assert.deepEqual(structuredClone(actual), expected, row.name)
    assert.deepEqual(encodeValue(actual), bytes, row.name)
    for (let size = 0; size < bytes.length; size++) {
      assert.throws(() => decodeValue(bytes.subarray(0, size)), row.name)
    }
  }
})

test('CBOR rejects malformed, ambiguous and noncanonical examples', () => {
  for (const { name, hex } of vectors.invalid) {
    assert.throws(() => decodeValue(Buffer.from(hex, 'hex')), name)
  }
})

test('CBOR encodes only the exact numeric domain', () => {
  for (const n of [0, -24, 255, -256, 65_535, 0xffff_ffff, -0.1, Number.MIN_VALUE]) {
    assert.equal(decodeValue(encodeValue(n)), n)
  }
  assert.deepEqual(encodeValue(-0), Uint8Array.of(0))
  for (const n of [NaN, Infinity, -Infinity, 2 ** 53, -(2 ** 53), Number.MAX_VALUE, 1n]) {
    assert.throws(() => encodeValue(n))
  }
})

test('CBOR preserves Unicode and compares keys by UTF-8 bytes across header widths', () => {
  const short = 'z'.repeat(23)
  const long = 'a'.repeat(24)
  const input = { [long]: 1, [short]: 2, é: 3, 'a\u0301': 4, '': 5, '\ufeffx': 6, '𐀀': 7 }
  const map = decodeValue(encodeValue(input))
  assert.ok(map && typeof map === 'object')
  assert.equal(Object.getPrototypeOf(map), null)
  assert.deepEqual(Object.keys(map), ['', 'é', 'a\u0301', '\ufeffx', '𐀀', short, long])
  assert.deepEqual({ ...map }, input)
  for (const text of ['\ud800', 'ab\udfff', 'x'.repeat(MAX_METADATA_BYTES + 1)]) {
    assert.throws(() => encodeValue(text))
    assert.throws(() => encodeValue({ [text]: null }))
  }
})

test('CBOR treats own data keys as inert and rejects accessors without invoking them', () => {
  const allowed = Object.assign(Object.create(null), { toString: 'value', hasOwnProperty: false })
  assert.deepEqual(decodeValue(encodeValue(allowed)), allowed)
  let calls = 0
  const get = () => ++calls
  const field = { enumerable: true, get }
  const map = Object.defineProperty({}, 'read', field)
  const array = Object.defineProperty([], 0, field)
  const hidden = Object.defineProperty({}, 'hidden', { value: 1 })
  const inherited = Object.create({ read: 1 })
  const sparse = Object.assign(new Array(1), { unrelated: 1 })
  for (const value of [
    map, array, hidden, inherited, sparse, new Array(1), Object.assign([1], { extra: 2 }),
    { [Symbol('key')]: true }, { ['__proto__']: 0 }, { prototype: {} }, { constructor: null },
    new Date(0), new Map(), new Set(), new Uint16Array(), undefined, Symbol('value'), get,
  ]) {
    assert.throws(() => encodeValue(value))
  }
  assert.equal(calls, 0)
})

test('CBOR rejects cycles while allowing repeated references as independent values', () => {
  const cycle: unknown[] = []
  cycle.push({ cycle })
  assert.throws(() => encodeValue(cycle), /cyclic/)
  const leaf = { enabled: true }
  const decoded = decodeValue(encodeValue([leaf, leaf]))
  assert.ok(Array.isArray(decoded))
  assert.notEqual(decoded[0], decoded[1])
  assert.deepEqual(structuredClone(decoded), [leaf, leaf])
})

test('CBOR counts root, children and map keys in one item budget', () => {
  const atLimit = Array(16_383).fill(null)
  assert.deepEqual(decodeValue(encodeValue(atLimit)), atLimit)
  assert.throws(() => encodeValue([...atLimit, null]))
  const nested = [{ k: atLimit.slice(3) }]
  assert.deepEqual(structuredClone(decodeValue(encodeValue(nested))), nested)
  const overflow = [{ k: atLimit.slice(2) }]
  assert.throws(() => encodeValue(overflow))
  const encoded = encodeValue(nested)
  assert.deepEqual(encoded.slice(4, 7), Uint8Array.of(0x99, 0x3f, 0xfc))
  encoded[6] = 0xfd
  assert.throws(() => decodeValue(encoded), /container length/)
})

test('CBOR depth starts at zero and stops at 24', () => {
  let value: unknown = true
  for (let i = 0; i < 24; i++) value = [value]
  const atLimit = encodeValue(value)
  assert.deepEqual(decodeValue(atLimit), value)
  assert.throws(() => encodeValue([value]), /depth/)
  assert.throws(() => decodeValue(Uint8Array.of(0x81, ...atLimit)), /depth/)
})

test('CBOR includes the item header in its byte budget and bounds pending key sorts', () => {
  const atLimit = new Uint8Array(MAX_METADATA_BYTES - 3)
  const bytes = encodeValue(atLimit)
  assert.equal(bytes.length, MAX_METADATA_BYTES)
  assert.equal(bytes.buffer.byteLength, MAX_METADATA_BYTES)
  assert.deepEqual(decodeValue(bytes), atLimit)
  assert.throws(() => encodeValue(new Uint8Array(atLimit.length + 1)), /byte limit/)
  assert.throws(() => decodeValue(new Uint8Array(MAX_METADATA_BYTES + 1)), /byte limit/)
  const parent = 'p'.repeat(32_768)
  const child = 'c'.repeat(32_769)
  assert.throws(() => encodeValue({ [parent]: { [child]: null } }), /key bytes/)
})

test('CBOR byte strings are snapshots of the visible subarray and own their decoded storage', () => {
  const storage = Uint8Array.of(99, 16, 17, 18, 88)
  const slice = storage.subarray(1, 4)
  const encoded = encodeValue(slice)
  storage.fill(0)
  assert.deepEqual(encoded, Uint8Array.of(0x43, 16, 17, 18))
  const padded = Uint8Array.of(8, ...encoded, 9)
  const decoded = decodeValue(padded.subarray(1, -1))
  padded.fill(0)
  assert.ok(decoded instanceof Uint8Array)
  assert.deepEqual(decoded, Uint8Array.of(16, 17, 18))
  assert.equal(decoded.buffer.byteLength, 3)
})

test('CBOR requires fixed ordinary backing and ignores forged byte-view properties', () => {
  const detached = new Uint8Array(8)
  structuredClone(detached.buffer, { transfer: [detached.buffer] })
  const shared = new Uint8Array(new SharedArrayBuffer(1))
  Object.defineProperty(shared, 'buffer', { value: new ArrayBuffer(1) })
  const resizable = new Uint8Array(new ArrayBuffer(1, { maxByteLength: 2 }))
  for (const value of [shared, detached, resizable, Object.create(Uint8Array.prototype)]) {
    assert.throws(() => encodeValue(value))
    assert.throws(() => decodeValue(value))
  }
  const forged = Uint8Array.of(1, 2, 3).subarray(1, 2)
  Object.defineProperties(forged, {
    byteOffset: { value: 0 },
    byteLength: { value: 3 },
    buffer: { get: () => assert.fail('shadowed buffer getter') },
  })
  assert.equal(decodeValue(forged), 2)
  assert.deepEqual(encodeValue(forged), Uint8Array.of(0x41, 2))
})

test('CBOR recognizes ordinary maps and byte views across realms without calling constructors', () => {
  const foreign: unknown = runInNewContext('({ x: new Uint8Array([0, 7]).subarray(1) })')
  assert.deepEqual(encodeValue(foreign), Uint8Array.of(0xa1, 0x61, 0x78, 0x41, 7))
  const proto = Object.defineProperty(Object.create(null), 'constructor', {
    get: () => assert.fail('constructor getter'),
  })
  assert.throws(() => encodeValue(Object.create(proto)), /plain map/)
  assert.throws(() => encodeValue(Object.create({ constructor: Object })), /plain map/)
  assert.throws(() => encodeValue(runInNewContext('new Uint8ClampedArray([1])')))
})
