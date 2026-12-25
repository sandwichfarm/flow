import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

export function run(command, args, { env, cwd, inherit } = {}) {
  return execFileSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', inherit ? 'inherit' : 'pipe', 'inherit'],
    encoding: 'utf8',
    maxBuffer: 128 << 20,
  })
}

export function original(path, root = '.') {
  const source = readFileSync(join(root, path))
  return { path, sha256: sha256(source), length: source.toString('utf8').split('\n').length }
}

export function locations(lines) {
  return [...new Set(lines)].sort((a, b) => a - b)
}

function validate(file) {
  const source = original(file.path)
  if (source.sha256 !== file.sha256) return file.path
  for (const key of ['lines', 'missed', 'unmapped']) {
    const values = file[key]
    if (!Array.isArray(values) || new Set(values).size !== values.length ||
        values.some(n => !Number.isSafeInteger(n) || n < 1 || n > source.length)) {
      throw Error('Invalid ' + key + ' for ' + file.path)
    }
  }
  const lines = new Set(file.lines)
  if (file.missed.some(n => !lines.has(n))) throw Error('Missing line outside inventory: ' + file.path)
}

export function summarize(files) {
  const tally = key => files.reduce((total, file) => total + file[key].length, 0)
  const lines = tally('lines')
  const missed = tally('missed')
  return { lines, covered: lines - missed, missed, unmapped: tally('unmapped') }
}

export function save(name, value) {
  mkdirSync('coverage', { recursive: true })
  const file = join('coverage', name + '.json')
  const temporary = file + '.' + process.pid
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n')
  renameSync(temporary, file)
}

export function assess(files, issues = []) {
  if (!files.length || new Set(files.map(f => f.path)).size !== files.length) {
    throw Error('Expected a nonempty coverage inventory with unique paths')
  }
  const failures = [...issues]
  const changed = files.map(validate).filter(Boolean)
  if (changed.length) failures.push('Changed during coverage: ' + changed.join(', '))
  const totals = summarize(files)
  const complete = !failures.length && totals.lines > 0 && !totals.missed && !totals.unmapped
  const revision = sha256(JSON.stringify(files.map(file => [file.path, file.sha256]).sort()))
  return { complete, revision, totals, failures: [...new Set(failures)] }
}

export function report(name, { files, failures, ...extra }) {
  // This is the initial release. Every executable line is new.
  const counted = files.map(file => ({
    ...file, newLines: file.lines.length, covered: file.lines.length - file.missed.length,
  }))
  const data = { ...assess(counted, failures), files: counted, ...extra }
  save(name, data)
  for (const failure of data.failures) console.error(failure)
  const { covered, lines } = data.totals
  console.log(name, covered + '/' + lines, 'executable lines')
  if (name !== 'summary') {
    for (const { path, missed, unmapped } of files) {
      if (missed.length) console.error(path, 'missed', missed.join(','))
      if (unmapped.length) console.error(path, 'unmapped', unmapped.join(','))
    }
  }
  return { name, ...data }
}
