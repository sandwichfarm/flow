import { stripTypeScriptTypes } from 'node:module'
import { basename } from 'node:path'
import instrumentation from 'istanbul-lib-instrument'

// Istanbul's statement-start lines plus independently executable expressions
// on continuation lines, such as the two arms of a ternary.
export function probes(data, record) {
  for (const [id, loc] of Object.entries(data.statementMap)) record(data.s, id, loc.start.line)
  for (const [id, branch] of Object.entries(data.branchMap)) {
    if (!['binary-expr', 'cond-expr', 'default-arg'].includes(branch.type)) continue
    branch.locations.forEach((loc, index) => record(data.b[id], index, loc.start.line))
  }
}

// Runs inside each instrumented module. Only the first execution of a
// statement reports its original position. Subsequent increments are plain
// data writes, even in hot loops such as the base64 decoder.
function scope(send, watchAll) {
  const seen = new Set()
  const watch = (counts, key, line) => {
    Object.defineProperty(counts, key, {
      configurable: true,
      get: () => 0,
      set(value) {
        Object.defineProperty(counts, key, { value, writable: true })
        if (seen.has(line)) return
        seen.add(line)
        send(line)
      },
    })
  }
  return {
    files: new Proxy({}, {
      set(files, path, data) {
        watchAll(data, watch)
        files[path] = data
        return true
      },
    }),
  }
}

// Opaque srcdoc frames and dedicated workers can vanish before a final
// snapshot. Send through Playwright's debug channel without adding a network
// route or a message listener to the FLOW protocol.
function browserSend(token, id) {
  const realm = typeof window === 'undefined' ? 'worker' : window === window.top ? 'page' : 'iframe'
  const debug = console.debug.bind(console)
  return line => debug([token, realm, id, line].join('|'))
}

export function instrument(path, text) {
  if (/\b(?:istanbul|c8|v8)\s+ignore\b/.test(text)) throw Error('Coverage suppression in ' + path)
  // Node's strip mode replaces TS syntax with whitespace and preserves
  // source lines. Istanbul therefore assigns the same counters to Node,
  // esbuild page bundles, inline frames and blob workers, before bundling.
  const source = path.endsWith('.ts') ? stripTypeScriptTypes(text, { mode: 'strip' }) : text
  if (source.split('\n').length !== text.split('\n').length) throw Error('Line map changed: ' + path)
  const tool = instrumentation.createInstrumenter({
    esModules: true,
    produceSourceMap: true,
    coverageVariable: 'files',
    coverageGlobalScope: '__flowProbeScope',
    coverageGlobalScopeFunc: false,
    preserveComments: false,
  })
  const code = tool.instrumentSync(source, path)
  const map = tool.lastSourceMap()
  if (map.sources.length !== 1 || map.sourcesContent[0] !== source) {
    throw Error('Instrumented source does not match ' + path)
  }
  const lines = []
  probes(tool.lastFileCoverage(), (_counts, _key, line) => lines.push(line))
  return { code, lines, map: { ...map, sources: [basename(path)], sourcesContent: [text] } }
}

export function moduleSource({ code, map }, { id, token, node, prelude = '' }) {
  const send = node
    ? 'line => globalThis[Symbol.for(' + JSON.stringify(token) + ')](' + id + ', line)'
    : '(' + browserSend.toString() + ')(' + JSON.stringify(token) + ', ' + id + ')'
  const init = '(' + scope.toString() + ')(' + send + ', ' + probes.toString() + ')'
  const prefix = prelude + 'const __flowProbeScope = ' + init + ';\n'
  const mappings = ';'.repeat(prefix.split('\n').length - 1) + map.mappings
  const inline = Buffer.from(JSON.stringify({ ...map, mappings })).toString('base64')
  return prefix + code + '\n//# sourceMappingURL=data:application/json;base64,' + inline
}
