const forbidden = /^(?:iframe|frame|frameset|portal|fencedframe|object|embed|link|base)$/i

export function forbiddenMarkup(html: string): boolean {
  // Follow the HTML tag-name delimiters, including CR before input normalization.
  // A JavaScript comparison such as i<BASE; has no such delimiter.
  // https://html.spec.whatwg.org/multipage/parsing.html#tag-name-state
  return /<(?:iframe|frame|frameset|portal|fencedframe|object|embed|link|base)(?=[\t\n\f\r />]|$)/i.test(html) ||
    /<meta(?=[\t\n\f\r /])[^>]*http-equiv/i.test(html)
}

function disable(target: object, key: string): void {
  Object.defineProperty(target, key, {
    value: undefined, writable: false, configurable: false,
  })
}

/** Run in the fresh frame realm, before constructing the author-facing interface. */
export function restrictGlobals(): void {
  // No incoming window traffic is part of the binding, including from siblings.
  window.addEventListener('message', event => {
    event.stopImmediatePropagation()
    for (const port of event.ports) port.close()
  }, true)
  for (const key of Object.getOwnPropertyNames(window)) {
    if (key.startsWith('RTC')) disable(window, key)
  }
  for (const vendor of ['moz', 'webkit']) {
    for (const name of ['RTCPeerConnection', 'RTCSessionDescription', 'RTCIceCandidate']) {
      disable(window, vendor + name)
    }
  }
  for (const name of [
    'nostr', 'crypto', 'open', 'fetch', 'WebSocket', 'WebTransport', 'EventSource',
    'XMLHttpRequest', 'BroadcastChannel', 'SharedWorker',
  ]) disable(window, name)
}

// Reviewed application code may use the DOM. Block context creation through
// common sinks as well as screening markup before the first browser parse.
export function guardDocument(): void {
  disable(window, 'Worker')
  disable(Document.prototype, 'write')
  disable(Document.prototype, 'writeln')
  function reject(): never {
    throw new Error('Forbidden browsing context or resource hint')
  }
  for (const key of ['createElement', 'createElementNS'] as const) {
    const index = key === 'createElement' ? 0 : 1
    const method = new Proxy(Document.prototype[key], {
      apply(target, receiver, args) {
        const name = args[index]
        if (typeof name !== 'string' || name.split(':').some(part => forbidden.test(part))) reject()
        return Reflect.apply(target, receiver, args)
      },
    })
    Object.defineProperty(Document.prototype, key, { value: method })
  }
  for (const key of ['innerHTML', 'outerHTML']) {
    const setter = Object.getOwnPropertyDescriptor(Element.prototype, key)!.set!
    Object.defineProperty(Element.prototype, key, {
      set(value: string) {
        if (typeof value !== 'string' || forbiddenMarkup(value)) reject()
        setter.call(this, value)
      },
    })
  }
  const insert = Element.prototype.insertAdjacentHTML
  Element.prototype.insertAdjacentHTML = function(position, text) {
    if (typeof text !== 'string' || forbiddenMarkup(text)) reject()
    insert.call(this, position, text)
  }
}

export function sendPort(port: MessagePort): void {
  window.parent.postMessage({ type: 'napplet.hello' }, '*', [port])
}

/** A local blank replacement also alerts hosts without a port close event. */
export function onFrameFailure(stop: () => void): () => void {
  let stopped = false
  const replace = () => window.location.replace('about:blank')
  function fail(): void {
    if (stopped) return
    stopped = true
    stop()
    if (document.readyState === 'complete') replace()
    else window.addEventListener('load', replace, { once: true })
  }
  window.addEventListener('error', fail, true)
  window.addEventListener('unhandledrejection', fail)
  window.addEventListener('messageerror', fail)
  return fail
}
