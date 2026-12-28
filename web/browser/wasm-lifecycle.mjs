import assert from 'node:assert/strict'
import { evaluateWorkers } from './wasm-fixtures.mjs'

async function dispatchFailure({ source, type }) {
  const { binding, revoked } = await harness.mount(source)
  const [worker] = workerLifecycle.active
  worker.dispatchEvent(type === 'error' ? new ErrorEvent(type) : new MessageEvent(type))
  worker.dispatchEvent(new MessageEvent('messageerror'))
  binding.dispose()
  binding.dispose()
  return revoked
}

async function unavailable(source) {
  const Native = globalThis.Worker
  globalThis.Worker = undefined
  try {
    const { binding } = await harness.mount(source)
    binding.dispose()
    return 'accepted'
  } catch (error) {
    return error.message
  } finally {
    globalThis.Worker = Native
  }
}

async function interruptStartup(source) {
  const controller = new AbortController()
  globalThis.interruptAdmission = () => controller.abort()
  const pending = harness.mount(source, { override: { signal: controller.signal } })
  const [result] = await Promise.allSettled([pending])
  result.value?.binding.dispose()
  return result.reason?.name
}

async function closeGroup(source) {
  const { open, block, waitFor } = harness
  const controller = new AbortController()
  const group = await Promise.all(Array.from({ length: 8 }, (_, i) => open(source, {
    pin: i % 2 === 0, transfer: i < 4, override: { signal: controller.signal },
  })))
  controller.abort()
  const live = workerLifecycle.active.size
  for (const state of group) state.session.work(block)
  await Promise.all(group.map(state => waitFor(state, 'results')))
  const exact = group.every(({ results }) => {
    const { data } = results[0]
    return data.length === block.input.length && data.every((value, i) => value === block.input[i])
  })
  for (const state of group) state.session.close()
  await waitFor(workerLifecycle, 'terminations', group.length)
  for (const { binding } of group) {
    binding.dispose()
    binding.dispose()
  }
  return { live, exact, clean: group.every(state => state.revoked.length === 0) }
}

export async function checkLifecycle(check, source, stalled) {
  await check('Worker errors revoke once and an unavailable worker fails admission', async page => {
    for (const type of ['error', 'messageerror']) {
      const revoked = await evaluateWorkers(page, dispatchFailure, { source, type })
      assert.deepEqual(revoked, [type === 'error' ? 'worker-error' : 'worker-message-error'])
    }
    assert.equal(await evaluateWorkers(page, unavailable, source), 'Wasm launch failed (worker-unavailable)')
  })

  await check('Cancel a pending launch after the browser attaches to its worker', async page => {
    // Constructor-time cancellation is a separate case. This one must exercise
    // an already dispatched launch and wait for its target to close.
    const attached = page.waitForEvent('worker', { timeout: 8000 })
    const [reason] = await Promise.all([
      evaluateWorkers(page, interruptStartup, stalled),
      attached.then(() => page.evaluate(() => interruptAdmission())),
    ])
    assert.equal(reason, 'AbortError')
  })

  await check('Eight live workers survive a late abort and release once after duplicate disposal', async page => {
    const result = await evaluateWorkers(page, closeGroup, source)
    assert.deepEqual(result, { live: 8, exact: true, clean: true })
  })
}
