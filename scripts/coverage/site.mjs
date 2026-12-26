import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { sources } from './inventory.mjs'
import { assess, locations } from './report.mjs'
import { instrument } from './web-source.mjs'

// The site suite runs against its own production build. Accept only the
// complete report for the exact source bytes in the current checkout.
export function site() {
  const paths = sources('site')
  const data = JSON.parse(readFileSync('coverage/site.json', 'utf8'))
  assert.equal(data.complete, true, 'Run pnpm docs:build and pnpm docs:test before including site coverage')
  assert.deepEqual(data.files.map(file => file.path).sort(), paths, 'Site source inventory')
  for (const file of data.files) {
    const text = readFileSync(file.path, 'utf8')
    const lines = locations(instrument(file.path, text).lines)
    assert.deepEqual(file.lines, lines, 'Site executable lines in ' + file.path)
  }
  return { ...data, ...assess(data.files, data.failures), name: 'site' }
}
