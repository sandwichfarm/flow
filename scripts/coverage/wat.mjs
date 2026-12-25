import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import wabtLoader from 'wabt'
import { exercise } from '../../examples/histogram/tests/abi.mjs'
import { sources } from './inventory.mjs'
import { locations, original, report, sha256 } from './report.mjs'
import { moduleFrom, profilerTool } from './rust-build.mjs'

async function independent(path) {
  const wabt = await wabtLoader()
  const wat = wabt.parseWat(path, readFileSync(path, 'utf8'), { annotations: true })
  try {
    wat.validate()
    return new WebAssembly.Module(wat.toBinary({}).buffer)
  } finally {
    wat.destroy()
  }
}

function outcomes(module, observe) {
  const memory = []
  exercise(module, instance => {
    memory.push(sha256(Buffer.from(instance.exports.memory.buffer)))
    observe?.(instance.exports)
  })
  return memory
}

export async function wat(temp) {
  const path = 'examples/wat/histogram.wat'
  assert.deepEqual(sources('wat'), [path], 'Provide a driver for every example guest')
  const file = original(path)
  const binary = join(temp, 'histogram.wasm')
  const lines = profilerTool('wat-lines', [path, binary]).map(Number)
  assert.ok(lines.length > 0)
  const covered = new Set()
  const expected = outcomes(await independent(path))
  const observed = outcomes(moduleFrom(binary), exports => {
    for (const n of lines) {
      const probe = exports['__line_' + n]
      assert.ok(probe instanceof WebAssembly.Global)
      if (probe.value === 1) covered.add(n)
    }
  })
  // Both drivers independently check response bytes and error codes against
  // the vectors. Also compare the whole guest memory at every test boundary.
  assert.deepEqual(observed, expected)
  const missed = lines.filter(n => !covered.has(n))
  return report('wat', {
    files: [{ ...file, lines, missed, unmapped: [], targets: { wasm: locations(covered) } }],
    instances: observed.length,
  })
}
