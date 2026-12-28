import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { runInThisContext } from 'node:vm'
import { installDeferredGuest } from '@sandwichfarm/flow/deferred'
import { connect } from '@sandwichfarm/flow/session'
import { chromium, firefox, webkit } from 'playwright'
import { sha256 } from './coverage/report.mjs'
import { files, origin, output } from './docs-content.mjs'
import { checkLab } from './docs-lab.mjs'
import { checkout } from './docs-links.mjs'
import { checkPages, screenshots } from './docs-pages.mjs'
import { codeBlock, serve } from './docs-server.mjs'

const artifact = path => readFile(join(output, path))
const manifest = JSON.parse(await artifact('manifest.json'))
let site
before(async () => { site = await serve() })
after(async () => { await site.close() })

test('every release file has an exact digest and safe public path', async () => {
  const expected = []
  for (const path of await files(output)) {
    if (path === 'SHA256SUMS') continue
    const bytes = await artifact(path)
    assert.doesNotMatch(path, /(^|\/)\.|\.map$/)
    assert.doesNotMatch(bytes.toString(), /\/Users\/[^/]+\//, path)
    expected.push(`${sha256(bytes)}  ${path}`)
  }
  const lines = (await artifact('SHA256SUMS')).toString().trimEnd().split('\n')
  assert.deepEqual(lines, expected.sort())
  const missing = await fetch(site.url + '/definitely-absent')
  assert.equal(missing.status, 404)
})

test('machine resources, declarations, Markdown and reviewed vectors agree', async () => {
  const index = (await artifact('llms.txt')).toString()
  const all = (await artifact('llms-full.txt')).toString()
  const sitemap = (await artifact('sitemap.xml')).toString()
  const home = (await artifact('index.md')).toString()
  assert.match(home, /native browser carrier.*4,096-byte sample buffer/)
  assert.match(home, /packed records.*4,128 bytes including its header/)
  assert.ok(all.includes(home.trim()))
  assert.ok((await artifact('guide/compiled.md')).toString().includes('](' + checkout + ')'))
  assert.ok((await artifact('index.html')).toString().includes('href="' + checkout + '"'))
  const paths = new Set()
  for (const { path, sha256: expected, bytes } of manifest.resources) {
    const file = await artifact(path)
    assert.equal(file.byteLength, bytes, path)
    assert.equal(sha256(file), expected, path)
    paths.add(path)
  }
  for (const { html, markdown } of manifest.pages) {
    assert.ok(paths.has(markdown))
    assert.ok(index.includes(origin + markdown), markdown)
    assert.ok(sitemap.includes('<loc>' + origin + html + '</loc>'), html)
    assert.ok(all.includes((await artifact(markdown)).toString().trim()), markdown)
  }
  for (const root of ['spec', 'vectors']) {
    for (const file of await files(root)) {
      if (!/\.(?:json|md)$/.test(file)) continue
      const path = join(root, file)
      assert.ok(paths.has('/' + path))
      assert.ok((await artifact(path)).equals(await readFile(path)), 'Stale published copy of ' + path)
    }
  }
  const examples = ['gain.html', 'histogram/index.html', 'histogram/vectors.json', 'histogram/src/lib.rs',
    'histogram/Cargo.toml', 'wat/histogram.wat']
  for (const example of examples) {
    const path = 'examples/' + example
    const published = path.endsWith('.html') ? path + '.txt' : path
    assert.ok((await artifact(published)).equals(await readFile(path)), 'Stale published copy of ' + path)
  }
  const api = (await artifact('api/javascript.md')).toString()
  for (const name of ['mountIframe', 'mountWasm', 'connect', 'parseStrictDocument', 'decodeRecord',
    'packNative', 'decodeNative', 'processorProgram', 'installDeferredGuest', 'forward']) {
    assert.ok(api.includes('function ' + name + '('), name)
  }
  const wasm = await artifact('examples/histogram/flow_histogram.wasm')
  assert.ok(WebAssembly.validate(wasm))
  assert.equal((await artifact('licenses.txt')).toString().includes(await readFile('THIRD_PARTY_NOTICES.md', 'utf8')), true)
})

test('the published adapter example pairs a delayed byte with its position and refuses invalid data',
  { timeout: 5000 }, async t => {
    const example = source => codeBlock(source.split('## Adapt a delayed reply\n')[1].split('\n## ')[0], 'js')
    const source = example(await readFile('docs/pages/api/javascript.md', 'utf8'))
    assert.equal(example((await artifact('api/javascript.md')).toString()), source)
    // This is the checked-in host adapter. Documents retain their own execution boundary.
    const bind = runInThisContext('(' + source + ')', { filename: 'api/javascript.md' })
    for (const byte of [255, 256]) {
      const { port1, port2 } = new MessageChannel()
      const delivered = []
      const read = []
      const close = bind({
        installDeferredGuest, port: port2,
        async readByte(index) { read.push(index); return byte },
      })
      const done = Promise.withResolvers()
      const session = connect(port1, {
        generation: 1,
        offer: { profile: 'demo.byte/1', rate: 1, capacity: 2, maxBytes: 1, minor: 0, carrier: 'native' },
        onReady({ capacity }) {
          assert.equal(capacity, 1)
          assert.equal(session.work({ start: 17, count: 1, outputBytes: 1 }), 1)
          assert.equal(session.work({ start: 18, count: 1, outputBytes: 1 }), undefined)
          session.drain()
        },
        validateResult({ data, signals }) {
          return data[0] === 255 && signals?.length === 1 && signals[0].meta === 17 && !signals[0].data
        },
        onResult(result) { delivered.push(result.data[0]) },
        onSignal: assert.fail,
        onClosed: done.resolve,
      })
      t.after(() => { session.close(); close() })
      assert.equal(await done.promise, byte === 255 ? 'drained' : 'fault-processor-error')
      assert.deepEqual(read, [17])
      assert.deepEqual(delivered, byte === 255 ? [255] : [])
    }
  })

test('documentation formatting and source expansion', async () => {
  for (const path of await files('docs/pages')) {
    const body = await readFile(join('docs/pages', path), 'utf8')
    assert.doesNotMatch(body, /[ \t]+$|\r/m, path)
    assert.ok(body.endsWith('\n'), path)
    assert.doesNotMatch((await artifact(path)).toString(), /<!-- (?:source|declarations)/, path)
  }
})

for (const engine of [chromium, firefox, webkit]) {
  test(engine.name() + ' desktop, phone, local search and offline processors', async context => {
    const browser = await engine.launch({
      headless: true,
      args: engine === chromium ? ['--mute-audio'] : [],
    })
    const problems = new Set()
    try {
      const page = await browser.newPage({ reducedMotion: 'reduce' })
      page.setDefaultTimeout(15000)
      page.on('pageerror', error => problems.add(error.message))
      page.on('response', response => {
        if (response.status() >= 400) problems.add('HTTP ' + response.status() + ' ' + response.url())
      })
      await page.route(/^https?:/, route => {
        const url = new URL(route.request().url())
        if (url.origin === site.url) return route.continue()
        problems.add('External request ' + url.origin)
        return route.abort()
      })
      const shot = screenshots(page)
      const links = await checkPages(page, site, manifest.pages, shot)
      context.diagnostic(`${manifest.pages.length} pages, ${links} local links`)
      await checkLab(page, site.url, shot)
      assert.deepEqual(Array.from(problems), [])
    } finally {
      await browser.close()
    }
  })
}
