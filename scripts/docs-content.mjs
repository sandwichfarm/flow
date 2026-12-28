import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import ts from 'typescript'
import { checkout, origin, repository } from './docs-links.mjs'
import pkg from '../package.json' with { type: 'json' }

export const input = 'docs/target/pages'
export const assets = join(input, 'public')
export const output = 'docs/dist'
export { origin }

export async function write(path, content) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

export async function files(dir) {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true })
  return entries.filter(item => item.isFile()).map(item =>
    relative(dir, join(item.parentPath, item.name))).sort()
}

// Emit public declarations from the same package entry points that ship to hosts.
function reference() {
  const { config } = ts.readConfigFile('tsconfig.json', ts.sys.readFile)
  const { options, fileNames } = ts.parseJsonConfigFileContent(config, ts.sys, '.', {
    noEmit: false, declaration: true, emitDeclarationOnly: true, rewriteRelativeImportExtensions: true,
  })
  const program = ts.createProgram(fileNames, options)
  const entries = new Map()
  const emit = program.emit(undefined, (name, source) => entries.set(resolve(name), source))
  if (emit.emitSkipped) throw Error('Cannot emit JavaScript API declarations')
  return Object.entries(pkg.exports).filter(([key]) => key !== '.').map(([key, path]) => {
    let source = entries.get(resolve(path.replace(/\.ts$/, '.d.ts')))
    if (key === './strict') {
      const strict = entries.get(resolve('web/src/strict/document.d.ts'))
      const style = entries.get(resolve('web/src/strict/style.d.ts'))
      source = style.split('\n')[0].replace('export ', '') + '\n' +
        strict.replace('export type ElementSpec', 'type ElementSpec')
    }
    if (!source) throw Error('Missing declarations for ' + key)
    const clean = source.trim().replace(/^import .*;\n/gm, '').replace(/\nexport \{\};$/, '')
    return [`## ${pkg.name}${key.slice(1)}`, '```ts\n' + clean + '\n```'].join('\n\n')
  }).join('\n\n')
}

async function expand(markdown) {
  markdown = markdown.replaceAll('](' + repository + ')', '](' + checkout + ')')
  const snippets = markdown.matchAll(/^<!-- source ([\w./-]+) (\w+) -->$/gm)
  for (const [tag, path, language] of snippets) {
    if (path.includes('..') || !/^(?:examples|docs\/lab|crates\/flow-guest\/src)\//.test(path)) {
      throw Error('Unknown documentation source ' + path)
    }
    const source = await readFile(path, 'utf8')
    markdown = markdown.replace(tag, () => '```' + language + '\n' + source.trimEnd() + '\n```')
  }
  if (markdown.includes('<!-- declarations -->')) {
    markdown = markdown.replace('<!-- declarations -->', reference)
  }
  return markdown
}

function title(markdown) {
  const heading = markdown.match(/^# (.+)$/m) ?? markdown.match(/^title: (.+)$/m)
  if (!heading) throw Error('Each page needs a title')
  return heading[1]
}

export async function stagePages() {
  const pages = []
  for (const root of ['docs/pages', 'spec']) {
    for (const name of await files(root)) {
      if (!name.endsWith('.md')) continue
      const path = root === 'spec' ? 'spec/' + name : name
      const source = await readFile(join(root, name), 'utf8')
      const body = root === 'spec' ? source : await expand(source)
      const html = path.replace(/index\.md$/, '').replace(/\.md$/, '.html')
      await write(join(input, path), body)
      pages.push({ path, html, title: title(body), body })
    }
  }
  return pages
}

export async function machineDocuments(pages) {
  const index = [
    '# FLOW',
    '> FLOW 1.0 is an experimental local processing protocol. Start with the profile, then choose a projection.',
    '## Tasks',
    '- [Author a processor](' + origin + '/agents/author.md)',
    '- [Implement a host](' + origin + '/agents/host.md)',
    '- [Specification](' + origin + '/spec/index.md)',
    '- [Complete Markdown](' + origin + '/llms-full.txt)',
    '- [Machine index with file hashes](' + origin + '/manifest.json)',
    '## Pages',
  ]
  const full = []
  for (const { path, title, body } of pages) {
    const markdown = path === 'index.md' ? await readFile('docs/home.md', 'utf8') : body
    await write(join(assets, path), markdown)
    const url = origin + '/' + path
    index.push(`- [${title}](${url})`)
    full.push(`Source ${url}\n\n${markdown.trim()}`)
  }
  await write(join(assets, 'llms.txt'), index.join('\n') + '\n')
  await write(join(assets, 'llms-full.txt'), full.join('\n\n---\n\n') + '\n')
}
