import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test, type TestContext } from 'node:test'
import type { Offer } from '../src/types.ts'
import { decodeValue, encodeValue } from './native-codec-probe.ts'

// Redirect only production imports while this test file loads its own endpoints.
// Node's regular test runner isolates files. No module-mocking flag is needed.
async function observedEndpoints() {
  const source = new URL('../src/', import.meta.url)
  const codec = new URL('cbor.ts', source).href
  const probe = new URL('./native-codec-probe.ts', import.meta.url).href
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const resolved = next(specifier, context)
      if (resolved.url === codec && context.parentURL?.startsWith(source.href)) {
        return { ...resolved, url: probe }
      }
      return resolved
    },
  })
  try {
    const { connect } = await import('../src/session.ts')
    const { installGuest } = await import('../src/guest.ts')
    return { connect, installGuest }
  } finally {
    hooks.deregister()
  }
}

interface Trial {
  name: string
  work: unknown
  result: unknown
  source?: boolean
  packed?: boolean
  workCalls: number
  resultCalls: number
}

type Endpoints = Awaited<ReturnType<typeof observedEndpoints>>

async function roundTrip(t: TestContext, { connect, installGuest }: Endpoints, trial: Trial) {
  const { port1: host, port2: guest } = new MessageChannel()
  t.after(() => { host.close(); guest.close() })
  const offer: Offer = { profile: 'demo.codec/1', rate: 48000, capacity: 1, maxBytes: 32, minor: 0 }
  if (!trial.packed) offer.carrier = 'native'
  const trace: [string, number, number][] = []
  const transport: string[] = []
  const mark = (stage: string) => trace.push([stage, encodeValue.mock.callCount(), decodeValue.mock.callCount()])
  let active = false
  // Observe the actual posted packet before the receiver decodes it.
  for (const [port, stage] of [[guest, 'Work'], [host, 'Result']] as const) {
    port.addEventListener('message', ({ data }) => {
      if (!active) return
      mark(stage + ' posted')
      transport.push(data instanceof ArrayBuffer ? 'packed' : data.meta instanceof ArrayBuffer ? 'encoded' : 'direct')
    })
  }

  const blocks: unknown[] = []
  const results: unknown[] = []
  const stopped = Promise.withResolvers<string>()
  const api = installGuest(guest, stopped.resolve)
  api.define({ profile: offer.profile, name: 'Codec probe', role: 'transform' }, {
    process({ meta, input, output, carrier }) {
      mark('Work decoded')
      blocks.push({ carrier, meta: structuredClone(meta) })
      output.set(input)
      return trial.result
    },
  })
  const input = trial.source ? undefined : Uint8Array.of(3, 1, 4, 1)
  const closed = await new Promise<string>(resolve => {
    const session = connect(host, {
      generation: 1, offer,
      onReady() {
        // Registration and Open/Ready intentionally use the generic codec.
        encodeValue.mock.resetCalls()
        decodeValue.mock.resetCalls()
        active = true
        session.work({ start: 0, count: 1, outputBytes: 4, input, meta: trial.work,
          moveInput: !!input && !trial.packed })
        session.drain()
      },
      onResult({ meta, data }) {
        mark('Result decoded')
        active = false
        results.push({ meta: structuredClone(meta), data: [...data] })
      },
      onSignal() { assert.fail('Unexpected control traffic') },
      onClosed: resolve,
    })
  })
  assert.equal(closed, 'drained')
  // Finish this guest's teardown before resetting shared counters in the next case.
  await stopped.promise
  assert.deepEqual(blocks, [{ carrier: offer.carrier, meta: trial.work }])
  assert.deepEqual(results, [{ meta: trial.result, data: trial.source ? [0, 0, 0, 0] : [3, 1, 4, 1] }])
  const { workCalls: w, resultCalls: r } = trial
  assert.deepEqual(trace, [
    ['Work posted', w, 0], ['Work decoded', w, w],
    ['Result posted', w + r, w], ['Result decoded', w + r, w + r],
  ])
  assert.deepEqual(transport, trial.packed ? ['packed', 'packed'] : [w, r].map(n => n ? 'encoded' : 'direct'))
}

test('ordinary native Work and Result make zero generic codec calls', async t => {
  const endpoints = await observedEndpoints()
  const empty = { bpm: 120, playing: true, events: [] }
  const note = { ...empty, events: [{ offset: 0, note: 62, velocity: 0.5 }] }
  const nested = { state: { bytes: Uint8Array.of(7, 42) } }
  const trials: Trial[] = [
    { name: 'scalar source and absent reply', source: true, work: 120, result: undefined, workCalls: 0, resultCalls: 0 },
    { name: 'number-only insert', work: 120.5, result: 0.25, workCalls: 0, resultCalls: 0 },
    { name: 'empty events', work: empty, result: { ms: 0.25 }, workCalls: 0, resultCalls: 0 },
    { name: 'short event list', work: note, result: undefined, workCalls: 0, resultCalls: 0 },
    { name: 'nested Work bytes', work: nested, result: 0.25, workCalls: 1, resultCalls: 0 },
    { name: 'nested Result bytes', work: 120, result: nested, workCalls: 0, resultCalls: 1 },
    { name: 'packed compatibility with numeric Result', packed: true, work: 120.5, result: 0.25,
      workCalls: 1, resultCalls: 1 },
  ]
  for (const trial of trials) await t.test(trial.name, child => roundTrip(child, endpoints, trial))
})
