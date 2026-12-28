import { size } from './byte-view.ts'
import { bindPort, nextOrdinal, SignalBudget } from './channel.ts'
import { packNative } from './native.ts'
import { acceptedCapacity, checkedData, readOffer, readReady, readWork } from './negotiation.ts'
import { RecentWork, SIGNAL_BATCH, SIGNAL_COUNT } from './reservations.ts'
import { Op, type FlowRecord, type Offer, type Work, type Ready } from './types.ts'
import { encodeRecord } from './wire.ts'

type Presentation = (accepted: boolean) => void

/** The trusted adapter maps its own errors to short, non-sensitive reason codes. */
export class GuestFault extends Error {}

export interface Executor {
  open(offer: Offer): Ready
  process(work: Work): { data: Uint8Array, meta?: unknown, elapsedMs?: number }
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
  #completed = new RecentWork()
  #processing = 0
  #assembling = false
  #presentationLimit = 0
  #waiting?: Map<number, Presentation>
  #maxBytes = 0
  #live = true
  #running = false
  #failure?: string
  #queue: ArrayBuffer[] = []
  #queuedBytes = 0
  #events = new SignalBudget(SIGNAL_COUNT, SIGNAL_BATCH)

  constructor(port: MessagePort, onClosed?: (reason: string) => void, dispatch?: 'guarded' | 'deferred') {
    this.#onClosed = onClosed
    this.#port = bindPort(port, { receive: record => this.#receive(record), fail: this.fail }, dispatch)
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
      if (record.op === Op.Cancel || record.op === Op.Retired) return this.#receipt(record)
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
      const result = this.#invoke(() => executor.open({ ...offer, capacity: acceptedCapacity(offer) }))
      const ready = readReady(result, offer)
      this.#maxBytes = ready.maxBytes
      this.#presentationLimit = ready.capacity + 1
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
    if (this.#offer?.carrier !== record.carrier) return this.fail('invalid-input')
    const work = readWork(record, this.#maxBytes)
    const reply = this.#invoke(() => {
      this.#processing = record.carrier ? record.id : 0
      const { start, count, outputBytes } = work
      const result = executor.process(work)
      this.#processing = 0
      this.#assembling = true
      try {
        const { data, meta, elapsedMs } = result
        if (size(data) !== outputBytes) throw new GuestFault('invalid-output')
        const generation = this.#generation
        const id = record.id
        if (!record.carrier) {
          return encodeRecord({ op: Op.Result, generation, id, start, count, data, meta })
        }
        return packNative({
          op: Op.Result, carrier: record.carrier, generation, id, start, count, data, meta, elapsedMs,
          signals: this.#queue.length ? this.#queue : undefined,
          receipt: this.#waiting?.has(id) ? true : undefined,
        })
      } catch {
        throw new GuestFault('invalid-output')
      } finally {
        this.#assembling = false
      }
    })
    this.#completed.add(record.id)
    if (!record.carrier) this.#flush()
    if (this.#live) this.#port.send(reply)
    if (record.carrier && this.#queuedBytes) {
      // postMessage snapshots the signal array synchronously and moves its members.
      this.#queue.length = 0
      this.#queuedBytes = 0
    }
  }

  /** Private presentation adapter only. A replacement Work can precede its
   * predecessor's receipt if the host submits inside a result callback. */
  stage = (effect: Presentation): void => {
    const id = this.#processing
    if (!id || !this.#running || !this.#live) throw new GuestFault('invalid-presentation')
    const waiting = this.#waiting ??= new Map()
    if (waiting.has(id) || waiting.size >= this.#presentationLimit) throw new GuestFault('presentation-limit')
    waiting.set(id, effect)
  }

  #receipt({ op, id }: FlowRecord) {
    const effect = this.#waiting?.get(id)
    if (effect) {
      this.#waiting!.delete(id)
      // A receipt retires one private presentation. It cannot emit new reports.
      this.#assembling = true
      try {
        this.#invoke(() => effect(op === Op.Retired))
      } finally {
        this.#assembling = false
      }
    } else if (op !== Op.Cancel || !this.#completed.has(id)) {
      this.fail('invalid-command')
    }
  }

  #discardPresentations() {
    if (!this.#waiting) return
    for (const effect of this.#waiting.values()) {
      try {
        effect(false)
      } catch {
        // The stage has been revoked. A faulty cleanup must not strand the rest.
      }
    }
    this.#waiting.clear()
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
    if (this.#assembling) {
      this.fail('reentrant-command')
      return false
    }
    const id = nextOrdinal(this.#sent, this.fail)
    if (!id) return false
    try {
      const bytes = checkedData(data, this.#maxBytes)
      const buffer = encodeRecord({ op: Op.Signal, generation: this.#generation, id, meta, data: bytes })
      if (!this.#live || this.#failure || id !== this.#sent + 1) return false
      if (buffer.byteLength > SIGNAL_BATCH) throw new GuestFault('signal-limit')
      if (this.#running) {
        this.#queuedBytes += buffer.byteLength
        if (this.#queuedBytes > SIGNAL_BATCH || this.#queue.length >= SIGNAL_COUNT) {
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
    this.#discardPresentations()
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
