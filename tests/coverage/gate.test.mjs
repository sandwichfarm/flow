import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { SourceMap } from 'node:module'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import test from 'node:test'
import { assess, locations, original } from '../../scripts/coverage/report.mjs'
import { webFile } from '../../scripts/coverage/web.mjs'
import { instrument, moduleSource } from '../../scripts/coverage/web-source.mjs'
import { applyLcov, platformTotals, sourceFile } from '../../scripts/coverage/rust.mjs'
import { moduleFrom, profilerTool } from '../../scripts/coverage/rust-build.mjs'

const file = relative(process.cwd(), import.meta.filename)

test('the coverage wrapper forwards Cargo binary paths with hyphenated names', () => {
  const name = 'CARGO_BIN_EXE_flow-validate'
  const value = '/target/with spaces/debug/flow-validate'
  const env = { ...process.env, [name]: value }
  const output = execFileSync('scripts/coverage/rustc.sh', ['printenv', name], { env, encoding: 'utf8' })
  assert.equal(output, value + '\n')
})

function temporary(t) {
  const temp = mkdtempSync(join(tmpdir(), 'flow-coverage-test-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  return temp
}

test('line gates reject stale source, missing maps, skipped collections and invalid inventories', () => {
  const base = { ...original(file), lines: [3, 4], missed: [], unmapped: [] }
  assert.equal(assess([base]).complete, true)
  assert.equal(assess([base], ['Missing worker evidence']).complete, false)
  assert.equal(assess([{ ...base, sha256: 'changed' }]).complete, false)
  assert.equal(assess([{ ...base, lines: [] }]).complete, false)
  assert.equal(assess([{ ...base, unmapped: [7] }]).complete, false)
  assert.equal(assess([{ ...base, missed: [4] }]).complete, false)
  assert.throws(() => assess([]), /nonempty/)
  assert.throws(() => assess([base, base]), /unique/)
  assert.throws(() => assess([{ ...base, lines: [3, 3] }]), /Invalid lines/)
  assert.throws(() => assess([{ ...base, missed: [5] }]), /outside inventory/)
  assert.throws(() => assess([{ ...base, lines: [0] }]), /Invalid lines/)
})

test('TS probes preserve the source map and keep an uncalled branch out of the hit list', async t => {
  const text = [
    'type Value = number',
    'export function choose(value: Value = 0) {',
    '  return value',
    '    ? "present"',
    '    : "absent"',
    '}',
  ].join('\n')
  const token = randomUUID()
  const hits = []
  globalThis[Symbol.for(token)] = (id, line) => {
    assert.equal(id, 17)
    hits.push(line)
  }
  t.after(() => Reflect.deleteProperty(globalThis, Symbol.for(token)))
  const input = instrument('chosen.ts', text)
  assert.deepEqual(locations(input.lines), [2, 3, 4, 5])
  const script = moduleSource(input, { node: true, token, id: 17 })
  const data = JSON.parse(Buffer.from(script.split('base64,').at(-1), 'base64'))
  assert.deepEqual(data.sourcesContent, [text])
  const row = script.split('\n').findIndex(line => line.includes('"absent"'))
  const column = script.split('\n')[row].indexOf('"absent"')
  assert.equal(new SourceMap(data).findEntry(row, column).originalLine, 4)
  const { choose } = await import('data:text/javascript;base64,' + Buffer.from(script).toString('base64'))
  assert.deepEqual(hits, [])
  assert.equal(choose(1), 'present')
  assert.equal(choose(2), 'present')
  assert.deepEqual(hits, [3, 4])
  assert.equal(choose(), 'absent')
  assert.deepEqual(hits, [3, 4, 2, 5])
  assert.throws(() => instrument('hidden.ts', '/* istanbul ignore next */\nthrow 0'), /suppression/)
})

test('entry point hits count only in their intended execution context', () => {
  const hits = new Map([
    ['node', new Set([1, 2, 3])],
    ['worker', new Set([1])],
    ['iframe', new Set([2])],
    ['quickjs', new Set([3])],
  ])
  const missing = path => webFile({ path, hits, lines: [1, 2, 3] }).missed
  assert.deepEqual(missing('web/src/wasm/worker.ts'), [2, 3])
  assert.deepEqual(missing('web/src/strict/worker.ts'), [2, 3])
  assert.deepEqual(missing('web/src/processor-worker.ts'), [2, 3])
  assert.deepEqual(missing('web/src/bootstrap.ts'), [1, 3])
  assert.deepEqual(missing('web/src/strict-bootstrap.ts'), [1, 3])
  assert.deepEqual(missing('web/src/processor-bootstrap.ts'), [1, 3])
  assert.deepEqual(missing('examples/gain/index.html'), [1, 2])
  assert.deepEqual(missing('web/src/host.ts'), [])
  hits.delete('worker')
  assert.deepEqual(missing('web/src/wasm/worker.ts'), [1, 2, 3])
  assert.deepEqual(missing('web/src/processor-worker.ts'), [1, 2, 3])
  hits.delete('iframe')
  assert.deepEqual(missing('web/src/processor-bootstrap.ts'), [1, 2, 3])
})

test('the asset generator executes through the same inventory and counters as the generated realms', async t => {
  const { sources } = await import('../../scripts/coverage/inventory.mjs')
  const { cpSync, mkdirSync, readFileSync, readdirSync } = await import('node:fs')
  const path = 'scripts/generate.mjs'
  assert(sources('web').includes(path))
  const dir = mkdtempSync(join(tmpdir(), 'flow-generator-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cwd = join(dir, 'project')
  const token = randomUUID()
  mkdirSync(join(dir, 'profiles'))
  mkdirSync(join(dir, 'node/scripts'), { recursive: true })
  cpSync('scripts/coverage', join(cwd, 'scripts/coverage'), { recursive: true })
  const text = 'export const value = 42\n'
  writeFileSync(join(cwd, path), text)
  const source = moduleSource(instrument(path, text), { node: true, token, id: 12 })
  writeFileSync(join(dir, 'node', path), source)
  execFileSync(process.execPath, ['--import', './scripts/coverage/node-hook.mjs', path], {
    cwd, env: { ...process.env, FLOW_COVERAGE: dir, FLOW_COVERAGE_TOKEN: token },
  })
  const hits = readdirSync(join(dir, 'profiles')).flatMap(file =>
    JSON.parse(readFileSync(join(dir, 'profiles', file), 'utf8')))
  assert.deepEqual(hits, ['node|12|1'])
})

test('LLVM unions preserve zeroes, discard explicit tests and detect unmapped functions', () => {
  const path = 'example.rs'
  const source = { path, test: [[4, 7]], function: [[1, 3], [4, 7], [8, 10]], evidence: new Map() }
  const sources = new Map([[path, source]])
  applyLcov(sources, { mode: 'native', lcov: 'SF:example.rs\nDA:1,2\nDA:2,0\nDA:4,1' })
  applyLcov(sources, { mode: 'wasm', lcov: 'SF:example.rs\nDA:1,0\nDA:2,1\nDA:3,0' })
  const data = sourceFile(source)
  assert.deepEqual(data.lines, [1, 2, 3])
  assert.deepEqual(data.missed, [3])
  assert.deepEqual(data.unmapped, [8])
  assert.deepEqual(data.targets.native.missed, [2])
  assert.deepEqual(data.targets.wasm.missed, [1, 3])
  assert.deepEqual(platformTotals([data], ['native']), {
    mapped: 2, covered: 1, missing: [{ path, lines: [2] }],
  })
  assert.deepEqual(platformTotals([data], ['native', 'wasm', 'absent']), {
    mapped: 3, covered: 2, missing: [{ path, lines: [3] }],
  })
  assert.throws(() => applyLcov(sources, { mode: 'bad', lcov: 'SF:example.rs\nDA:2,-1' }), /counter/)
  assert.throws(() => applyLcov(sources, { mode: 'bad', lcov: 'SF:example.rs\nDA:4,5' }), /Missing/)
})

test('syntax analysis retains mixed cfg functions and identifies test-only spans', t => {
  const path = join(temporary(t), 'lib.rs')
  writeFileSync(path, [
    '#[cfg(any(test, target_arch = "wasm32"))]',
    'fn runtime() {}',
    '#[cfg(test)]',
    'mod validation { fn check() {} }',
    '#[test]',
    'fn example() {}',
  ].join('\n'))
  assert.deepEqual(profilerTool('scopes', [path]), [
    'function\t' + path + '\t1\t2',
    'test\t' + path + '\t3\t4',
    'test\t' + path + '\t5\t6',
  ])
})

test('WAT probes count only the taken arm until a second real invocation', t => {
  const temp = temporary(t)
  const path = join(temp, 'conditional.wat')
  const binary = join(temp, 'conditional.wasm')
  writeFileSync(path, [
    '(module',
    '  (func (export "pick") (param i32) (result i32)',
    '    (if (result i32) (local.get 0)',
    '      (then (i32.const 9))',
    '      (else (i32.const 11)))))',
  ].join('\n'))
  assert.deepEqual(profilerTool('wat-lines', [path, binary]), ['3', '4', '5'])
  const api = new WebAssembly.Instance(moduleFrom(binary)).exports
  assert.equal(api.pick(1), 9)
  assert.equal(api.__line_4.value, 1)
  assert.equal(api.__line_5.value, 0)
  assert.equal(api.pick(0), 11)
  assert.equal(api.__line_5.value, 1)
})

test('inventory checks notice sources added, replaced or removed mid-run', async () => {
  const { differences } = await import('../../scripts/coverage/inventory.mjs')
  const base = [{ path: 'a', sha256: 'before' }, { path: 'b', sha256: 'same' }]
  assert.deepEqual(differences(base, [...base].reverse()), [])
  const edited = [{ path: 'a', sha256: 'after' }, { path: 'c', sha256: 'new' }]
  assert.deepEqual(differences(base, edited), ['Changed source a', 'Unexpected source c', 'Missing source b'])
})
