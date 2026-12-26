import { readFile } from 'node:fs/promises'
import { assemble } from './wasm-fixtures.mjs'

export const vectors = JSON.parse(await readFile(new URL('../../examples/histogram/vectors.json', import.meta.url)))
export const histogram = await readFile(new URL('../../examples/wat/histogram.wat', import.meta.url), 'utf8')

export const section = JSON.stringify(vectors.descriptor)
const copy = '(memory.copy (i32.const 147456) (i32.const 24) (i32.const 4096))'
export const spin = '(loop (br 0))'
const output = '0x00020018_00024000'

export function probe({
  declarations = '', memory = '5 5', descriptor = section, version = '', versionNumber = 65536,
  input = '0x00020018_00000000', target = output, work = copy, length = 4096,
  ready = vectors.readyHex, close = '', signal = '',
} = {}) {
  const header = descriptor ? `(@custom "flow.descriptor" ${JSON.stringify(descriptor)})` : ''
  const data = ready.replace(/../g, byte => '\\' + byte)
  return assemble(`(module ${header} ${declarations}
    (memory (export "memory") ${memory})
    (global $delta (mut i64) (i64.const 0))
    (data (i32.const 147456) "${data}")
    (func (export "flow_version") (result i32) ${version} (i32.const ${versionNumber}))
    (func (export "flow_region") (param $kind i32) (result i64)
      (select (i64.add (i64.const ${target}) (global.get $delta))
              (i64.const ${input}) (local.get $kind)))
    (func (export "flow_call") (param $op i32) (param $n i32) (result i32)
      (if (i32.eq (local.get $op) (i32.const 1)) (then (return (i32.const ${ready.length / 2}))))
      (if (i32.eq (local.get $op) (i32.const 5)) (then ${signal} (return (i32.const 0))))
      (if (i32.eq (local.get $op) (i32.const 9)) (then ${close} (return (i32.const 0))))
      ${work} (i32.const ${length})))`)
}

export function admissionCases() {
  const invalid = [
    { declarations: '(import "env" "clock" (func))' },
    { declarations: '(func $start) (start $start)' },
    { declarations: '(table 1 funcref)' },
    { memory: '513 513' },
    { memory: '5 6' },
    { descriptor: '' },
    { descriptor: section.replace('65536', '65537') },
    { descriptor: section.replace('{', '{"abi":65536,') },
    { declarations: '(@custom "flow.descriptor" "{}")' },
  ]
  const cases = invalid.map((options, i) => ({
    source: probe(options), options: { pin: i % 2 === 0 }, reason: 'invalid-module',
  }))
  return [...cases,
    { source: probe({ target: '0x00000008_ffffffF8' }), reason: 'invalid-region' },
    { source: probe({ target: '0x00000008_00024001' }), reason: 'invalid-region' },
    { source: probe({ target: '0x00000008_00000008' }), reason: 'overlapping-regions' },
    { source: probe({ versionNumber: 65537 }), reason: 'version-mismatch' },
    { source: probe(), options: { pin: 'c'.repeat(64), override: { digest: 'c'.repeat(64) } }, reason: 'digest-verification-failed' },
    { source: probe(), options: { pin: 'c'.repeat(64) }, reason: 'Invalid Wasm application pin' },
    { source: probe(), options: { pin: 'bad' }, reason: 'Invalid Wasm application pin' },
    { source: probe(), options: { override: { digest: 'bad' } }, reason: 'Invalid Wasm options' },
    { source: probe(), options: { override: { signal: {} } }, reason: 'Invalid Wasm options' },
    { source: probe(), options: { execution: 'direct' }, reason: 'Invalid Wasm execution policy' },
    { source: probe(), options: { pin: false, execution: 'other' }, reason: 'Invalid Wasm execution policy' },
    { source: probe(), options: { timeoutMs: -1 }, reason: 'Invalid Wasm timeout' },
  ]
}
