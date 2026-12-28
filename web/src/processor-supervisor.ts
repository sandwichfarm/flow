import { processorProgram } from './processor-build.ts'
import { guardDocument, onFrameFailure, restrictGlobals, sendPort } from './iframe-guard.ts'

function programUrl(): string {
  const script = document.currentScript!
  const encoded = script.getAttribute('data-program')
  if (!encoded) throw new Error('Processor entry unavailable')
  const { code } = processorProgram(decodeURIComponent(encoded))
  script.removeAttribute('data-program')
  const blob = new Blob([code], { type: 'text/javascript' })
  if (blob.size > 2 * 1024 * 1024) throw new RangeError('Processor bootstrap exceeds byte limit')
  return URL.createObjectURL(blob)
}

function lockWorkerPolicy(): void {
  // Closing this before the trusted response can cancel an asynchronous load.
  // The constructor has already been removed and the supervisor runs no user code.
  const meta = document.createElement('meta')
  meta.httpEquiv = 'Content-Security-Policy'
  meta.content = "worker-src 'none'; script-src 'none'"
  document.head.appendChild(meta)
}

/** The startup notice confirms registration. The sole transferred port still owes Open/Ready. */
export function startProcessor(): void {
  restrictGlobals()
  const url = programUrl()
  let worker: Worker | undefined
  let started = false
  let stopped = false
  let timer: number
  let challenge = 0
  let deadline = 0

  function stop() {
    if (stopped) return
    stopped = true
    window.clearTimeout(timer)
    if (!started) URL.revokeObjectURL(url)
    worker?.terminate()
  }

  const fail = onFrameFailure(stop)
  window.addEventListener('pagehide', stop, { once: true })

  function probe() {
    if (stopped) return
    deadline = performance.now() + 1000
    timer = window.setTimeout(fail, 1000)
    try {
      worker!.postMessage(++challenge)
    } catch {
      fail()
    }
  }

  function receive(event: MessageEvent) {
    const { data, ports } = event
    const port = ports[0]
    if (event.isTrusted && !stopped && !started && data === 0 && ports.length === 1 && port instanceof MessagePort) {
      try {
        lockWorkerPolicy()
        URL.revokeObjectURL(url)
        started = true
        sendPort(port)
      } catch {
        port.close()
        return fail()
      }
    } else if (event.isTrusted && !stopped && deadline && data === challenge && !ports.length && performance.now() < deadline) {
      window.clearTimeout(timer)
      deadline = 0
    } else {
      for (const extra of ports) extra.close()
      return fail()
    }
    timer = window.setTimeout(probe, 500)
  }

  try {
    worker = new Worker(url)
    guardDocument()
    worker.onerror = worker.onmessageerror = fail
    worker.onmessage = receive
  } catch {
    fail()
  }
}
