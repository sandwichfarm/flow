import assert from 'node:assert/strict'
import { chromium, firefox } from 'playwright'
import { collectCoverage } from './server.mjs'

export async function setup(t, engine, url) {
  const browser = await engine.launch({
    headless: true,
    args: engine === chromium ? ['--mute-audio'] : [],
    ...(engine === firefox ? { firefoxUserPrefs: { 'media.volume_scale': '0.0' } } : {}),
  })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await collectCoverage(page)
  const blocked = []
  await page.route('**/*', route => {
    const target = route.request().url()
    if (target.startsWith('blob:') || [url + '/', url + '/iframe.js', url + '/session.js'].includes(target)) return route.continue()
    blocked.push(target)
    return route.abort()
  })
  t.after(() => assert.deepEqual(blocked, []))
  await initialize(page, url)
  return page
}

export async function initialize(page, url) {
  await page.goto(url)
  for (const script of ['iframe', 'session']) await page.addScriptTag({ url: url + '/' + script + '.js' })
  await page.evaluate(() => {
    window.revoked = []
    window.messages = []
    window.addEventListener('message', event => {
      if (event.source === document.querySelector('iframe')?.contentWindow) {
        messages.push([event.data, event.ports.length, event.origin])
      }
    })
    window.mount = options => Flow.mountIframe({
      container: document.querySelector('#host'), title: 'Copy',
      onRevoked: reason => revoked.push(reason), ...options,
    })
  })
}

export async function addPolicy(page, content) {
  await page.evaluate(value => {
    const policy = document.createElement('meta')
    policy.httpEquiv = 'Content-Security-Policy'
    policy.content = value
    document.head.append(policy)
  }, content)
}

export async function rejected(page, options) {
  return page.evaluate(async opts => {
    try {
      const binding = await mount(opts)
      binding.dispose()
      return 'unexpected success'
    } catch (error) {
      return error.message
    }
  }, options)
}
