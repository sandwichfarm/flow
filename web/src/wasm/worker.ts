import { serveGuest } from '../executor.ts'
import type { Launch, Notice } from './control.ts'
import { admit } from './engine.ts'
import { asExecutor } from './mailbox.ts'
import { failure, supervised } from './supervision.ts'

function notify(notice: Notice): void {
  globalThis.postMessage(notice)
}

function finish(reason: string): void {
  notify({ type: 'stop', reason })
}

globalThis.onmessage = async ({ data }: MessageEvent<Launch>) => {
  globalThis.onmessage = null
  try {
    const { description, memoryBytes, processor } = await admit(data)
    const watched = supervised(processor, data.timeoutMs, notify)
    serveGuest(data.port, asExecutor(watched, description, finish))
    notify({ type: 'ready', description, memoryBytes })
  } catch (error) {
    finish(failure(error, 'admission-failed').message)
  }
}
