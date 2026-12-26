import { MAX_METADATA_BYTES } from '../cbor.ts'
import { GuestFault } from '../executor.ts'
import { Op } from '../types.ts'
import { checkLength, MAILBOX_LIMIT, type CompiledProcessor, type Opcode } from './mailbox.ts'
import { readWorkOutput, WORK_PREFIX, WorkMailbox } from './work.ts'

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
export function directProcessor(instance: WebAssembly.Instance, memoryBytes: number): CompiledProcessor {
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
    return bits
  }

  assertMemory()
  const version = guest.flow_version()
  assertMemory()
  if (version !== 65536) throw new GuestFault('version-mismatch')
  const input = region(readRegion(0), memoryBytes)
  const output = region(readRegion(1), memoryBytes)
  if (input.offset < output.offset + output.length && output.offset < input.offset + input.length) {
    throw new GuestFault('overlapping-regions')
  }

  function checkRegions() {
    // Both 64-bit words must match the original bounded, disjoint ranges.
    if (readRegion(0) !== input.bits || readRegion(1) !== output.bits) {
      throw new GuestFault('region-changed')
    }
  }

  function invoke(op: Opcode, size: number) {
    const length = guest.flow_call(op, size)
    assertMemory()
    checkLength(length, output.length)
    checkRegions()
    return new Uint8Array(buffer, output.offset, length)
  }

  checkRegions()
  const target = new Uint8Array(buffer, input.offset, input.length)
  const mailbox = new WorkMailbox()
  return {
    maxBytes: Math.max(0, Math.min(input.length - WORK_PREFIX, output.length - 8) - MAX_METADATA_BYTES),
    call(op, bytes) {
      checkRegions()
      if (bytes.byteLength > input.length) throw new GuestFault('insufficient-space')
      target.set(bytes)
      return invoke(op, bytes.byteLength).slice()
    },
    work(request) {
      checkRegions()
      const size = mailbox.write(target, request)
      return readWorkOutput(request, invoke(Op.Work, size))
    },
  }
}
