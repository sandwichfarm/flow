import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { output } from './docs-content.mjs'
import { codeBlock } from './docs-server.mjs'
import { siteCoverage } from './docs-coverage.mjs'

async function run(page, expected) {
  await page.locator('#run').click()
  await page.waitForFunction(() => !document.getElementById('run').disabled)
  const status = await page.locator('#status').innerText()
  assert.match(status, expected)
  assert.equal(await page.locator('#binding iframe').count(), 0, 'Leaked a guest after completion')
}

async function audio(page) {
  await page.locator('[value="gain"]').check()
  await run(page, /512 frames · 4,096 bytes/)
  assert.equal(await page.locator('#peak').innerText(), 'Output peak 0.125')
  const player = page.locator('#player')
  await page.waitForFunction(() => document.getElementById('player').duration === 1)
  assert.ok(await player.evaluate(node => node.paused), 'Preview must not autoplay')
  await page.locator('#gain').press('End')
  assert.equal(await page.locator('#factor').innerText(), '2.00×')
  assert.equal(await player.getAttribute('src'), null, 'A stale preview remained playable')
  await run(page, /512 frames/)
  assert.equal(await page.locator('#peak').innerText(), 'Output peak 0.500')
}

async function editAudio(page) {
  const editor = page.locator('#source')
  const example = await editor.inputValue()
  assert.equal(example, await readFile('examples/gain.html', 'utf8'))
  await editor.fill(example.replace('source[i] * gain', 'source[i] * gain * 0.5'))
  await run(page, /512 frames/)
  assert.equal(await page.locator('#peak').innerText(), 'Output peak 0.250')
  await editor.fill('<title>Invalid</title><script>window.invalid = true</script>')
  await run(page, /Stopped/)
  assert.equal(await page.evaluate(() => window.invalid), undefined)
  await editor.fill(example.replace("role: 'effect'", "role: 'instrument'"))
  await run(page, /role or block limit/)
  await editor.fill(example.replace("type: 'ready'", "type: 'wrong'"))
  await run(page, /Unexpected processor signal/)
  await editor.fill(example.replace('if (gain !== initial) display()', 'target[0] = NaN'))
  await run(page, /finite stereo samples/)
  await editor.fill(example.replace('if (gain !== initial) display()', 'return 99'))
  await run(page, /Unexpected result metadata/)
  await editor.fill(example.replace('if (gain !== initial) display()', "flow.signal({ type: 'wrong' })"))
  await run(page, /Unexpected processor signal/)
  await editor.fill(example.replace("flow.signal({ type: 'ready' })", 'return'))
  await run(page, /did not complete/)
  await page.locator('#reset').click()
  assert.equal(await editor.inputValue(), example)
}

async function histogram(page) {
  await page.locator('[value="histogram"]').check()
  await run(page, /1,024 bytes match/)
  assert.deepEqual((await page.locator('#bins').innerText()).trim().split(/\s+/), [
    '0', '×', '1', '7', '×', '2', '255', '×', '1',
  ])
  const bytes = page.locator('#bytes')
  await bytes.fill('7 7 7 7')
  await run(page, /1,024 bytes match/)
  assert.match(await page.locator('#bins').innerText(), /^\s*7\s+×\s+4$/)
}

async function editHistogram(page) {
  const editor = page.locator('#source')
  const example = await editor.inputValue()
  assert.equal(example, await readFile('examples/histogram/index.html', 'utf8'))
  await page.locator('#bytes').fill('256')
  await run(page, /between 0 and 255/)
  await page.locator('#bytes').fill('0 7 7 255')
  const tutorial = await readFile(join(output, 'guide/author.md'), 'utf8')
  const tiny = codeBlock(tutorial, 'html')
  await editor.fill(tiny)
  await run(page, /1,024 bytes match/)
  await editor.fill(tiny.replace('+ 1, true', '+ 2, true'))
  await run(page, /counters differ/)
  await page.locator('[value="gain"]').check()
  await page.locator('[value="histogram"]').check()
  assert.ok((await editor.inputValue()).includes('+ 2, true'))
  await page.locator('#reset').click()
  await run(page, /1,024 bytes match/)
}

export async function checkLab(page, url, snapshot) {
  const engine = page.context().browser().browserType().name()
  if (engine === 'chromium') await page.coverage.startJSCoverage()
  await page.goto(url + '/lab/')
  await audio(page)
  await snapshot('gain')
  if (engine === 'chromium') await editAudio(page)
  await histogram(page)
  await snapshot('histogram')
  await editHistogram(page)
  if (engine === 'chromium') await siteCoverage(await page.coverage.stopJSCoverage(), url)
  await page.goto(url + '/demo/')
  await page.waitForFunction(() => document.getElementById('result').textContent.startsWith('Verified'))
  assert.match(await page.locator('#result').innerText(), /256 bins/)
  await page.setViewportSize({ width: 360, height: 800 })
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await page.context().setOffline(true)
  try {
    await page.goto(pathToFileURL(resolve(output, 'flow-lab.html')).href)
    await audio(page)
    await snapshot('gain-offline')
    await histogram(page)
    await snapshot('histogram-offline')
  } finally {
    await page.context().setOffline(false)
  }
}
