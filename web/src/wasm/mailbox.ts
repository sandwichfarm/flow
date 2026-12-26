import { GuestFault, type Executor } from '../executor.ts'
import { decodeValue, encodeValue, MAX_METADATA_BYTES } from '../cbor.ts'
import { readDescription, readReady } from '../negotiation.ts'
import { Op, type Description, type Work } from '../types.ts'
import { MAX_DATA_BYTES } from '../wire.ts'
import { WORK_PREFIX, writePrefix } from './work.ts'

const SIGNAL_PREFIX = 4
export const MAILBOX_LIMIT = MAX_DATA_BYTES + MAX_METADATA_BYTES + WORK_PREFIX

export type Opcode = typeof Op.Open | typeof Op.Work | typeof Op.Signal | typeof Op.Close

export interface Processor {
  maxBytes: number
  call(op: Opcode, input: Uint8Array): Uint8Array
}

export interface CompiledProcessor extends Processor {
  work(request: Work): Uint8Array
}

export interface SupervisedProcessor extends Processor {
  measure?(request: Work): { data: Uint8Array, elapsedMs: number }
}

const errors = new Map([
  [-1, 'unsupported-configuration'],
  [-2, 'invalid-input'],
  [-3, 'insufficient-space'],
  [-4, 'processor-error'],
  [-5, 'invalid-module'],
  [-6, 'invalid-region'],
  [-7, 'trap'],
  [-8, 'exhaustion'],
  [-9, 'invalid-state'],
])

export function checkLength(result: number, limit: number, metered = false): number {
  if (result < 0) {
    const status = metered || result >= -4 ? errors.get(result) : undefined
    throw new GuestFault(status ?? 'unknown-status')
  }
  if (result > limit) throw new GuestFault('invalid-length')
  return result
}

function aligned(length: number): number {
  return Math.ceil(length / 8) * 8
}

function packet(prefix: number, meta: unknown, data?: Uint8Array) {
  const value = meta === undefined ? new Uint8Array() : encodeValue(meta)
  const offset = aligned(prefix + value.byteLength)
  const bytes = new Uint8Array(offset + (data?.byteLength ?? 0))
  bytes.set(value, prefix)
  if (data) bytes.set(data, offset)
  return { bytes, view: new DataView(bytes.buffer), length: value.byteLength }
}

function packWork(work: Work): Uint8Array {
  const { bytes, view, length } = packet(WORK_PREFIX, work.meta, work.input)
  writePrefix(view, work, length, work.input?.byteLength ?? 0)
  return bytes
}

function unpackSignal(bytes: Uint8Array) {
  if (!bytes.byteLength) return
  if (bytes.byteLength < SIGNAL_PREFIX) throw new GuestFault('invalid-signal')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const length = view.getUint32(0, true)
  const end = SIGNAL_PREFIX + length
  const offset = aligned(end)
  if (!length || length > MAX_METADATA_BYTES || offset > bytes.byteLength ||
      bytes.subarray(end, offset).some(byte => byte !== 0)) {
    throw new GuestFault('invalid-signal')
  }
  const meta = decodeValue(bytes.subarray(SIGNAL_PREFIX, end))
  const data = offset < bytes.byteLength ? bytes.subarray(offset) : undefined
  return { meta, data }
}

export function asExecutor(
  processor: SupervisedProcessor, descriptor: Description, finish: (reason: string) => void,
): Executor {
  return {
    open(offer) {
      if (offer.profile !== descriptor.profile) throw new GuestFault('profile-mismatch')
      // The worker negotiates its own transport. The original guest ABI sees
      // only the profile offer and cannot select a browser representation.
      const { carrier, ...abi } = offer
      if (carrier && !processor.measure) throw new GuestFault('unsupported-configuration')
      const output = processor.call(Op.Open, encodeValue(abi))
      const ready = readReady(decodeValue(output), abi)
      if (ready.maxBytes > processor.maxBytes) throw new GuestFault('insufficient-space')
      if (ready.description !== undefined) {
        const selected = readDescription(ready.description, descriptor.profile)
        if (selected.name !== descriptor.name || selected.role !== descriptor.role) {
          throw new GuestFault('descriptor-mismatch')
        }
      }
      if (carrier) ready.carrier = carrier
      return ready
    },
    process(work) {
      if (work.carrier === 'native') return processor.measure!(work)
      const data = processor.call(Op.Work, packWork(work))
      if (data.byteLength !== work.outputBytes) throw new GuestFault('invalid-length')
      return { data }
    },
    signal(meta, data) {
      const { bytes, view, length } = packet(SIGNAL_PREFIX, meta, data)
      view.setUint32(0, length, true)
      return unpackSignal(processor.call(Op.Signal, bytes))
    },
    close(reason) {
      // A failed processor must never be entered again, even for cleanup.
      if (reason === 'closed') {
        try {
          const output = processor.call(Op.Close, new Uint8Array())
          checkLength(output.byteLength, 0)
        } catch (error) {
          reason = error instanceof GuestFault ? error.message : 'trap'
        }
      }
      finish(reason)
    },
  }
}
