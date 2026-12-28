import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'
import { chromium, firefox, webkit } from 'playwright'
import { plugins, root } from '../scripts/assets.mjs'
import { collectCoverage, serve } from '../web/browser/server.mjs'

async function snippets(file, lang) {
  const page = await readFile(new URL(file, import.meta.url), 'utf8')
  return page.split('```' + lang + '\n').slice(1).map(block => block.split('\n```')[0])
}

async function browserExample() {
  const blocks = await snippets('host.md', 'js')
  const contents = [...blocks, 'globalThis.countSix = countSix'].join('\n')
  const bundle = await build({
    stdin: { contents, resolveDir: root },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2023',
    plugins: await plugins(),
  })
  return bundle.outputFiles[0].text
}

const example = await browserExample()
const [html] = await snippets('iframe.md', 'html')
const target = process.env.CARGO_TARGET_DIR ?? join(root, 'target')
const wasm = await readFile(join(target, 'wasm32-unknown-unknown/release/flow_histogram.wasm'))
const digest = value => createHash('sha256').update(value).digest('hex')
const compiled = { projection: 'wasm', bytes: wasm.toString('base64'), digest: digest(wasm) }
const launches = [
  { artifact: { projection: 'iframe', html, digest: digest(html) } },
  { artifact: compiled },
  { artifact: compiled, execution: 'interpreter' },
  { artifact: compiled, execution: 'metered' },
]

for (const engine of [chromium, firefox, webkit]) {
  test('P01 offline host walkthrough in ' + engine.name(), { timeout: 60000 }, async t => {
    const site = await serve()
    t.after(() => site.close())
    const browser = await engine.launch({
      headless: true,
      ...(engine === chromium ? { args: ['--mute-audio'] } : {}),
      ...(engine === firefox ? { firefoxUserPrefs: { 'media.volume_scale': '0.0' } } : {}),
    })
    t.after(() => browser.close())
    const page = await browser.newPage()
    await collectCoverage(page)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(site.url)
    await page.addScriptTag({ content: example })
    await page.context().setOffline(true)
    const expected = new Array(256).fill(0)
    for (const pixel of [0, 1, 0, 127, 255, 255]) expected[pixel]++
    for (const launch of launches) {
      const counts = await page.evaluate(async ({ artifact, execution }) => {
        if (artifact.projection === 'wasm') {
          artifact.bytes = Uint8Array.from(atob(artifact.bytes), char => char.charCodeAt(0))
        }
        return globalThis.countSix(artifact, document.querySelector('#host'), 9, execution)
      }, launch)
      assert.deepEqual(counts, expected, launch.execution ?? launch.artifact.projection)
      assert.equal(await page.locator('iframe').count(), 0)
    }
    assert.deepEqual(errors, [])
  })
}
