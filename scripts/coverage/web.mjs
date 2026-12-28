import { randomUUID } from 'node:crypto'
import { cpSync, globSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { sources as sourcePaths } from './inventory.mjs'
import { locations, original, report, run } from './report.mjs'
import { instrument, moduleSource } from './web-source.mjs'
import { exampleSource, facade, observer, observeSupervisor, quickjsSource, supervisor } from './quickjs.mjs'

const realms = ['node', 'page', 'iframe', 'worker', 'quickjs']
// Keep generation order with the execution requirement. A supervisor must
// embed this run's instrumented worker even if the release files already exist.
const entries = {
  'web/src/bootstrap.ts': { asset: 'bootstrap', realm: 'iframe' },
  'web/src/strict/worker.ts': { asset: 'strict-worker', realm: 'worker' },
  'web/src/strict-bootstrap.ts': { asset: 'strict-bootstrap', realm: 'iframe' },
  'web/src/wasm/worker.ts': { asset: 'wasm-worker', realm: 'worker' },
  'web/src/processor-worker.ts': { asset: 'processor-worker', realm: 'worker' },
  'web/src/processor-bootstrap.ts': { asset: 'processor-bootstrap', realm: 'iframe' },
}

function sandbox(temp) {
  // Avoid changing any generated source read by a concurrent test or build.
  const project = join(temp, 'project')
  const inputs = ['web', 'scripts', 'examples', 'vectors', 'spec', 'package.json', 'tsconfig.json']
  const paths = run('git', ['ls-files', '-co', '--exclude-standard', '-z', '--', ...inputs]).split('\0').filter(Boolean)
  for (const path of paths) cpSync(path, join(project, path))
  symlinkSync(resolve('node_modules'), join(project, 'node_modules'), 'dir')
  symlinkSync(resolve('target'), join(project, 'target'), 'dir')
  mkdirSync(join(temp, 'profiles'))
  return project
}

function prepare(file, id, options) {
  const source = join(options.cwd, file.path)
  const text = readFileSync(source, 'utf8')
  file.hits = new Map()
  if (file.path.endsWith('.html')) {
    const example = exampleSource(text, { id, token: options.token, path: file.path })
    file.lines = locations(example.lines)
    writeFileSync(source, example.text)
    return
  }
  const inner = file.path === facade ? quickjsSource(text) : null
  const observe = file.path === supervisor
  const probe = instrument(file.path, observe ? observeSupervisor(text) : inner?.text ?? text)
  file.lines = locations([...probe.lines, ...(inner?.lines ?? [])])
  for (const mode of ['browser', 'node']) {
    const node = mode === 'node'
    const { temp, token, guest } = options
    const target = join(temp, mode, file.path)
    const prelude = observe ? observer({ node, guest, token }) : ''
    const code = moduleSource(probe, { id, token, node, prelude })
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, code)
  }
}

function collect(temp, files) {
  for (const name of globSync('profiles/*.json', { cwd: temp })) {
    for (const row of JSON.parse(readFileSync(join(temp, name), 'utf8'))) {
      const [realm, id, value] = row.split('|')
      const file = files[Number(id)]
      const line = Number(value)
      if (!realms.includes(realm) || !file?.lines.includes(line)) throw Error('Unmapped hit ' + row)
      if (!file.hits.has(realm)) file.hits.set(realm, new Set())
      file.hits.get(realm).add(line)
    }
  }
}

export function webFile({ hits, lines, path, sha256 }) {
  const targets = Object.fromEntries([...hits].map(([key, set]) => [key, locations(set)]))
  const realm = entries[path]?.realm ?? (path.endsWith('.html') ? 'quickjs' : undefined)
  const covered = new Set(realm ? targets[realm] : Object.values(targets).flat())
  return { path, sha256, lines, missed: lines.filter(line => !covered.has(line)), unmapped: [], targets }
}

function checkTargets(files) {
  const missing = []
  for (const [path, { realm }] of Object.entries(entries)) {
    if (!files.find(file => file.path === path)?.targets[realm]?.length) missing.push(path + ' in ' + realm)
  }
  for (const realm of realms) {
    if (!files.some(f => f.targets[realm]?.length)) missing.push(realm)
  }
  return missing.map(label => 'Missing execution evidence for ' + label)
}

export function web(temp) {
  const cwd = sandbox(temp)
  const token = randomUUID()
  const sources = sourcePaths('web').map(path => original(path, cwd))
  const guest = sources.findIndex(file => file.path === facade)
  if (guest < 0) throw Error('Missing QuickJS facade')
  sources.forEach((file, id) => prepare(file, id, { temp, token, guest, cwd }))
  const env = { FLOW_COVERAGE: temp, FLOW_COVERAGE_TOKEN: token, CARGO_TARGET_DIR: resolve('target') }
  const hook = ['--import', './scripts/coverage/node-hook.mjs']
  // Compile Rust from the workspace. Assemble browser assets only inside the
  // sandbox. Both invocations must use the same generator and source counters.
  run(process.execPath, [...hook, 'scripts/generate.mjs', 'meter', 'histogram'], { env, inherit: true })
  cpSync('web/generated/meter.ts', join(cwd, 'web/generated/meter.ts'))
  const commands = [
    [...hook, 'scripts/generate.mjs', ...Object.values(entries).map(entry => entry.asset)],
    [...hook, '--test', 'web/test/*.test.ts', 'examples/histogram/tests/*.test.mjs'],
    ['--test', '--test-concurrency=1', 'web/browser/*.test.mjs', ...globSync('spec/*.browser.mjs', { cwd })],
  ]
  const errors = []
  for (const args of commands) {
    try {
      run(process.execPath, args, { env, cwd, inherit: true })
    } catch (error) {
      errors.push('Command failed with status ' + (error.status ?? error.signal) + ' for node ' + args.join(' '))
    }
  }
  collect(temp, sources)
  const files = sources.map(webFile)
  return report('web', {
    files, failures: [...errors, ...checkTargets(files)], excluded: [
      { path: 'web/generated/*', reason: 'Build products. Instrument original TS and Rust sources.' },
      { path: 'node_modules/*', reason: 'Third-party dependencies, including the QuickJS engine.' },
    ],
  })
}
