import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

export const root = fileURLToPath(new URL('../', import.meta.url))

export async function plugins() {
  if (!process.env.FLOW_COVERAGE) return []
  return (await import('./coverage/web-plugin.mjs')).plugins
}

export async function browserSource(entry, expose = false) {
  const result = await build({
    absWorkingDir: root,
    entryPoints: ['web/src/' + entry + '.ts'],
    bundle: true,
    write: false,
    minify: !process.env.FLOW_COVERAGE,
    platform: 'browser',
    target: 'es2022',
    charset: 'ascii',
    legalComments: 'none',
    format: 'iife',
    plugins: await plugins(),
    define: { process: 'undefined' },
    // The single-file interpreter targets Node too. Never bundle a filesystem polyfill into a worker.
    external: entry === 'strict/worker' ? ['fs', 'node:fs'] : [],
    ...(expose ? {
      globalName: '__flowBrowserExports',
      banner: { js: '(() => {' },
      footer: { js: 'globalThis.Flow = Object.assign(globalThis.Flow ?? {}, __flowBrowserExports)})()' },
    } : {}),
  })
  return result.outputFiles[0].text
}
