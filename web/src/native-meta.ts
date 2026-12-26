import { exactBuffer, fixedLength } from './byte-view.ts'
import { decodeValue, encodeValue, MAX_METADATA_BYTES } from './cbor.ts'

// Only bounded scalar records and short lists of scalar records travel as structured data.
// Snapshot own data properties so a caller cannot substitute another graph during postMessage.
const ownKeys = Reflect.ownKeys
const descriptor = Object.getOwnPropertyDescriptor
const own = Object.hasOwn
const define = Object.defineProperty
const proto = Object.getPrototypeOf
const create = Object.create
const plain = Object.prototype
const isArray = Array.isArray
const arrayProto = Array.prototype
const finite = Number.isFinite
const integer = Number.isInteger
const safe = Number.isSafeInteger
const isBuffer = Function.prototype[Symbol.hasInstance].bind(ArrayBuffer)
const InvalidSize = RangeError
const InvalidMetadata = TypeError
const Bytes = Uint8Array
const malformed = /[\uD800-\uDFFF]/u
const invalidText = malformed.exec.bind(malformed)
const unicode = /[^\x00-\x7f]/
const nonAscii = unicode.exec.bind(unicode)
const sort = Function.prototype.call.bind(Array.prototype.sort)
const complex = Symbol()
const absent = Object.freeze({ value: undefined, charge: 0 })

export interface NativeMetadata {
  value: unknown
  charge: number
}

function scalar(value: unknown, budget: NativeMetadata): unknown {
  budget.charge += 9
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number' && finite(value) && (!integer(value) || safe(value))) {
    return value === 0 ? 0 : value // Canonical integer zero, including negative zero.
  }
  if (typeof value === 'string' && value.length <= 512 && !invalidText(value)) {
    budget.charge += 3 * value.length
    return value
  }
  return complex
}

function field(record: object, key: PropertyKey): unknown {
  const member = descriptor(record, key)
  return member?.enumerable && own(member, 'value') ? member.value : complex
}

function list(value: unknown[], budget: NativeMetadata): unknown {
  const length = descriptor(value, 'length')!.value
  if (proto(value) !== arrayProto || length > 64 || ownKeys(value).length !== length + 1) return complex
  budget.charge += 16
  const items: unknown[] = []
  for (let i = 0; i < length; i++) {
    const item = field(value, i)
    const copy = item && typeof item === 'object' ? record(item, budget, false) : scalar(item, budget)
    if (copy === complex || budget.charge > MAX_METADATA_BYTES) return complex
    // A reviewed script may have installed a numeric setter on Array.prototype.
    const entry = { __proto__: null, value: copy, writable: true, enumerable: true, configurable: true }
    define(items, i, entry)
  }
  return items
}

// Lexicographic order over ASCII is byte order. Other keys use the canonical UTF-8 codec.
function keyOrder(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : 1)
}

function record(value: object, budget: NativeMetadata, lists: boolean): unknown {
  const parent = proto(value)
  if (parent !== plain && parent !== null) return complex
  const keys = ownKeys(value)
  if (keys.length > 16) return complex
  budget.charge += 16
  let ordered = true
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!
    if (typeof key !== 'string' || key === '__proto__' || key === 'constructor' || key === 'prototype'
        || key.length > 128 || nonAscii(key)) return complex
    budget.charge += 8 + key.length * 2
    if (i && keyOrder(keys[i - 1] as string, key) > 0) ordered = false
  }
  if (!ordered) sort(keys, keyOrder)
  const snapshot = create(null) as Record<string, unknown>
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i] as string
    const item = field(value, key)
    const copy = lists && isArray(item) ? list(item, budget) : scalar(item, budget)
    if (copy === complex || budget.charge > MAX_METADATA_BYTES) return complex
    snapshot[key] = copy
  }
  return snapshot
}

function structured(value: unknown): NativeMetadata {
  if (value === undefined) return absent
  const budget: NativeMetadata = { value, charge: 0 }
  budget.value = value && typeof value === 'object' ? record(value, budget, true) : scalar(value, budget)
  return budget
}

export function packMetadata(value: unknown, transfers: ArrayBuffer[]): NativeMetadata {
  const meta = structured(value)
  if (meta.value !== complex) return meta
  const buffer = exactBuffer(encodeValue(value), true)
  transfers.push(buffer)
  return { value: buffer, charge: fixedLength(buffer) }
}

/** Leave fallback bytes opaque until the deferred listener is outside its private event. */
export function readMetadata(value: unknown): NativeMetadata {
  if (isBuffer(value)) {
    const charge = fixedLength(value as ArrayBuffer)
    if (!charge || charge > MAX_METADATA_BYTES) throw new InvalidSize('Invalid native metadata length')
    return { value, charge }
  }
  const meta = structured(value)
  if (meta.value === complex) throw new InvalidMetadata('Invalid native metadata')
  return meta
}

export function unpackMetadata(value: unknown): unknown {
  return isBuffer(value) ? decodeValue(new Bytes(value as ArrayBuffer)) : value
}
