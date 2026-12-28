import { fixedLength } from './byte-view.ts'
import { inspectNative, type NativePacket } from './native.ts'
import { unpackMetadata } from './native-meta.ts'
import { privateDispatch } from './private-dispatch.ts'
import type { FlowRecord, IframeOptions } from './types.ts'
import { decodeRecord } from './wire.ts'

// Closing is final. A weak claim survives teardown without retaining the handle.
const claimed = new WeakSet<MessagePort>()

export function claimPort(port: MessagePort): void {
  if (claimed.has(port)) throw new TypeError('FLOW port already bound')
  claimed.add(port)
}

interface Receiver {
  receive(record: FlowRecord, size: number): void
  fail(reason: string): void
}

const isBuffer = Function.prototype[Symbol.hasInstance].bind(ArrayBuffer)
const own = Object.hasOwn
const messageGetter = (field: string) =>
  Function.prototype.call.bind(Object.getOwnPropertyDescriptor(MessageEvent.prototype, field)!.get!)
const readPorts = messageGetter('ports')
const readData = messageGetter('data')
const closePort = Function.prototype.call.bind(MessagePort.prototype.close)

interface Packed {
  buffer: ArrayBuffer
  byteLength: number
}

type Delivery = Packed | ReturnType<typeof inspectNative>

function packed(value: Delivery): value is Packed {
  return own(value, 'buffer')
}

function raw(value: unknown): value is ArrayBuffer {
  return isBuffer(value)
}

function decode(packet: Delivery) {
  if (packed(packet)) return decodeRecord(packet.buffer)
  packet.record.meta = unpackMetadata(packet.record.meta)
  return packet.record
}

function inspect(event: MessageEvent): Delivery {
  const data = readData(event)
  if (!raw(data)) return inspectNative(data, event)
  return { buffer: data, byteLength: fixedLength(data) }
}

/** Capture the native operations while the bootstrap has sole use of the realm. */
export function bindPort(port: MessagePort, receiver: Receiver, dispatch?: IframeOptions['dispatch']) {
  claimPort(port)
  const post = port.postMessage.bind(port)
  const remove = port.removeEventListener.bind(port)
  const release = port.close.bind(port)
  let live = true
  const queue = dispatch === 'deferred' ? privateDispatch(deliver, revoke, reason => receiver.fail(reason)) : undefined

  function failed(reason: string) {
    if (queue) queue.reject(reason)
    else receiver.fail(reason)
  }

  function deliver(packet: Delivery) {
    let record: FlowRecord
    try {
      record = decode(packet)
    } catch {
      return failed('malformed-record')
    }
    receiver.receive(record, packet.byteLength)
  }

  function read(event: MessageEvent, error: boolean) {
    if (!live) return
    let packet: Delivery | undefined
    try {
      const extras: readonly MessagePort[] = readPorts(event)
      for (let i = 0; i < extras.length; i++) closePort(extras[i]!)
      if (!extras.length && !error) packet = inspect(event)
    } catch {
      return failed('malformed-record')
    }
    if (!packet) return failed('malformed-record')
    if (queue) queue.accept(packet, packet.byteLength + (packed(packet) ? 0 : packet.record.outputBytes ?? 0))
    else deliver(packet)
  }

  const receive = (event: MessageEvent) => read(event, false)
  const reject = (event: MessageEvent) => read(event, true)

  function disconnected() {
    failed('port-closed')
  }

  function send(packet: ArrayBuffer | NativePacket): boolean {
    try {
      if (raw(packet)) post(packet, [packet])
      else post(packet.body, packet.transfers)
      return true
    } catch {
      if (live) receiver.fail('port-error')
      return false
    }
  }

  function revoke(last?: ArrayBuffer) {
    if (!live) return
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
  function close(last?: ArrayBuffer) {
    queue?.stop()
    revoke(last)
  }
  return { send: (packet: ArrayBuffer | NativePacket) => live && send(packet), close }
}

/** A continuous 100 ms refill bounds both tiny events and large control transfers. */
export class SignalBudget {
  #records: number
  #bytes: number
  #recordLimit: number
  #byteLimit: number
  #now = performance.now.bind(performance)
  #last = this.#now()

  constructor(records: number, bytes: number) {
    this.#recordLimit = this.#records = records
    this.#byteLimit = this.#bytes = bytes
  }

  take(size: number, records = 1): boolean {
    const now = this.#now()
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

export function nextOrdinal(previous: number, fail: (reason: string) => void): number {
  if (previous < 0xffff_ffff) return previous + 1
  fail('ordinal-exhausted')
  return 0
}
