import assert from 'node:assert/strict'
import test from 'node:test'

// Count operations captured at module evaluation. There is no diagnostic hook in
// the production path. Scope every count to one synchronous pack/read pair.
test('ordinary spans and metadata stay outside the generic codec and subranges copy once', async t => {
  const counts = { keys: 0, sort: 0, snapshot: 0, encode: 0, decode: 0 }
  let armed = false
  const copies = []
  const set = Uint8Array.prototype.set
  t.mock.method(Uint8Array.prototype, 'set', function(view, offset) {
    if (armed) copies.push(view.byteLength)
    return Reflect.apply(set, this, [view, offset])
  })
  for (const [object, method, count] of [
    [Reflect, 'ownKeys', 'keys'], [Array.prototype, 'sort', 'sort'], [Object, 'create', 'snapshot'],
    [TextEncoder.prototype, 'encode', 'encode'], [TextDecoder.prototype, 'decode', 'decode'],
  ]) {
    const descriptor = Object.getOwnPropertyDescriptor(object, method)
    const operation = descriptor.value
    t.after(() => Object.defineProperty(object, method, descriptor))
    Object.defineProperty(object, method, { ...descriptor, value: function(...args) {
      if (armed) counts[count]++
      return Reflect.apply(operation, this, args)
    } })
  }
  const { packMetadata, readMetadata, unpackMetadata } = await import('../src/native-meta.ts')
  const { exactBuffer } = await import('../src/byte-view.ts')
  function pair(value: unknown) {
    const transfers = []
    armed = true
    try {
      const { value: body } = packMetadata(value, transfers)
      const parsed = readMetadata(body)
      return { result: unpackMetadata(parsed.value), body, transfers }
    } finally {
      armed = false
    }
  }
  for (const scalar of [120, undefined]) {
    const observed = pair(scalar)
    assert.equal(observed.result, scalar)
    assert.equal(observed.body, scalar)
    assert.deepEqual(observed.transfers, [])
  }
  assert.deepEqual(counts, { keys: 0, sort: 0, snapshot: 0, encode: 0, decode: 0 })
  const meta = { events: [{ offset: 1, note: 62, velocity: 0.5 }], bpm: 120, playing: true }
  const event = pair(meta)
  assert.deepEqual(JSON.parse(JSON.stringify(event.result)), meta)
  assert.deepEqual(JSON.parse(JSON.stringify(event.body)), meta)
  assert.equal(event.body instanceof ArrayBuffer, false)
  assert.deepEqual(event.transfers, [])
  // Only the sender sorts out-of-order keys, not a second time on delivery.
  assert.deepEqual(counts, { keys: 6, sort: 2, snapshot: 4, encode: 0, decode: 0 })
  const bytes = new Uint8Array(4096)
  armed = true
  const moved = exactBuffer(bytes, true)
  const borrowed = exactBuffer(bytes, false)
  armed = false
  assert.equal(moved, bytes.buffer)
  assert.equal(borrowed, bytes.buffer)
  assert.deepEqual(copies, [])
  armed = true
  const snapshot = exactBuffer(bytes.subarray(16, 1040), false)
  armed = false
  assert.deepEqual(copies, [1024])
  assert.equal(snapshot.byteLength, 1024)
  const encoded = pair({ nested: { control: 'probe' } })
  assert.ok(encoded.body instanceof ArrayBuffer)
  assert.deepEqual(encoded.transfers, [encoded.body])
  assert.ok(counts.encode > 0 && counts.decode > 0)
})
