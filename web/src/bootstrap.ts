import { installGuest } from './guest.ts'
import { guardDocument, onFrameFailure, restrictGlobals, sendPort } from './iframe-guard.ts'

restrictGlobals()
guardDocument()
const channel = new MessageChannel()
const close = channel.port1.close.bind(channel.port1)
const fail = onFrameFailure(close)
const api = installGuest(channel.port1, fail)
Object.defineProperty(window, 'flow', { value: Object.freeze(api) })
sendPort(channel.port2)
