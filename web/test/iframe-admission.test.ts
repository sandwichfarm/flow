import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { isApplicationPin, snapshotBytes, verifyDigest } from '../src/admission.ts'

const digest = createHash('sha256').update('x').digest('hex')

test('a direct binding requires an exact, independent application pin', () => {
  const options = { digest, onRevoked() {} }
  assert.ok(isApplicationPin({ ...options, applicationPin: digest }))
  assert.ok(!isApplicationPin(options))
  assert.ok(!isApplicationPin({ ...options, applicationPin: 'f'.repeat(64) }))
  for (const bad of [digest.toUpperCase(), digest + '\n', '', 'g'.repeat(64)]) {
    assert.ok(!isApplicationPin({ ...options, digest: bad, applicationPin: bad }))
  }
})

test('digest covers exactly the admitted bytes', async () => {
  const input = new TextEncoder().encode('axy').subarray(1, 2)
  const snapshot = snapshotBytes(input, 1)
  await verifyDigest(input, digest)
  input[0] = 0
  await verifyDigest(snapshot, digest)
  await assert.rejects(verifyDigest(input, digest), /mismatch/)
  await assert.rejects(verifyDigest(input, digest.toUpperCase()), /lowercase/)
})

test('reject hostile, detached, shared or oversized artifacts before copy', () => {
  class OtherView extends Uint8Array {}
  const detached = new Uint8Array(4)
  structuredClone(detached.buffer, { transfer: [detached.buffer] })
  const shared = new Uint8Array(new SharedArrayBuffer(4))
  const wide = new Uint16Array(2)
  Object.setPrototypeOf(wide, Uint8Array.prototype)
  const large = new Uint8Array(5)
  function unexpected(): never { throw new Error('Invoked an application getter') }
  for (const view of [large, shared]) {
    for (const key of ['buffer', 'byteLength', 'length']) {
      Object.defineProperty(view, key, { get: unexpected })
    }
  }
  const views = [new Uint8Array(), large, new OtherView(4)]
  for (const view of views) {
    assert.throws(() => snapshotBytes(view, 4), /ordinary|bounded/)
  }
  for (const invalid of [wide, shared, detached]) {
    assert.throws(() => snapshotBytes(invalid, 4), TypeError)
  }
  assert.throws(() => snapshotBytes(new Uint8Array(1), NaN), /bounded/)
})
