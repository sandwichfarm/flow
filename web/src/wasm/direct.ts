import { MAX_METADATA_BYTES } from '../cbor.ts'
import { GuestFault } from '../executor.ts'
import { checkLength, MAILBOX_LIMIT, type Processor } from './mailbox.ts'

interface Guest {
  memory: WebAssembly.Memory
  flow_version(): number
  flow_region(kind: number): bigint
  flow_call(op: number, length: number): number
}

function region(bits: bigint, size: number) {
  const offset = Number(BigInt.asUintN(32, bits))
  const length = Number(BigInt.asUintN(32, bits >> 32n))
  if (offset % 8 || !length || length > MAILBOX_LIMIT || offset > size || length > size - offset) {
    throw new GuestFault('invalid-region')
  }
  return { bits, offset, length }
}

/** One validated application pin or a private execution copy with verified fuel guards. */
export function directProcessor(instance: WebAssembly.Instance, memoryBytes: number): Processor {
  const guest = instance.exports as WebAssembly.Exports & Guest
  const buffer = guest.memory.buffer
  function assertMemory() {
    if (guest.memory.buffer !== buffer || buffer.byteLength !== memoryBytes) {
      throw new GuestFault('memory-replaced')
    }
  }

  function readRegion(kind: number) {
    const bits = guest.flow_region(kind)
    assertMemory()
    return region(bits, memoryBytes)
  }

  assertMemory()
  const version = guest.flow_version()
  assertMemory()
  if (version !== 65536) throw new GuestFault('version-mismatch')
  const input = readRegion(0)
  const output = readRegion(1)
  if (input.offset < output.offset + output.length && output.offset < input.offset + input.length) {
    throw new GuestFault('overlapping-regions')
  }

  function checkRegions() {
    if (readRegion(0).bits !== input.bits || readRegion(1).bits !== output.bits) {
      throw new GuestFault('region-changed')
    }
  }

  checkRegions()
  return {
    maxBytes: Math.max(0, Math.min(input.length - 24, output.length - 8) - MAX_METADATA_BYTES),
    call(op, bytes) {
      checkRegions()
      if (bytes.byteLength > input.length) throw new GuestFault('insufficient-space')
      new Uint8Array(buffer, input.offset, bytes.byteLength).set(bytes)
      const length = guest.flow_call(op, bytes.byteLength)
      assertMemory()
      checkLength(length, output.length)
      checkRegions()
      return new Uint8Array(buffer, output.offset, length).slice()
    },
  }
}
