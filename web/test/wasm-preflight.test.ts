import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { meterBase64 } from '../generated/meter.ts'
import type { Artifact, Preflight } from '../src/wasm/control.ts'
import { admit } from '../src/wasm/engine.ts'
import { DirectPreflights } from '../src/wasm/preflight.ts'

const descriptor = () => ({ profile: 'rank/1', name: 'Cells', role: 'filter', limits: { count: 40 } })
const artifact = (key: number): Artifact => ({
  bytes: Uint8Array.of(key), digest: key.toString(16).padStart(64, '0'), execution: 'direct',
})

test('Bounded direct preflight records own their description and exclude both untrusted paths', () => {
  const cache = new DirectPreflights()
  const first = artifact(0)
  const description = descriptor()
  cache.remember(first, { description, memoryBytes: 65536 })
  description.name = 'Edited'
  description.limits.count++
  cache.remember(first, { description, memoryBytes: 32768 })
  assert.deepEqual(cache.lookup(first), { description: descriptor(), digest: first.digest, memoryBytes: 65536 })
  cache.lookup(first)!.description.name = 'Edited lookup'
  assert.equal(cache.lookup(first)!.description.name, 'Cells')
  for (const execution of ['interpreter', 'metered'] as const) {
    assert.equal(cache.lookup({ ...first, execution }), undefined)
    cache.remember({ ...artifact(1), execution }, { description, memoryBytes: 65536 })
    assert.equal(cache.lookup(artifact(1)), undefined)
  }
  for (let i = 1; i < 16; i++) cache.remember(artifact(i), { description, memoryBytes: 65536 })
  assert.ok(cache.lookup(first))
  cache.remember(artifact(16), { description, memoryBytes: 65536 })
  assert.equal(cache.lookup(first), undefined)
  for (let i = 1; i <= 16; i++) assert.ok(cache.lookup(artifact(i)))
  assert.equal(new DirectPreflights().lookup(first), undefined)
})

test('Repeated direct admission checks the actual bytes and fresh memory without another validator instance', async t => {
  const file = join(process.env.CARGO_TARGET_DIR ?? 'target', 'wasm32-unknown-unknown/release/flow_histogram.wasm')
  const bytes = new Uint8Array(await readFile(file))
  const digest = createHash('sha256').update(bytes).digest('hex')
  const interpreter = new WebAssembly.Module(new Uint8Array(Buffer.from(meterBase64, 'base64')))
  const { port1, port2 } = new MessageChannel()
  t.after(() => { port1.close(); port2.close() })
  const cold = { bytes, digest, execution: 'direct' as const, interpreter, port: port2, timeoutMs: 8000 }
  const { description, memoryBytes, processor } = await admit(cold)
  const preflight: Preflight = { digest, memoryBytes, description }
  // An empty validator cannot service a cold launch. Only the exact, approved digest is reusable.
  const empty = new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0))
  const warm = { ...cold, interpreter: empty, preflight }
  const next = await admit(warm)
  assert.deepEqual(next.description, description)
  assert.notEqual(next.processor, processor)
  assert.equal(next.memoryBytes, memoryBytes)
  await assert.rejects(admit({ ...warm, bytes: bytes.slice(0, -1) }), /digest-verification-failed/)
  await assert.rejects(admit({ ...warm, preflight: { ...preflight, memoryBytes: memoryBytes / 2 } }), /memory-replaced/)
  await assert.rejects(admit({ ...warm, preflight: { ...preflight, digest: '0'.repeat(64) } }), TypeError)
  for (const execution of ['metered', 'interpreter'] as const) {
    await assert.rejects(admit({ ...warm, execution }), TypeError)
  }
})
