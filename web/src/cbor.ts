import { byteView } from './byte-view.ts'

/** One metadata item including its headers, keys and descendants. */
export const MAX_METADATA_BYTES = 65_536
const MAX_ITEMS = 16_384
const MAX_DEPTH = 24
let encoder: TextEncoder | undefined
let decoder: TextDecoder | undefined

function check(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new TypeError(`Invalid FLOW metadata (${reason})`)
}

function textBytes(text: string): Uint8Array {
  // TextEncoder replaces lone surrogates, which would collapse distinct keys.
  check(text.length <= MAX_METADATA_BYTES && !/[\uD800-\uDFFF]/u.test(text), 'text')
  encoder ??= new TextEncoder()
  return encoder.encode(text)
}

function readText(bytes: Uint8Array): string {
  decoder ??= new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  return decoder.decode(bytes)
}

function checkKey(key: unknown): asserts key is string {
  check(typeof key === 'string' && key !== '__proto__' && key !== 'prototype' && key !== 'constructor', 'map key')
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length) return a.length - b.length
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!
  }
  return 0
}

function argumentInfo(n: number): number {
  if (n < 24) return n
  if (n <= 0xff) return 24
  if (n <= 0xffff) return 25
  if (n <= 0xffff_ffff) return 26
  return 27
}

class Budget {
  remaining = MAX_ITEMS

  item(depth: number): void {
    check(depth <= MAX_DEPTH && this.remaining > 0, 'depth or item limit')
    this.remaining--
  }

  requireItems(count: number): void {
    check(count <= this.remaining, 'container length')
  }
}

function ownData(object: object, key: string): unknown {
  const field = Object.getOwnPropertyDescriptor(object, key)
  check(field?.enumerable && Object.hasOwn(field, 'value'), 'expected own data property')
  return field.value
}

function plainMap(object: object): boolean {
  const proto: object | null = Object.getPrototypeOf(object)
  if (proto === Object.prototype || proto === null) return true
  // A different realm has its own Object.prototype. Inspect descriptors only.
  const ctor: unknown = Object.getOwnPropertyDescriptor(proto, 'constructor')?.value
  return typeof ctor === 'function'
    && Object.getOwnPropertyDescriptor(ctor, 'prototype')?.value === proto
    && Function.prototype.toString.call(ctor) === Function.prototype.toString.call(Object)
}

class Writer extends Budget {
  bytes = new Uint8Array(128)
  view = new DataView(this.bytes.buffer)
  used = 0
  keyBytes = 0
  active = new Set<object>()

  reserve(length: number): number {
    const pos = this.used
    this.used += length
    check(this.used <= MAX_METADATA_BYTES, 'byte limit')
    if (this.used > this.bytes.length) {
      const capacity = Math.min(MAX_METADATA_BYTES, Math.max(this.used, this.bytes.length * 2))
      const next = new Uint8Array(capacity)
      next.set(this.bytes)
      this.bytes = next
      this.view = new DataView(next.buffer)
    }
    return pos
  }

  header(major: number, n: number): void {
    const info = argumentInfo(n)
    const width = info < 24 ? 0 : 1 << (info - 24)
    const pos = this.reserve(1 + width)
    this.bytes[pos] = major << 5 | info
    if (width === 1) this.view.setUint8(pos + 1, n)
    if (width === 2) this.view.setUint16(pos + 1, n)
    if (width === 4) this.view.setUint32(pos + 1, n)
    if (width === 8) this.view.setBigUint64(pos + 1, BigInt(n))
  }

  number(n: number): void {
    if (Number.isSafeInteger(n)) {
      if (n < 0) this.header(1, -1 - n)
      else this.header(0, n)
      return
    }
    check(Number.isFinite(n) && !Number.isInteger(n), 'number')
    const pos = this.reserve(9)
    this.bytes[pos] = 0xfb
    this.view.setFloat64(pos + 1, n)
  }

  string(major: number, bytes: Uint8Array): void {
    this.header(major, bytes.length)
    const pos = this.reserve(bytes.length)
    this.bytes.set(bytes, pos)
  }

  array(array: unknown[], depth: number): void {
    const length = array.length
    this.requireItems(length)
    check(Reflect.ownKeys(array).length === length + 1, 'array properties')
    this.header(4, length)
    for (let i = 0; i < length; i++) this.write(ownData(array, String(i)), depth + 1)
  }

  map(object: object, depth: number): void {
    check(plainMap(object), 'expected plain map')
    const names = Reflect.ownKeys(object)
    this.requireItems(names.length * 2)
    const entries = names.map(key => {
      checkKey(key)
      const bytes = textBytes(key)
      // Bound key storage across pending sorts, including ancestors.
      this.keyBytes += bytes.length
      check(this.keyBytes <= MAX_METADATA_BYTES, 'key bytes')
      return { key, bytes }
    })
    entries.sort((a, b) => compareBytes(a.bytes, b.bytes))
    this.header(5, names.length)
    for (const { key, bytes } of entries) {
      this.item(depth + 1)
      this.string(3, bytes)
      this.write(ownData(object, key), depth + 1)
    }
  }

  write(value: unknown, depth: number): void {
    this.item(depth)
    if (value === null || typeof value === 'boolean') {
      const pos = this.reserve(1)
      this.bytes[pos] = value === null ? 0xf6 : value ? 0xf5 : 0xf4
      return
    }
    if (typeof value === 'number') return this.number(value)
    if (typeof value === 'string') return this.string(3, textBytes(value))
    if (ArrayBuffer.isView(value)) return this.string(2, byteView(value))
    check(typeof value === 'object' && !this.active.has(value), 'unsupported or cyclic value')
    this.active.add(value)
    if (Array.isArray(value)) this.array(value, depth)
    else this.map(value, depth)
    this.active.delete(value)
  }
}

class Reader extends Budget {
  bytes: Uint8Array
  view: DataView
  position = 0

  constructor(bytes: Uint8Array) {
    super()
    this.bytes = byteView(bytes)
    check(this.bytes.length <= MAX_METADATA_BYTES, 'byte limit')
    this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.length)
  }

  take(length: number): number {
    check(length <= this.bytes.length - this.position, 'truncated item')
    const pos = this.position
    this.position += length
    return pos
  }

  argument(info: number): number {
    if (info < 24) return info
    check(info <= 27, 'reserved or indefinite argument')
    const pos = this.take(1 << (info - 24))
    let value: number
    if (info === 24) value = this.view.getUint8(pos)
    else if (info === 25) value = this.view.getUint16(pos)
    else if (info === 26) value = this.view.getUint32(pos)
    else value = Number(this.view.getBigUint64(pos))
    check(Number.isSafeInteger(value) && argumentInfo(value) === info, 'argument range or width')
    return value
  }

  simple(info: number): unknown {
    if (info === 20) return false
    if (info === 21) return true
    if (info === 22) return null
    check(info === 27, 'unsupported simple value')
    const n = this.view.getFloat64(this.take(8))
    check(Number.isFinite(n) && !Number.isInteger(n), 'noncanonical double')
    return n
  }

  array(length: number, depth: number): unknown[] {
    this.requireItems(length)
    const array: unknown[] = []
    for (let i = 0; i < length; i++) array.push(this.read(depth + 1))
    return array
  }

  map(length: number, depth: number): Record<string, unknown> {
    this.requireItems(length * 2)
    const map: Record<string, unknown> = Object.create(null)
    let previous: Uint8Array | undefined
    for (let i = 0; i < length; i++) {
      const start = this.position
      const key = this.read(depth + 1)
      checkKey(key)
      // Canonical text headers preserve length-first ordering of their UTF-8 payloads.
      const current = this.bytes.subarray(start, this.position)
      check(!previous || compareBytes(previous, current) < 0, 'duplicate or unordered map key')
      previous = current
      map[key] = this.read(depth + 1)
    }
    return map
  }

  read(depth: number): unknown {
    this.item(depth)
    const initial = this.view.getUint8(this.take(1))
    const major = initial >>> 5
    const info = initial & 31
    if (major === 7) return this.simple(info)
    const n = this.argument(info)
    if (major === 0) return n
    if (major === 1) {
      check(n < Number.MAX_SAFE_INTEGER, 'negative integer range')
      return -1 - n
    }
    if (major === 2 || major === 3) {
      const start = this.take(n)
      const bytes = this.bytes.subarray(start, this.position)
      return major === 2 ? bytes.slice() : readText(bytes)
    }
    if (major === 4) return this.array(n, depth)
    check(major === 5, 'unsupported tag')
    return this.map(n, depth)
  }
}

/** Encode one finite, deterministic FLOW metadata value. */
export function encodeValue(value: unknown): Uint8Array<ArrayBuffer> {
  const writer = new Writer()
  writer.write(value, 0)
  return writer.bytes.slice(0, writer.used)
}

/** Decode one canonical item. Maps have null prototypes and byte strings own their storage. */
export function decodeValue(bytes: Uint8Array): unknown {
  const reader = new Reader(bytes)
  const value = reader.read(0)
  check(reader.position === reader.bytes.length, 'trailing bytes')
  return value
}
