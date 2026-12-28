import { GuestFault } from '../executor.ts'
import { Op, type Work } from '../types.ts'
import type { Notice } from './control.ts'
import type { CompiledProcessor, Opcode, SupervisedProcessor } from './mailbox.ts'

export function failure(error: unknown, fallback: string): GuestFault {
  if (error instanceof GuestFault) return error
  return new GuestFault(error instanceof WebAssembly.RuntimeError ? 'trap' : fallback)
}

/** Duration covers the synchronous adapter, guest and private-memory checks.
 * The independent supervisor can still terminate a call that never returns. */
export function supervised(
  processor: CompiledProcessor, timeout: number, notify: (notice: Notice) => void,
): SupervisedProcessor {
  function invoke(op: Opcode, input: Uint8Array | Work) {
    notify({ type: 'begin' })
    const start = performance.now()
    try {
      const data = input instanceof Uint8Array ? processor.call(op, input) : processor.work(input)
      const elapsedMs = performance.now() - start
      // The supervisor may be delayed. Never submit an already expired answer.
      if (!(elapsedMs >= 0 && elapsedMs < timeout)) throw new GuestFault('call-timeout')
      return { data, elapsedMs }
    } catch (error) {
      throw failure(error, 'processor-error')
    } finally {
      notify({ type: 'end' })
    }
  }

  return {
    maxBytes: processor.maxBytes,
    call: (op, bytes) => invoke(op, bytes).data,
    measure: request => invoke(Op.Work, request),
  }
}
