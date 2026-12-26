const descriptor = Object.getOwnPropertyDescriptor
const parent = Object.getPrototypeOf

/** Install in a new, application-reviewed realm before loading any authored code. */
export function hideCurrentEvent(scope: object): void {
  for (let target: object | null = scope; target; target = parent(target)) {
    if (descriptor(target, 'event') && !Reflect.deleteProperty(target, 'event')) {
      throw new Error('Cannot remove the current event accessor')
    }
  }
  Object.defineProperty(scope, 'event', { value: undefined, configurable: false, writable: false })
  const field = descriptor(scope, 'event')
  if (!field || field.get || field.configurable || field.writable || Reflect.get(scope, 'event') !== undefined) {
    throw new Error('The current event is still visible')
  }
  for (let target = parent(scope); target; target = parent(target)) {
    if (descriptor(target, 'event')) throw new Error('Inherited current event accessor')
  }
}

/** Deferred callbacks must run in another task, after the private event has unwound. */
export function currentEvent(scope: object): () => unknown {
  for (let target: object | null = scope; target; target = parent(target)) {
    const field = descriptor(target, 'event')
    if (field) return field.get?.bind(scope) ?? (() => field.value)
  }
  return () => undefined
}
