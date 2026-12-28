import { claimPort } from './channel.ts'
import { inspectNative } from './native.ts'
import { exactBuffer } from './byte-view.ts'
import { decodeRecord } from './wire.ts'

/** Relinquish every authorized backing, including metadata and staged effects.
 * The destination still owns negotiation, credit and validation of the result. */
function transfers(body: unknown, delivery: MessageEvent): ArrayBuffer[] {
  if (body instanceof ArrayBuffer) {
    decodeRecord(body)
    return [body]
  }
  const { record } = inspectNative(body, delivery)
  const list: ArrayBuffer[] = []
  if (record.data) list.push(exactBuffer(record.data, true))
  if (record.auxiliary) list.push(exactBuffer(record.auxiliary, true))
  if (record.meta instanceof ArrayBuffer) list.push(record.meta)
  if (record.signals) list.push(...record.signals)
  return list
}

/** Only for a host whose session lives in another realm. Transferring the
 * original endpoint would leave the frame's activity guard on a detached port. */
export function forward(page: MessagePort, onFailed: () => void) {
  claimPort(page)
  const { port1: local, port2: port } = new MessageChannel()
  let live = true
  const toPage = (event: MessageEvent<unknown>) => relay(page, event)
  const toOwner = (event: MessageEvent<unknown>) => relay(local, event)

  function close() {
    live = false
    page.removeEventListener('message', toOwner)
    local.removeEventListener('message', toPage)
    for (const endpoint of [local, page]) {
      endpoint.removeEventListener('messageerror', fail)
      endpoint.removeEventListener('close', fail)
      endpoint.close()
    }
    port.close()
  }

  function fail(event?: Event) {
    if (!live) return
    close()
    if (event instanceof MessageEvent) {
      for (const extra of event.ports) extra.close()
    }
    onFailed()
  }

  function relay(destination: MessagePort, event: MessageEvent<unknown>) {
    if (event.ports.length) return fail(event)
    try {
      destination.postMessage(event.data, transfers(event.data, event))
    } catch {
      fail()
    }
  }

  page.addEventListener('message', toOwner)
  local.addEventListener('message', toPage)
  for (const endpoint of [local, page]) {
    endpoint.addEventListener('messageerror', fail)
    endpoint.addEventListener('close', fail)
    endpoint.start()
  }
  return { port, close }
}
