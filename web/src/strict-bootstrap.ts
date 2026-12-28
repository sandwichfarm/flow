import { restrictGlobals } from './iframe-guard.ts'
import { startSupervisor } from './iframe-supervisor.ts'

restrictGlobals()
const data = document.currentScript!.getAttribute('data-document')!
startSupervisor(JSON.parse(decodeURIComponent(data)))
