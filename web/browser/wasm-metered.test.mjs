import assert from 'node:assert/strict'
import test from 'node:test'
import { serve } from './server.mjs'
import { assemble, engines, evaluateWorkers, launchBrowser, workerTests } from './wasm-fixtures.mjs'

const descriptor = '{"abi":65536,"profile":"lab/1","name":"Reducer","role":"analysis"}'
// Independent Ready bytes for lab/1, minor 0, capacity 2, maxBytes 65536.
const setup = 'a4656d696e6f72006770726f66696c65656c61622f3168636170616369747902686d617842797465731a00010000'
const loop = '(loop (br 0))'

const reduce = `
  (type $mix (func (param i32 i32) (result i32)))
  (table 2 2 funcref)
  (elem (i32.const 0) $multiply $rotate)
  (func $multiply (type $mix)
    (i32.add (i32.mul (local.get 0) (i32.const 31)) (local.get 1)))
  (func $rotate (type $mix)
    (i32.xor (i32.rotl (local.get 0) (i32.const 5)) (local.get 1)))
  (global $state (mut i32) (i32.const 0))
  (func $advance (param $byte i32) (local $v i32)
    (local.set $v (call_indirect (type $mix)
      (global.get $state) (local.get $byte) (i32.and (local.get $byte) (i32.const 1))))
    (block $end
      (block $up
        (block $down
          (br_table $up $down $end (i32.and (local.get $byte) (i32.const 3))))
        (local.set $v (i32.sub (local.get $v) (i32.const 13)))
        (br $end))
      (local.set $v (i32.add (local.get $v) (i32.const 7))))
    (global.set $state (local.get $v)))
  (func $work (result i32) (local $i i32) (local $count i32)
    (local.set $count (i32.load (i32.const 8)))
    (memory.fill (i32.const 286720) (i32.const 255) (local.get $count))
    (memory.copy (i32.const 286720) (i32.const 24) (local.get $count))
    (loop $next
      (call $advance (i32.load8_u offset=286720 (local.get $i)))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $next (i32.lt_u (local.get $i) (local.get $count))))
    (i64.store (i32.const 147456)
      (i64.xor (i64.shl (i64.extend_i32_u (global.get $state)) (i64.const 32))
               (i64.load (i32.const 0))))
    (i32.const 8))`

function guest({ version = '', region = '', open = '', work = '', signal = '', close = '', global = '' } = {}) {
  const source = `(module
    (@custom "flow.descriptor" ${JSON.stringify(descriptor)})
    (memory (export "memory") 5 5)
    (data (i32.const 147456) "${setup.replace(/../g, byte => '\\' + byte)}")
    ${global}
    ${reduce}
    (func (export "flow_version") (result i32) ${version} (i32.const 65536))
    (func (export "flow_region") (param $kind i32) (result i64)
      ${region}
      (select (i64.const 0x00020018_00024000) (i64.const 0x00020018_00000000) (local.get $kind)))
    (func (export "flow_call") (param $op i32) (param $n i32) (result i32) (local $i i32)
      (if (i32.eq (local.get $op) (i32.const 1))
        (then ${open} (return (i32.const ${setup.length / 2}))))
      (if (i32.eq (local.get $op) (i32.const 5)) (then
        ${signal} (memory.copy (i32.const 147456) (i32.const 0) (local.get $n)) (return (local.get $n))))
      (if (i32.eq (local.get $op) (i32.const 9)) (then ${close} (return (i32.const 0))))
      ${work} (call $work)))`
  return assemble(source)
}

function vectors() {
  let state = 0
  return [1, 2, 3, 5, 96, 512, 333, 334, 257, 1024, 2048, 4000, 4001, 4096].map((count, i) => {
    const start = (i + 1) * 2 ** 32 + 17 * i
    const input = Array.from({ length: count }, (_, n) => (n * 53 + i * 27 + (n >>> 3)) & 255)
    for (const byte of input) {
      const mixed = byte & 1 ? ((state << 5) | (state >>> 27)) ^ byte : Math.imul(state, 31) + byte
      const correction = [7, -13, 0, 0][byte & 3]
      state = (mixed + correction) >>> 0
    }
    const result = ((BigInt(state) << 32n) ^ BigInt(start)).toString(16)
    return { start, count, input, result }
  })
}

async function execute({ source, execution, blocks, pin = false, action }) {
  const outcome = { results: [], signals: [], revoked: [] }
  const bytes = Uint8Array.from(atob(source.bytes), byte => byte.charCodeAt(0))
  let binding
  try {
    binding = await Flow.mountWasm({
      bytes, digest: source.digest, applicationPin: pin === true ? source.digest : pin || undefined,
      execution, onRevoked: reason => outcome.revoked.push(reason), timeoutMs: 3000,
    })
  } catch (error) {
    return { refused: error.message }
  }

  let ready = false
  const session = Flow.connect(binding.port, {
    generation: 1, offer: { profile: 'lab/1', rate: 1, capacity: 2, minor: 0, maxBytes: 65536 },
    onReady() { ready = true },
    onSignal(meta, data) { outcome.signals.push({ meta, bytes: Array.from(data ?? []) }) },
    onClosed(reason) { outcome.closed = reason },
    onResult({ data }) {
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
      outcome.results.push(view.getBigUint64(0, true).toString(16))
    },
  })

  async function until(done) {
    const end = performance.now() + 5000
    while (!outcome.revoked.length && !done()) {
      if (performance.now() > end) throw new Error('Processor stalled ' + JSON.stringify(outcome))
      await new Promise(resolve => setTimeout(resolve, 3))
    }
  }

  try {
    await until(() => ready)
    if (!ready) return outcome
    if (action === 'close') session.close()
    if (!action || action === 'signal') session.signal('control', new Uint8Array([0, 17, 255]))
    if (!action) await until(() => outcome.signals.length)
    if (!action || action === 'work') {
      for (const [index, { start, count, input }] of blocks.entries()) {
        session.work({ start, count, input: Uint8Array.from(input), outputBytes: 8 })
        await until(() => outcome.results.length > index)
        if (outcome.revoked.length) break
      }
    }
    if (action) await until(() => outcome.results.length || outcome.signals.length)
    return outcome
  } finally {
    session.close()
    binding.dispose()
  }
}

function bulk(instruction) {
  return `(loop $copy
    (${instruction} (i32.const 147456) (i32.const 0) (i32.const 65536))
    (local.set $i (i32.add (local.get $i) (i32.const 1)))
    (br_if $copy (i32.lt_u (local.get $i) (i32.const 4096))))`
}

async function parity(page) {
  const source = guest()
  const blocks = vectors()
  const wanted = {
    results: blocks.map(block => block.result), closed: 'closed', revoked: [],
    signals: [{ meta: 'control', bytes: [0, 17, 255] }],
  }
  for (const policy of [
    { pin: true }, { pin: false }, { execution: 'interpreter' },
    { execution: 'metered' }, { execution: 'metered', pin: true },
  ]) {
    const observed = await evaluateWorkers(page, execute, { source, blocks, ...policy })
    assert.deepEqual(observed, wanted)
  }
}

async function exhaustion(page) {
  for (const slot of ['version', 'region']) {
    const source = guest({ [slot]: loop })
    const answer = await evaluateWorkers(page, execute, { source, execution: 'metered' })
    assert.match(answer.refused, /exhaustion/)
  }
  const blocks = vectors().slice(0, 1)
  for (const [action, operation] of [
    ['open', loop], ['signal', loop], ['work', loop], ['close', loop],
    ['work', bulk('memory.copy')], ['work', bulk('memory.fill')],
  ]) {
    const source = guest({ [action]: operation })
    const outcome = await evaluateWorkers(page, execute, { source, execution: 'metered', action, blocks })
    assert.deepEqual(outcome.revoked, ['exhaustion'], action + ' ' + operation)
    assert.deepEqual(outcome.results, [])
  }
}

// All eight cold functions are valid and individually below 128 KiB. Each
// unreachable instruction starts another prepaid run in the rewritten copy.
const oversized = guest({ global: ('(func ' + 'unreachable '.repeat(128_000) + ')').repeat(8) })

async function expansion(page) {
  const bytes = Buffer.from(oversized.bytes, 'base64')
  assert.ok(bytes.length < 4 * 1024 * 1024)
  assert.ok(WebAssembly.validate(bytes))
  const blocks = vectors().slice(0, 1)
  for (const policy of [{ pin: true }, { execution: 'interpreter' }]) {
    const observed = await evaluateWorkers(page, execute, { source: oversized, blocks, ...policy })
    assert.deepEqual(observed.results, [blocks[0].result])
  }
  for (const policy of [{ pin: false }, { pin: true, execution: 'metered' }, { execution: 'metered' }]) {
    const outcome = await evaluateWorkers(page, execute, { source: oversized, blocks, ...policy })
    assert.deepEqual(outcome, { refused: 'Wasm launch failed (admission-limit)' })
  }
  for (const source of [guest(), oversized]) {
    for (const execution of [undefined, 'metered', 'interpreter']) {
      const outcome = await evaluateWorkers(page, execute, { source, blocks, execution, pin: 'a'.repeat(64) })
      assert.deepEqual(outcome, { refused: 'Invalid Wasm application pin' })
    }
  }
}

async function terminal(page) {
  const blocks = vectors().slice(0, 1)
  const action = 'work'
  for (const [work, reason] of [
    ['(unreachable)', 'trap'],
    ['(drop (memory.grow (i32.const 0)))', 'memory-replaced'],
    ['(return (i32.const 7))', 'invalid-length'],
    ['(return (i32.const -8))', 'unknown-status'],
  ]) {
    const source = guest({ work })
    const observed = await evaluateWorkers(page, execute, { source, execution: 'metered', action, blocks })
    assert.deepEqual(observed.revoked, [reason])
    assert.deepEqual(observed.results, [])
  }
  const forged = guest({ global: '(global (export "__flow_fuel") (mut i64) (i64.const 1000000))' })
  const rejected = await evaluateWorkers(page, execute, { source: forged, execution: 'metered' })
  assert.match(rejected.refused, /invalid-module/)
}

for (const engine of engines) {
  test('Verified metering in ' + engine.name(), { timeout: 90000 }, async t => {
    const host = await serve()
    t.after(() => host.close())
    const browser = await launchBrowser(engine)
    t.after(() => browser.close())
    const check = workerTests(t, browser, host.url)
    await check('Control flow, fixed tables, state and bulk memory match the integer oracle', parity)
    await check('Every entry and variable-cost bulk operation exhausts its own allowance', exhaustion)
    await check('Traps and forged meter controls fail without another execution path', terminal)
    await check('An oversized verified copy refuses a valid guest without retry', expansion)
  })
}
