import { recorder } from '../../scripts/coverage/web-record.mjs'

const record = recorder()
const observed = new WeakSet()

export function collect(page) {
  if (observed.has(page)) return
  observed.add(page)
  page.on('console', message => {
    if (message.type() !== 'debug') return
    const [token, realm, id, line] = message.text().split('|')
    if (token === process.env.FLOW_COVERAGE_TOKEN) record(realm, id, line)
  })
}
