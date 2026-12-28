import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { assets, origin, write } from './docs-content.mjs'

function plain(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/** Build the no-install lab from exactly the same script and stylesheet as the online page. */
export async function offlineLab(notices) {
  const logo = (await readFile(join(assets, 'mark.svg'))).toString('base64')
  const css = await readFile(join(assets, 'lab/lab.css'), 'utf8')
  const script = await readFile(join(assets, 'lab/lab.js'), 'utf8')
  const document = await readFile(join(assets, 'lab/index.html'), 'utf8')
  const policy = [
    "default-src 'none'", "frame-src 'none'", "connect-src 'none'", "worker-src blob:",
    "object-src 'none'", "base-uri 'none'", "form-action 'none'", 'img-src data:',
    "style-src 'unsafe-inline'", "script-src 'unsafe-inline' 'wasm-unsafe-eval'", 'media-src blob:',
  ]
  const offline = document
    .replace(/content="frame-src [^"]*"/, () => `content="${policy.join('; ')}"`)
    .replaceAll('/mark.svg', () => 'data:image/svg+xml;base64,' + logo)
    .replace('  <link rel="stylesheet" href="/fonts.css">\n', '')
    .replace('<link rel="stylesheet" href="/lab/lab.css">', () => `<style>${css}</style>`)
    .replace(/\s*<a href="\/flow-lab.html".*<\/a>/, '')
    .replaceAll('href="/', `href="${origin}/`)
    .replace('</main>', () => `<details><summary>License notices</summary><pre>${plain(notices)}</pre></details></main>`)
    .replace('<script type="module" src="/lab/lab.js"></script>', () =>
      `<script type="module">${script.replace(/<(?=\/?script|!--)/gi, '\\x3c')}</script>`)
  await write(join(assets, 'flow-lab.html'), offline)
}
