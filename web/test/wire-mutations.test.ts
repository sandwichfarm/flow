import assert from 'node:assert/strict'
import { test } from 'node:test'
import cbor from '../../vectors/cbor.json' with { type: 'json' }
import wire from '../../vectors/wire.json' with { type: 'json' }
import { decodeValue, encodeValue } from '../src/cbor.ts'
import { decodeRecord, encodeRecord } from '../src/wire.ts'

type Bytes = Uint8Array<ArrayBuffer>

/** Every accepted encoding has exactly one representation in this subset. */
function canonical<T>(decode: (bytes: Bytes) => T, encode: (item: T) => Bytes) {
  return (bytes: Bytes) => {
    let item: T
    try {
      item = decode(bytes)
    } catch (error) {
      assert.ok(error instanceof TypeError || error instanceof RangeError)
      return
    }
    assert.deepEqual(encode(item), bytes)
  }
}

function mutate(rows: { hex: string }[], check: (bytes: Bytes) => void): void {
  for (const { hex } of rows) {
    const source = Uint8Array.from(Buffer.from(hex, 'hex'))
    for (const [index, original] of source.entries()) {
      for (let bit = 1; bit <= 128; bit <<= 1) {
        const bytes = source.slice()
        bytes[index] = original ^ bit
        check(bytes)
      }
    }
  }
}

test('all one- and two-byte CBOR inputs and single-bit fixture mutations are canonical or rejected', () => {
  const check = canonical(decodeValue, encodeValue)
  for (let high = 0; high < 256; high++) {
    check(Uint8Array.of(high))
    for (let low = 0; low < 256; low++) check(Uint8Array.of(high, low))
  }
  mutate([...cbor.valid, ...cbor.invalid], check)
})

test('single-bit mutations of wire fixtures are canonical or rejected', () => {
  const check = canonical(bytes => decodeRecord(bytes.buffer), record => new Uint8Array(encodeRecord(record)))
  mutate([...wire.valid, ...wire.invalid], check)
})
