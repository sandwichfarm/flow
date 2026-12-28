import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'
import { browserSource, root } from '../../scripts/assets.mjs'

const page = `<!doctype html><html lang="en"><head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="frame-src 'none'">
<meta name="referrer" content="no-referrer">
<link rel="icon" href="data:,">
<title>FLOW test host</title></head><body><main id="host"></main></body></html>`

export async function collectCoverage(page) {
  if (process.env.FLOW_COVERAGE) await (await import('./coverage-page.mjs')).collect(page)
}

async function route(path, scripts) {
  if (path === '/' || path === '/index.html') return ['text/html', page]
  const source = /^\/([a-z][a-z-]*)\.js$/.exec(path)
  if (source) {
    if (!scripts.has(path)) scripts.set(path, browserSource(source[1], true))
    return ['text/javascript', await scripts.get(path)]
  }
  if (path === '/target/wasm32-unknown-unknown/release/flow_histogram.wasm') {
    const base = process.env.CARGO_TARGET_DIR ?? join(root, 'target')
    return ['application/wasm', await readFile(join(base, path.slice(8)))]
  }
  if (/^\/examples\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.(?:html|wasm|wat|json)$/.test(path)) {
    return ['application/octet-stream', await readFile(join(root, path))]
  }
  return null
}

/** Static fixture for browser tests. No application services run in this process. */
export async function serve() {
  const scripts = new Map()
  const server = createServer(async (req, res) => {
    try {
      const fixture = await route(new URL(req.url, 'http://127.0.0.1').pathname, scripts)
      if (!fixture) return res.writeHead(404).end()
      const [type, body] = fixture
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(body)
    } catch (error) {
      res.writeHead(500).end(error.message)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    async close() {
      const finished = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await finished
    },
  }
}
