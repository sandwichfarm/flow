import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { plugins, root } from './assets.mjs'
import pkg from '../package.json' with { type: 'json' }

const dist = join(root, 'dist')
await rm(dist, { force: true, recursive: true })
await build({
  absWorkingDir: root,
  entryPoints: Object.values(pkg.exports),
  outdir: dist,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  splitting: true,
  minify: true,
  target: 'es2022',
  sourcemap: true,
  plugins: await plugins(),
})
execFileSync('tsc', [
  '--noEmit', 'false', '--declaration', '--emitDeclarationOnly', '--declarationMap',
  '--outDir', 'dist/types', '--rootDir', 'web', '--rewriteRelativeImportExtensions',
], { cwd: root, stdio: 'inherit' })
