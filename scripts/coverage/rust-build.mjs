import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import { run, sha256 } from './report.mjs'

const nightly = '+nightly-2026-12-18'
const wasm = ['--target', 'wasm32-unknown-unknown']
const profiler = ['--manifest-path', 'tests/coverage/runtime/Cargo.toml']
const base = {
  CARGO_TARGET_DIR: resolve('target/coverage'),
  CARGO_INCREMENTAL: '0',
  CARGO_PROFILE_DEV_DEBUG: '0',
}

function artifacts(args, env = {}) {
  const format = '--message-format=json-render-diagnostics'
  const result = run('cargo', [nightly, ...args, '--locked', format], { env: { ...base, ...env } })
  return result.trim().split('\n').map(line => JSON.parse(line)).filter(r => r.reason === 'compiler-artifact')
}

function clangPath() {
  // Apple clang lacks the WebAssembly backend. minicov invokes clang by
  // name even if the user has selected an explicit cross compiler.
  const cc = process.env.CC_wasm32_unknown_unknown
  const candidates = cc ? [dirname(cc)] : []
  if (process.platform === 'darwin') {
    for (const prefix of ['/opt/homebrew/opt', '/usr/local/opt']) {
      for (const name of ['llvm', 'llvm@23', 'llvm@22', 'llvm@21', 'llvm@20']) {
        candidates.push(join(prefix, name, 'bin'))
      }
    }
  }
  const bin = candidates.find(dir => existsSync(join(dir, 'clang')))
  return bin ? bin + delimiter + process.env.PATH : process.env.PATH
}

function libraries() {
  const rows = artifacts(['build', '--lib', ...wasm, ...profiler], { PATH: clangPath() })
  const file = name => rows.find(row => row.target.name === name).filenames.find(f => f.endsWith('.rlib'))
  return {
    FLOW_PROFILER: file('flow_profiler').slice(0, -5),
    FLOW_MINICOV: dirname(file('minicov')),
  }
}

export function profilerTool(name, paths) {
  const rows = artifacts(['build', '--bin', name, ...profiler])
  const binary = rows.find(row => row.target.name === name).executable
  return run(binary, paths).trim().split('\n').filter(Boolean)
}

const wrapper = { RUSTC_WORKSPACE_WRAPPER: resolve('scripts/coverage/rustc.sh') }

export function buildTests(target) {
  const args = ['test', '--workspace', '--no-run']
  const rows = target === 'native' ? artifacts(args, wrapper)
    : artifacts([...args, ...wasm], { ...wrapper, ...libraries() })
  const tests = rows.filter(row => row.profile.test && row.executable).map(row => row.executable)
  if (!tests.length) throw Error('Missing ' + target + ' test binaries')
  const linked = rows.filter(row => row.executable && row.target.kind.includes('bin'))
  const objects = [...new Set([...tests, ...linked.map(row => row.executable)])]
  return { tests, objects }
}

export function buildModule(name) {
  const limits = name === 'flow-histogram'
    ? ['--initial-memory=4194304', '--max-memory=4194304']
    : ['--max-memory=67108864']
  const link = limits.map(value => '-Clink-arg=' + value).join('\x1f')
  const rows = artifacts(['build', ...wasm, '--lib', '-p', name], {
    ...wrapper, ...libraries(), CARGO_ENCODED_RUSTFLAGS: link,
  })
  const row = rows.find(r => r.target.name === name.replaceAll('-', '_'))
  return row.filenames.find(f => f.endsWith('.wasm'))
}

export function snapshotter(directory) {
  mkdirSync(directory, { recursive: true })
  return instance => {
    const { memory, capture_profile } = instance.exports
    const span = capture_profile()
    const offset = Number(BigInt.asUintN(32, span))
    const length = Number(span >> 32n)
    if (!length) throw Error('Empty Wasm snapshot')
    const bytes = Buffer.from(memory.buffer, offset, length)
    writeFileSync(join(directory, sha256(bytes) + '.profraw'), bytes)
  }
}

export function exportProfiles(directory, objects) {
  const libs = run('rustc', [nightly, '--print', 'target-libdir']).trim()
  const llvm = name => join(libs, '..', 'bin', 'llvm-' + name)
  const merged = directory + '.profdata'
  run(llvm('profdata'), ['merge', '-sparse', directory, '-o', merged])
  const args = objects.flatMap(file => ['--object', file])
  const raw = run(llvm('cov'), ['export', '-format=lcov', '-instr-profile', merged, ...args])
  return raw
}

export function moduleFrom(file) {
  return new WebAssembly.Module(readFileSync(file))
}
