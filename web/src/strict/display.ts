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

/** At most one packet awaits paint. Retain only the newest pending value per id. */
export function connectDisplay(
  elements: ElementSpec[], port: MessagePort, onControl: (event: Control) => void, fail: () => void,
) {
  const surface = targets(elements, new Map())
  let next = new Map<string, { bytes: number, change: Change }>()
  let painting = false
  let queued = 0

  function flush() {
    if (painting || !next.size) return
    painting = true
    port.postMessage(Array.from(next.values(), item => item.change))
    next.clear()
    queued = 0
  }

  port.onmessageerror = fail
  port.onmessage = ({ data, ports }: MessageEvent<unknown>) => {
    if (ports.length) {
      for (const delegated of ports) delegated.close()
      fail()
    } else if (data === 'drawn' && painting) {
      painting = false
      flush()
    } else if (validControl(surface, data)) {
      try {
        onControl(data)
        port.postMessage('handled')
      } catch {
        fail()
      }
    } else fail()
  }

  return (changes: unknown[]) => {
    if (!changes.length) return
    if (changes.length > 64) throw new Error('Too many FLOW display changes')
    const pending = new Map(next)
    let total = 0
    let size = queued
    for (const change of changes) {
      if (!validChange(surface, change)) throw new Error('Invalid FLOW surface change')
      const id = change[1]
      const bytes = encodeValue(change).length
      total += bytes
      size += bytes - (pending.get(id)?.bytes ?? 0)
      pending.set(id, { bytes, change })
      if (pending.size > 64 || Math.max(total, size) > 262144) throw new Error('FLOW display budget exceeded')
    }
    next = pending
    queued = size
    flush()
  }
}
