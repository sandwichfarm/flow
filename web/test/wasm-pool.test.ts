import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import test from 'node:test'
import { LaunchPool, type Reservation } from '../src/wasm/reservations.ts'

const MIB = 1024 * 1024

async function reserve(pool: LaunchPool, count: number, direct = true, size = 4 * MIB) {
  const leases: Reservation[] = []
  for (let i = 0; i < count; i++) {
    const item = await pool.reserve(1, direct, 500)
    item.activate(size)
    leases.push(item)
  }
  return leases
}

test('Bound four simultaneous compiles, queue storage and pending wait time', async () => {
  const pool = new LaunchPool()
  const launching = await Promise.all(Array.from({ length: 4 }, () => pool.reserve(1, true, 500)))
  await assert.rejects(pool.reserve(1, true, 3), /queue timeout/)
  const pending = Array.from({ length: 32 }, () => pool.reserve(4 * MIB, true, 500))
  await assert.rejects(pool.reserve(1, true, 500), /budget exceeded/)
  launching.forEach(lease => lease.release())
  for (const ticket of pending) (await ticket).release()
  const expired = await pool.reserve(4 * MIB, false, 500)
  expired.release()
})

test('Charge declared guest size until release, including a full-size launch reservation', async () => {
  const pool = new LaunchPool()
  const guests = await reserve(pool, 16, true, 32 * MIB)
  await assert.rejects(pool.reserve(1, true, 3), /queue timeout/)
  const smaller = pool.reserve(1, true, 500)
  guests.pop()!.release()
  const next = await smaller
  next.activate(MIB)
  // 31 MiB remains. Preflight needs a 32 MiB reservation before the size is known.
  await assert.rejects(pool.reserve(1, true, 3), /queue timeout/)
  next.release()
  guests.forEach(lease => lease.release())
})

test('Metered instances have a separate ceiling and timed-out waiters relinquish their slot', async () => {
  const pool = new LaunchPool()
  const metered = await reserve(pool, 16, false)
  await assert.rejects(pool.reserve(1, false, 100), /budget exceeded/)
  const launches = await Promise.all(Array.from({ length: 4 }, () => pool.reserve(1, true, 500)))
  metered.pop()!.release()
  await assert.rejects(pool.reserve(1, false, 3), /queue timeout/)
  launches.forEach(lease => lease.release())
  const resumed = await pool.reserve(1, false, 100)
  resumed.release()
  metered.forEach(lease => lease.release())
})

test('Accept 96 simultaneous four MiB pins and bound total instances even for smaller guests', async () => {
  const pool = new LaunchPool()
  const pins = await reserve(pool, 96)
  const tiny = await reserve(pool, 32, true, 65536)
  await assert.rejects(pool.reserve(1, true, 100), /budget exceeded/)
  for (const lease of [...pins, ...tiny]) lease.release()
})

test('A delayed timeout callback cannot admit an expired launch', async t => {
  const pool = new LaunchPool()
  const launching = await Promise.all(Array.from({ length: 4 }, () => pool.reserve(1, true, 500)))
  const clock = t.mock.method(performance, 'now', () => 100)
  const pending = pool.reserve(1, true, 500)
  clock.mock.mockImplementation(() => 600)
  launching.forEach(lease => lease.release())
  await assert.rejects(pending, /queue timeout/)
})

test('Aborted queue entries release meter and byte limits before the next launch', async () => {
  const pool = new LaunchPool()
  const launching = await Promise.all(Array.from({ length: 4 }, () => pool.reserve(1, true, 500)))
  const controller = new AbortController()
  const { signal } = controller
  const pending = pool.reserve(4 * MIB, false, 500, signal)
  const remaining = Array.from({ length: 31 }, () => pool.reserve(4 * MIB, true, 500))
  await assert.rejects(pool.reserve(1, true, 500), /budget exceeded/)
  controller.abort('caller detail')
  const replacement = pool.reserve(4 * MIB, false, 500)
  launching.forEach(lease => lease.release())
  await assert.rejects(pending, { name: 'AbortError', message: 'Wasm launch aborted' })
  for (const result of [...remaining, replacement]) (await result).release()
  assert.equal(getEventListeners(signal, 'abort').length, 0)
  const recovered = await reserve(pool, 16, false)
  recovered.forEach(lease => lease.release())
})

test('Abort wins even when an earlier abort listener frees a slot synchronously', async () => {
  const pool = new LaunchPool()
  const launches = await Promise.all(Array.from({ length: 4 }, () => pool.reserve(1, true, 500)))
  const controller = new AbortController()
  controller.signal.addEventListener('abort', () => launches.pop()!.release(), { once: true })
  const waiting = pool.reserve(1, false, 500, controller.signal)
  controller.abort()
  await assert.rejects(waiting, { name: 'AbortError' })
  launches.forEach(lease => lease.release())
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
})

test('Queue removes listeners on timeout and promotion', async () => {
  const pool = new LaunchPool()
  const { signal } = new AbortController()
  const launches = await Promise.all(Array.from({ length: 4 }, () => pool.reserve(1, true, 500, signal)))
  assert.equal(getEventListeners(signal, 'abort').length, 0)
  await assert.rejects(pool.reserve(1, true, 3, signal), /queue timeout/)
  assert.equal(getEventListeners(signal, 'abort').length, 0)
  launches.forEach(lease => lease.release())
})
