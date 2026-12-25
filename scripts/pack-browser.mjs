// Produce a self-contained ES module distribution. No consumer build scripts or registry dependencies.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { root } from './assets.mjs'
import pkg from '../package.json' with { type: 'json' }

const dist = join(root, 'dist')

function stage(folder) {
  const { name, version, description, license, repository, homepage, type } = pkg
  const exports = {}
  for (const [key, file] of Object.entries(pkg.exports)) {
    const stem = basename(file, '.ts')
    exports[key] = { types: './types/' + stem + '.d.ts', import: './' + stem + '.js' }
  }
  const metadata = { name, version, description, license, repository, homepage, type, exports }
  writeFileSync(join(folder, 'package.json'), JSON.stringify(metadata, null, 2) + '\n')
  for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) copyFileSync(join(root, file), join(folder, file))
  for (const file of globSync(['*.js', 'types/src/**/*.d.ts'], { cwd: dist })) {
    const target = join(folder, file.replace(/^types[/\\]src[/\\]/, 'types/'))
    mkdirSync(dirname(target), { recursive: true })
    const code = readFileSync(join(dist, file), 'utf8').replace(/\/\/# sourceMappingURL=[^\n]*\s*$/, '\n')
    // Declarations point to public JavaScript names for consumers using NodeNext.
    const normalized = file.endsWith('.d.ts') ? code.replace(/(['"]\.\.?\/[^'"]+)\.ts(['"])/g, '$1.js$2') : code
    writeFileSync(target, normalized)
  }
}

function npm(directory, args) {
  const bin = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_/i.test(key)))
  return execFileSync(bin, [...args, '--ignore-scripts', '--offline', '--no-audit', '--no-fund'], {
    env, cwd: directory, encoding: 'utf8', shell: process.platform === 'win32',
  })
}

function checkInstall(work, file) {
  const consumer = join(work, 'consumer')
  mkdirSync(consumer)
  writeFileSync(join(consumer, 'package.json'), '{"type":"module","private":true}')
  npm(consumer, ['install', '../' + file])
  const imports = Object.keys(pkg.exports).map((key, index) =>
    'import * as part' + index + ' from ' + JSON.stringify(pkg.name + key.slice(1)))
  const checks = imports.map((_, i) => 'if (!Object.keys(part' + i + ').length) throw Error("Missing export ' + i + '")')
  const example = [
    ...imports, ...checks,
    'const msg: part0.FlowRecord = { op: part0.Op.Close, generation: 1, id: 0 }',
    'const result = part0.decodeRecord(part0.encodeRecord(msg))',
    'if (result.op !== msg.op || result.generation !== 1) throw Error("Wire round trip")',
  ]
  writeFileSync(join(consumer, 'smoke.mts'), example.join('\n') + '\n')
  execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '--strict', '--module',
    'nodenext', '--target', 'es2023', '--noEmit', 'smoke.mts'], { cwd: consumer, stdio: 'inherit' })
  execFileSync(process.execPath, ['smoke.mts'], { cwd: consumer, stdio: 'inherit' })
}

const temp = mkdtempSync(join(tmpdir(), 'flow-package-'))
try {
  const folder = join(temp, 'browser')
  mkdirSync(folder)
  stage(folder)
  const [packed] = JSON.parse(npm(folder, ['pack', '--json', '--pack-destination', '..']))
  assert(packed.files.every(({ path }) => /(?:\.js|\.d\.ts|LICENSE|THIRD_PARTY_NOTICES\.md|package\.json)$/.test(path)))
  checkInstall(temp, packed.filename)
  copyFileSync(join(temp, packed.filename), join(dist, 'flow-browser.tgz'))
  console.log(packed.id, packed.integrity, packed.files.length, 'files', Object.keys(pkg.exports).length, 'exports')
} finally {
  rmSync(temp, { recursive: true, force: true })
}
