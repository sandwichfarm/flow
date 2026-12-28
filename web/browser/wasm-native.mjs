import assert from 'node:assert/strict'
import { evaluateWorkers } from './wasm-fixtures.mjs'
import { probe, vectors } from './wasm-guest.mjs'

const policies = [{ pin: true }, { pin: false }, { execution: 'interpreter' }]

// Use the original compiled SDK and untouched guest. A browser option in
// the ABI Open map would be rejected by that guest's exact field check.
async function histogram(policy) {
  const { open, waitFor, vectors } = harness
  const offer = { ...vectors.offer, capacity: 256, carrier: 'native' }
  const state = await open(null, { ...policy, offer, transfer: true, checkResult: true })
  const { binding, session, ready, results, verified, retired, revoked } = state
  try {
    const { start, count, inputHex, outputBytes } = vectors.blocks[1]
    const original = Uint8Array.from(inputHex.match(/../g), byte => parseInt(byte, 16))
    const input = original.slice(0, 3)
    const auxiliary = original.slice(3)
    const first = session.work({ start, count, input: original, outputBytes })
    const cancel = session.cancel(first)
    const second = session.work({ start, count, input, auxiliary, outputBytes, moveInput: true, moveAuxiliary: true })
    await waitFor(state, 'retired')
    await waitFor(state, 'results')
    session.drain()
    await waitFor(state, 'closed')
    const data = results[0].data
    return {
      ready, first, second, cancel, retired, verified, revoked, id: results[0].id,
      moved: [input.byteLength, auxiliary.byteLength], borrowed: original.byteLength,
      size: [data.byteOffset, data.byteLength, data.buffer.byteLength],
      hex: Array.from(data, byte => byte.toString(16).padStart(2, '0')).join(''),
    }
  } finally {
    session.close()
    binding.dispose()
  }
}

async function alternate({ source, policy }) {
  const { open, waitFor, vectors } = harness
  const offer = { ...vectors.offer, carrier: 'native' }
  const state = await open(source, { ...policy, offer, checkResult: true })
  const { binding, session, results, verified, revoked } = state
  try {
    const input = new Uint8Array(4096).fill(13)
    const moved = new Uint8Array(4096).fill(27)
    const meta = 1.5
    const work = { start: 17, count: 512, outputBytes: input.length, meta }
    session.work({ ...work, input })
    input.fill(255)
    session.work({ ...work, start: 529, input: moved, moveInput: true })
    await waitFor(state, 'results', 2)
    session.work({ ...work, start: 1041, meta: { rate: meta, events: [{ at: 1041, id: 1 }, { at: 1041, id: 2 }] } })
    session.work({ ...work, start: 1553, input: results[1].data, moveInput: true })
    await waitFor(state, 'results', 4)
    return {
      verified, revoked, lengths: [input, moved, ...results.map(result => result.data)].map(data => data.byteLength),
      exact: [0, 2, 3].map((id, i) => results[id].data.every(byte => byte === [13, 91, 27][i])),
    }
  } finally {
    session.close()
    binding.dispose()
  }
}

export async function nativeWork(check) {
  await check('P01 native multi-span Work keeps the original Rust ABI across policies', async page => {
    const expected = Buffer.alloc(1024)
    for (const [bin, count] of vectors.blocks[1].nonzero) expected.writeUInt32LE(count, bin * 4)
    for (const policy of policies) {
      const observed = await evaluateWorkers(page, histogram, policy)
      assert.deepEqual(observed, {
        ready: [{ ...vectors.ready, capacity: 51, carrier: 'native' }], first: 1, second: 2, cancel: true,
        retired: [1], verified: [true, true], revoked: [], id: 2, moved: [0, 0], borrowed: 6,
        size: [0, 1024, 1024], hex: expected.toString('hex'),
      })
    }
  })
  await check('W02 native source, borrowed, moved and returned storage remain independent', async page => {
    const source = probe({ work: `
      (if (i32.eqz (i32.load (i32.const 16)))
        (then (memory.fill (i32.const 147456) (i32.const 91) (i32.const 4096)))
        (else (memory.copy (i32.const 147456) (i32.sub (local.get $n) (i32.const 4096)) (i32.const 4096))))
      (memory.fill (i32.const 0) (i32.const 255) (local.get $n))` })
    for (const policy of policies) {
      const observed = await evaluateWorkers(page, alternate, { source, policy })
      assert.deepEqual(observed, {
        verified: [true, true, true, true], revoked: [], lengths: [4096, 0, 4096, 0, 4096, 4096],
        exact: [true, true, true],
      })
    }
  })
}
