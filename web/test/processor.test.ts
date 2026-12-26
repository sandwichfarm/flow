import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { prepareIframe } from '../src/iframe-document.ts'
import { mountIframe } from '../src/iframe.ts'
import { processorProgram } from '../src/processor-build.ts'
import { prepareProcessor, reserveProcessor, snapshotProcessor } from '../src/processor.ts'

const digestOf = (text: string) => createHash('sha256').update(text).digest('hex')
const html = '<!doctype html><script>window.standaloneDocumentOnly = true</script>'
const digest = digestOf(html)
const program = 'const title = "π</script><img src=x>";\nvoid title'

function fixture(source = program) {
  const scriptHash = digestOf(source)
  const processor = { source, digest: scriptHash, applicationPin: scriptHash, documentPin: digest }
  return { html, digest, applicationPin: digest, processor, onRevoked() { assert.fail() } }
}

function timers(t: test.TestContext) {
  Object.assign(globalThis, { window: { setTimeout, clearTimeout } })
  t.after(() => { Reflect.deleteProperty(globalThis, 'window') })
}

test('a reviewed entry needs exactly four own string fields, read before async admission', () => {
  const { processor } = fixture()
  const frozen = snapshotProcessor(processor)
  assert.ok(Object.isFrozen(frozen))
  processor.source = 'changed'
  assert.equal(frozen.source, program)
  let getterCalls = 0
  const get = () => { getterCalls++; return program }
  const invalid = [
    null, Object.create(processor), { ...processor, source: 42 }, { ...processor, [Symbol()]: true },
    { ...processor, enabled: true }, { ...processor, digest: undefined },
    { ...processor, applicationPin: null }, { ...processor, documentPin: false },
    Object.defineProperty({ ...processor }, 'source', { get, enumerable: true }),
    Object.defineProperty({ ...processor }, 'digest', { enumerable: false }),
  ]
  for (const candidate of invalid) assert.throws(() => snapshotProcessor(candidate))
  assert.equal(getterCalls, 0)
})

test('verified byte pair enters only a nonce-authorized supervisor with no original markup', async () => {
  const document = await prepareIframe(fixture())
  const policy = /<head><meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(document)![1]
  assert.match(policy, /worker-src blob:/)
  assert.match(policy, /connect-src 'none'/)
  assert.doesNotMatch(policy, /unsafe|data:|\*/)
  const nonce = /script-src 'nonce-([^']+)'/.exec(policy)![1]
  assert.match(nonce, /^[a-zA-Z0-9+/]{32}$/)
  assert.ok(document.includes('<script nonce="' + nonce + '"'))
  assert.ok(!document.includes('standaloneDocumentOnly') && !document.includes(program))
  assert.equal(decodeURIComponent(/data-program="([^"]+)"/.exec(document)![1]), program)
  assert.equal(document.split('</script>').length, 2)
  const { code, offset } = processorProgram(program)
  assert.equal(code.slice(offset, offset + program.length), program)
  assert.ok(code.slice(0, offset).includes('__flowReviewedEntry'))
})

test('HTML and program are independently pinned before building any supervisor', async () => {
  const options = fixture()
  const { processor } = options
  const other = '0'.repeat(64)
  for (const candidate of [
    { ...options, applicationPin: other }, { ...options, html: html + ' ' },
    { ...options, processor: { ...processor, documentPin: other } },
    { ...options, processor: { ...processor, applicationPin: other } },
    { ...options, processor: { ...processor, digest: other, applicationPin: other } },
    { ...options, processor: { ...processor, source: processor.source + ' ' } },
  ]) await assert.rejects(prepareIframe(candidate), /pin|pair|mismatch|approved/i)
})

test('processor source limit measures UTF-8 bytes and rejects unpaired surrogates', async () => {
  const limit = 512 * 1024
  const script = () => 'checked'
  for (const source of ['', '\uD800', 'a'.repeat(limit + 1), 'é'.repeat(limit / 2 + 1)]) {
    await assert.rejects(prepareProcessor(fixture(source), script), /bounded|byte limit/)
  }
  assert.match(await prepareProcessor(fixture('é'.repeat(limit / 2)), script), /checked/)
})

test('one slot covers admission through teardown and cannot be returned twice', () => {
  const releases = Array.from({ length: 4 }, () => reserveProcessor()!)
  assert.equal(reserveProcessor(), undefined)
  const [first, ...others] = releases
  first()
  first()
  const next = reserveProcessor()!
  assert.equal(reserveProcessor(), undefined)
  for (const release of [next, ...others]) release()
})

test('an explicit worker selection cannot change modes or implicitly trust an unpinned document', async t => {
  timers(t)
  for (const extra of [{ dispatch: 'guarded' }, { dispatch: 'deferred' }, { applicationPin: undefined }]) {
    await assert.rejects(mountIframe({ ...fixture(), ...extra }), /processor|worker|dispatch|pin|approved/i)
  }
})

function holdDigest(t: test.TestContext, target: string, count: number) {
  const original = crypto.subtle.digest.bind(crypto.subtle)
  const pending = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const received: string[] = []
  t.mock.method(crypto.subtle, 'digest', async (algorithm: string, input: Uint8Array) => {
    const source = new TextDecoder().decode(input)
    received.push(source)
    const result = await original(algorithm, input)
    if (source === target) {
      if (--count === 0) started.resolve()
      await pending.promise
    }
    return result
  })
  return { started: started.promise, release: pending.resolve, received }
}

for (const [label, target] of [['document', html], ['program', program]]) {
  test('aborted pending ' + label + ' verification stays charged until settlement', { timeout: 5000 }, async t => {
    timers(t)
    const gate = holdDigest(t, target, 4)
    const controller = new AbortController()
    const requests = Array.from({ length: 4 }, () => mountIframe({ ...fixture(), signal: controller.signal }))
    await gate.started
    await assert.rejects(mountIframe(fixture()), /budget|limit/i)
    controller.abort()
    await Promise.all(requests.map(request => assert.rejects(request, { name: 'AbortError' })))
    assert.equal(reserveProcessor(), undefined)
    gate.release()
    await setImmediate()
    const release = reserveProcessor()
    assert.ok(release)
    release()
  })
}

test('mutating the nested grant during the first digest cannot substitute another valid pair', async t => {
  timers(t)
  const gate = holdDigest(t, program, 1)
  const controller = new AbortController()
  const options = fixture()
  const mounted = mountIframe({ ...options, signal: controller.signal })
  Object.assign(options.processor, fixture('edited').processor)
  await Promise.race([gate.started, mounted])
  controller.abort()
  gate.release()
  await assert.rejects(mounted, { name: 'AbortError' })
  assert.deepEqual(gate.received, [html, program])
})
