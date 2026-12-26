import { installGuest } from './guest.ts'
import { hideCurrentEvent } from './event-guard.ts'
import { guardDocument, onFrameFailure, restrictGlobals, sendPort } from './iframe-guard.ts'

const dispatch = document.currentScript?.getAttribute('data-dispatch') === 'guarded' ? 'guarded' : 'deferred'
restrictGlobals()
guardDocument()
if (dispatch === 'guarded') hideCurrentEvent(window)
const channel = new MessageChannel()
const close = channel.port1.close.bind(channel.port1)
const fail = onFrameFailure(close)
const api = installGuest(channel.port1, fail, dispatch)
Object.defineProperty(window, 'flow', { value: Object.freeze(api) })
sendPort(channel.port2)
