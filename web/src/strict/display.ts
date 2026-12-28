import { encodeValue } from '../cbor.ts'
import type { ElementSpec } from './document.ts'
import { isColor } from './style.ts'

export type Drawing = ['clear'] | ['rect' | 'line', number, number, number, number, string]
export type Change = ['set', string, number | string] | ['draw', string, Drawing[]]
export type Control = { id: string, phase: 'click' } | {
  id: string
  phase: 'start' | 'input' | 'end'
  value: number
}

type Surface = Map<string, ElementSpec>
type Pending = Map<string, { bytes: number, change: Change }>
type Stage = (settle: (accepted: boolean) => void) => void
const MAX_CHANGES = 64
const MAX_BYTES = 256 * 1024

function targets(surface: ElementSpec[], map: Surface): Surface {
  for (const element of surface) {
    if ('id' in element) map.set(element.id, element)
    if (element.tag === 'section') targets(element.children, map)
  }
  return map
}

function validDrawing(command: unknown, width: number, height: number) {
  if (!Array.isArray(command)) return false
  const [op, x, y, a, b, color] = command
  if (op === 'clear') return command.length === 1
  if (command.length !== 6 || !isColor(color)) return false
  const inside = (n: unknown, maximum: number) =>
    typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= maximum
  if (!inside(x, width) || !inside(y, height) || !inside(a, width) || !inside(b, height)) return false
  return op === 'line' || (op === 'rect' && x + a <= width && y + b <= height)
}

function validValue(element: ElementSpec, value: unknown) {
  if (element.tag === 'output') return typeof value === 'string' && value.length <= 256
  return element.tag === 'input' && typeof value === 'number' && value >= element.min && value <= element.max
}

function validChange(surface: Surface, change: unknown): change is Change {
  if (!Array.isArray(change) || change.length !== 3) return false
  const [op, id, value] = change
  const element = surface.get(id)
  if (!element) return false
  if (op === 'set') return validValue(element, value)
  return op === 'draw' && element.tag === 'canvas' && Array.isArray(value) && value.length <= 256
    && value.every(command => validDrawing(command, element.width, element.height))
}

function validControl(surface: Surface, event: unknown): event is Control {
  if (!event || typeof event !== 'object' || !('id' in event) || typeof event.id !== 'string'
    || !('phase' in event)) return false
  const element = surface.get(event.id)
  const count = Object.keys(event).length
  if (event.phase === 'click') return count === 2 && element?.tag === 'button'
  return count === 3 && element?.tag === 'input' && 'value' in event && validValue(element, event.value)
    && (event.phase === 'start' || event.phase === 'input' || event.phase === 'end')
}

function checkBudget(count: number, bytes: number) {
  if (count > MAX_CHANGES || bytes > MAX_BYTES) throw new Error('FLOW display budget exceeded')
}

function checkedChanges(surface: Surface, changes: unknown[]) {
  if (changes.length > MAX_CHANGES) throw new Error('Too many FLOW display changes')
  const updates: Pending = new Map()
  let total = 0
  let retained = 0
  for (const change of changes) {
    if (!validChange(surface, change)) throw new Error('Invalid FLOW surface change')
    const id = change[1]
    const bytes = encodeValue(change).length
    total += bytes
    checkBudget(changes.length, total)
    retained += bytes - (updates.get(id)?.bytes ?? 0)
    updates.set(id, { bytes, change })
  }
  return { updates, retained }
}

/** Pending receipts and the next paint share one hard storage limit. */
function presentation(surface: Surface, port: MessagePort) {
  let next: Pending = new Map()
  let painting = false
  let queued = 0
  let heldBytes = 0
  let heldCount = 0
  let sequence = 0
  // A later control or result can already have painted before a receipt.
  // Only surface ids can enter this table. It retains no guest payload.
  const latest = new Map<string, number>()

  function flush() {
    if (painting || !next.size) return
    painting = true
    port.postMessage(Array.from(next.values(), item => item.change))
    next.clear()
    queued = 0
  }

  function commit(updates: Pending, order: number) {
    const pending = new Map(next)
    let size = queued
    for (const [id, item] of updates) {
      if ((latest.get(id) ?? 0) > order) continue
      size += item.bytes - (pending.get(id)?.bytes ?? 0)
      pending.set(id, item)
    }
    // With no paint in flight the validated callback goes directly into that
    // separate slot. No committed packet is retained in the waiting queue.
    if (painting) checkBudget(heldCount + pending.size, heldBytes + size)
    for (const id of updates.keys()) latest.set(id, Math.max(order, latest.get(id) ?? 0))
    next = pending
    queued = size
    flush()
  }

  function present(changes: unknown[], stage?: Stage) {
    if (!changes.length) return
    const { updates, retained } = checkedChanges(surface, changes)
    const order = ++sequence
    if (!stage) return commit(updates, order)
    checkBudget(heldCount + next.size + updates.size, heldBytes + queued + retained)
    heldBytes += retained
    heldCount += updates.size
    let pending = true
    function settle(accepted: boolean) {
      if (!pending) return
      pending = false
      heldBytes -= retained
      heldCount -= updates.size
      if (accepted) commit(updates, order)
    }
    try {
      stage(settle)
    } catch (error) {
      settle(false)
      throw error
    }
  }

  function drawn() {
    if (!painting) return false
    painting = false
    flush()
    return true
  }

  return { present, drawn }
}

/** At most one packet awaits paint. Retain only the newest committed value per id. */
export function connectDisplay(
  elements: ElementSpec[], port: MessagePort, onControl: (event: Control) => void, fail: () => void,
) {
  const surface = targets(elements, new Map())
  const { present, drawn } = presentation(surface, port)
  port.onmessageerror = fail
  port.onmessage = ({ data, ports }: MessageEvent<unknown>) => {
    if (ports.length) {
      for (const delegated of ports) delegated.close()
      fail()
    } else if (data === 'drawn') {
      if (!drawn()) fail()
    } else if (validControl(surface, data)) {
      try {
        onControl(data)
        port.postMessage('handled')
      } catch {
        fail()
      }
    } else fail()
  }

  return present
}
