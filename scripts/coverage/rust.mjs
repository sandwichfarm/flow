import { mkdirSync, globSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { guest, meter } from '../../tests/coverage/wasm-abi.mjs'
import { buildTests, buildModule, exportProfiles, profilerTool, moduleFrom, snapshotter } from './rust-build.mjs'
import { locations, original, report, run } from './report.mjs'

const modes = ['native', 'wasm-tests', 'wasm-guest', 'wasm-meter']

function evidence(mode, temp) {
  const directory = join(temp, mode)
  mkdirSync(directory)
  let objects
  if (mode === 'native' || mode === 'wasm-tests') {
    const built = buildTests(mode)
    objects = built.objects
    for (const executable of built.tests) {
      if (mode === 'native') {
        const env = { LLVM_PROFILE_FILE: join(directory, '%p-%m.profraw') }
        run(executable, ['--quiet'], { env, inherit: true })
      } else {
        const instance = new WebAssembly.Instance(moduleFrom(executable))
        // libtest exports the same single-threaded main on wasm32. Successful
        // tests return zero. Failed assertions trap or return a failure code.
        if (instance.exports.main(0, 0) !== 0) throw Error('Failed ' + executable)
        snapshotter(directory)(instance)
      }
    }
  } else {
    const sdk = mode === 'wasm-guest'
    const binary = buildModule(sdk ? 'flow-histogram' : 'flow-meter')
    const exercise = sdk ? guest : meter
    exercise(moduleFrom(binary), snapshotter(directory))
    objects = [binary]
  }
  const snapshots = readdirSync(directory).filter(name => name.endsWith('.profraw')).length
  if (!snapshots) throw Error('No profiles for ' + mode)
  const lcov = exportProfiles(directory, objects).replaceAll('SF:' + process.cwd() + '/', 'SF:')
  mkdirSync('coverage', { recursive: true })
  writeFileSync('coverage/' + mode + '.lcov', lcov)
  return { mode, snapshots, objects: objects.length, lcov }
}

function inventory() {
  const packages = JSON.parse(run('cargo', ['metadata', '--locked', '--format-version', '1', '--no-deps'])).packages
  const files = new Map()
  for (const pkg of packages) {
    const base = relative(process.cwd(), join(pkg.manifest_path, '..'))
    for (const path of globSync(join(base, 'src/**/*.rs'))) {
      if (/coverage\s*\(\s*off\s*\)/.test(readFileSync(path, 'utf8'))) throw Error('Suppression in ' + path)
      files.set(path, { ...original(path), test: [], function: [], evidence: new Map() })
    }
  }
  for (const row of profilerTool('scopes', [...files.keys()])) {
    const [kind, path, start, end] = row.split('\t')
    files.get(path)[kind].push([Number(start), Number(end)])
  }
  return files
}

const contains = ([start, end], n) => start <= n && n <= end

export function applyLcov(files, { mode, lcov }) {
  let current
  let covered = 0
  for (const row of lcov.split('\n')) {
    if (row.startsWith('SF:')) {
      current = files.get(relative(process.cwd(), row.slice(3)))
    } else if (current && row.startsWith('DA:')) {
      const [line, count] = row.slice(3).split(',').map(Number)
      if (!Number.isSafeInteger(count) || count < 0) throw Error('Invalid LLVM counter ' + row)
      if (current.test.some(span => contains(span, line))) continue
      if (!current.evidence.has(mode)) current.evidence.set(mode, new Map())
      const hits = current.evidence.get(mode)
      if (!hits.has(line) || count) hits.set(line, count > 0)
      if (count) covered++
    }
  }
  if (!covered) throw Error('Missing production hits for ' + mode)
}

export function sourceFile(file) {
  const { path, sha256, test, evidence } = file
  const union = new Map()
  const targets = {}
  for (const [mode, counts] of evidence) {
    const lines = locations(counts.keys())
    targets[mode] = { lines, missed: lines.filter(line => !counts.get(line)) }
    for (const [line, hit] of counts) union.set(line, hit || union.get(line) || false)
  }
  const lines = locations(union.keys())
  const missed = lines.filter(line => !union.get(line))
  const unmapped = file.function.filter(span => !test.some(t => contains(t, span[0])))
    .filter(span => !lines.some(line => contains(span, line))).map(span => span[0])
  return { path, sha256, lines, missed, unmapped: locations(unmapped), targets, testScopes: test }
}

// Show the platform-specific denominator as well as the combined gate. The
// three Wasm builds can map the same line, or instantiate different generics.
export function platformTotals(files, modes) {
  let mapped = 0
  let covered = 0
  const missing = []
  for (const { path, targets } of files) {
    const lines = new Set()
    const hits = new Set()
    for (const mode of modes) {
      const target = targets[mode]
      if (!target) continue
      const missed = new Set(target.missed)
      for (const line of target.lines) {
        lines.add(line)
        if (!missed.has(line)) hits.add(line)
      }
    }
    mapped += lines.size
    covered += hits.size
    if (hits.size < lines.size) {
      missing.push({ path, lines: locations([...lines].filter(line => !hits.has(line))) })
    }
  }
  return { mapped, covered, missing }
}

export function rust(temp) {
  const files = inventory()
  run(process.execPath, ['scripts/generate.mjs', 'histogram'], { inherit: true })
  const profiles = []
  const failures = []
  for (const mode of modes) {
    rmSync('coverage/' + mode + '.lcov', { force: true })
    try {
      const sample = evidence(mode, temp)
      applyLcov(files, sample)
      profiles.push({ mode, objects: sample.objects, snapshots: sample.snapshots })
    } catch (error) {
      failures.push('Failed ' + mode + ' tests or profile collection')
      console.error(error.stack)
    }
  }
  const sources = [...files.values()].map(sourceFile).sort((a, b) => a.path.localeCompare(b.path))
  const platforms = {
    native: platformTotals(sources, ['native']),
    wasm: platformTotals(sources, modes.filter(mode => mode.startsWith('wasm-'))),
  }
  return report('rust', {
    files: sources, profiles, platforms, failures,
    excluded: [
      { path: '**/tests/**', reason: 'Integration tests outside production src trees.' },
      { path: 'rustc and cargo dependencies', reason: 'External code outside workspace packages.' },
    ],
  })
}
