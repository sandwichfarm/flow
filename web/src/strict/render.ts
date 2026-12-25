import type { ElementSpec, StrictDocument } from './document.ts'
import type { Change, Control, Drawing } from './display.ts'

type Send = (event: Control) => void
type Apply = (change: Change) => void

function paint(ctx: CanvasRenderingContext2D, operations: Drawing[]) {
  const clear = () => ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
  clear()
  for (const [op, x, y, a, b, color] of operations) {
    if (op === 'clear') {
      clear()
    } else if (op === 'rect') {
      ctx.fillStyle = color
      ctx.fillRect(x, y, a, b)
    } else {
      ctx.strokeStyle = color
      ctx.beginPath()
      ctx.moveTo(x, y)
      ctx.lineTo(a, b)
      ctx.stroke()
    }
  }
}

function slider(spec: Extract<ElementSpec, { tag: 'input' }>, send: Send) {
  const input = document.createElement('input')
  input.type = 'range'
  input.min = String(spec.min)
  input.max = String(spec.max)
  input.step = String(spec.step)
  input.valueAsNumber = spec.value
  let changing = false
  const emit = (phase: 'start' | 'input' | 'end') => {
    send({ id: spec.id, phase, value: input.valueAsNumber })
  }
  const start = () => {
    if (!changing) emit('start')
    changing = true
  }
  const end = () => {
    if (changing) emit('end')
    changing = false
  }
  input.onpointerdown = start
  input.onchange = input.onpointercancel = input.onpointerup = input.onblur = end
  input.oninput = () => {
    start()
    emit('input')
  }
  return input
}

function create(spec: ElementSpec, send: Send, handlers: Map<string, Apply>): HTMLElement {
  if (spec.tag === 'section') {
    const section = document.createElement('section')
    for (const child of spec.children) section.append(createStyled(child, send, handlers))
    return section
  }
  if (spec.tag === 'canvas') {
    const canvas = document.createElement('canvas')
    canvas.width = spec.width
    canvas.height = spec.height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('FLOW drawing unavailable')
    handlers.set(spec.id, change => {
      if (change[0] === 'draw') paint(context, change[2])
    })
    return canvas
  }
  if (spec.tag === 'input') {
    const input = slider(spec, send)
    handlers.set(spec.id, change => { input.value = String(change[2]) })
    return input
  }
  const element = document.createElement(spec.tag)
  if (spec.tag === 'label') element.setAttribute('for', 'flow-' + spec.target)
  if (spec.tag === 'button') element.onclick = () => send({ id: spec.id, phase: 'click' })
  if (spec.tag === 'output') handlers.set(spec.id, change => { element.textContent = String(change[2]) })
  element.textContent = spec.text
  return element
}

function createStyled(spec: ElementSpec, send: Send, handlers: Map<string, Apply>) {
  const element = create(spec, send, handlers)
  if ('id' in spec) element.id = 'flow-' + spec.id
  for (const [property, value] of spec.style) element.style.setProperty(property, value)
  return element
}

function inputQueue(port: MessagePort) {
  const queue: Control[] = []
  let waiting = false
  function flush() {
    if (waiting || !queue.length) return
    waiting = true
    port.postMessage(queue.shift())
  }
  return {
    send(event: Control) {
      const last = queue.at(-1)
      if (last?.id === event.id && last.phase === 'input' && event.phase === 'input') queue.pop()
      if (queue.length >= 32) throw new Error('FLOW input queue full')
      queue.push(event)
      flush()
    },
    acknowledge() {
      waiting = false
      flush()
    },
  }
}

/** Only the validated model reaches this trusted, opaque frame. */
export function renderStrictDocument(model: StrictDocument, port: MessagePort): void {
  const handlers = new Map<string, Apply>()
  const queue = inputQueue(port)
  document.title = model.title
  for (const spec of model.surface) document.body.append(createStyled(spec, queue.send, handlers))
  port.onmessage = ({ data }: MessageEvent<Change[] | 'handled'>) => {
    if (data === 'handled') return queue.acknowledge()
    requestAnimationFrame(() => {
      for (const change of data) handlers.get(change[1])!(change)
      port.postMessage('drawn')
    })
  }
}
