import { encodeValue } from '../cbor.ts'
import { GuestFault } from '../executor.ts'
import type { Work } from '../types.ts'

export const WORK_PREFIX = 24
const EMPTY_LIST = Symbol()

interface Template {
  bytes: Uint8Array
  keys: string[]
  values: unknown[]
}

// Keep only primitive values. A later mutation of a container or backing
// store must never change how a subsequent Work value is recognized.
function scalar(map: object, key: string): unknown {
  const field = Object.getOwnPropertyDescriptor(map, key)
  if (!field?.enumerable || !Object.hasOwn(field, 'value')) return
  const value: unknown = field.value
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value) && !value.length && Reflect.ownKeys(value).length === 1) return EMPTY_LIST
}

function matches(entry: Template, map: object): boolean {
  if (Reflect.ownKeys(map).length !== entry.keys.length) return false
  for (let i = 0; i < entry.keys.length; i++) {
    if (!Object.is(scalar(map, entry.keys[i]!), entry.values[i])) return false
  }
  return true
}

/** One canonical number (at most nine bytes) and one map per private binding.
 * The map is capped at 256 encoded bytes and 16 scalar or empty-list fields. */
class WorkMetadata {
  #template?: Template
  #number?: { value: number, bytes: Uint8Array }

  encode(value: unknown): Uint8Array | undefined {
    if (value === undefined) return
    if (typeof value === 'number') {
      // Canonical integer zero is the same encoding for both signs.
      if (this.#number?.value === value) return this.#number.bytes
      const bytes = encodeValue(value)
      this.#number = { value, bytes }
      return bytes
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value) || ArrayBuffer.isView(value)) {
      return encodeValue(value)
    }
    const proto: unknown = Object.getPrototypeOf(value)
    if (proto !== null && proto !== Object.prototype) return encodeValue(value)
    if (this.#template && matches(this.#template, value)) return this.#template.bytes
    const bytes = encodeValue(value)
    if (bytes.length <= 256) {
      const keys = Object.keys(value)
      if (keys.length <= 16) {
        const values = keys.map(key => scalar(value, key))
        if (!values.includes(undefined)) this.#template = { bytes, keys, values }
      }
    }
    return bytes
  }
}

export function writePrefix(view: DataView, work: Work, metadata: number, input: number): void {
  view.setBigUint64(0, BigInt(work.start), true)
  view.setUint32(8, work.count, true)
  view.setUint32(12, metadata, true)
  view.setUint32(16, input, true)
  view.setUint32(20, work.outputBytes, true)
}

/** The private endpoint has accepted exact, distinct, fixed spans and their
 * aggregate size. Write only the authorized range of a revalidated mailbox. */
export class WorkMailbox {
  #metadata = new WorkMetadata()

  write(target: Uint8Array, request: Work): number {
    const { input, auxiliary } = request
    const meta = this.#metadata.encode(request.meta)
    const count = meta?.byteLength ?? 0
    const start = WORK_PREFIX + Math.ceil(count / 8) * 8
    const first = input?.byteLength ?? 0
    const size = first + (auxiliary?.byteLength ?? 0)
    if (start + size > target.byteLength) throw new GuestFault('insufficient-space')
    writePrefix(new DataView(target.buffer, target.byteOffset, WORK_PREFIX), request, count, size)
    if (meta) target.set(meta, WORK_PREFIX)
    // The guest can overwrite any prior header and its padding between calls.
    target.fill(0, WORK_PREFIX + count, start)
    if (input) target.set(input, start)
    if (auxiliary) target.set(auxiliary, start + first)
    return start + size
  }
}

/** After private ingress the transferred first span has no remaining reader.
 * The guest's own input and output remain disjoint. Only the carrier returns. */
export function readWorkOutput(request: Work, result: Uint8Array): Uint8Array {
  if (result.byteLength !== request.outputBytes) throw new GuestFault('invalid-length')
  const data = request.input?.byteLength === request.outputBytes ? request.input : new Uint8Array(request.outputBytes)
  data.set(result)
  return data
}
