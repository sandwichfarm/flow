import { GuestFault } from '../executor.ts'
import { readDescription } from '../negotiation.ts'
import type { Artifact } from './control.ts'
import { checkLength } from './mailbox.ts'

const MODE = { interpreter: 0, direct: 1, metered: 2 } as const

export interface Meter {
  memory: WebAssembly.Memory
  meter_buffer(): number
  meter_load(length: number, mode: number): number
  meter_call(op: number, length: number): number
  meter_max_bytes(): number
  meter_memory_bytes(): number
  meter_program(): number
  meter_program_len(): number
}

export function staged(meter: Meter, length: number) {
  const offset = meter.meter_buffer() >>> 0
  return new Uint8Array(meter.memory.buffer, offset, length)
}

// Mode 1 reads the complete module without instantiating or compiling the guest.
export function validateArtifact(
  interpreter: WebAssembly.Module, bytes: Uint8Array<ArrayBuffer>, execution: Artifact['execution'],
) {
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
  return { meter, description, memoryBytes }
}
