import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function recorder() {
  const hits = new Set()
  const directory = join(process.env.FLOW_COVERAGE, 'profiles')
  process.once('exit', () => {
    if (hits.size) writeFileSync(join(directory, randomUUID() + '.json'), JSON.stringify([...hits]))
  })
  return (realm, id, line) => hits.add([realm, id, line].join('|'))
}
