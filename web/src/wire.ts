import { byteView, checkBuffer } from './byte-view.ts'
import { decodeValue, encodeValue, MAX_METADATA_BYTES } from './cbor.ts'
import { Op, type FlowRecord, type Operation } from './types.ts'

const MAJOR = 1
const PREFIX_BYTES = 32
const MAX_U32 = 0xffff_ffff
export const MAX_DATA_BYTES = 4 * 1024 * 1024

function check(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new RangeError(`Invalid FLOW record (${reason})`)
}

function operation(code: number): asserts code is Operation {
  check(Number.isInteger(code) && code >= Op.Open && code <= Op.Close, 'operation')
}

function uint(value: unknown, max = MAX_U32): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max
}

function checkHeader({ op, generation, id, start, count }: FlowRecord): void {
  check(uint(generation) && generation > 0, 'generation')
  check(uint(id), 'ordinal')
  const sessionControl = op === Op.Open || op === Op.Ready || op === Op.Close
  check(op === Op.Fault || sessionControl === (id === 0), 'reserved ordinal')
  check(uint(count) && uint(start, Number.MAX_SAFE_INTEGER - count), 'interval')
  const timed = op === Op.Work || op === Op.Result
  check(timed ? count > 0 : count === 0 && start === 0, 'unexpected interval')
}

function isMap(meta: unknown): meta is Record<string, unknown> {
  return typeof meta === 'object' && meta !== null && !Array.isArray(meta) && !ArrayBuffer.isView(meta)
}

function checkPayload(op: Operation, meta: unknown, length: number): void {
  check(length <= MAX_DATA_BYTES, 'data limit')
  switch (op) {
    case Op.Open:
    case Op.Ready:
      // The session validates the profile and negotiated limits.
      check(isMap(meta) && length === 0, 'setup')
      break
    case Op.Work:
      check(isMap(meta) && Object.hasOwn(meta, 'outputBytes'), 'missing output size')
      check(uint(meta.outputBytes, MAX_DATA_BYTES), 'output size')
      check(Object.keys(meta).every(key => key === 'outputBytes' || key === 'value'), 'work keys')
      break
    case Op.Result:
      // Only a pending request can tell us the exact expected length.
      break
    case Op.Signal:
      check(meta !== undefined, 'missing signal')
      break
    case Op.Fault:
      check(length === 0 && typeof meta === 'string' && meta.length > 0, 'fault reason')
      check(new TextEncoder().encode(meta).length <= 128, 'fault length')
      break
    default:
      check(meta === undefined && length === 0, 'unexpected control payload')
  }
}

function dataOffset(metadataLength: number): number {
  return PREFIX_BYTES + Math.ceil(metadataLength / 8) * 8
}

/** Snapshot a complete record into one transferable allocation. */
export function encodeRecord(record: FlowRecord): ArrayBuffer {
  const { op, generation, id, start = 0, count = 0, meta, data } = record
  operation(op)
  checkHeader({ op, generation, id, start, count })
  const raw = data === undefined ? undefined : byteView(data)
  const metadata = meta === undefined ? undefined : encodeValue(meta)
  const metadataLength = metadata?.length ?? 0
  const length = raw?.length ?? 0
  checkPayload(op, meta, length)

  const offset = dataOffset(metadataLength)
  const buffer = new ArrayBuffer(offset + length)
  const header = new DataView(buffer)
  header.setUint8(0, MAJOR)
  header.setUint8(1, op)
  // New buffers already contain zero flags and padding.
  header.setUint32(4, generation, true)
  header.setUint32(8, id, true)
  header.setUint32(12, count, true)
  header.setBigUint64(16, BigInt(start), true)
  header.setUint32(24, metadataLength, true)
  header.setUint32(28, length, true)
  const bytes = new Uint8Array(buffer)
  if (metadata) bytes.set(metadata, PREFIX_BYTES)
  if (raw) bytes.set(raw, offset)
  return buffer
}

/** Parse one transferred record. Nonempty data borrows its aligned span of the supplied buffer. */
export function decodeRecord(buffer: ArrayBuffer): FlowRecord {
  checkBuffer(buffer)
  const header = new DataView(buffer)
  const size = header.byteLength
  check(size >= PREFIX_BYTES, 'short prefix')
  check(header.getUint8(0) === MAJOR && header.getUint16(2, true) === 0, 'version or flags')
  const op = header.getUint8(1)
  operation(op)
  const record: FlowRecord = {
    op,
    generation: header.getUint32(4, true),
    id: header.getUint32(8, true),
    count: header.getUint32(12, true),
    start: Number(header.getBigUint64(16, true)),
  }
  checkHeader(record)
  const metadataLength = header.getUint32(24, true)
  const length = header.getUint32(28, true)
  check(metadataLength <= MAX_METADATA_BYTES && length <= MAX_DATA_BYTES, 'length limit')
  const offset = dataOffset(metadataLength)
  check(size === offset + length, 'total length')
  const bytes = new Uint8Array(buffer)
  const end = PREFIX_BYTES + metadataLength
  for (let i = end; i < offset; i++) check(bytes[i] === 0, 'nonzero padding')
  const meta = metadataLength ? decodeValue(bytes.subarray(PREFIX_BYTES, end)) : undefined
  checkPayload(op, meta, length)
  if (metadataLength) record.meta = meta
  if (length) record.data = bytes.subarray(offset)
  return record
}
