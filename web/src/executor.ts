import { bindPort, nextOrdinal, rememberWork, SignalBudget } from './channel.ts'
import { checkedData, readOffer, readReady, readWork } from './negotiation.ts'
import { Op, type FlowRecord, type Offer, type Work, type Ready } from './types.ts'
import { encodeRecord } from './wire.ts'

const MAX_SIGNALS = 64
const SIGNAL_BYTES = 256 * 1024

/** The trusted adapter maps its own errors to short, non-sensitive reason codes. */
export class GuestFault extends Error {}

export interface Executor {
  open(offer: Offer): Ready
  process(work: Work): { data: Uint8Array, meta?: unknown }
  signal(meta: unknown, data?: Uint8Array): { meta: unknown, data?: Uint8Array } | void
  close(reason: string): void
}

function reason(error: unknown, fallback: string): string {
  if (!(error instanceof GuestFault) || error.message === 'closed') return fallback
  return /^[a-z-]{1,64}$/.test(error.message) ? error.message : fallback
}

/** One private endpoint. Registration and Open may happen in either order. */
export class GuestEndpoint {
  #port: ReturnType<typeof bindPort>
  #onClosed?: (reason: string) => void
  #executor?: Executor
  #offer?: Offer
  #generation = 0
  #received = 0
  #sent = 0
  #completed = new Set<number>()
  #maxBytes = 0
  #live = true
  #running = false
  #failure?: string
  #queue: ArrayBuffer[] = []
  #queuedBytes = 0
  #events = new SignalBudget(MAX_SIGNALS, SIGNAL_BYTES)

  constructor(port: MessagePort, onClosed?: (reason: string) => void) {
    this.#onClosed = onClosed
    this.#port = bindPort(port, { receive: record => this.#receive(record), fail: this.fail })
  }

  define(executor: Executor) {
    if (!this.#live || this.#executor) {
      this.fail('duplicate-definition')
      throw new Error('FLOW definition unavailable')
    }
    this.#executor = executor
    this.#start()
  }

  #receive(record: FlowRecord) {
    if (this.#running) return this.fail('reentrant-command')
    if (this.#generation && this.#generation !== record.generation) return
    if (record.op === Op.Close) return this.#finish('closed')
    try {
      if (!this.#generation && record.op === Op.Open) {
        this.#generation = record.generation
        this.#offer = readOffer(record.meta)
        return this.#start()
      }
      if (!this.#executor || !this.#maxBytes) return this.fail('not-ready')
      if (record.op === Op.Cancel && this.#completed.has(record.id)) {
        // Calls run to completion. The matching Result is already in transit.
        return
      }
      if (record.id !== this.#received + 1) return this.fail('invalid-command')
      this.#received = record.id
      if (record.op === Op.Work) return this.#work(this.#executor, record)
      if (record.op === Op.Signal) return this.#signal(this.#executor, record)
      this.fail('invalid-command')
    } catch (error) {
      this.fail(reason(error, 'invalid-input'))
    }
  }

  #start() {
    const offer = this.#offer
    const executor = this.#executor
    if (!offer || !executor) return
    this.#maxBytes = offer.maxBytes
    try {
      const result = this.#invoke(() => executor.open({ ...offer }))
      const ready = readReady(result, offer)
      this.#maxBytes = ready.maxBytes
      this.#port.send(encodeRecord({ op: Op.Ready, generation: this.#generation, id: 0, meta: ready }))
      this.#flush()
    } catch (error) {
      this.fail(reason(error, 'invalid-setup'))
    }
  }

  #invoke<T>(call: () => T): T {
    this.#running = true
    try {
      const result = call()
      if (this.#failure) throw new GuestFault(this.#failure)
      return result
    } catch (error) {
      throw new GuestFault(this.#failure ?? reason(error, 'processor-error'))
    } finally {
      this.#running = false
    }
  }

  #work(executor: Executor, record: FlowRecord) {
    const work = readWork(record, this.#maxBytes)
    const { start, count, outputBytes } = work
    const result = this.#invoke(() => executor.process(work))
    let reply: ArrayBuffer
    try {
      const data = checkedData(result.data, this.#maxBytes)
      if (data?.length !== outputBytes) return this.fail('invalid-output')
      reply = encodeRecord({ op: Op.Result, generation: this.#generation, id: record.id, start, count, data, meta: result.meta })
    } catch {
      return this.fail('invalid-output')
    }
    rememberWork(this.#completed, record.id)
    this.#flush()
    if (this.#live) this.#port.send(reply)
  }

  #signal(executor: Executor, record: FlowRecord) {
    const data = checkedData(record.data, this.#maxBytes)
    this.#invoke(() => {
      const reply = executor.signal(record.meta, data)
      if (reply) this.signal(reply.meta, reply.data)
    })
    this.#flush()
  }

  /** A trusted UI callback has one atomic batch and shares the external event rate. */
  control(callback: () => void) {
    if (!this.#live || !this.#maxBytes) return
    if (this.#running) return this.fail('reentrant-command')
    try {
      this.#invoke(callback)
      if (!this.#events.take(this.#queuedBytes, this.#queue.length)) return this.fail('signal-limit')
      this.#flush()
    } catch (error) {
      this.fail(reason(error, 'processor-error'))
    }
  }

  signal = (meta: unknown, data?: Uint8Array): boolean => {
    if (!this.#live || !this.#maxBytes || this.#failure) return false
    const id = nextOrdinal(this.#sent, this.fail)
    if (!id) return false
    try {
      const bytes = checkedData(data, this.#maxBytes)
      const buffer = encodeRecord({ op: Op.Signal, generation: this.#generation, id, meta, data: bytes })
      if (!this.#live || this.#failure || id !== this.#sent + 1) return false
      if (buffer.byteLength > SIGNAL_BYTES) throw new GuestFault('signal-limit')
      if (this.#running) {
        this.#queuedBytes += buffer.byteLength
        if (this.#queuedBytes > SIGNAL_BYTES || this.#queue.length >= MAX_SIGNALS) {
          throw new GuestFault('signal-limit')
        }
        this.#queue.push(buffer)
      } else {
        if (!this.#events.take(buffer.byteLength) || !this.#port.send(buffer)) return false
      }
      this.#sent = id
      return true
    } catch (error) {
      this.fail(reason(error, 'invalid-signal'))
      return false
    }
  }

  #flush() {
    for (const buffer of this.#queue) {
      if (!this.#port.send(buffer)) break
    }
    this.#queue.length = 0
    this.#queuedBytes = 0
  }

  fail = (code: string) => {
    if (this.#running) this.#failure ??= code
    else this.#finish(code)
  }

  #finish(code: string) {
    if (!this.#live) return
    this.#live = false
    const generation = this.#generation
    const fault = code !== 'closed' && generation
      ? encodeRecord({ op: Op.Fault, id: 0, generation, meta: code })
      : undefined
    this.#port.close(fault)
    this.#queue.length = 0
    this.#completed.clear()
    try {
      this.#executor?.close(code)
    } catch {
      // Cleanup is best effort. The endpoint was already irrevocably closed.
    }
    this.#onClosed?.(code)
  }
}

export function serveGuest(port: MessagePort, executor: Executor): void {
  new GuestEndpoint(port).define(executor)
}
