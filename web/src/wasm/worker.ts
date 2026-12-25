import { GuestFault, serveGuest } from '../executor.ts'
import type { Launch, Notice } from './control.ts'
import { admit } from './engine.ts'
import { asExecutor, type Processor } from './mailbox.ts'

function notify(notice: Notice): void {
  globalThis.postMessage(notice)
}

function finish(reason: string): void {
  notify({ type: 'stop', reason })
}

function failure(error: unknown, fallback: string): GuestFault {
  if (error instanceof GuestFault) return error
  return new GuestFault(error instanceof WebAssembly.RuntimeError ? 'trap' : fallback)
}

function supervised(processor: Processor, timeout: number): Processor {
  return {
    maxBytes: processor.maxBytes,
    call(op, bytes) {
      notify({ type: 'begin' })
      const start = performance.now()
      try {
        const output = processor.call(op, bytes)
        // The supervisor may be delayed. Never submit an already expired answer.
        if (performance.now() - start >= timeout) throw new GuestFault('call-timeout')
        return output
      } catch (error) {
        throw failure(error, 'processor-error')
      } finally {
        notify({ type: 'end' })
      }
    },
  }
}

globalThis.onmessage = async ({ data }: MessageEvent<Launch>) => {
  globalThis.onmessage = null
  try {
    const { description, memoryBytes, processor } = await admit(data)
    const watched = supervised(processor, data.timeoutMs)
    serveGuest(data.port, asExecutor(watched, description, finish))
    notify({ type: 'ready', description, memoryBytes })
  } catch (error) {
    finish(failure(error, 'admission-failed').message)
  }
}
