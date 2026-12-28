import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import vectors from '../../vectors/session.json' with { type: 'json' }
import { connect } from '../src/session.ts'

// This peer speaks only fixed bytes. It shares neither the wire codec nor the JS guest.
async function peer(t: TestContext, stateful: boolean) {
  const { port1, port2 } = new MessageChannel()
  const output: number[] = []
  const retired: number[] = []
  const closed: string[] = []
  const { generation, offer } = vectors
  const session = connect(port1, {
    generation, offer, stateful,
    onReady: () => undefined,
    onResult: result => output.push(...result.data),
    onRetired: id => retired.push(id),
    onSignal: () => assert.fail('Unexpected signal'),
    onClosed: reason => closed.push(reason),
  })
  t.after(() => {
    session.close()
    port2.close()
  })

  function receive() {
    return new Promise<string>(resolve => {
      port2.onmessage = ({ data }) => resolve(Buffer.from(data).toString('hex'))
    })
  }
  async function send(hex: string) {
    const bytes = Uint8Array.from(Buffer.from(hex, 'hex'))
    const delivered = new Promise<void>(resolve => {
      port1.addEventListener('message', () => resolve(), { once: true })
    })
    port2.postMessage(bytes.buffer, [bytes.buffer])
    assert.equal(bytes.byteLength, 0)
    await delivered
  }
  assert.equal(await receive(), vectors.open)
  assert.equal(session.available, 0)
  return { receive, send, session, output, retired, closed }
}

for (const { id, frame, closed } of vectors.invalid) {
  test(id + ' rejects negotiation before granting any credit', { timeout: 3000 }, async t => {
    const p = await peer(t, true)
    const close = p.receive()
    await p.send(frame)
    assert.equal(await close, vectors.close)
    assert.equal(p.session.work({ start: 0, count: 1, outputBytes: 1 }), undefined)
    assert.deepEqual(p.closed, [closed])
  })
}

for (const { id, stateful, cancel, steps } of vectors.traces) {
  test(id + ' replays the complete credit and delivery trace', { timeout: 3000 }, async t => {
    const p = await peer(t, stateful)
    const { session } = p
    await p.send(vectors.ready)
    assert.equal(session.available, 2)
    for (const [start, expected] of vectors.work.entries()) {
      const work = p.receive()
      assert.equal(session.work({ start, count: 1, outputBytes: 1 }), start + 1)
      assert.equal(await work, expected)
    }
    assert.equal(session.available, 0)
    assert.equal(session.work({ start: 2, count: 1, outputBytes: 1 }), undefined)
    if (cancel) {
      const target = p.receive()
      assert.equal(session.cancel(1), true)
      assert.equal(session.cancel(1), false)
      assert.equal(await target, vectors.cancel)
      assert.equal(session.available, 0)
    }
    const close = p.receive()
    const replies: Record<string, string> = vectors.replies
    for (const step of steps) {
      const reply = replies[step.reply]
      assert.ok(reply)
      await p.send(reply)
      assert.equal(session.available, step.available)
      assert.deepEqual(p.output, step.output)
      assert.deepEqual(p.retired, 'retired' in step && step.retired ? step.retired : [])
      assert.deepEqual(p.closed, 'closed' in step && step.closed ? [step.closed] : [])
    }
    session.close()
    assert.equal(await close, vectors.close)
    assert.equal(p.closed.length, 1)
  })
}
