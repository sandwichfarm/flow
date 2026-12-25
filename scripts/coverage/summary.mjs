import { writeFileSync } from 'node:fs'

function row(title, { covered, lines, unmapped }) {
  return '| ' + title + ' | ' + covered + ' | ' + lines + ' | ' + unmapped + ' |'
}

function rustPlatforms(platforms) {
  const lines = [
    '## Rust platforms', '',
    'The gate combines native and Wasm hits. These counts show each platform’s own mapped lines.', '',
    '| Platform | Covered | Mapped | Files with misses |', '| --- | ---: | ---: | --- |',
  ]
  for (const [platform, { mapped, covered, missing }] of Object.entries(platforms)) {
    const gaps = missing.map(file => '`' + file.path + '` (' + file.lines.length + ')')
    lines.push('| ' + platform + ' | ' + covered + ' | ' + mapped + ' | ' + (gaps.join(', ') || 'None') + ' |')
  }
  return [...lines, '']
}

export function summaryTable(summary, results) {
  const header = ['| Scope | Covered | New lines | Unmapped |', '| --- | ---: | ---: | ---: |']
  const lines = [
    '# FLOW executable line coverage', '',
    summary.complete ? '**Passed**' : '**Incomplete**', '',
    'Source digest `' + summary.revision + '`', '',
    ...header,
    ...results.map(result => row(result.name, result.totals)),
    row('**Total**', summary.totals), '',
  ]
  if (summary.failures.length) lines.push(...summary.failures.map(text => '- ' + text), '')
  const platforms = results.find(result => result.name === 'rust')?.platforms
  if (platforms) lines.push(...rustPlatforms(platforms))
  lines.push('## Source files', '', ...header)
  for (const file of summary.files) {
    lines.push(row('`' + file.path + '`', {
      covered: file.covered, lines: file.newLines, unmapped: file.unmapped.length,
    }))
  }
  lines.push('', 'See [the full report](summary.json) for line numbers, source digests and target evidence.', '')
  writeFileSync('coverage/summary.md', lines.join('\n'))
}
