import { MAX_METADATA_BYTES } from './cbor.ts'
import type { Result } from './types.ts'

export const MAX_WORK_BYTES = 16 * 1024 * 1024
export const SIGNAL_BATCH = 256 * 1024
export const SIGNAL_COUNT = 64
export const MAX_SLOTS = 256

// One fixed framing/receipt allowance and both the encoded backing and decoded
// value. A native reply can also carry a whole batch of callback signals.
// Selecting the capacity reserves this separate budget before the first Work.
const PACKED_STAGE = 128 + 2 * MAX_METADATA_BYTES
const NATIVE_STAGE = PACKED_STAGE + 2 * SIGNAL_BATCH
const STAGING_BYTES = MAX_SLOTS * PACKED_STAGE
export const NATIVE_SLOTS = Math.floor(STAGING_BYTES / NATIVE_STAGE)

/** Exact recent ordinals. Host signals also consume ordinals, so gaps are legitimate. */
export class RecentWork {
  #entries = new Uint32Array(MAX_SLOTS)
  #next = 0

  add(id: number) {
    this.#entries[this.#next] = id
    this.#next = (this.#next + 1) % MAX_SLOTS
  }

  has(id: number) {
    return this.#entries.includes(id)
  }
}

export interface Reservation {
  id: number
  start: number
  count: number
  outputBytes: number
  charge: number
  deadline: number
  cancelled: boolean
  receipt: boolean
  context?: unknown
  result?: Result
  previous?: Reservation
  next?: Reservation
}

/** One bounded free list and a dispatch-ordered queue. No per-Work nodes or map entries. */
export class Reservations {
  available = 0
  first?: Reservation
  #last?: Reservation
  #spare?: Reservation
  #used = 0
  completed = new RecentWork()

  open(capacity: number) {
    this.available = capacity
    for (let i = 0; i < capacity; i++) {
      this.#spare = {
        id: 0, start: 0, count: 0, outputBytes: 0, charge: 0, deadline: 0,
        cancelled: false, receipt: false, context: undefined, result: undefined,
        previous: undefined, next: this.#spare,
      }
    }
  }

  get(id: number) {
    for (let slot = this.first; slot; slot = slot.next) {
      if (slot.id === id) return slot
    }
  }

  deadline() {
    for (let slot = this.first; slot; slot = slot.next) {
      if (!slot.result) return slot.deadline
    }
  }

  get remaining() {
    return MAX_WORK_BYTES - this.#used
  }

  take(charge: number) {
    const slot = this.#spare
    if (!slot || charge > this.remaining) return
    this.#spare = slot.next
    slot.next = undefined
    slot.previous = this.#last
    if (this.#last) this.#last.next = slot
    else this.first = slot
    this.#last = slot
    slot.charge = charge
    this.#used += charge
    this.available--
    return slot
  }

  release(slot: Reservation) {
    if (slot.previous) slot.previous.next = slot.next
    else this.first = slot.next
    if (slot.next) slot.next.previous = slot.previous
    else this.#last = slot.previous
    this.completed.add(slot.id)
    this.#used -= slot.charge
    slot.context = undefined
    slot.result = undefined
    slot.previous = undefined
    slot.cancelled = slot.receipt = false
    slot.next = this.#spare
    this.#spare = slot
    this.available++
  }

  close() {
    this.first = this.#last = this.#spare = undefined
    this.available = this.#used = 0
  }
}
