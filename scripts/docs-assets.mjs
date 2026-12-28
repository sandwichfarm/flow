import { execFileSync } from 'node:child_process'
import { cp, mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'esbuild'
import { assets, files, write } from './docs-content.mjs'
import { offlineLab } from './docs-offline.mjs'

const lab = join(assets, 'lab')
const target = process.env.CARGO_TARGET_DIR ?? 'target'
const wasm = join(target, 'wasm32-unknown-unknown/release/flow_histogram.wasm')

async function bundleLab() {
  await mkdir(lab, { recursive: true })
  for (const file of ['index.html', 'lab.css']) await cp('docs/lab/' + file, join(lab, file))
  const { outputFiles } = await build({
    entryPoints: ['docs/lab/lab.mjs'], bundle: true, format: 'esm', target: 'es2023',
    sourcemap: 'external', write: false, outfile: 'lab.js',
    minify: true,
    loader: { '.html': 'text', '.wasm': 'binary' },
    plugins: [{
      name: 'compiled-guest',
      setup(context) {
        context.onResolve({ filter: /^\.\/histogram\.wasm$/ }, () => ({ path: wasm, namespace: 'guest' }))
        context.onLoad({ filter: /.*/, namespace: 'guest' }, async () => ({
          contents: await readFile(wasm), loader: 'binary',
        }))
      },
    }],
  })
  for (const file of outputFiles) {
    const destination = file.path.endsWith('.map') ? 'docs/target/lab.js.map' : join(lab, 'lab.js')
    await write(destination, file.contents)
  }
}

async function copyFonts() {
  for (const [name, weights] of [['jetbrains-mono', [400, 600]], ['space-grotesk', [400, 500, 600, 700]]]) {
    const root = 'node_modules/@fontsource/' + name
    await cp(root + '/LICENSE', join(assets, 'fonts', name + '-LICENSE.txt'))
    for (const weight of weights) {
      const file = `${name}-latin-${weight}-normal.woff2`
      await cp(join(root, 'files', file), join(assets, 'fonts', file))
    }
  }
}

async function rustReference() {
  const directory = 'docs/target/rust'
  await rm(join(directory, 'doc'), { recursive: true, force: true })
  execFileSync('cargo', [
    'doc', '--locked', '--no-deps', '--lib', '-p', 'flow-guest', '-p', 'flow-meter', '--target-dir', directory,
  ], { stdio: 'inherit' })
  await cp(join(directory, 'doc'), join(assets, 'rustdoc'), {
    recursive: true, filter: path => !path.endsWith('.lock'),
  })
}

async function mirror() {
  for (const root of ['spec', 'vectors']) {
    for (const name of await files(root)) {
      if (!name.endsWith('.json')) continue
      await cp(join(root, name), join(assets, root, name))
    }
  }
  for (const file of [
    'examples/gain.html', 'examples/histogram/index.html', 'examples/histogram/vectors.json',
    'examples/histogram/src/lib.rs', 'examples/histogram/Cargo.toml', 'examples/wat/histogram.wat',
  ]) {
    // Serve author documents as inert text, including when opened outside a FLOW host.
    const path = file.endsWith('.html') ? file + '.txt' : file
    await cp(file, join(assets, path))
  }
  await cp(wasm, join(assets, 'examples/histogram/flow_histogram.wasm'))
}

export async function stageAssets() {
  await cp('docs/public', assets, { recursive: true })
  await copyFonts()
  await bundleLab()
  const license = await readFile('LICENSE', 'utf8')
  const notices = await readFile('THIRD_PARTY_NOTICES.md', 'utf8')
  await write(join(assets, 'licenses.txt'), license + '\n' + notices)
  await offlineLab(license + '\n' + notices)
  await mirror()
  await rustReference()
}
