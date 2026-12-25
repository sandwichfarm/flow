import { byteView } from './byte-view.ts'
import type { Description, FlowRecord, Offer, Ready, Work } from './types.ts'
import { MAX_DATA_BYTES } from './wire.ts'

const OFFER_KEYS = ['profile', 'minor', 'rate', 'capacity', 'maxBytes', 'config']
const READY_KEYS = ['profile', 'minor', 'capacity', 'maxBytes', 'description']

function check(valid: unknown): asserts valid {
  if (!valid) throw new RangeError('Invalid FLOW negotiation')
}

// A descriptor can also come from a Wasm artifact or a local definition.
export function ownFields(value: unknown, keys?: string[]): Record<string, unknown> {
  check(typeof value === 'object' && value !== null)
  const proto: unknown = Object.getPrototypeOf(value)
  check(proto === null || proto === Object.prototype)
  const copy: Record<string, unknown> = Object.create(null)
  for (const key of Reflect.ownKeys(value)) {
    check(typeof key === 'string' && (!keys || keys.includes(key)))
    const field = Object.getOwnPropertyDescriptor(value, key)
    check(field?.enumerable && Object.hasOwn(field, 'value'))
    copy[key] = field.value
  }
  return copy
}

function integer(value: unknown, min: number, max: number): number {
  check(typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max)
  return value
}

function profileId(value: unknown): string {
  check(typeof value === 'string' && value.length <= 128 && /^[a-z][a-z0-9._-]*\/[1-9][0-9]*$/.test(value))
  return value
}

function label(value: unknown, limit: number): string {
  check(typeof value === 'string' && value.length <= limit && value.trim())
  check(!/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value))
  check(new TextEncoder().encode(value).length <= limit)
  return value
}

export function readDescription(value: unknown, expected?: string): Description {
  const map = ownFields(value)
  const profile = profileId(map.profile)
  check(expected === undefined || profile === expected)
  return { ...map, profile, name: label(map.name, 128), role: label(map.role, 64) }
}

export function readOffer(value: unknown): Offer {
  const map = ownFields(value, OFFER_KEYS)
  const offer: Offer = {
    profile: profileId(map.profile),
    minor: integer(map.minor, 0, 0xffff),
    rate: integer(map.rate, 1, 0xffff_ffff),
    capacity: integer(map.capacity, 1, 256),
    maxBytes: integer(map.maxBytes, 1, MAX_DATA_BYTES),
  }
  if (Object.hasOwn(map, 'config')) offer.config = map.config
  return offer
}

export function readReady(value: unknown, offer: Offer): Ready {
  const map = ownFields(value, READY_KEYS)
  check(map.profile === offer.profile && map.minor === 0)
  const ready: Ready = {
    profile: offer.profile,
    minor: 0,
    capacity: integer(map.capacity, 1, offer.capacity),
    maxBytes: integer(map.maxBytes, 1, offer.maxBytes),
  }
  if (Object.hasOwn(map, 'description')) ready.description = readDescription(map.description, ready.profile)
  return ready
}

export function checkedData(data: Uint8Array | undefined, maxBytes: number): Uint8Array | undefined {
  const bytes = data === undefined ? undefined : byteView(data)
  check((bytes?.length ?? 0) <= maxBytes)
  return bytes
}

/** The record decoder already checked the interval and the exact keys in the Work map. */
export function readWork(record: FlowRecord, maxBytes: number): Work {
  const { start, count, meta } = record
  check(start !== undefined && count !== undefined)
  check(typeof meta === 'object' && meta !== null && 'outputBytes' in meta)
  return {
    start, count,
    outputBytes: integer(meta.outputBytes, 0, maxBytes),
    meta: 'value' in meta ? meta.value : undefined,
    input: checkedData(record.data, maxBytes),
  }
}
