import type { FlowRecord } from './types.ts'
import { decodeRecord } from './wire.ts'

// Closing is final. A weak claim survives teardown without retaining the handle.
const claimed = new WeakSet<MessagePort>()

interface Receiver {
  receive(record: FlowRecord, size: number): void
  fail(reason: string): void
}

/** Capture the native operations while the bootstrap has sole use of the realm. */
export function bindPort(port: MessagePort, receiver: Receiver) {
  if (claimed.has(port)) throw new TypeError('FLOW port already bound')
  claimed.add(port)
  const post = port.postMessage.bind(port)
  const remove = port.removeEventListener.bind(port)
  const release = port.close.bind(port)
  let live = true

  function reject(event: MessageEvent) {
    for (const extra of event.ports ?? []) extra.close()
    receiver.fail('malformed-record')
  }

  function receive(event: MessageEvent<unknown>) {
    if (!event.ports || event.ports.length || !(event.data instanceof ArrayBuffer)) return reject(event)
    let record: FlowRecord
    try {
      record = decodeRecord(event.data)
    } catch {
      return reject(event)
    }
    receiver.receive(record, event.data.byteLength)
  }

  function disconnected() {
    receiver.fail('port-closed')
  }

  function send(buffer: ArrayBuffer): boolean {
    try {
      post(buffer, [buffer])
      return true
    } catch {
      if (live) receiver.fail('port-error')
      return false
    }
  }

  function close(last?: ArrayBuffer) {
    live = false
    remove('message', receive)
    remove('messageerror', reject)
    remove('close', disconnected)
    if (last) send(last)
    release()
  }

  port.addEventListener('message', receive)
  port.addEventListener('messageerror', reject)
  port.addEventListener('close', disconnected)
  port.start()
  return { send: (buffer: ArrayBuffer) => live && send(buffer), close }
}

/** A continuous 100 ms refill bounds both tiny events and large control transfers. */
export class SignalBudget {
  #records: number
  #bytes: number
  #recordLimit: number
  #byteLimit: number
  #last = performance.now()

  constructor(records: number, bytes: number) {
    this.#recordLimit = this.#records = records
    this.#byteLimit = this.#bytes = bytes
  }

  take(size: number, records = 1): boolean {
    const now = performance.now()
    const refill = (now - this.#last) / 100
    this.#last = now
    this.#records = Math.min(this.#recordLimit, this.#records + this.#recordLimit * refill)
    this.#bytes = Math.min(this.#byteLimit, this.#bytes + this.#byteLimit * refill)
    if (this.#records < records || size > this.#bytes) return false
    this.#records -= records
    this.#bytes -= size
    return true
  }

  /** A validated peer response can pay back one transfer, without accruing future credit. */
  refund(size: number, records = 1) {
    this.#bytes = Math.min(this.#byteLimit, this.#bytes + size)
    this.#records = Math.min(this.#recordLimit, this.#records + records)
  }
}

/** A compliant sender can have at most 256 requests in flight. */
export function rememberWork(ids: Set<number>, id: number) {
  ids.add(id)
  if (ids.size > 256) ids.delete(ids.values().next().value!)
}

export function nextOrdinal(previous: number, fail: (reason: string) => void): number {
  if (previous < 0xffff_ffff) return previous + 1
  fail('ordinal-exhausted')
  return 0
}
