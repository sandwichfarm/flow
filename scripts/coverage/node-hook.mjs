import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { recorder } from './web-record.mjs'

const record = recorder()
globalThis[Symbol.for(process.env.FLOW_COVERAGE_TOKEN)] = (id, line, realm = 'node') => record(realm, id, line)

registerHooks({
  load(url, context, next) {
    if (url.startsWith('file:')) {
      const file = relative(process.cwd(), fileURLToPath(url))
      if (file === 'scripts/generate.mjs' || (file.startsWith('web/src/') && /\.[cm]?[jt]s$/.test(file))) {
        const source = readFileSync(join(process.env.FLOW_COVERAGE, 'node', file), 'utf8')
        return { source, format: 'module', shortCircuit: true }
      }
    }
    return next(url, context)
  },
})
