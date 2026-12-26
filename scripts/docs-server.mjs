import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join, resolve } from 'node:path'
import { build } from 'esbuild'
import { files, output } from './docs-content.mjs'

const mime = {
  '.css': 'text/css', '.html': 'text/html', '.js': 'text/javascript',
  '.json': 'application/json', '.md': 'text/markdown', '.svg': 'image/svg+xml',
  '.txt': 'text/plain', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
}

export function codeBlock(markdown, language) {
  const opening = '```' + language + '\n'
  const start = markdown.indexOf(opening)
  const end = markdown.indexOf('\n```', start)
  if (start < 0 || end < 0) throw Error('Missing ' + language + ' example')
  return markdown.slice(start + opening.length, end)
}

async function demonstration() {
  const page = await readFile(join(output, 'guide/host.md'), 'utf8')
  const source = page.split('\n## Send one request\n')[1]?.split('\n## ')[0]
  if (!source) throw Error('Missing host walkthrough')
  const result = await build({
    stdin: { contents: codeBlock(source, 'js'), resolveDir: resolve('docs'), sourcefile: 'host.mjs' },
    write: false, format: 'esm', bundle: true, loader: { '.html': 'text' },
  })
  return new Map([
    ['/demo/index.html', codeBlock(page, 'html')],
    ['/demo/host.js', result.outputFiles[0].contents],
  ])
}

export function filename(path) {
  return decodeURIComponent(path).replace(/\/$/, '/index.html')
}

export async function serve() {
  const routes = new Set((await files(output)).map(path => '/' + path))
  const extra = await demonstration()
  const server = createServer(async (req, res) => {
    try {
      const route = filename(new URL(req.url, 'http://127.0.0.1').pathname)
      const found = extra.has(route) || routes.has(route)
      const file = found ? route : '/404.html'
      const body = extra.get(file) ?? await readFile(join(output, file))
      res.writeHead(found ? 200 : 404, {
        'Content-Type': mime[extname(file)] ?? 'application/octet-stream',
        'Content-Length': Buffer.byteLength(body),
      }).end(body)
    } catch (error) {
      res.writeHead(500).end(String(error))
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    routes,
    async close() {
      const closed = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await closed
    },
  }
}
