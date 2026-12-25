import { decodeValue, encodeValue } from './cbor.ts'
import { GuestEndpoint, GuestFault } from './executor.ts'
import { ownFields, readDescription } from './negotiation.ts'
import type { Callbacks, Description, FlowAPI } from './types.ts'

function validHooks(hooks: object): hooks is Callbacks {
  return Object.hasOwn(hooks, 'process') && Object.values(hooks).every((fn: unknown) =>
    typeof fn === 'function' && Object.getPrototypeOf(fn) === Function.prototype)
}

function registration(description: Description, callbacks: Callbacks) {
  // Snapshot before Open so later guest changes cannot alter the accepted identity.
  const snapshot = readDescription(decodeValue(encodeValue(description)))
  const hooks = ownFields(callbacks, ['open', 'process', 'signal', 'close'])
  if (!validHooks(hooks)) throw new TypeError('Invalid FLOW callbacks')
  return { snapshot, ...hooks }
}

/** Install only in the trusted bootstrap. The returned facade grants no access to the port. */
export function installGuest(port: MessagePort, onClosed?: (reason: string) => void): FlowAPI {
  return installControlledGuest(port, onClosed).api
}

/** The trusted renderer retains control. Only api may cross the guest boundary. */
export function installControlledGuest(port: MessagePort, onClosed?: (reason: string) => void) {
  const endpoint = new GuestEndpoint(port, onClosed)

  function synchronous(value: unknown) {
    if (value instanceof Promise) {
      // Observe a possible later rejection as part of the same terminal failure.
      void value.catch(() => endpoint.fail('async-callback'))
      throw new GuestFault('async-callback')
    }
    return value
  }

  function action(value: unknown) {
    if (synchronous(value) !== undefined) throw new GuestFault('invalid-return')
  }

  function define(description: Description, callbacks: Callbacks) {
    let guest: ReturnType<typeof registration>
    try {
      guest = registration(description, callbacks)
    } catch (error) {
      endpoint.fail('invalid-definition')
      throw error
    }
    const { snapshot, open, process, signal, close } = guest
    endpoint.define({
      open(offer) {
        const { profile, capacity, maxBytes } = offer
        if (snapshot.profile !== profile) throw new GuestFault('unsupported-profile')
        action(open?.(offer))
        return { profile, capacity, maxBytes, minor: 0, description: snapshot }
      },
      process(work) {
        const { start, count, meta } = work
        // A wire subarray would expose private ordinals through its backing store.
        const input = work.input?.slice() ?? new Uint8Array(0)
        const output = new Uint8Array(work.outputBytes)
        const result = synchronous(process({ start, count, input, output, meta }))
        return { data: output, meta: result }
      },
      signal(meta, data) {
        action(signal?.(meta, data?.slice()))
      },
      close() {
        action(close?.())
      },
    })
  }

  const api = Object.freeze({ define, signal: endpoint.signal })
  const control = (callback: () => void) => endpoint.control(() => action(callback()))
  return { api, control }
}
