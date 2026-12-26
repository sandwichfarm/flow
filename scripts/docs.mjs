import { createHash } from 'node:crypto'
import { readFile, rm, watch } from 'node:fs/promises'
import { join } from 'node:path'
import { build, createServer } from 'vitepress'
import { assets, files, input, origin, output, stagePages, machineDocuments, write } from './docs-content.mjs'
import { stageAssets } from './docs-assets.mjs'
import pkg from '../package.json' with { type: 'json' }

const [mode] = process.argv.slice(2)
if (!['build', 'dev'].includes(mode)) throw Error('Specify docs build or dev')

async function pageSources() {
  const pages = await stagePages()
  await machineDocuments(pages)
  return pages
}

async function sitemap(directory, pages) {
  const paths = pages.map(page => page.html).concat('lab/')
  const body = paths.map(path => '<url><loc>' + origin + '/' + encodeURI(path) + '</loc></url>')
  await write(join(directory, 'sitemap.xml'), [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...body, '</urlset>', '',
  ].join('\n'))
}

async function artifact(pages) {
  const directory = mode === 'dev' ? assets : output
  await sitemap(directory, pages)
  const checksums = []
  const resources = []
  for (const path of await files(directory)) {
    if (path === 'SHA256SUMS' || path === 'manifest.json') continue
    const bytes = await readFile(join(directory, path))
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    checksums.push(`${sha256}  ${path}`)
    if (/^(spec|vectors|examples)\//.test(path) || path.endsWith('.md')) {
      resources.push({ path: '/' + path, bytes: bytes.length, sha256 })
    }
  }
  const manifest = JSON.stringify({
    format: 1, protocol: '1.0', package: pkg.version,
    scope: mode === 'dev' ? 'development-static-assets' : undefined,
    pages: pages.map(({ title, path, html }) => ({ title, markdown: '/' + path, html: '/' + html })),
    resources,
  }, null, 2) + '\n'
  await write(join(directory, 'manifest.json'), manifest)
  checksums.push(createHash('sha256').update(manifest).digest('hex') + '  manifest.json')
  await write(join(directory, 'SHA256SUMS'), checksums.sort().join('\n') + '\n')
}

async function restage(previous) {
  const pages = await pageSources()
  const keep = new Set(pages.map(page => page.path))
  for (const { path } of previous) {
    if (keep.has(path)) continue
    for (const root of [input, assets]) await rm(join(root, path), { force: true })
  }
  await artifact(pages)
  return pages
}

async function watchPages(pages) {
  // Serialize edits across roots so hashes always describe one complete render.
  let pending = Promise.resolve(pages)
  async function refresh(root) {
    for await (const event of watch(root, { recursive: true })) {
      if (!event.filename?.endsWith('.md')) continue
      pending = pending.then(restage)
      await pending
    }
  }
  await Promise.all(['docs/pages', 'spec'].map(refresh))
}

await rm(input, { recursive: true, force: true })
const pages = await pageSources()
await stageAssets()
if (mode === 'build') {
  await build('docs')
  await artifact(pages)
} else {
  await artifact(pages)
  const server = await createServer('docs', { host: '127.0.0.1' })
  await server.listen()
  server.printUrls()
  await watchPages(pages)
}
