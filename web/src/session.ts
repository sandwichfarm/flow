import { size } from './byte-view.ts'
import { bindPort, nextOrdinal, SignalBudget } from './channel.ts'
import { packNative } from './native.ts'
import { checkedData, readOffer, readReady } from './negotiation.ts'
import { Reservations, SIGNAL_BATCH, SIGNAL_COUNT, type Reservation } from './reservations.ts'
import { Op, type ConnectOptions, type FlowRecord, type FlowSession, type Result, type Work } from './types.ts'
import { decodeRecord, encodeRecord, MAX_DATA_BYTES } from './wire.ts'

const CONTROL_COUNT = 256
const CONTROL_BYTES = 4 * SIGNAL_BATCH

interface HeldSignal {
  after: number
  size: number
  meta: unknown
  data?: Uint8Array
}

/** Reject deferred decisions before an adapter publishes any dependent effects. */
export function requireSynchronous(value: unknown) {
  if (value !== null && (typeof value === 'object' || typeof value === 'function') &&
      'then' in value && typeof value.then === 'function') {
    void Promise.resolve(value).catch(() => {
      // The endpoint has already rejected the callback and revoked the delivery.
    })
    throw new TypeError('Asynchronous FLOW decision')
  }
}

class Session implements FlowSession {
  #options: ConnectOptions
  #port: ReturnType<typeof bindPort>
  #phase: 'opening' | 'ready' | 'draining' | 'closed' = 'opening'
  #maxBytes = 0
  #sent = 0
  #received = 0
  #receiving = false
  #timeout: number
  #startup: number
  #timer?: ReturnType<typeof setTimeout>
  #pending = new Reservations()
  #incoming = new SignalBudget(CONTROL_COUNT, CONTROL_BYTES)
  #outgoing = new SignalBudget(CONTROL_COUNT, MAX_DATA_BYTES + SIGNAL_BATCH)
  #transfer = 0
  #barrier = 0
  #held?: HeldSignal[]
  #heldBytes = 0

  constructor(port: MessagePort, options: ConnectOptions) {
    const { generation, timeoutMs = 8000, offer } = options
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 0x7fff_ffff) {
      throw new RangeError('Invalid FLOW timeout')
    }
    const open = encodeRecord({ op: Op.Open, generation, id: 0, meta: offer })
    this.#options = {
      generation, offer: readOffer(decodeRecord(open).meta), stateful: options.stateful,
      onReady: options.onReady.bind(options),
      validateResult: options.validateResult?.bind(options),
      onResult: options.onResult.bind(options),
      onRetired: options.onRetired?.bind(options),
      onSignal: options.onSignal.bind(options),
      onClosed: options.onClosed.bind(options),
    }
    this.#timeout = timeoutMs
    this.#startup = performance.now() + timeoutMs
    this.#port = bindPort(port, { receive: this.#receive, fail: this.close })
    this.#watch()
    this.#port.send(open)
  }

  get available() {
    return this.#phase === 'ready' ? this.#pending.available : 0
  }

  #deadline(): number | undefined {
    return this.#phase === 'opening' ? this.#startup : this.#pending.deadline()
  }

  // One alarm covers all work. Equal timeouts put the earliest deadline first.
  #watch = () => {
    this.#timer = undefined
    const deadline = this.#deadline()
    if (deadline === undefined) return
    const remaining = deadline - performance.now()
    if (remaining <= 0) return this.close('timeout')
    this.#timer = setTimeout(this.#watch, Math.ceil(remaining))
  }

  #healthy() {
    const deadline = this.#deadline()
    if (deadline !== undefined && deadline <= performance.now()) this.close('timeout')
    return this.#phase !== 'closed'
  }

  // Snapshotting caller-owned data may itself trigger withdrawal or another command.
  #canCommit(id: number) {
    return this.#phase === 'ready' && id === this.#sent + 1 && this.#healthy()
  }

  work = (request: Work): number | undefined => {
    if (!this.available || !this.#healthy()) return
    const id = nextOrdinal(this.#sent, this.close)
    if (!id) return
    const { generation, offer: { carrier } } = this.#options
    const { start, count, outputBytes, meta, input, auxiliary, retainedBytes = 0, context } = request
    const { moveInput = false, moveAuxiliary = false, carrier: required } = request
    const raw = (input === undefined ? 0 : size(input)) + (auxiliary === undefined ? 0 : size(auxiliary))
    if (!Number.isSafeInteger(start) || !Number.isInteger(outputBytes) || outputBytes < 0 ||
        outputBytes > this.#maxBytes || raw > this.#maxBytes ||
        !Number.isSafeInteger(retainedBytes) || retainedBytes < 0) {
      throw new RangeError('Invalid FLOW work bounds')
    }
    if ((required !== undefined && required !== carrier) ||
        (!carrier && (auxiliary !== undefined || moveInput !== false || moveAuxiliary !== false))) {
      throw new RangeError('FLOW work carrier not negotiated')
    }
    const reserve = outputBytes + retainedBytes
    const overhead = this.#pending.remaining - raw - reserve - (carrier ? 128 : 32)
    if (overhead < 0) return
    let packet
    if (carrier) {
      packet = packNative({
        op: Op.Work, carrier, generation, id, start, count, outputBytes, data: input, auxiliary, meta,
      }, moveInput, moveAuxiliary, overhead)
      if (!packet) return
    } else {
      const value = meta === undefined ? { outputBytes } : { outputBytes, value: meta }
      packet = encodeRecord({ op: Op.Work, generation, id, start, count, meta: value, data: input })
    }
    if (!this.#canCommit(id)) return
    const job = this.#pending.take(packet.byteLength + reserve)
    if (!job) return
    job.id = id
    job.start = start
    job.count = count
    job.outputBytes = outputBytes
    job.context = context
    job.deadline = performance.now() + this.#timeout
    this.#sent = id
    if (this.#timer === undefined) this.#watch()
    return this.#port.send(packet) ? id : undefined
  }

  signal = (meta: unknown, data?: Uint8Array): boolean => {
    if (this.#phase !== 'ready' || !this.#healthy()) return false
    const id = nextOrdinal(this.#sent, this.close)
    if (!id) return false
    const bytes = checkedData(data, this.#maxBytes)
    const buffer = encodeRecord({ op: Op.Signal, generation: this.#options.generation, id, meta, data: bytes })
    if (!this.#canCommit(id) || !this.#outgoing.take(buffer.byteLength)) return false
    this.#transfer = Math.max(this.#transfer, buffer.byteLength)
    this.#sent = id
    return this.#port.send(buffer)
  }

  cancel = (id: number): boolean => {
    const job = this.#pending.get(id)
    if (!job || job.cancelled || !this.#healthy()) return false
    if (job.result && !this.#options.offer.carrier) return false
    job.cancelled = true
    if (job.result && !job.receipt) return true
    return this.#port.send(encodeRecord({ op: Op.Cancel, generation: this.#options.generation, id }))
  }

  #receive = (record: FlowRecord, size: number) => {
    if (!this.#healthy() || record.generation !== this.#options.generation) return
    if (this.#receiving) return this.close('reentrant-command')
    this.#receiving = true
    try {
      if (record.op === Op.Fault) {
        if (record.id && !this.#pending.get(record.id)) return this.close('invalid-fault')
        return this.close('fault-' + String(record.meta))
      }
      if (record.op === Op.Close) return this.close('peer-closed')
      if (this.#phase === 'opening') return this.#ready(record)
      if (record.op === Op.Signal) return this.#signal(record, size)
      if (record.op === Op.Result || record.op === Op.Retired) return this.#settle(record)
      this.close('invalid-command')
    } finally {
      this.#receiving = false
    }
  }

  #ready(record: FlowRecord) {
    if (record.op !== Op.Ready) return this.close('not-ready')
    let ready
    try {
      ready = readReady(record.meta, this.#options.offer)
    } catch {
      return this.close('invalid-ready')
    }
    this.#pending.open(ready.capacity)
    this.#maxBytes = ready.maxBytes
    this.#phase = 'ready'
    this.#deliver(() => this.#options.onReady(ready))
  }

  #signal(record: FlowRecord, size: number) {
    if (record.id !== this.#received + 1 || (record.data?.length ?? 0) > this.#maxBytes) {
      return this.close('invalid-signal')
    }
    if (size > SIGNAL_BATCH || !this.#incoming.take(size)) return this.close('signal-limit')
    this.#received = record.id
    if (this.#transfer) {
      this.#outgoing.refund(this.#transfer)
      this.#transfer = 0
    }
    if (this.#barrier) {
      // Only a peer completing Work out of order can reach this hold. Reserve
      // the entire packed backing, including metadata and any unused prefix.
      const held = this.#held ??= []
      if (held.length >= CONTROL_COUNT || this.#heldBytes + size > CONTROL_BYTES) return this.close('signal-limit')
      this.#heldBytes += size
      held.push({ after: this.#barrier, size, meta: record.meta, data: record.data })
      return
    }
    this.#deliver(() => this.#options.onSignal(record.meta, record.data))
  }

  #publishControls(id: number) {
    while (this.#held?.[0]?.after === id && this.#healthy()) {
      const signal = this.#held.shift()!
      this.#heldBytes -= signal.size
      this.#deliver(() => this.#options.onSignal(signal.meta, signal.data))
    }
  }

  // Consume ordinals even if the associated result is suppressed. A later
  // standalone signal must still be the next event on the same guest stream.
  #effects(buffers: ArrayBuffer[]) {
    const effects = []
    let total = 0
    for (const buffer of buffers) {
      const { op, generation, id, meta, data } = decodeRecord(buffer)
      if (op !== Op.Signal || generation !== this.#options.generation ||
          id !== ++this.#received || (data?.length ?? 0) > this.#maxBytes) {
        throw new RangeError('Invalid FLOW work signal')
      }
      total += buffer.byteLength
      effects.push({ meta, data })
    }
    if (!this.#incoming.take(total, effects.length)) throw new RangeError('FLOW effect budget exhausted')
    return effects
  }

  #settle(record: FlowRecord) {
    const { id, start, count, meta } = record
    if (record.op === Op.Result && record.carrier !== this.#options.offer.carrier) {
      return this.close('invalid-result')
    }
    const job = this.#pending.get(id)
    if (!job) {
      if (!this.#pending.completed.has(id)) this.close('unknown-work')
      return
    }
    if (job.result) return
    if (record.op === Op.Retired) {
      if (!job.cancelled) return this.close('invalid-retirement')
      if (this.#options.stateful !== false) return this.close('reset-required')
      return this.#release(job)
    }
    const data = record.data ?? new Uint8Array(0)
    if (start !== job.start || count !== job.count || data.length !== job.outputBytes) {
      return this.close('invalid-result')
    }
    const result: Result = { id, start, count, meta, data }
    if (job.context !== undefined) result.context = job.context
    if (record.elapsedMs !== undefined) result.elapsedMs = record.elapsedMs
    if (record.receipt) result.receipt = true
    try {
      if (record.signals) result.signals = this.#effects(record.signals)
      if (this.#options.validateResult) {
        const valid = this.#options.validateResult(result)
        if (valid !== true) {
          requireSynchronous(valid)
          return this.close('invalid-result')
        }
      }
    } catch {
      return this.close('invalid-result')
    }
    if (!this.#healthy()) return
    job.result = result
    job.receipt = record.receipt === true
    if (this.#options.stateful === false) return this.#release(job)
    if (record.signals) {
      // Guest signal order and Work dependency order must both be realizable.
      if (id < this.#barrier) return this.close('invalid-effect-order')
      if (job !== this.#pending.first) this.#barrier = id
    }
    // Keep out-of-order replies charged until all their state dependencies are known.
    while (this.#pending.first?.result) this.#release(this.#pending.first)
  }

  #release(job: Reservation) {
    const { id, cancelled, result, context, receipt, deadline } = job
    if (this.#options.offer.carrier && performance.now() >= deadline) return this.close('timeout')
    this.#pending.release(job)
    this.#incoming.refund(SIGNAL_BATCH, SIGNAL_COUNT)
    let disposition: unknown
    try {
      if (cancelled) this.#options.onRetired?.(id, context)
      else if (result) disposition = this.#options.onResult(result)
      if (receipt) requireSynchronous(disposition)
    } catch {
      return this.close('callback-error')
    }
    if (receipt && !cancelled && this.#healthy()) {
      // A replacement may have reused the same slot during the callback.
      if (performance.now() >= deadline) return this.close('timeout')
      const op = disposition === false ? Op.Cancel : Op.Retired
      this.#port.send(encodeRecord({ op, generation: this.#options.generation, id }))
    }
    if (this.#barrier === id) this.#barrier = 0
    if (this.#held?.length) this.#publishControls(id)
    if (this.#phase === 'draining' && !this.#pending.first) this.close('drained')
  }

  #deliver(callback: () => void) {
    try {
      callback()
    } catch {
      this.close('callback-error')
    }
  }

  drain = () => {
    if (this.#phase === 'closed') return
    this.#phase = 'draining'
    if (!this.#pending.first && !this.#held?.length) this.close('drained')
  }

  close = (reason = 'closed') => {
    if (this.#phase === 'closed') return
    this.#phase = 'closed'
    clearTimeout(this.#timer)
    this.#pending.close()
    this.#held = undefined
    this.#heldBytes = this.#barrier = 0
    this.#port.close(encodeRecord({ op: Op.Close, generation: this.#options.generation, id: 0 }))
    this.#options.onClosed(reason)
  }
}

/** Open one session. The caller must revoke its binding on terminal notification. */
export function connect(port: MessagePort, options: ConnectOptions): FlowSession {
  return new Session(port, options)
}
