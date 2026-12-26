// Capture the original getters before reviewed scripts can replace any prototypes.
const bytes = Uint8Array
const BufferType = ArrayBuffer
const InvalidBuffer = TypeError
const typed = Object.getPrototypeOf(bytes.prototype)
const isView = ArrayBuffer.isView
const getter = (proto: object, key: PropertyKey) =>
  Function.prototype.call.bind(Object.getOwnPropertyDescriptor(proto, key)!.get!)
const bufferLength = getter(ArrayBuffer.prototype, 'byteLength')
const resizable = 'resizable' in ArrayBuffer.prototype && getter(ArrayBuffer.prototype, 'resizable')
const tag = getter(typed, Symbol.toStringTag)
const storage = getter(typed, 'buffer')
const start = getter(typed, 'byteOffset')
const byteLength = getter(typed, 'byteLength')
const copy = Function.prototype.call.bind(bytes.prototype.set)

/** Intrinsic ArrayBuffer brand check also rejects shared storage and impostors. */
export function fixedLength(buffer: ArrayBufferLike): number {
  const length: number = bufferLength(buffer)
  if (resizable && resizable(buffer)) throw new InvalidBuffer('FLOW requires fixed-size buffers')
  if (!length) new bytes(buffer) // A detached buffer also reports zero, but cannot create a view.
  return length
}

export function checkBuffer(buffer: ArrayBufferLike): asserts buffer is ArrayBuffer {
  fixedLength(buffer)
}

export function size(value: Uint8Array): number {
  if (!isView(value) || tag(value) !== 'Uint8Array') throw new TypeError('Expected native bytes')
  checkBuffer(storage(value))
  return byteLength(value)
}

export function byteView(value: ArrayBufferView): Uint8Array<ArrayBuffer> {
  if (!isView(value) || tag(value) !== 'Uint8Array') {
    throw new TypeError('FLOW requires Uint8Array bytes')
  }
  const buffer: ArrayBufferLike = storage(value)
  checkBuffer(buffer)
  return new bytes(buffer, start(value), byteLength(value))
}

/** Never transfer adjacent bytes or surrender a caller's subrange as an owned allocation. */
export function exactBuffer(value: Uint8Array, move: boolean, limit = Infinity): ArrayBuffer {
  if (!isView(value) || tag(value) !== 'Uint8Array') throw new TypeError('Expected native bytes')
  const buffer: ArrayBuffer = storage(value)
  const length: number = byteLength(value)
  if (length > limit) throw new RangeError('Native bytes exceed limit')
  if (length === fixedLength(buffer)) return buffer
  if (move) throw new RangeError('Transfer requires the entire buffer')
  const span = new BufferType(length)
  copy(new bytes(span), value)
  return span
}

export function backedBy(view: Uint8Array, buffer: ArrayBuffer): boolean {
  return storage(view) === buffer
}
