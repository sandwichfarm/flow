/**
 * Runs exclusively inside QuickJS, before authored source. The return value is
 * a private dispatcher held by the supervisor. There are no JS host callbacks.
 * The small JSON envelope is local to this boundary. A reserved CBOR map key
 * distinguishes byte strings from user arrays. No guest object is stringified,
 * coerced, or inspected by host JS, even on exceptions.
 */
export const facade = String.raw`
(() => {
  const { getPrototypeOf: proto, getOwnPropertyDescriptor: field, hasOwn, freeze } = Object
  const { ownKeys, apply } = Reflect
  const { parse, stringify: quote } = JSON
  const { isFinite, isInteger, isSafeInteger } = Number
  const { isArray } = Array
  const { isView } = ArrayBuffer
  const object = Object.prototype
  const functions = Function.prototype
  const bytes = Uint8Array
  const typed = proto(bytes.prototype)
  const length = field(typed, 'length').get
  const brand = field(typed, Symbol.toStringTag).get
  const { set, join } = typed
  const size = value => apply(length, value, [])
  const plain = value => value !== null && typeof value === 'object'
    && (proto(value) === object || proto(value) === null)

  delete Math.random
  delete globalThis.SharedArrayBuffer
  delete globalThis.Promise
  delete globalThis.eval
  delete globalThis.Function
  for (const p of [functions, proto(async () => {}), proto(function*() {}), proto(async function*() {})]) {
    Object.defineProperty(p, 'constructor', { value: undefined })
    freeze(p)
  }
  for (const p of [object, Array.prototype, ArrayBuffer.prototype, typed, bytes.prototype, bytes]) freeze(p)

  let units = 0
  let items = 0
  let failed = false
  let entering = false
  function check(condition) {
    if (!condition) {
      failed = true
      throw 0
    }
  }
  // A native exception during packing must stay terminal even if caught by
  // the author. Leave the gate closed until the whole operation succeeds.
  function guarded(method) {
    return (a, b) => {
      check(!failed && !entering)
      entering = true
      const result = method(a, b)
      entering = false
      return result
    }
  }
  function data(value, key) {
    const descriptor = field(value, key)
    check(descriptor && descriptor.enumerable && hasOwn(descriptor, 'value'))
    return descriptor.value
  }
  function atom(value) {
    units += typeof value === 'string' ? value.length : 1
    check(units <= 655360)
    return quote(value)
  }
  function pack(value, depth = 0) {
    check(++items <= 65536 && depth <= 24)
    if (value === null || typeof value === 'boolean' || typeof value === 'string') return atom(value)
    if (typeof value === 'number') {
      check(isFinite(value) && (!isInteger(value) || isSafeInteger(value)))
      return atom(value)
    }
    check(typeof value === 'object')
    if (isView(value)) {
      check(proto(value) === bytes.prototype && apply(brand, value, []) === 'Uint8Array')
      units += size(value)
      check(units <= 655360)
      return '{"constructor":[' + apply(join, value, [',']) + ']}'
    }
    const array = isArray(value)
    check(array || plain(value))
    const names = ownKeys(value)
    const n = array ? value.length : names.length
    check(n <= 16384 && (!array || names.length === n + 1))
    let text = array ? '[' : '{'
    for (let i = 0; i < n; i++) {
      if (i) text += ','
      const key = array ? i : names[i]
      if (!array) {
        check(typeof key === 'string' && key !== 'constructor' && key !== 'prototype' && key !== '__proto__')
        text += atom(key) + ':'
      }
      text += pack(data(value, key), depth + 1)
    }
    return text + (array ? ']' : '}')
  }
  function unpack(key, value) {
    if (plain(value) && hasOwn(value, 'constructor')) return new bytes(value.constructor)
    return value
  }

  let description
  const methods = Object.create(null)
  const allowed = freeze({ __proto__: null, open: 1, signal: 1, process: 1, control: 1, close: 1 })
  let active = false
  let signals, changes, sent, drawn
  function change(kind, id, value) {
    check(active && ++drawn <= 64 && typeof id === 'string' && id.length <= 32)
    changes += (drawn > 1 ? ',' : '') + '[' + quote(kind) + ',' + quote(id) + ',' + pack(value) + ']'
  }
  const flow = freeze({
    define: guarded((info, callbacks) => {
      check(!description && plain(info) && plain(callbacks))
      description = pack(info)
      const keys = ownKeys(callbacks)
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        check(hasOwn(allowed, key))
        const method = data(callbacks, key)
        check(typeof method === 'function' && proto(method) === functions)
        methods[key] = method
      }
      check(methods.process)
    }),
    signal: guarded((meta, payload) => {
      if (!active) return false
      check(++sent <= 64)
      check(payload === undefined || (payload !== null && proto(payload) === bytes.prototype))
      const binary = payload === undefined ? '' : ',' + pack(payload)
      signals += (sent > 1 ? ',' : '') + '[' + pack(meta) + binary + ']'
      return true
    }),
    set: guarded((id, value) => change('set', id, value)),
    draw: guarded((id, commands) => change('draw', id, commands))
  })
  Object.defineProperties(globalThis, { flow: { value: flow }, window: { value: freeze({ flow }) } })

  // Keep the FFI buffers private. A saved view must belong to the metered
  // guest heap. Join authorized spans while making that one private copy.
  function readInput(input, extra) {
    if (input === undefined) return undefined
    const first = new bytes(input)
    if (extra === undefined) return new bytes(first)
    const second = new bytes(extra)
    const joined = new bytes(size(first) + size(second))
    apply(set, joined, [first])
    apply(set, joined, [second, size(first)])
    return joined
  }

  return (name, json, input, destination, extra) => {
    check(!failed && !entering && description && methods.process)
    if (name === 'describe') return description
    const method = methods[name]
    if (!method) return '[[],[],[]]'
    const meta = json ? parse(json, unpack) : undefined
    const source = readInput(input, extra)
    units = items = sent = drawn = 0
    signals = changes = ''
    active = name !== 'close'
    let result
    if (name === 'process') {
      const view = new bytes(destination)
      const output = new bytes(size(view))
      result = method({ ...meta, input: source, output })
      check(size(view) === size(output))
      apply(set, view, [output])
    } else {
      const returned = name === 'close' ? method()
        : name === 'signal' ? method(meta, source) : method(meta)
      check(returned === undefined)
    }
    active = false
    check(!failed && !entering)
    const value = result === undefined ? '' : pack(result)
    return '[[' + value + '],[' + signals + '],[' + changes + ']]'
  }
})()
`
