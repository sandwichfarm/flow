import { verifyDigest } from '../admission.ts'
import { GuestFault } from '../executor.ts'
import { readDescription } from '../negotiation.ts'
import type { Launch } from './control.ts'
import { directProcessor } from './direct.ts'
import { checkLength, MAILBOX_LIMIT, type Processor } from './mailbox.ts'

interface Meter {
  memory: WebAssembly.Memory
  meter_buffer(): number
  meter_load(length: number, direct: number): number
  meter_call(op: number, length: number): number
  meter_max_bytes(): number
  meter_memory_bytes(): number
}

function staged(meter: Meter, length: number) {
  const offset = meter.meter_buffer() >>> 0
  return new Uint8Array(meter.memory.buffer, offset, length)
}

function meteredProcessor(meter: Meter): Processor {
  return {
    maxBytes: meter.meter_max_bytes(),
    call(op, input) {
      checkLength(input.byteLength, MAILBOX_LIMIT)
      staged(meter, input.byteLength).set(input)
      const result = meter.meter_call(op, input.byteLength)
      const length = checkLength(result, MAILBOX_LIMIT, true)
      return staged(meter, length).slice()
    },
  }
}

export async function admit({ bytes, digest, direct, interpreter }: Launch) {
  try {
    await verifyDigest(bytes, digest)
  } catch {
    throw new GuestFault('digest-verification-failed')
  }
  // The host bundles this private interpreter at build time.
  const instance = await WebAssembly.instantiate(interpreter)
  const meter = instance.exports as WebAssembly.Exports & Meter
  staged(meter, bytes.byteLength).set(bytes)
  // Both tiers use the same bounded parser before compiling any guest code.
  const result = meter.meter_load(bytes.byteLength, Number(direct))
  const length = checkLength(result, 16 * 1024, true)
  const json = new TextDecoder('utf-8', { fatal: true }).decode(staged(meter, length))
  const description = readDescription(JSON.parse(json))
  const memoryBytes = meter.meter_memory_bytes()
  const processor = direct
    ? directProcessor((await WebAssembly.instantiate(bytes)).instance, memoryBytes)
    : meteredProcessor(meter)
  return { description, memoryBytes, processor }
}
