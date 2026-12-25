import { createHash } from 'node:crypto'
import { chromium, firefox, webkit } from 'playwright'
import wabt from 'wabt'
import { collectCoverage } from './server.mjs'

const assembler = await wabt()
export const engines = [chromium, firefox, webkit]

export function launchBrowser(engine) {
  return engine.launch({
    headless: true,
    ...(engine === chromium ? { args: ['--mute-audio'] } : {}),
    ...(engine === firefox ? { firefoxUserPrefs: { 'media.volume_scale': '0.0' } } : {}),
  })
}

export async function workerPage(browser, url) {
  const page = await browser.newPage()
  await collectCoverage(page)
  await page.goto(url)
  await page.addScriptTag({ url: url + '/wasm.js' })
  await page.addScriptTag({ url: url + '/session.js' })
  return page
}

function artifact(bytes) {
  return {
    bytes: Buffer.from(bytes).toString('base64'),
    digest: createHash('sha256').update(bytes).digest('hex'),
  }
}

export function assemble(source) {
  const module = assembler.parseWat('probe.wat', source, { annotations: true })
  try {
    module.validate()
    return artifact(module.toBinary({}).buffer)
  } finally {
    module.destroy()
  }
}
