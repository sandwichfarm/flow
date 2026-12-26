import { backedBy, exactBuffer, fixedLength } from './byte-view.ts'
import { packMetadata, readMetadata, unpackMetadata } from './native-meta.ts'
import { Op, type FlowRecord } from './types.ts'
import { MAX_DATA_BYTES } from './wire.ts'

const BufferType = ArrayBuffer
const Bytes = Uint8Array
const copy = Function.prototype.call.bind(Bytes.prototype.set)
const plain = Object.prototype
const proto = Object.getPrototypeOf
const create = Object.create
const ownKeys = Reflect.ownKeys
const descriptor = Object.getOwnPropertyDescriptor
const own = Object.hasOwn
const InvalidPacket = RangeError
const trust = descriptor(Event.prototype, 'isTrusted')?.get
const trusted = trust ? Function.prototype.call.bind(trust) : (event: MessageEvent) => event.isTrusted
const payload = Function.prototype.call.bind(descriptor(MessageEvent.prototype, 'data')!.get!)
const isArray = Array.isArray
const integer = Number.isInteger
const finite = Number.isFinite
const maxSafe = Number.MAX_SAFE_INTEGER
const maxWord = 0xffff_ffff
const keys = [
  'op', 'generation', 'id', 'start', 'count', 'outputBytes', 'elapsedMs',
  'data', 'auxiliary', 'meta', 'signals', 'receipt',
] as const

// All fields are present even when their value is undefined. No private field shares
// storage with the exact input, auxiliary or output exposed to a processor.
interface Body {
  op: number
  generation: number
  id: number
  start?: number
  count?: number
  outputBytes?: number
  elapsedMs?: number
  data?: ArrayBuffer
  auxiliary?: ArrayBuffer
  meta?: unknown
  signals?: ArrayBuffer[]
  receipt?: true
}

export interface NativePacket {
  body: Body
  transfers: ArrayBuffer[]
  byteLength: number
}

function check(test: unknown): asserts test {
  if (!test) throw new InvalidPacket('Invalid native FLOW packet')
}

function checkedBody(value: unknown, delivery?: MessageEvent): Body {
  check(value && typeof value === 'object' && proto(value) === plain)
  // Only a browser-delivered structured clone proves the absence of getters,
  // symbols and nonenumerable fields. A synthetic event gets the full check.
  if (delivery && trusted(delivery) && payload(delivery) === value) {
    let count = 0
    for (const field in value) {
      if (!own(value, field)) continue
      if (keys[count++] !== field) return checkedBody(value)
    }
    check(count === keys.length)
    return value as Body
  }
  check(ownKeys(value).length === keys.length)
  // Direct callers and synthetic events can supply a Proxy or mutate their
  // object during inspection. Read each own data property exactly once.
  const snapshot = create(null) as Record<keyof Body, unknown>
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!
    const field = descriptor(value, key)
    check(field?.enumerable && own(field, 'value'))
    snapshot[key] = field.value
  }
  return snapshot as Body
}

function positive(n: number | undefined, max = maxWord): n is number {
  return typeof n === 'number' && integer(n) && n > 0 && n <= max
}

function canonical(n: number | undefined) {
  return n === 0 ? 0 : n
}

function rawSize(body: Body): number {
  const { data, auxiliary, meta } = body
  check(data === undefined || data !== auxiliary && data !== meta)
  check(auxiliary === undefined || auxiliary !== meta)
  const main = data === undefined ? 0 : fixedLength(data)
  const side = auxiliary === undefined ? 0 : fixedLength(auxiliary)
  check(main + side <= MAX_DATA_BYTES)
  return main + side
}

function signalSize({ signals, data, meta }: Body): number {
  if (signals === undefined) return 0
  check(isArray(signals) && signals.length > 0 && signals.length <= 64)
  check(ownKeys(signals).length === signals.length + 1)
  let bytes = 0
  for (let i = 0; i < signals.length; i++) {
    const field = descriptor(signals, i)
    check(field?.enumerable && own(field, 'value'))
    const signal: ArrayBuffer = field.value
    check(signal !== data && signal !== meta)
    for (let j = 0; j < i; j++) check(signal !== signals[j])
    const length = fixedLength(signal)
    check(length >= 32)
    bytes += length
    check(bytes <= 256 * 1024)
  }
  return bytes
}

function charge(body: Body, metadata: number): number {
  const { op, generation, id, start, count, elapsedMs, outputBytes } = body
  check(positive(generation) && positive(id) && positive(count))
  check(typeof start === 'number' && integer(start) && start >= 0 && start <= maxSafe - count)
  if (op === Op.Work) {
    check(elapsedMs === undefined && body.signals === undefined && body.receipt === undefined)
    check(outputBytes === 0 || positive(outputBytes, MAX_DATA_BYTES))
  } else {
    check(op === Op.Result && outputBytes === undefined && body.data !== undefined && body.auxiliary === undefined)
    check(elapsedMs === undefined || finite(elapsedMs) && elapsedMs >= 0)
    check(body.receipt === undefined || body.receipt === true)
  }
  return 128 + metadata + rawSize(body) + signalSize(body)
}

function span(view: Uint8Array | undefined, move: boolean, transfers: ArrayBuffer[], limit: number) {
  if (view === undefined) {
    check(!move)
    return
  }
  const buffer = exactBuffer(view, move, limit)
  if (move || !backedBy(view, buffer)) transfers.push(buffer)
  return buffer
}

function separate(main: Uint8Array, transfers: ArrayBuffer[]) {
  const buffer = new BufferType(fixedLength(exactBuffer(main, true)))
  copy(new Bytes(buffer), main)
  transfers.push(buffer)
  return buffer
}

/** Build a checked packet. Only the subsequent post commits a transfer. */
export function packNative(record: FlowRecord, moveInput?: boolean, moveAuxiliary?: boolean): NativePacket
export function packNative(record: FlowRecord, moveInput: boolean | undefined, moveAuxiliary: boolean | undefined,
  maxOverhead: number): NativePacket | undefined
export function packNative(record: FlowRecord, moveInput = false, moveAuxiliary = false,
  maxOverhead = Infinity): NativePacket | undefined {
  check(record.carrier === 'native' && typeof moveInput === 'boolean' && typeof moveAuxiliary === 'boolean')
  const { op, generation, id, start, count, outputBytes, elapsedMs, signals, receipt } = record
  const transfers: ArrayBuffer[] = []
  const meta = packMetadata(record.meta, transfers)
  if (meta.charge > maxOverhead) return
  const data = span(record.data, op === Op.Result || moveInput, transfers, MAX_DATA_BYTES)
  const remaining = data && record.auxiliary ? MAX_DATA_BYTES - fixedLength(data) : MAX_DATA_BYTES
  let auxiliary = span(record.auxiliary, moveAuxiliary, transfers, remaining)
  if (data && record.auxiliary && (backedBy(record.auxiliary, data) || backedBy(record.data!, auxiliary!))) {
    check(!moveInput && !moveAuxiliary)
    if (data === auxiliary) auxiliary = separate(record.auxiliary, transfers)
  }
  const body: Body = {
    op, generation, id, start: canonical(start), count, outputBytes: canonical(outputBytes),
    elapsedMs: canonical(elapsedMs), data, auxiliary, meta: meta.value, signals, receipt,
  }
  const byteLength = charge(body, meta.charge)
  if (signals) transfers.push(...signals)
  return { body, transfers, byteLength }
}

/** No CBOR or application callback runs in the deferred listener. */
export function inspectNative(value: unknown, delivery?: MessageEvent): { record: FlowRecord, byteLength: number } {
  const body = checkedBody(value, delivery)
  const meta = readMetadata(body.meta)
  const byteLength = charge(body, meta.charge)
  const { op, generation, id, start, count, data, auxiliary, outputBytes, elapsedMs, signals, receipt } = body
  const record: FlowRecord = {
    op: op as typeof Op.Work | typeof Op.Result, carrier: 'native', generation, id, start: canonical(start),
    count, meta: meta.value, data: data && new Bytes(data), auxiliary: auxiliary && new Bytes(auxiliary),
    outputBytes: canonical(outputBytes), elapsedMs: canonical(elapsedMs), signals, receipt,
  }
  return { record, byteLength }
}

export function decodeNative(body: unknown): FlowRecord {
  const { record } = inspectNative(body)
  record.meta = unpackMetadata(record.meta)
  return record
}
