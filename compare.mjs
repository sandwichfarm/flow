// Linux only. Start the bundled headless WPE binary directly, with no inspector connection.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { webkit } from 'playwright'
import pkg from 'playwright/package.json' with { type: 'json' }

assert.equal(process.platform, 'linux')
const script = readFileSync(new URL('./probe.js',import.meta.url), 'utf8')
// Only the third case gets a page-side wake-up. The worker reports its current phase and
// never retries the original promise, recompiles the module or restarts.
const poke = script
  .replace('    self.onmessage', '    let phase = "await-message"\n    self.onmessage')
  .replace('      let calling', '      if (!bytes) return postMessage({ phase })\n      let calling')
  .replace('        await crypto', '        phase = "digest"\n        await crypto')
  .replace('        const first', '        phase = "helper"\n        const first')
  .replace('        const second', '        phase = "guest"\n        const second')
  .replace('        calling = true', '        phase = "return"\n        calling = true')
  .replace('event => resolve(event.data)', 'event => event.data?.phase ? stage = event.data.phase : resolve(event.data)')
  .replace('  async function launch','  let stage = null\n  async function launch')
  .replace('    let timer','    let timer, wake')
  .replace('        worker.onerror', '        wake = setTimeout(() => worker.postMessage({}), 1000)\n        worker.onerror')
  .replace('      clearTimeout(timer)', '      clearTimeout(wake)\n      clearTimeout(timer)')
  .replace('expected, outcome, elapsed }', 'expected, outcome, elapsed, stage }')
  .replace('    slowest =', "    if (elapsed >= 1000) return { index, expected, outcome, elapsed, stage, resumed: true }\n    slowest =")
const run = async (label, mode) => {
  const started = Date.now()
  const profile = mkdtempSync(join(tmpdir(), 'wpe-worker-'))
  const done = Promise.withResolvers()
  const token = '/' + randomUUID()
  const page = '<!doctype html><meta charset=utf-8><script>\n' + (label === 'poke' ? poke : script)
    + '\nworkerCompilationProbe("' + mode + '").catch(e=>({error:String(e)}))'
    + '.then(row=>fetch(location.href,{method:"POST",body:JSON.stringify(row)}))'
    + '.then(reply=>{if(reply.status===200)location.replace(new URL("./"+(Number(location.pathname.split("/").pop())+1),location.href))})</script>'
  let count = 0, peak = 0, reason = 'ok'
  const server = createServer((req,res) => {
    res.setHeader('Cache-Control','no-store')
    if (req.url !== token + '/' + count) return res.writeHead(404).end()
    if (req.method === 'GET') return res.writeHead(200,{'Content-Type':'text/html'}).end(page)
    if (req.method !== 'POST') return res.writeHead(405).end()
    let text = ''
    req.on('data', chunk => { if (text.length < 2048) text += chunk })
    req.on('end', () => {
      try {
        const row = JSON.parse(text)
        peak = Math.max(peak,row.slowest || row.elapsed || 0)
        console.log(JSON.stringify({ label, wave:count, ...row }))
        if (row.outcome !== 'passed') {
          reason = row.resumed ? 'resumed' : 'failed'
          done.resolve()
        } else if (++count >= 8) done.resolve()
        res.writeHead(row.outcome === 'passed' && count < 8 ? 200 : 204).end()
      } catch (error) { res.writeHead(400).end(); done.reject(error) }
    })
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const url = 'http://127.0.0.1:' + server.address().port + token + '/'
  const timeout = setTimeout(() => done.reject(Error('WPE did not complete ' + label)), 45000)
  const child = spawn(webkit.executablePath(),['--headless',url+'0'],{
    detached:true, cwd:profile, stdio:['ignore','ignore','pipe'],
    env:{ ...process.env, HOME:profile, XDG_CONFIG_HOME:profile, XDG_CACHE_HOME:profile,
      XDG_DATA_HOME:profile, DISPLAY:'', WAYLAND_DISPLAY:'', PULSE_SERVER:'unix:/nonexistent' },
  })
  let stderr = ''
  child.stderr.on('data', bytes => { stderr = (stderr + bytes).slice(-600) })
  child.once('error',done.reject)
  child.once('exit',code => done.reject(Error('WPE exited ' + code + ' ' + stderr)))
  try {
    await done.promise
    console.log(JSON.stringify({version:pkg.version, label, count, peak, reason, elapsed: Date.now()-started}))
    return reason
  } finally {
    clearTimeout(timeout)
    server.close()
    server.closeAllConnections()
    if (child.pid && child.exitCode === null && !child.signalCode) {
      const closed = once(child,'close')
      process.kill(-child.pid,'SIGTERM')
      const stop = setTimeout(() => { if (!child.signalCode && child.exitCode===null) process.kill(-child.pid,'SIGKILL') },1500)
      await closed
      clearTimeout(stop)
    }
    rmSync(profile,{recursive:true,force:true,maxRetries:3})
  }
}
console.log('Playwright',pkg.version,'using',webkit.executablePath().split('/').slice(-2).join('/'))
const results = [await run('stock','async'), await run('sync','sync'), await run('poke','async')]
if (results.some(status => status !== 'ok')) process.exitCode = 1
