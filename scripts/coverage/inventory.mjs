import { globSync } from 'node:fs'
import { original } from './report.mjs'

const patterns = {
  web: ['web/src/**/*.{js,mjs,cjs,ts,mts,cts,jsx,tsx}', 'examples/**/*.html', 'scripts/generate.mjs'],
  rust: ['crates/*/src/**/*.rs', 'examples/*/src/**/*.rs'],
  wat: ['examples/**/*.wat'],
  site: ['docs/lab/**/*.{js,mjs,ts,vue}', 'docs/.vitepress/theme/**/*.{js,mjs,ts,vue}'],
}

export function sources(name) {
  return globSync(patterns[name]).sort()
}

// Snapshot the entire selection before the first build. Comparing just the
// measured files at the end could miss a newly added processor or module.
export function snapshot(selection) {
  return selection.flatMap(sources).map(path => original(path))
}

export function differences(expected, files) {
  const paths = new Map(expected.map(file => [file.path, file.sha256]))
  const errors = []
  for (const file of files) {
    if (!paths.has(file.path)) errors.push('Unexpected source ' + file.path)
    else if (paths.get(file.path) !== file.sha256) errors.push('Changed source ' + file.path)
    paths.delete(file.path)
  }
  for (const path of paths.keys()) errors.push('Missing source ' + path)
  return errors
}
