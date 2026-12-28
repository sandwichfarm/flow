import { hideCurrentEvent } from './event-guard.ts'
import { installGuest } from './guest.ts'
import type { FlowAPI } from './types.ts'

const barred = new Set([
  'postMessage', 'close', 'onmessage', 'onmessageerror', 'Worker', 'SharedWorker',
  'fetch', 'WebSocket', 'WebSocketStream', 'WebTransport', 'EventSource', 'XMLHttpRequest',
  'importScripts', 'BroadcastChannel', 'indexedDB', 'caches', 'navigator', 'cookieStore',
  'SharedArrayBuffer', 'Atomics', 'WebAssembly', 'crypto', 'Date', 'eval', 'Notification',
  'requestAnimationFrame', 'setTimeout', 'setInterval', 'scheduler', 'nostr',
])

/** Reviewed code joins the trusted base. This guard is not an arbitrary JS interpreter. */
function restrict(scope: typeof self): void {
  hideCurrentEvent(scope)
  const hidden = { value: undefined, configurable: false, writable: false }
  for (let target: object | null = scope; target && target !== Object.prototype; target = Object.getPrototypeOf(target)) {
    for (const key of Object.getOwnPropertyNames(target)) {
      if (barred.has(key) || /^(?:(?:moz|webkit)?RTC|FileSystem)/.test(key)) {
        Object.defineProperty(target, key, hidden)
      }
    }
  }
  for (const key of barred) Object.defineProperty(scope, key, hidden)
  Object.defineProperty(scope.Math, 'random', hidden)
}

function register(scope: typeof self, entry: () => void, guest: FlowAPI): void {
  let registered = false
  const flow = Object.freeze<FlowAPI>({
    define(description, callbacks) {
      guest.define(description, callbacks)
      registered = true
    },
    signal: guest.signal,
  })
  Object.defineProperty(scope, 'flow', { value: flow })
  Object.defineProperty(scope, 'window', { value: Object.freeze({ flow }) })
  if (entry() !== undefined || !registered) throw new Error('Processor must register synchronously')
}

/** No processing traffic traverses the supervisor. Its only live command is a progress challenge. */
export function runProcessor(scope: typeof self, entry: () => void): void {
  const dedicated = Reflect.get(scope, 'DedicatedWorkerGlobalScope')
  if (typeof dedicated !== 'function' || !(scope instanceof dedicated) || scope.origin !== 'null') {
    throw new Error('Expected an opaque dedicated processor worker')
  }
  const pair = new MessageChannel()
  const post = scope.postMessage.bind(scope)
  const close = scope.close.bind(scope)
  const release = pair.port1.close.bind(pair.port1)
  const withdraw = pair.port2.close.bind(pair.port2)
  let live = true
  let sent = false
  const stop = () => {
    if (!live) return
    live = false
    release()
    if (!sent) withdraw()
    try {
      post(-1)
    } finally {
      close()
    }
  }
  let challenge = 0
  scope.addEventListener('message', event => {
    event.stopImmediatePropagation()
    if (!event.isTrusted || event.ports.length || event.data !== ++challenge) {
      for (const port of event.ports) port.close()
      return stop()
    }
    post(challenge)
  }, true)
  scope.addEventListener('messageerror', stop)
  scope.addEventListener('error', stop, true)
  scope.addEventListener('unhandledrejection', stop)
  try {
    restrict(scope)
    const guest = installGuest(pair.port1, stop, 'guarded')
    register(scope, entry, guest)
    if (!live) return
    post(0, { transfer: [pair.port2] })
    sent = true
  } catch {
    stop()
  }
}
