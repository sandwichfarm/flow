import { strict as assert } from 'node:assert'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { origin } from './docs-content.mjs'
import { filename } from './docs-server.mjs'

const desktop = { width: 1440, height: 960 }
const phone = { width: 360, height: 800 }

export function screenshots(page) {
  const root = process.env.FLOW_DOCS_SCREENSHOTS
  const browser = page.context().browser().browserType().name()
  return async name => {
    if (!root) return
    await mkdir(root, { recursive: true })
    const label = [browser, page.viewportSize().width, name].join('-')
    await page.screenshot({ path: join(root, label + '.png'), fullPage: true })
  }
}

async function inspect(page, expected) {
  const data = await page.evaluate(async () => {
    await document.fonts.ready
    return {
      href: document.querySelector('link[rel=canonical]')?.href,
      headings: document.querySelectorAll('h1').length,
      ids: Array.from(document.querySelectorAll('[id]'), node => node.id),
      links: Array.from(document.querySelectorAll('a[href]'), node => node.href),
      width: document.documentElement.scrollWidth,
      images: Array.from(document.querySelectorAll('img')).filter(img => !img.hasAttribute('alt')).length,
      tables: Array.from(document.querySelectorAll('.vp-doc table')).filter(t =>
        t.getBoundingClientRect().right > document.documentElement.clientWidth + 1).length,
    }
  })
  const width = page.viewportSize().width
  const label = `${expected} at ${width}px`
  assert.equal(data.href, origin + expected, label)
  assert.equal(data.headings, 1, 'Expected one page heading on ' + label)
  assert.ok(data.width <= width + 1, `${label} overflowed to ${data.width}px`)
  assert.equal(data.tables, 0, 'Table wider than the viewport on ' + label)
  assert.equal(data.images, 0, 'Image without alt on ' + label)
  return data
}

function verifyLinks(site, documents) {
  let total = 0
  for (const [source, { links }] of documents) {
    for (const href of new Set(links)) {
      const url = new URL(href)
      if (url.origin !== site.url) continue
      const path = filename(url.pathname)
      const description = `${source} → ${href}`
      assert.ok(site.routes.has(path), 'Missing internal link ' + description)
      if (url.hash) {
        const id = decodeURIComponent(url.hash.slice(1))
        assert.ok(documents.get(path)?.ids.includes(id), 'Missing anchor ' + description)
      }
      total++
    }
  }
  return total
}

async function navigate(page, path) {
  const response = await page.goto(path)
  assert.equal(response.status(), 200, path)
  if (new URL(path).pathname !== '/lab/') {
    await page.waitForFunction(() => !!document.getElementById('app')?.__vue_app__)
  }
}

async function exerciseControls(page, url, snapshot) {
  await navigate(page, url + '/')
  const radio = page.locator('#wasm-choice')
  await radio.check()
  assert.match(await page.locator('.compiled').innerText(), /4,096 bytes/)
  await radio.press('ArrowLeft')
  assert.match(await page.locator('.framed').innerText(), /4,096 bytes\s+The native message transfers/)
  await page.locator('.actions .primary').click()
  await page.waitForSelector('#source')
  assert.equal(page.url(), url + '/lab/')
  await inspect(page, '/lab/')
  await snapshot('lab')
  const deepLink = '/guide/author.html?from=lab#hear-a-change'
  await navigate(page, url + deepLink)
  await page.locator('#hear-a-change').waitFor()
  assert.equal(page.url(), url + deepLink)
  await inspect(page, '/guide/author.html')
  await page.locator('.DocSearch-Button').click()
  const search = page.locator('#localsearch-input')
  await search.fill('histogram')
  const match = page.locator('.VPLocalSearchBox a[href*="histogram"]').first()
  await match.waitFor({ timeout: 5000 })
  await snapshot('search')
  await search.press('Escape')
  await search.waitFor({ state: 'hidden' })
}

export async function checkPages(page, site, pages, snapshot) {
  const documents = new Map()
  for (const size of [desktop, phone]) {
    await page.setViewportSize(size)
    for (const { html } of pages) {
      await navigate(page, site.url + html)
      const result = await inspect(page, html)
      documents.set(filename(html), result)
      if (['/', '/guide/lifecycle.html', '/spec/wire.html', '/agents/'].includes(html)) {
        await snapshot(html.replaceAll('/', '_').replace('.html', ''))
      }
    }
    await exerciseControls(page, site.url, snapshot)
    if (size === desktop) await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  }
  await page.setViewportSize({ width: 320, height: 640 })
  const deepLink = '/lab/?from=guide#content'
  await navigate(page, site.url + deepLink)
  await page.locator('#content').waitFor()
  assert.equal(page.url(), site.url + deepLink)
  documents.set('/lab/index.html', await inspect(page, '/lab/'))
  const links = verifyLinks(site, documents)
  await page.setViewportSize(desktop)
  await page.emulateMedia({ colorScheme: 'light' })
  return links
}
