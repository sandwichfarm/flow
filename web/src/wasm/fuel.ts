import { GuestFault } from '../executor.ts'
import { Op } from '../types.ts'
import { directProcessor } from './direct.ts'
import type { Processor } from './mailbox.ts'

const ADMISSION = 1_000_000
const MINIMUM = 8_000_000
const MAXIMUM = 96_000_000
const PER_TICK = 24_000

function allowance(input: Uint8Array): number {
  // Read only the trusted Work prefix, before copying it into guest memory.
  const ticks = new DataView(input.buffer, input.byteOffset, input.byteLength).getUint32(8, true)
  return Math.min(MAXIMUM, Math.max(MINIMUM, PER_TICK * ticks))
}

function counter(value: WebAssembly.ExportValue | undefined): value is WebAssembly.Global<'i64'> {
  return value instanceof WebAssembly.Global && typeof value.value === 'bigint'
}

function charged<T>(fuel: WebAssembly.Global<'i64'>, limit: number, invoke: () => T): T {
  fuel.value = BigInt(limit)
  let result: T
  try {
    result = invoke()
  } catch (error) {
    if (fuel.value < 0n) throw new GuestFault('exhaustion')
    throw error
  }
  if (fuel.value < 0n) throw new GuestFault('exhaustion')
  return result
}

/** The verifier owns this private global. No original instruction may address it. */
export function meteredProcessor(instance: WebAssembly.Instance, memoryBytes: number): Processor {
  const fuel = instance.exports.__flow_fuel
  if (!counter(fuel)) throw new GuestFault('invalid-meter')
  const guest = charged(fuel, ADMISSION, () => directProcessor(instance, memoryBytes))
  return {
    maxBytes: guest.maxBytes,
    call(op, input) {
      // The region queries and call share one allowance, including final checks.
      const limit = op === Op.Work ? allowance(input) : MINIMUM
      return charged(fuel, limit, () => guest.call(op, input))
    },
  }
}
