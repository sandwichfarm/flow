import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { meterBase64 } from '../generated/meter.ts'
import { mountWasm } from '../src/wasm.ts'
import { admit } from '../src/wasm/engine.ts'

test('A malformed or mismatched application pin fails before even reading the artifact', async () => {
  const digest = 'b'.repeat(64)
  for (const applicationPin of ['', 'b'.repeat(63), digest.toUpperCase(), 'c'.repeat(64)]) {
    for (const execution of [undefined, 'interpreter', 'metered'] as const) {
      await assert.rejects(mountWasm({
        applicationPin, digest, execution,
        get bytes(): Uint8Array { return assert.fail('refused pin read the bytes') },
        onRevoked: () => assert.fail('refused pin created a binding'),
      }), /Invalid Wasm application pin/)
    }
  }
})

test('Worker admission uses synchronous Wasm constructors for every execution policy', async t => {
  const file = join(process.env.CARGO_TARGET_DIR ?? 'target', 'wasm32-unknown-unknown/release/flow_histogram.wasm')
  const bytes = new Uint8Array(await readFile(file))
  const digest = createHash('sha256').update(bytes).digest('hex')
  const interpreter = new WebAssembly.Module(new Uint8Array(Buffer.from(meterBase64, 'base64')))
  const { port1, port2 } = new MessageChannel()
  t.after(() => {
    port1.close()
    port2.close()
  })

  // The host can precompile its trusted interpreter. Subsequent worker
  // launches must not depend on async compilation or instantiation jobs.
  const unexpected = () => { throw Error('Async Wasm setup inside the worker') }
  const compile = t.mock.method(WebAssembly, 'compile', unexpected)
  const instantiate = t.mock.method(WebAssembly, 'instantiate', unexpected)
  for (const execution of ['direct', 'metered', 'interpreter'] as const) {
    const launch = { bytes, digest, execution, interpreter, port: port2, timeoutMs: 8000 }
    const { description, memoryBytes } = await admit(launch)
    assert.equal(description.name, 'Histogram')
    assert.equal(memoryBytes, 4 * 1024 * 1024)
  }
  assert.equal(compile.mock.callCount(), 0)
  assert.equal(instantiate.mock.callCount(), 0)
})
