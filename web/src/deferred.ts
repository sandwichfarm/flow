import { fixedLength } from './byte-view.ts'
import { decodeValue, encodeValue } from './cbor.ts'
import { bindPort, nextOrdinal, SignalBudget } from './channel.ts'
import { packNative } from './native.ts'
import { checkedData, ownFields, readDescription, readOffer, readWork } from './negotiation.ts'
import { MAX_SLOTS, MAX_WORK_BYTES, RecentWork, SIGNAL_BATCH, SIGNAL_COUNT } from './reservations.ts'
import { requireSynchronous } from './session.ts'
import { Op, type Block, type Description, type FlowRecord, type Offer } from './types.ts'
import { decodeRecord, encodeRecord } from './wire.ts'

const Bytes = Uint8Array
const Pending = Promise
const clock = performance.now.bind(performance)
const alarm = globalThis.setTimeout.bind(globalThis)
const clear = globalThis.clearTimeout.bind(globalThis)
const cleanup = globalThis.queueMicrotask.bind(globalThis)
const MAX_WAIT_MS = 15_000

type Emit = (meta: unknown, data?: Uint8Array) => boolean

export interface DeferredCallbacks {
  open?(offer: Offer): void
  /** Fill the original output before resolving. Only this call can stage its reports. */
  process(block: Block, report: Emit): unknown
  signal?(meta: unknown, data?: Uint8Array): void
  close?(): void
}

export interface DeferredGuest {
  define(description: Description, callbacks: DeferredCallbacks): void
  signal: Emit
  close(): void
}

function action(value: unknown) {
  requireSynchronous(value)
  if (value !== undefined) throw new TypeError('Unexpected callback result')
}

function isAdapter(value: Record<string, unknown>): value is Record<string, unknown> & DeferredCallbacks {
  return typeof value.process === 'function' && Object.values(value).every(fn => typeof fn === 'function')
}

class Batch {
  buffers: ArrayBuffer[] = []
  bytes = 0

  add(buffer: ArrayBuffer) {
    this.bytes += fixedLength(buffer)
    if (this.bytes > SIGNAL_BATCH || this.buffers.length >= SIGNAL_COUNT) throw new RangeError('Signal batch limit')
    this.buffers.push(buffer)
  }
}

interface Request {
  id: number
  until: number
  timer: ReturnType<typeof setTimeout>
  effects: Batch
}

/** Native, one slot. Only the trusted profile adapter receives the completion
 * API. A late Cancel suppresses host delivery but cannot undo computation. */
class DeferredEndpoint {
  #port: ReturnType<typeof bindPort>
  #onClosed?: (reason: string) => void
  #timeout: number
  #generation = 0
  #received = 0
  #sent = 0
  #offer?: Offer
  #description?: Description
  #callbacks?: DeferredCallbacks
  #active = false
  #closed = false
  #completed = new RecentWork()
  #request?: Request
  #waiting: ArrayBuffer[] = []
  #encoding = false
  #held = 0
  #batch?: Batch
  #events = new SignalBudget(SIGNAL_COUNT, SIGNAL_BATCH)

  constructor(port: MessagePort, onClosed: ((reason: string) => void) | undefined, timeout: number) {
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > MAX_WAIT_MS) throw new RangeError('Invalid wait limit')
    this.#timeout = timeout
    this.#onClosed = onClosed
    // No application code executes in the private MessageEvent, even when a
    // document uses the browser's legacy current-event accessor.
    this.#port = bindPort(port, { receive: this.#receive, fail: this.#finish }, 'deferred')
  }

  define = (description: Description, callbacks: DeferredCallbacks) => {
    try {
      if (this.#closed || this.#callbacks || this.#encoding) throw new Error('Deferred definition unavailable')
      this.#encoding = true
      this.#description = readDescription(decodeValue(encodeValue(description)))
      const copy = ownFields(callbacks, ['open', 'process', 'signal', 'close'])
      if (!isAdapter(copy) || this.#closed) throw new TypeError('Invalid deferred callbacks')
      this.#callbacks = copy
      this.#encoding = false
      this.#start()
    } catch (error) {
      this.#finish('invalid-definition')
      throw error
    }
  }

  #start() {
    const offer = this.#offer
    if (!offer || !this.#callbacks) return
    if (offer.carrier !== 'native' || offer.profile !== this.#description!.profile) return this.#finish('invalid-setup')
    const { profile, maxBytes, carrier } = offer
    const ready = { profile, maxBytes, carrier, capacity: 1, minor: 0, description: this.#description }
    const packet = encodeRecord({ op: Op.Ready, generation: this.#generation, id: 0, meta: ready })
    this.#active = true
    this.#batch = new Batch()
    action(this.#callbacks.open?.({ ...offer, capacity: 1 }))
    if (this.#port.send(packet)) this.#flush()
  }

  #receive = (record: FlowRecord, bytes: number) => {
    if (this.#closed || this.#generation && this.#generation !== record.generation) return
    if (record.op === Op.Close) return this.#finish('closed')
    try {
      if (!this.#generation && record.op === Op.Open) {
        this.#generation = record.generation
        this.#offer = readOffer(record.meta)
        return this.#start()
      }
      if (!this.#active) return this.#finish('not-ready')
      if (record.op === Op.Cancel && (record.id === this.#request?.id || this.#completed.has(record.id))) return
      if (record.id !== ++this.#received) return this.#finish('invalid-command')
      if (record.op === Op.Signal) return this.#control(record, bytes)
      if (record.op !== Op.Work || record.carrier !== 'native' || this.#request) return this.#finish('invalid-command')
      this.#held = bytes + record.outputBytes!
      void this.#process(record)
    } catch {
      this.#finish('invalid-input')
    }
  }

  #control(record: FlowRecord, bytes: number) {
    checkedData(record.data, this.#offer!.maxBytes)
    if (this.#request) {
      // Retain canonical bytes only. A compact encoding can expand into a
      // much larger object graph. Charge the whole command, including padding.
      this.#held += bytes
      if (this.#held > MAX_WORK_BYTES || this.#waiting.length >= MAX_SLOTS) return this.#finish('control-limit')
      this.#waiting.push(encodeRecord(record))
    } else this.#deliver(record)
  }

  #deliver({ meta, data }: FlowRecord) {
    this.#batch = new Batch()
    action(this.#callbacks!.signal?.(meta, data && new Bytes(data)))
    this.#flush()
  }

  #flush() {
    const batch = this.#batch!
    this.#batch = undefined
    for (const packet of batch.buffers) if (!this.#port.send(packet)) return
  }

  signal: Emit = (meta, data) => {
    if (!this.#active) return false
    try {
      const id = nextOrdinal(this.#sent, this.#finish)
      if (!id) return false
      const packet = this.#packet(id, meta, data)
      if (this.#batch) this.#batch.add(packet)
      else if (!this.#events.take(fixedLength(packet)) || !this.#port.send(packet)) return false
      this.#sent = id
      return true
    } catch {
      this.#finish('invalid-signal')
      return false
    }
  }

  #packet(id: number, meta: unknown, data?: Uint8Array) {
    if (this.#encoding) throw new Error('Reentrant emission')
    this.#encoding = true
    const bytes = checkedData(data, Math.min(this.#offer!.maxBytes, SIGNAL_BATCH))
    const packet = encodeRecord({ op: Op.Signal, generation: this.#generation, id, meta, data: bytes })
    if (fixedLength(packet) > SIGNAL_BATCH || this.#closed) throw new RangeError('Signal refused')
    this.#encoding = false
    return packet
  }

  #report(job: Request, meta: unknown, data?: Uint8Array) {
    if (job !== this.#request) return false
    try {
      // Independent UI signals can arrive while a task is unresolved. Reserve
      // the actual guest ordinals only when this atomic batch is committed.
      job.effects.add(this.#packet(1, meta, data))
      return true
    } catch {
      this.#finish('invalid-report')
      return false
    }
  }

  async #process(record: FlowRecord) {
    try {
      const work = readWork(record, this.#offer!.maxBytes)
      const { start, count, input, auxiliary } = work
      const output = new Bytes(work.outputBytes)
      const begin = clock()
      const timer = alarm(() => this.#finish('timeout'), this.#timeout)
      const job = this.#request = { id: record.id, timer, until: begin + this.#timeout, effects: new Batch() }
      const block = { start, count, input: input ?? new Bytes(0), auxiliary, output, meta: work.meta, carrier: work.carrier }
      const response = this.#callbacks!.process(block, (value, data) => this.#report(job, value, data))
      const meta = response instanceof Pending ? await response : response
      if (this.#request !== job) return
      const elapsedMs = clock() - begin
      this.#request = undefined
      clear(timer)
      this.#encoding = true
      // A stale completion closure must retain no earlier report storage.
      const effects = job.effects.buffers
      job.effects.buffers = []
      const signals = effects.map(bytes => encodeRecord({ ...decodeRecord(bytes), id: ++this.#sent }))
      const result = packNative({ op: Op.Result, carrier: 'native', generation: this.#generation, id: job.id,
        start, count, data: output, meta, elapsedMs, signals: signals.length ? signals : undefined })
      this.#encoding = false
      if (clock() >= job.until) return this.#finish('timeout')
      this.#completed.add(job.id)
      if (!this.#port.send(result)) return
      this.#held = 0
      while (this.#active && this.#waiting.length) this.#deliver(decodeRecord(this.#waiting.shift()!))
    } catch {
      this.#finish('processor-error')
    }
  }

  close = () => this.#finish('closed', true)

  #finish = (reason: string, local = false) => {
    if (this.#closed) return
    this.#closed = true
    this.#active = false
    const generation = this.#generation
    if (this.#request) {
      clear(this.#request.timer)
      this.#request.effects.buffers.length = 0
      this.#request = undefined
    }
    if (this.#batch) this.#batch.buffers.length = 0
    this.#waiting.length = 0
    const fault = reason !== 'closed'
    const packet = generation && (local || fault)
      ? encodeRecord({ op: fault ? Op.Fault : Op.Close, id: 0, generation, meta: fault ? reason : undefined })
      : undefined
    this.#port.close(packet)
    // An adapter can request shutdown inside any callback. End its authority
    // now, but do not enter its cleanup until the original stack unwinds.
    cleanup(() => {
      try { action(this.#callbacks?.close?.()) }
      catch { /* Cleanup cannot restore the revoked binding or suppress notification. */ }
      this.#onClosed?.(reason)
    })
  }
}

/** Install in a trusted profile adapter before loading authored code. Keep
 * the facade private. The window.flow callbacks retain their synchronous API. */
export function installDeferredGuest(port: MessagePort, onClosed?: (reason: string) => void,
  timeoutMs = MAX_WAIT_MS): DeferredGuest {
  const { define, signal, close } = new DeferredEndpoint(port, onClosed, timeoutMs)
  return Object.freeze({ define, signal, close })
}
