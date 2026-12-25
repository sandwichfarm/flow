/** Use the platform getters so a shadowed property cannot disguise shared storage or change a span. */
export function checkBuffer(buffer: ArrayBufferLike): asserts buffer is ArrayBuffer {
  Reflect.get(ArrayBuffer.prototype, 'byteLength', buffer)
  if (Reflect.get(ArrayBuffer.prototype, 'resizable', buffer)) {
    throw new TypeError('FLOW requires fixed-size buffers')
  }
}

export function byteView(value: ArrayBufferView): Uint8Array<ArrayBuffer> {
  const typed = Uint8Array.prototype
  if (!ArrayBuffer.isView(value) || Reflect.get(typed, Symbol.toStringTag, value) !== 'Uint8Array') {
    throw new TypeError('FLOW requires Uint8Array bytes')
  }
  const buffer = Reflect.get(typed, 'buffer', value)
  checkBuffer(buffer)
  const offset: number = Reflect.get(typed, 'byteOffset', value)
  const length: number = Reflect.get(typed, 'byteLength', value)
  return new Uint8Array(buffer, offset, length)
}
