import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { differences, snapshot } from './coverage/inventory.mjs'
import { summaryTable } from './coverage/summary.mjs'
import { report, run, save } from './coverage/report.mjs'

const options = process.argv.slice(2)
const targets = ['web', 'rust', 'wat']
const includeSite = options[0] === '--with-site'
const full = !options.length || includeSite
if (options.length > 1 || (!full && !targets.some(name => options[0] === '--' + name))) {
  throw Error('Expected no options or --web, --rust, --wat or --with-site')
}
const selection = full ? [...targets, ...(includeSite ? ['site'] : [])] : [options[0].slice(2)]
const results = []
const failures = []
const pending = { complete: false, failures: ['Collection did not finish'] }

// A failed build, fatal signal or missing tool must never leave a successful
// report from a previous run at a path used by CI or a local reviewer.
if (full) {
  rmSync('coverage/summary.md', { force: true })
  save('summary', pending)
}
for (const name of selection) if (name !== 'site') save(name, pending)
const expected = snapshot(selection)
if (full) run(process.execPath, ['--test', 'tests/coverage/*.test.mjs'], { inherit: true })

for (const name of selection) {
  const temp = mkdtempSync(join(tmpdir(), 'flow-coverage-'))
  try {
    const module = await import('./coverage/' + name + '.mjs')
    const result = await module[name](temp)
    results.push(result)
    if (!result.complete) {
      failures.push('Incomplete coverage in ' + name, ...result.failures)
    }
  } catch (error) {
    failures.push(name + ' collection failed')
    console.error(error.stack)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
const files = results.flatMap(result => result.files)
const inventory = [...differences(expected, files), ...differences(expected, snapshot(selection))]
failures.push(...new Set(inventory))
if (full && results.length) {
  const excluded = results.flatMap(result => result.excluded ?? [])
  const summary = report('summary', { files, failures, excluded, selection })
  summaryTable(summary, results)
  if (!summary.complete) process.exitCode = 1
} else if (failures.length) {
  if (results.length) save(selection[0], { ...results[0], complete: false, failures })
  console.error(failures.join('\n'))
  process.exitCode = 1
}
