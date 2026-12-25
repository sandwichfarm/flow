import assert from 'node:assert/strict'
import { once } from 'node:events'
import test, { type TestContext } from 'node:test'
import { parseStrictDocument } from '../src/strict.ts'
import { connectDisplay, type Control } from '../src/strict/display.ts'

const template = [
  '<section><span>Meter</span><output id="text"></output><button id="reset">Reset</button>',
  '<input type="range" id="amount" min="0" max="2" step="1" value="0">',
  '<canvas id="scope" width="100" height="100"></canvas></section>',
].join('')

function display(t: TestContext, options: { template?: string, control?: (event: Control) => void } = {}) {
  const { surface } = parseStrictDocument('<title>M</title><template>' +
    (options.template ?? template) + '</template><script type="application/flow">x</script>')
  const { port1, port2 } = new MessageChannel()
  t.after(() => {
    port1.close()
    port2.close()
  })
  let stop: () => void
  const failed = new Promise<void>(resolve => { stop = resolve })
  const events: Control[] = []
  const show = connectDisplay(surface, port1, options.control ?? (event => events.push(event)), () => stop())
  return {
    failed, events, show,
    send: (msg: unknown, transfer: MessagePort[] = []) => port2.postMessage(msg, transfer),
    receive: async () => (await once(port2, 'message'))[0],
  }
}

test('one frame in flight, then the latest change per target', async t => {
  const pair = display(t)
  const initial = [['set', 'amount', 1]]
  pair.show(initial)
  assert.deepEqual(await pair.receive(), initial)
  const draw = ['draw', 'scope', [['clear'], ['rect', 50, 50, 50, 50, '#abc'], ['line', 50, 50, 100, 100, '#eeeeee']]]
  pair.show([['set', 'amount', 0], ['set', 'text', 'first']])
  pair.show([['set', 'text', 'last'], draw])
  assert.throws(() => pair.show([['set', 'text', 'never'], ['set', 'missing', 'invalid']]))
  pair.send('drawn')
  assert.deepEqual(await pair.receive(), [['set', 'amount', 0], ['set', 'text', 'last'], draw])
  pair.send('drawn')
  pair.send('drawn')
  await pair.failed
})

test('only gestures on matching controls reach the callback', async t => {
  const pair = display(t)
  const events = [
    { id: 'amount', phase: 'start', value: 0 },
    { id: 'amount', phase: 'input', value: 1 },
    { id: 'amount', phase: 'end', value: 2 },
    { id: 'reset', phase: 'click' },
  ]
  for (const event of events) {
    pair.send(event)
    assert.equal(await pair.receive(), 'handled')
  }
  assert.deepEqual(pair.events, events)
  for (const event of [null, {}, { id: 'reset', phase: 'input' }, { id: 'text', phase: 'click' },
    { id: 'amount', phase: 'input', value: 3 }, { id: 'amount', phase: 'other', value: 1 }]) {
    const invalid = display(t)
    invalid.send(event)
    await invalid.failed
    assert.deepEqual(invalid.events, [])
  }
  const broken = display(t, { control() { throw new Error('Processor stopped') } })
  broken.send(events[0])
  await broken.failed
  const extra = display(t)
  const { port1, port2 } = new MessageChannel()
  const closed = once(port2, 'close')
  extra.send(events[0], [port1])
  await Promise.all([closed, extra.failed])
  assert.deepEqual(extra.events, [])
})

test('display commands have exact arity, colors, coordinate, text and traffic limits', t => {
  const { show } = display(t)
  show([])
  assert.throws(() => show(Array(65).fill(['set', 'text', ''])), /Too many/)
  for (const change of [
    null, ['set'], ['set', 'missing', 0], ['set', 'text', 1], ['set', 'text', 'x'.repeat(257)],
    ['set', 'amount', Infinity], ['set', 'amount', -1], ['set', 'amount', 3],
    ['set', 'reset', 'click'], ['set', 'scope', []], ['draw', 'text', []],
    ['draw', 'scope', Array(257).fill(['clear'])], ['draw', 'scope', null],
  ]) assert.throws(() => show([change]), /Invalid FLOW/)
  for (const op of [
    {}, ['clear', 0], ['line', 0, 0, 1, 1], ['line', 0, 0, 1, 1, 'red'],
    ['image', 0, 0, 1, 1, '#fff'], ['rect', 99, 99, 2, 1, '#fff'],
    ['line', 1.5, 0, 1, 1, '#fff'], ['line', 0, 0, 1, -1, '#fff'],
    ['line', 0, 0, 1, 101, '#fff'], ['rect', 1, 1, 1, 1, 'url(x)'],
  ]) assert.throws(() => show([['draw', 'scope', [op]]]), /Invalid FLOW/)
  const rect = ['rect', 10, 10, 90, 90, '#abcdef']
  assert.throws(() => show(Array(64).fill(['draw', 'scope', Array(256).fill(rect)])), /budget/)
  const ids = Array.from({ length: 65 }, (_, i) => 'x' + i)
  const full = display(t, { template: ids.map(id => '<output id="' + id + '"></output>').join('') })
  full.show([['set', 'x0', 'a']])
  for (const id of ids.slice(0, -1)) full.show([['set', id, id]])
  assert.throws(() => full.show([['set', 'x64', 'last']]), /budget/)
})
