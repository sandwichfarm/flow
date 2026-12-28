import { currentEvent } from './event-guard.ts'

interface Delivery<T> {
  value: T
  bytes: number
  deadline: number
  next?: Delivery<T>
}

/**
 * queueMicrotask can still see window.event in a browser. Use a fresh task and a
 * bounded FIFO for reviewed documents that depend on the legacy event accessor.
 * The event listener never runs guest callbacks, including on malformed traffic.
 */
export function privateDispatch<T>(deliver: (value: T) => void, revoke: () => void, fail: (reason: string) => void) {
  const active = currentEvent(globalThis)
  const now = performance.now.bind(performance)
  const schedule = globalThis.setTimeout.bind(globalThis)
  let head: Delivery<T> | undefined
  let tail: Delivery<T> | undefined
  let bytes = 0
  let count = 0
  let pending = false
  let stopped = false
  let failure: string | undefined

  function stop() {
    stopped = true
    head = tail = undefined
  }

  function wake() {
    if (pending) return
    pending = true
    try {
      schedule(drain, 0)
    } catch {
      // No safe task is available to notify the guest.
      stop()
      revoke()
    }
  }

  function reject(reason: string) {
    if (stopped || failure) return
    failure = reason
    head = tail = undefined
    revoke()
    wake()
  }

  function drain() {
    pending = false
    if (stopped) return
    let safe = false
    try {
      safe = !active()
    } catch {
      // A revoked realm cannot prove that the private event has unwound.
    }
    if (!safe) {
      stop()
      revoke()
      return
    }
    if (failure) return fail(failure)
    for (let i = 0; head && i < 16; i++) {
      if (now() >= head.deadline) return reject('dispatch-timeout')
      const current = head
      head = current.next
      if (!head) tail = undefined
      bytes -= current.bytes
      count--
      deliver(current.value)
    }
    if (head) wake()
  }

  function accept(value: T, size: number) {
    if (stopped || failure) return
    if (count >= 256 || bytes + size > 16 * 1024 * 1024) return reject('dispatch-limit')
    const node = { value, bytes: size, deadline: now() + 1000, next: undefined }
    if (tail) tail.next = node
    else head = node
    tail = node
    count++
    bytes += size
    wake()
  }
  return { accept, reject, stop }
}
