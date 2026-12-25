import { verifyDigest } from '../admission.ts'
import { GuestFault } from '../executor.ts'
import { readDescription } from '../negotiation.ts'
import type { Launch } from './control.ts'
import { directProcessor } from './direct.ts'
import { meteredProcessor } from './fuel.ts'
import { checkLength, MAILBOX_LIMIT, type Processor } from './mailbox.ts'

const MODE = { interpreter: 0, direct: 1, metered: 2 } as const
const PROGRAM_LIMIT = 16 * 1024 * 1024

interface Meter {
  memory: WebAssembly.Memory
  meter_buffer(): number
  meter_load(length: number, mode: number): number
  meter_call(op: number, length: number): number
  meter_max_bytes(): number
  meter_memory_bytes(): number
  meter_program(): number
  meter_program_len(): number
}

function staged(meter: Meter, length: number) {
  const offset = meter.meter_buffer() >>> 0
  return new Uint8Array(meter.memory.buffer, offset, length)
}

function interpretedProcessor(meter: Meter): Processor {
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

// Rapidly retired workers can stall async Wasm instantiation on Linux WebKit.
// Keep both constructors local to the dedicated worker under its launch deadline.
function instantiateGuest(bytes: Uint8Array<ArrayBuffer>) {
  return new WebAssembly.Instance(new WebAssembly.Module(bytes))
}

function processorFor(meter: Meter, memoryBytes: number, { bytes, execution }: Launch) {
  if (execution === 'interpreter') return interpretedProcessor(meter)
  if (execution === 'direct') return directProcessor(instantiateGuest(bytes), memoryBytes)

  // Only the verifier's audited output reaches the browser compiler in this mode.
  const length = meter.meter_program_len()
  const offset = meter.meter_program() >>> 0
  if (!offset || length <= 0 || length > PROGRAM_LIMIT) throw new GuestFault('admission-limit')
  const program = new Uint8Array(meter.memory.buffer, offset, length).slice()
  return meteredProcessor(instantiateGuest(program), memoryBytes)
}

export async function admit(launch: Launch) {
  const { bytes, digest, execution, interpreter } = launch
  try {
    await verifyDigest(bytes, digest)
  } catch {
    throw new GuestFault('digest-verification-failed')
  }
  // A prior static check applies only to these same verified application bytes.
  // Guest memory, ABI checks and the supervisor remain private to this launch.
  if (execution === 'direct' && launch.preflight?.digest === digest) {
    const { description, memoryBytes } = launch.preflight
    const processor = directProcessor(instantiateGuest(bytes), memoryBytes)
    return { description, memoryBytes, processor }
  }
  // The host bundles this private interpreter at build time.
  const instance = new WebAssembly.Instance(interpreter)
  const meter = instance.exports as WebAssembly.Exports & Meter
  staged(meter, bytes.byteLength).set(bytes)
  // All execution policies require bounded preflight before guest compilation.
  const result = meter.meter_load(bytes.byteLength, MODE[execution])
  // The verifier can hit a source or rewrite limit before a guest region exists.
  if (execution === 'metered' && result === -6) throw new GuestFault('admission-limit')
  const length = checkLength(result, 16 * 1024, true)
  const json = new TextDecoder('utf-8', { fatal: true }).decode(staged(meter, length))
  const description = readDescription(JSON.parse(json))
  const memoryBytes = meter.meter_memory_bytes()
  const processor = processorFor(meter, memoryBytes, launch)
  return { description, memoryBytes, processor }
}
