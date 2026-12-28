import assert from 'node:assert/strict'

// Hold each Result at a test-only port. A later Signal updates another output
// through the real worker and renderer, so observations need no arbitrary sleep.
async function open({ html, digest, selected }) {
  const state = { accepted: [], retired: [], receipts: [], closed: null, revoked: null }
  const binding = await Flow.mountIframe({
    html, digest, title: 'Receipts', container: document.querySelector('#host'), timeoutMs: 4000,
    onRevoked: reason => { state.revoked = reason },
  })
  const { port1, port2 } = new MessageChannel()
  let pending
  binding.port.onmessage = ({ data }) => {
    if (data instanceof ArrayBuffer) port2.postMessage(data)
    else pending = data
  }
  port2.onmessage = ({ data }) => {
    if (data instanceof ArrayBuffer) {
      const { op, id } = Flow.decodeRecord(data)
      if (op === Flow.Op.Retired) state.receipts.push(id)
    }
    binding.port.postMessage(data)
  }
  const session = Flow.connect(port1, {
    generation: 1, timeoutMs: 4000,
    offer: { profile: selected, minor: 0, rate: 48000, capacity: 2, maxBytes: 64, carrier: 'native' },
    onReady: ready => { state.ready = ready.carrier },
    onSignal: () => state.accepted.push('unexpected standalone signal'),
    validateResult: ({ data }) => new Float32Array(data.buffer).every(Number.isFinite),
    onResult({ signals, data }) {
      for (const effect of signals ?? []) state.accepted.push(effect.meta)
      const [x, y] = new Float32Array(data.buffer)
      state.accepted.push(x === 0.25 && Object.is(y, -0) ? 'result' : 'incorrect samples')
    },
    onRetired: id => state.retired.push(id),
    onClosed: reason => { state.closed = reason },
  })
  function work(meta) {
    const bytes = x => new Uint8Array(new Float32Array([x]).buffer)
    const id = session.work({ start: 17, count: 1, input: bytes(0.25), auxiliary: bytes(-0), outputBytes: 8, meta })
    if (!id || !session.signal(meta)) throw Error('Work or marker refused')
    return id
  }
  function ack(generation, id) {
    binding.port.postMessage(Flow.encodeRecord({ op: Flow.Op.Retired, generation, id }))
  }
  function release(mode) {
    if (mode === 'stale') {
      port2.postMessage({ ...pending, generation: 2 })
      ack(2, pending.id)
      return
    }
    if (mode === 'cancel' && !session.cancel(pending.id)) throw Error('Cancellation refused')
    if (mode === 'interval') pending.start++
    port2.postMessage(pending)
    pending = undefined
  }
  return slots.push({ session, binding, state, ack, work, release, held: () => !!pending }) - 1
}

async function fixture(page, options) {
  const index = await page.evaluate(open, options)
  await page.waitForFunction(i => slots[i].state.ready === 'native', index)
  const frame = page.frameLocator('#host iframe').last()
  const status = () => frame.locator('#flow-status').textContent()
  const state = () => page.evaluate(i => slots[i].state, index)
  const until = flag => page.waitForFunction(([i, name]) => !!slots[i].state[name]?.length, [index, flag])
  const done = () => page.waitForFunction(i => !slots[i].binding.frame.isConnected, index)
  const release = mode => page.evaluate(([i, action]) => slots[i].release(action), [index, mode])
  const progress = text => frame.getByText('after ' + text, { exact: true }).waitFor()
  async function work(meta) {
    const id = await page.evaluate(([i, label]) => slots[i].work(label), [index, meta])
    await page.waitForFunction(i => slots[i].held(), index)
    await progress(meta)
    return id
  }
  async function signal(label) {
    assert.equal(await page.evaluate(([i, label]) => slots[i].session.signal(label), [index, label]), true)
    await progress(label)
  }
  return { index, status, state, until, release, done, work, signal, frame }
}

export async function exerciseReceipts(page, options) {
  const peer = await fixture(page, options)
  const first = await peer.work('first')
  await peer.release('stale')
  await peer.signal('stale')
  assert.equal(await peer.status(), 'Idle')
  assert.deepEqual((await peer.state()).accepted, [])
  await peer.release('accept')
  await peer.frame.getByText('first', { exact: true }).waitFor()
  const success = ['started', 'finished', 'result']
  assert.deepEqual((await peer.state()).accepted, success)
  const cancelled = await peer.work('cancelled')
  await peer.release('cancel')
  await peer.until('retired')
  await peer.signal('retirement')
  assert.equal(await peer.status(), 'first')
  assert.deepEqual((await peer.state()).retired, [cancelled])
  assert.deepEqual((await peer.state()).accepted, success)
  const delayed = await peer.work('delayed')
  await peer.signal('override')
  await peer.release('accept')
  await page.waitForFunction(i => slots[i].state.receipts.length === 2, peer.index)
  await peer.signal('accepted')
  assert.equal(await peer.status(), 'newer control')
  await peer.work('no display')
  await peer.release('accept')
  await page.waitForFunction(i => slots[i].state.accepted.length === 9, peer.index)
  await peer.signal('final')
  assert.deepEqual((await peer.state()).accepted, [...success, ...success, ...success])
  assert.deepEqual((await peer.state()).receipts, [first, delayed])
  // A positive receipt must be single-use.
  await page.evaluate(([i, id]) => slots[i].ack(1, id), [peer.index, delayed])
  await peer.done()
}

export async function rejectWork(page, options, mode) {
  const peer = await fixture(page, options)
  await peer.work(mode)
  assert.equal(await peer.status(), 'Idle')
  await peer.release(mode)
  await peer.done()
  const state = await peer.state()
  assert.equal(state.closed, 'invalid-result')
  assert.deepEqual(state.receipts, [])
  assert.deepEqual(state.accepted, [])
}
