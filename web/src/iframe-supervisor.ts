import { strictWorkerSource } from '../generated/strict-worker.ts'
import { onFrameFailure, sendPort } from './iframe-guard.ts'
import type { StrictDocument } from './strict.ts'
import { renderStrictDocument } from './strict/render.ts'

function createWorker() {
  const blob = new Blob([strictWorkerSource], { type: 'text/javascript' })
  const url = URL.createObjectURL(blob)
  try {
    return { worker: new Worker(url), url }
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
}

export function startSupervisor(model: StrictDocument): void {
  const { worker, url } = createWorker()
  const channel = new MessageChannel()
  const ui = new MessageChannel()
  let busy: { timer: number, deadline: number } | undefined
  let ready = false
  const fail = onFrameFailure(() => {
    window.clearTimeout(busy?.timer)
    if (!ready) URL.revokeObjectURL(url)
    worker.onmessage = null
    worker.terminate()
    ui.port1.close()
    channel.port2.close()
  })
  worker.onerror = worker.onmessageerror = ui.port1.onmessageerror = fail
  worker.onmessage = ({ data }) => {
    if (data === 'ready' && !ready) {
      // WebKit can fetch a blob script asynchronously after construction.
      URL.revokeObjectURL(url)
      ready = true
      sendPort(channel.port2)
    } else if (ready && data === 'busy' && !busy) {
      busy = { timer: window.setTimeout(fail, 1000), deadline: performance.now() + 1000 }
    } else if (data === 'idle' && busy && performance.now() < busy.deadline) {
      window.clearTimeout(busy.timer)
      busy = undefined
    } else {
      fail()
    }
  }
  renderStrictDocument(model, ui.port1)
  const port = channel.port1
  const uiPort = ui.port2
  worker.postMessage({ port, document: model, uiPort }, [port, uiPort])
}
