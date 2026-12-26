import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import v8ToIstanbul from 'v8-to-istanbul'
import { locations, original, report } from './coverage/report.mjs'
import { instrument } from './coverage/web-source.mjs'
import { files, output } from './docs-content.mjs'

async function inventory(data, sourcemap) {
  const entries = []
  for (const root of ['docs/lab', 'docs/.vitepress/theme']) {
    for (const name of await files(root)) {
      if (!/\.(?:mjs|js|ts|vue)$/.test(name)) continue
      const path = join(root, name)
      const text = await readFile(path, 'utf8')
      const lines = locations(instrument(path, text).lines)
      const resource = original(path)
      const coverage = data[resolve(path)]
      const counts = new Map()
      if (coverage) {
        const index = sourcemap.sources.indexOf(path)
        assert.equal(sourcemap.sourcesContent[index], text, 'Stale map for ' + path)
        for (const [id, loc] of Object.entries(coverage.statementMap)) {
          counts.set(loc.start.line, coverage.s[id])
        }
      }
      entries.push({
        ...resource, lines,
        missed: lines.filter(line => counts.get(line) === 0),
        unmapped: lines.filter(line => !counts.has(line)),
      })
    }
  }
  return entries
}

// Measure the deployed browser bundle against the original statement inventory.
export async function siteCoverage(records, url) {
  const runtime = records.find(script => script.url === url + '/lab/lab.js')
  const source = await readFile(join(output, 'lab/lab.js'), 'utf8')
  assert.equal(runtime?.source, source, 'Expected coverage of the actual lab script')
  const sourcemap = JSON.parse(await readFile('docs/target/lab.js.map', 'utf8'))
  const converter = v8ToIstanbul(resolve('lab.js'), 0, { source, sourceMap: { sourcemap } })
  await converter.load()
  try {
    converter.applyCoverage(runtime.functions)
    const files = await inventory(converter.toIstanbul(), sourcemap)
    const result = report('site', {
      files, target: 'Chromium browser, release bundle',
      excluded: [
        { path: 'docs/dist/assets/', reason: 'Generated VitePress, search and Vue runtime' },
        { path: 'docs/dist/rustdoc/', reason: 'Generated Rust documentation runtime' },
      ],
    })
    assert.equal(result.complete, true, 'See coverage/site.json')
  } finally {
    converter.destroy()
  }
}
