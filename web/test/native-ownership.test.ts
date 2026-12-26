import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { installGuest } from '../src/guest.ts'
import { connect } from '../src/session.ts'
import { Op, type Work } from '../src/types.ts'

const profile = 'demo.planes/1'
const outputBytes = 4096
const offer = { profile, minor: 0, rate: 48000, capacity: 4, maxBytes: 8192, carrier: 'native' } as const
const descriptor = { name: 'Planes', role: 'transform', profile }

interface Snapshot {
  op: number
  id: number
  data?: ArrayBuffer
  auxiliary?: ArrayBuffer
  transfers: ArrayBuffer[]
  meta?: unknown
}

function observe(t: TestContext, port: MessagePort) {
  const posts: Snapshot[] = []
  const arrivals = new Map<number, Snapshot>()
  const post = port.postMessage.bind(port)
  t.mock.method(port, 'postMessage', (body: ArrayBuffer | Snapshot, transfers: ArrayBuffer[]) => {
    if (!(body instanceof ArrayBuffer)) posts.push({ ...body, transfers: transfers.slice() })
    post(body, transfers)
  })
  // Observe the actual MessageEvent before the installed receiver handles it.
  port.addEventListener('message', ({ data }) => {
    if (!(data instanceof ArrayBuffer)) arrivals.set(data.id, data)
  })
  return { posts, arrivals }
}

function plane(value: number) {
  const samples = new Float32Array(outputBytes / 4)
  samples[0] = -0
  samples[1] = value
  return new Uint8Array(samples.buffer)
}

test('real session moves the granted storage, renders into one fresh destination and returns its exact backing',
  { timeout: 3000 }, async t => {
  const { port1, port2 } = new MessageChannel()
  t.after(() => { port1.close(); port2.close() })
  const host = observe(t, port1)
  const guest = observe(t, port2)
  const first = plane(9)
  const auxiliary = plane(4)
  const sharedReader = plane(11)
  const requests: Work[] = [
    { start: 0, count: 512, outputBytes, input: first, auxiliary, moveInput: true, moveAuxiliary: true, meta: 120 },
    { start: 512, count: 512, outputBytes, input: sharedReader, meta: { enabled: true } },
    { start: 1024, count: 512, outputBytes },
  ]
  const outputs: ArrayBufferLike[] = []
  const seen: boolean[] = []
  const samples: number[] = []
  const replies: boolean[] = []
  const ids: (number | undefined)[] = []
  const api = installGuest(port2)
  api.define(descriptor, {
    process(block) {
      const delivery = guest.arrivals.get(outputs.length + 1)!
      outputs.push(block.output.buffer)
      seen.push(block.carrier === 'native' && block.output.byteLength === outputBytes &&
        block.output.byteOffset === 0 && block.output.every(v => v === 0) &&
        (delivery.data ? block.input.buffer === delivery.data : block.input.byteLength === 0) &&
        block.auxiliary?.buffer === delivery.auxiliary)
      const input = new Float32Array(block.input.buffer)
      const output = new Float32Array(block.output.buffer)
      if (input.length) {
        output[0] = input[0]!
        output[1] = input[1]!
        input[1] = -1
      }
    },
  })
  const closed = await new Promise<string>(onClosed => {
    const session = connect(port1, {
      generation: 1, offer,
      onReady() {
        for (const work of requests) ids.push(session.work(work))
        session.drain()
      },
      onSignal() {},
      onResult(result) {
        replies.push(result.data.buffer === host.arrivals.get(result.id)?.data)
        const pcm = new Float32Array(result.data.buffer)
        samples.push(pcm[0]!, pcm[1]!)
      },
      onClosed,
    })
  })
  assert.equal(closed, 'drained')
  assert.deepEqual(ids, [1, 2, 3])
  assert.deepEqual(samples, [-0, 9, -0, 11, 0, 0])
  assert.deepEqual(seen, [true, true, true])
  assert.deepEqual(replies, [true, true, true])
  assert.equal(host.posts.length, 3)
  assert.equal(guest.posts.length, 3)
  assert.equal(host.posts[0]!.data, first.buffer)
  assert.equal(host.posts[0]!.auxiliary, auxiliary.buffer)
  assert.equal(host.posts[0]!.transfers[0], first.buffer)
  assert.equal(host.posts[0]!.transfers[1], auxiliary.buffer)
  assert.equal(host.posts[1]!.data, sharedReader.buffer)
  assert.equal(new Float32Array(sharedReader.buffer)[1], 11)
  assert.deepEqual(host.posts.map(p => p.transfers.length), [2, 0, 0])
  assert.equal(host.posts[0]!.meta, 120)
  assert.equal(first.byteLength + auxiliary.byteLength, 0)
  assert.equal(new Set(outputs).size, 3)
  for (const [i, response] of guest.posts.entries()) {
    assert.equal(response.op, Op.Result)
    assert.equal(response.data, outputs[i])
    assert.equal(response.transfers.length, 1)
    assert.equal(response.transfers[0], outputs[i])
    assert.equal(outputs[i]!.byteLength, 0)
  }
})

test('a failed post retires its reservation without detaching an otherwise movable input', { timeout: 3000 }, async t => {
  const { port1, port2 } = new MessageChannel()
  t.after(() => { port1.close(); port2.close() })
  const post = port1.postMessage.bind(port1)
  t.mock.method(port1, 'postMessage', (body: ArrayBuffer | Snapshot, transfers: ArrayBuffer[]) => {
    if (!(body instanceof ArrayBuffer)) throw new Error('test transport unavailable')
    post(body, transfers)
  })
  const api = installGuest(port2)
  api.define(descriptor, { process() {} })
  const donor = plane(8)
  const accepted: (number | undefined)[] = []
  const closed = await new Promise<string>(onClosed => {
    const session = connect(port1, {
      generation: 2, offer,
      onReady() {
        accepted.push(session.work({ start: 1, count: 512, outputBytes, input: donor, moveInput: true }))
        accepted.push(session.available)
      },
      onSignal() {},
      onResult() {},
      onClosed,
    })
  })
  assert.equal(closed, 'port-error')
  assert.deepEqual(accepted, [undefined, 0])
  assert.equal(new Float32Array(donor.buffer)[1], 8)
})
