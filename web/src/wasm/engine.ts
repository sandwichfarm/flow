import { verifyDigest } from '../admission.ts'
import { GuestFault } from '../executor.ts'
import { Op } from '../types.ts'
import type { Launch } from './control.ts'
import { directProcessor } from './direct.ts'
import { meteredProcessor } from './fuel.ts'
import { checkLength, MAILBOX_LIMIT, type CompiledProcessor } from './mailbox.ts'
import { staged, validateArtifact, type Meter } from './validation.ts'
import { readWorkOutput, WorkMailbox } from './work.ts'

const PROGRAM_LIMIT = 16 * 1024 * 1024

function interpretedProcessor(meter: Meter): CompiledProcessor {
  const mailbox = new WorkMailbox()
  return {
    maxBytes: meter.meter_max_bytes(),
    call(op, input) {
      checkLength(input.byteLength, MAILBOX_LIMIT)
      staged(meter, input.byteLength).set(input)
      const result = meter.meter_call(op, input.byteLength)
      const length = checkLength(result, MAILBOX_LIMIT, true)
      return staged(meter, length).slice()
    },
    work(request) {
      // The trusted interpreter owns its staging region. Its outer memory
      // can grow, so reacquire the output view after every invocation.
      const size = mailbox.write(staged(meter, MAILBOX_LIMIT), request)
      const length = checkLength(meter.meter_call(Op.Work, size), MAILBOX_LIMIT, true)
      return readWorkOutput(request, staged(meter, length))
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
  const { meter, description, memoryBytes } = validateArtifact(interpreter, bytes, execution)
  const processor = processorFor(meter, memoryBytes, launch)
  return { description, memoryBytes, processor }
}
