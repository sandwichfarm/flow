import { forward } from './forward.ts'
import { reserveStrict } from './iframe-budget.ts'
import { approvedDocument, prepareIframe, requireEmbeddingPolicy } from './iframe-document.ts'
import { reserveProcessor, snapshotProcessor } from './processor.ts'
import type { FrameBinding, IframeOptions } from './types.ts'

interface Registration {
  receive(event: MessageEvent): void
  inspect(): boolean
}

const frames = new Map<MessageEventSource, Registration>()
const bound = new WeakSet<MessagePort>()
const deniedFeatures = ['camera', 'microphone', 'accelerometer', 'gyroscope', 'magnetometer', 'fullscreen']
const permissions = deniedFeatures.map(feature => feature + " 'none'").join('; ')
let watchdog: number

function receive(event: MessageEvent): void {
  if (event.source) frames.get(event.source)?.receive(event)
}

function register(source: Window, registration: Registration): void {
  if (!frames.size) {
    window.addEventListener('message', receive)
    window.addEventListener('messageerror', receive)
    watchdog = window.setInterval(() => {
      for (const frame of frames.values()) frame.inspect()
    }, 250)
  }
  frames.set(source, registration)
}

function unregister(source: Window): void {
  frames.delete(source)
  if (!frames.size) {
    window.removeEventListener('message', receive)
    window.removeEventListener('messageerror', receive)
    window.clearInterval(watchdog)
  }
}

function handoff(event: MessageEvent): MessagePort | undefined {
  const { data, ports } = event
  if (!event.isTrusted || event.type !== 'message' || !data || typeof data !== 'object' ||
      !Object.hasOwn(data, 'type') || data.type !== 'napplet.hello' ||
      Object.keys(data).length !== 1 || ports.length !== 1) return
  const port = ports[0]
  if (port instanceof MessagePort && !bound.has(port)) return port
}

class Launch implements Registration {
  private frame?: HTMLIFrameElement
  private source?: Window
  private port?: MessagePort
  private observer?: MutationObserver
  private readonly timer: number
  private readonly deadline: number
  private signal?: AbortSignal
  private preparing?: AbortController
  private release?: () => void
  private processorPending = false
  private relay?: ReturnType<typeof forward>
  private loaded = false
  private active = false
  private ended = false
  private readonly onRevoked: IframeOptions['onRevoked']
  private resolve: (binding: FrameBinding) => void
  private reject: (error: Error) => void

  constructor(options: IframeOptions, resolve: Launch['resolve'], reject: Launch['reject']) {
    if (typeof options.onRevoked !== 'function' ||
        (options.signal !== undefined && !(options.signal instanceof AbortSignal))) {
      throw new TypeError('Invalid iframe options')
    }
    const timeout = options.timeoutMs ?? 8000
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 0x7fff_ffff) {
      throw new RangeError('Invalid iframe startup timeout')
    }
    const pinned = approvedDocument(options)
    this.onRevoked = options.onRevoked
    this.deadline = performance.now() + timeout
    this.resolve = resolve
    this.reject = reject
    this.timer = window.setTimeout(() => this.end('Iframe startup timed out'), timeout)
    this.signal = options.signal
    if (this.signal?.aborted) {
      this.abort()
      return
    }
    if (!pinned || options.processor !== undefined) {
      this.release = pinned ? reserveProcessor() : reserveStrict()
      if (!this.release) {
        this.end((pinned ? 'Processor' : 'Strict iframe') + ' admission budget exceeded')
        return
      }
    }
    this.signal?.addEventListener('abort', this.abort, { once: true })
    // Cancellation and timeout must also stop parsing or assembly after a
    // pending digest or dynamic import completes.
    this.preparing = new AbortController()
    this.processorPending = options.processor !== undefined
    prepareIframe({ ...options, signal: this.preparing.signal })
      .then(html => {
        this.prepared()
        this.attach(html, options)
      })
      .catch(error => {
        this.prepared()
        this.end(String(error))
      })
  }

  private prepared(): void {
    // An aborted digest or import still consumes its admission slot until it settles.
    if (this.processorPending && this.ended) this.release?.()
    this.processorPending = false
  }

  // A busy event loop can deliver the handshake before an overdue timer task.
  private expired(): boolean {
    if (this.ended) return true
    if (performance.now() < this.deadline) return false
    this.end('Iframe startup timed out')
    return true
  }

  private attach(html: string, { container, title }: IframeOptions): void {
    if (this.expired()) return
    requireEmbeddingPolicy(container)
    const frame = this.frame = document.createElement('iframe')
    frame.title = title
    frame.referrerPolicy = 'no-referrer'
    frame.allow = permissions
    frame.setAttribute('sandbox', 'allow-scripts')
    frame.srcdoc = html
    frame.addEventListener('load', this.load)
    frame.addEventListener('error', this.failed)
    this.observer = new MutationObserver(this.failed)
    this.observer.observe(frame, { attributeFilter: ['src', 'srcdoc', 'sandbox', 'allow', 'allowfullscreen'] })
    container.appendChild(frame)
    if (!frame.contentWindow) throw new Error('Missing iframe window')
    this.source = frame.contentWindow
    register(this.source, this)
  }

  private abort = (): void => this.end('Iframe launch aborted')

  private failed = (): void => this.end('Iframe or private port failed')

  private load = (): void => {
    if (this.loaded) return this.end('Iframe reloaded')
    this.loaded = true
    this.complete()
  }

  inspect(): boolean {
    if (!this.frame?.isConnected || !this.source || this.frame.contentWindow !== this.source ||
        this.source.closed || this.source.length !== 0) {
      this.end('Iframe lost or nested browsing context detected')
      return false
    }
    return true
  }

  receive(event: MessageEvent): void {
    const port = handoff(event)
    if (!port || this.port || !this.inspect()) {
      for (const incoming of event.ports) incoming.close()
      return this.end('Invalid or repeated iframe handoff')
    }
    this.port = port
    bound.add(port)
    port.addEventListener('messageerror', this.failed)
    port.addEventListener('close', this.failed)
    port.addEventListener('message', this.checkMessage, true)
    this.complete()
  }

  private checkMessage = (event: MessageEvent): void => {
    if (this.inspect()) return
    event.stopImmediatePropagation()
    for (const port of event.ports) port.close()
  }

  private complete(): void {
    if (this.expired() || !this.inspect() || !this.loaded || !this.port || !this.frame) return
    window.clearTimeout(this.timer)
    this.signal?.removeEventListener('abort', this.abort)
    this.signal = undefined
    this.preparing = undefined
    this.active = true
    this.resolve({ port: this.port, frame: this.frame, forward: this.forward, dispose: () => this.end() })
  }

  private forward = (): MessagePort => {
    if (this.ended || this.relay || !this.port || !this.inspect()) {
      throw new Error('FLOW frame cannot be forwarded')
    }
    this.relay = forward(this.port, this.failed)
    return this.relay.port
  }

  private end(reason?: string): void {
    if (this.ended) return
    this.ended = true
    this.preparing?.abort()
    window.clearTimeout(this.timer)
    this.signal?.removeEventListener('abort', this.abort)
    if (this.source) unregister(this.source)
    this.observer?.disconnect()
    this.port?.removeEventListener('message', this.checkMessage, true)
    this.port?.removeEventListener('messageerror', this.failed)
    this.port?.removeEventListener('close', this.failed)
    if (this.relay) this.relay.close()
    else this.port?.close()
    this.frame?.removeEventListener('load', this.load)
    this.frame?.removeEventListener('error', this.failed)
    this.frame?.remove()
    if (!this.processorPending) this.release?.()
    if (!reason) return
    if (this.active) this.onRevoked(reason)
    else if (this.signal?.aborted) this.reject(new DOMException(reason, 'AbortError'))
    else this.reject(new Error(reason))
  }
}

/**
 * Mount already-authorized FLOW HTML and pass the port only to a trusted session.
 * Close the session on revocation and dispose this binding when the session ends.
 * Frame navigation can overtake a terminal port message.
 */
export function mountIframe(options: IframeOptions): Promise<FrameBinding> {
  return new Promise((resolve, reject) => {
    const snapshot = { ...options }
    if (snapshot.processor !== undefined) snapshot.processor = snapshotProcessor(snapshot.processor)
    new Launch(snapshot, resolve, reject)
  })
}
