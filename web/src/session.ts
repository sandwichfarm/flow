import { bindPort, nextOrdinal, rememberWork, SignalBudget } from './channel.ts'
import { checkedData, readOffer, readReady } from './negotiation.ts'
import { Op, type ConnectOptions, type FlowRecord, type FlowSession, type Result, type Work } from './types.ts'
import { decodeRecord, encodeRecord, MAX_DATA_BYTES } from './wire.ts'

const MAX_IN_FLIGHT = 16 * 1024 * 1024
const SIGNAL_BATCH = 256 * 1024

interface Reservation {
  id: number
  start: number
  count: number
  outputBytes: number
  charge: number
  deadline: number
  cancelled: boolean
  result?: Result
}

class Session implements FlowSession {
  #options: ConnectOptions
  #port: ReturnType<typeof bindPort>
  #phase: 'opening' | 'ready' | 'draining' | 'closed' = 'opening'
  #capacity = 0
  #maxBytes = 0
  #sent = 0
  #received = 0
  #timeout: number
  #startup: number
  #timer?: ReturnType<typeof setTimeout>
  #pending = new Map<number, Reservation>()
  #completed = new Set<number>()
  #used = 0
  #incoming = new SignalBudget(256, 4 * SIGNAL_BATCH)
  #outgoing = new SignalBudget(256, MAX_DATA_BYTES + SIGNAL_BATCH)
  #transfer = 0

  constructor(port: MessagePort, options: ConnectOptions) {
    const { generation, timeoutMs = 8000, offer } = options
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 0x7fff_ffff) {
      throw new RangeError('Invalid FLOW timeout')
    }
    const open = encodeRecord({ op: Op.Open, generation, id: 0, meta: offer })
    this.#options = {
      generation, offer: readOffer(decodeRecord(open).meta), stateful: options.stateful,
      onReady: options.onReady.bind(options),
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
    return this.#phase === 'ready' ? this.#capacity - this.#pending.size : 0
  }

  #deadline(): number | undefined {
    if (this.#phase === 'opening') return this.#startup
    for (const job of this.#pending.values()) {
      if (!job.result) return job.deadline
    }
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
    const { start, count, outputBytes, meta, input } = request
    if (!Number.isSafeInteger(start) || !Number.isInteger(outputBytes) || outputBytes > this.#maxBytes) {
      throw new RangeError('Invalid FLOW work bounds')
    }
    const data = checkedData(input, this.#maxBytes)
    const value = meta === undefined ? { outputBytes } : { outputBytes, value: meta }
    const buffer = encodeRecord({ op: Op.Work, generation: this.#options.generation, id, start, count, meta: value, data })
    const charge = buffer.byteLength + outputBytes
    if (!this.#canCommit(id) || this.#used + charge > MAX_IN_FLIGHT) return
    const deadline = performance.now() + this.#timeout
    this.#pending.set(id, { id, start, count, outputBytes, charge, deadline, cancelled: false })
    this.#used += charge
    this.#sent = id
    if (this.#timer === undefined) this.#watch()
    return this.#port.send(buffer) ? id : undefined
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
    if (!job || job.cancelled || job.result || !this.#healthy()) return false
    job.cancelled = true
    return this.#port.send(encodeRecord({ op: Op.Cancel, generation: this.#options.generation, id }))
  }

  #receive = (record: FlowRecord, size: number) => {
    if (record.generation !== this.#options.generation || !this.#healthy()) return
    if (record.op === Op.Fault) {
      if (record.id && !this.#pending.has(record.id)) return this.close('invalid-fault')
      return this.close('fault-' + String(record.meta))
    }
    if (record.op === Op.Close) return this.close('peer-closed')
    if (this.#phase === 'opening') return this.#ready(record)
    if (record.op === Op.Signal) return this.#signal(record, size)
    if (record.op === Op.Result || record.op === Op.Retired) return this.#settle(record)
    this.close('invalid-command')
  }

  #ready(record: FlowRecord) {
    if (record.op !== Op.Ready) return this.close('not-ready')
    let ready
    try {
      ready = readReady(record.meta, this.#options.offer)
    } catch {
      return this.close('invalid-ready')
    }
    this.#capacity = ready.capacity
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
    this.#deliver(() => this.#options.onSignal(record.meta, record.data))
  }

  #settle(record: FlowRecord) {
    const { id, start, count, meta, data = new Uint8Array(0) } = record
    const job = this.#pending.get(id)
    if (this.#completed.has(id) || job?.result) return
    if (!job) return this.close('unknown-work')
    if (record.op === Op.Retired) {
      if (!job.cancelled) return this.close('invalid-retirement')
      if (this.#options.stateful !== false) return this.close('reset-required')
      return this.#release(job)
    }
    if (start !== job.start || count !== job.count || data.length !== job.outputBytes) {
      return this.close('invalid-result')
    }
    job.result = { id, start, count, meta, data }
    if (this.#options.stateful === false) return this.#release(job)
    // Keep out-of-order replies charged until all their state dependencies are known.
    for (const prior of this.#pending.values()) {
      if (!prior.result) break
      this.#release(prior)
    }
  }

  #release(job: Reservation) {
    this.#pending.delete(job.id)
    this.#used -= job.charge
    rememberWork(this.#completed, job.id)
    this.#incoming.refund(SIGNAL_BATCH, 64)
    this.#deliver(() => {
      if (job.cancelled) this.#options.onRetired?.(job.id)
      else if (job.result) this.#options.onResult(job.result)
    })
    if (this.#phase === 'draining' && !this.#pending.size) this.close('drained')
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
    if (!this.#pending.size) this.close('drained')
  }

  close = (reason = 'closed') => {
    if (this.#phase === 'closed') return
    this.#phase = 'closed'
    clearTimeout(this.#timer)
    this.#pending.clear()
    this.#completed.clear()
    this.#port.close(encodeRecord({ op: Op.Close, generation: this.#options.generation, id: 0 }))
    this.#options.onClosed(reason)
  }
}

/** Open one session. The caller must revoke its binding on terminal notification. */
export function connect(port: MessagePort, options: ConnectOptions): FlowSession {
  return new Session(port, options)
}
