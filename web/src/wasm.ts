import { wasmWorker } from '../generated/wasm-worker.ts'
import { isApplicationPin, isDigest, snapshotBytes } from './admission.ts'
import type { WasmBinding, WasmOptions } from './types.ts'
import type { Artifact, Launch, Notice } from './wasm/control.ts'
import { prepareInterpreter } from './wasm/interpreter.ts'
import { DirectPreflights } from './wasm/preflight.ts'
import { launchAborted, LaunchPool, type Reservation } from './wasm/reservations.ts'

const pool = new LaunchPool()
const preflights = new DirectPreflights()

interface Policy {
  signal?: AbortSignal
  timeoutMs: number
  onRevoked: WasmOptions['onRevoked']
}

function monitor(worker: Worker, receive: (event: MessageEvent<Notice>) => void, stop: (reason: string) => void) {
  const events = new AbortController()
  const options = { signal: events.signal }
  worker.addEventListener('message', receive, options)
  worker.addEventListener('messageerror', () => stop('worker-message-error'), options)
  worker.addEventListener('error', event => {
    event.preventDefault()
    stop('worker-error')
  }, options)
  return () => {
    events.abort()
    worker.terminate()
  }
}

function supervise(
  artifact: Artifact, lease: Reservation, { timeoutMs, onRevoked, signal }: Policy,
): Promise<WasmBinding> {
  return new Promise((resolve, reject) => {
    let terminate: (() => void) | undefined
    let withdraw: (() => void) | undefined
    let url: string | undefined
    const deadline = performance.now() + timeoutMs
    let port: MessagePort
    let live = false
    let stopped = false
    let timer = setTimeout(() => stop('launch-timeout'), timeoutMs)
    const abort = () => stop('aborted')

    function releasePreparation() {
      signal?.removeEventListener('abort', abort)
      signal = undefined
      withdraw?.()
      withdraw = undefined
      if (url) URL.revokeObjectURL(url)
      url = undefined
    }

    function stop(reason?: string) {
      if (stopped) return
      stopped = true
      clearTimeout(timer)
      terminate?.()
      releasePreparation()
      port?.close()
      lease.release()
      if (!live) reject(reason === 'aborted' ? launchAborted() : new Error(`Wasm launch failed (${reason})`))
      else if (reason && reason !== 'closed') onRevoked(reason)
    }

    function receive({ data }: MessageEvent<Notice>) {
      if (stopped) return
      if (data.type === 'stop') return stop(data.reason)
      clearTimeout(timer)
      if (data.type === 'ready') {
        if (performance.now() >= deadline) return stop('launch-timeout')
        releasePreparation()
        preflights.remember(artifact, data)
        lease.activate(data.memoryBytes)
        live = true
        resolve({ port, description: data.description, dispose: () => stop() })
      } else if (data.type === 'begin') {
        timer = setTimeout(() => stop('call-timeout'), timeoutMs)
      }
    }

    // A caller can abort between promotion from the queue and this continuation.
    if (signal?.aborted) return abort()
    signal?.addEventListener('abort', abort, { once: true })
    withdraw = prepareInterpreter(module => {
      if (stopped) return
      const blob = new Blob([wasmWorker], { type: 'text/javascript' })
      url = URL.createObjectURL(blob)
      const worker = new Worker(url, { name: 'FLOW Wasm' })
      if (stopped) return worker.terminate()
      terminate = monitor(worker, receive, stop)
      const { port1, port2 } = new MessageChannel()
      port = port1
      const preflight = preflights.lookup(artifact)
      const launch: Launch = { ...artifact, interpreter: module, preflight, port: port2, timeoutMs }
      worker.postMessage(launch, [port2, artifact.bytes.buffer])
    }, () => stop('worker-unavailable'))
  })
}

/** Create a fresh private instance and return only the host end of its FLOW channel. */
export async function mountWasm(options: WasmOptions): Promise<WasmBinding> {
  const { signal, digest, applicationPin, execution, timeoutMs = 8000, onRevoked } = options
  if (signal?.aborted) throw launchAborted()
  if (!isDigest(digest) || typeof onRevoked !== 'function' ||
      (signal !== undefined && !(signal instanceof AbortSignal))) {
    throw new TypeError('Invalid Wasm options')
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 0x7fff_ffff) {
    throw new RangeError('Invalid Wasm timeout')
  }
  if (execution !== undefined && execution !== 'interpreter' && execution !== 'metered') {
    throw new TypeError('Invalid Wasm execution policy')
  }
  const pinned = isApplicationPin({ digest, applicationPin, onRevoked })
  if (applicationPin !== undefined && !pinned) throw new TypeError('Invalid Wasm application pin')
  const bytes = snapshotBytes(options.bytes, 4 * 1024 * 1024)
  const policy = execution ?? (pinned ? 'direct' : 'metered')
  const lease = await pool.reserve(bytes.byteLength, policy === 'direct', timeoutMs, signal)
  return supervise({ bytes, digest, execution: policy }, lease, { timeoutMs, onRevoked, signal })
}
