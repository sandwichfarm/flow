import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { parseStrictDocument } from '../src/strict.ts'

const script = '<script type="application/flow">if (1 < 2) flow.define({}, {})</script>'
const template = (body: string) => '<title>A</title><template>' + body + '</template>' + script
const slider = '<input id="a" type="range" min="-1" max="1" value="0" step="0.5">'

test('one file parses off the Web, without executing or resolving resources', async () => {
  const file = await readFile(new URL('../../examples/gain.html', import.meta.url), 'utf8')
  const model = parseStrictDocument(file)
  assert.equal(model.title, 'Gain')
  assert.deepEqual(model, structuredClone(model))
  assert.match(model.source, /window\.flow\.define/)
  assert.deepEqual(parseStrictDocument('  <!DOCTYPE html>\r\n<title>粒 🎛</title>\n' + script), {
    title: '粒 🎛', surface: [], source: 'if (1 < 2) flow.define({}, {})',
  })
})

test('labels bind forwards, inline styles have finite tokens, canvas area is shared', () => {
  const body = [
    '<section style="color: #0af; background-color:#030303; font-size:12px;gap:8px; " >',
    '<label for="a">Amount</label>', slider,
    '<button id="submit">Set</button><output id="text"></output>',
    '<span>Offset</span></section>',
    '<canvas id="scope" width="1024" height="256"></canvas>',
  ].join('\n')
  const { surface } = parseStrictDocument(template(body))
  assert.deepEqual(surface[0]?.style, [
    ['color', '#0af'], ['background-color', '#030303'], ['font-size', '12px'], ['gap', '8px'],
  ])
  assert.deepEqual(surface[1], { tag: 'canvas', id: 'scope', width: 1024, height: 256, style: [] })
  assert.throws(() => parseStrictDocument(template(body + '<canvas id="b" width="1" height="1"></canvas>')))
})

test('ambiguous and executable markup fails before any browser sees a tag', () => {
  for (const text of [
    '', script, '<title></title>' + script, '<title>A&amp;B</title>' + script,
    '<title>' + 'a'.repeat(129) + '</title>' + script,
    '<title>\ud800</title>' + script, '<title>\0</title>' + script,
    '<title>first</title><title>second</title>' + script,
    '<title>A</title><script>window.flow.define({})</script>',
    '<title>A</title><script type="application/flow" src="x"></script>',
    '<title>A</title>' + script.slice(0, -1), '<title>A</title>' + script + script,
    '<title>A</title>' + script + '<img src="https://invalid.invalid">',
    ...['', ' ', '<!--', '<script', '</SCRIPT >', '</ScRiPt/>', 'a\u0001b'].map(source =>
      '<title>A</title><script type="application/flow">' + source + '</script>'),
    'a'.repeat(1024 ** 2 + 1), '<title>A</title>' + script + '訊'.repeat(350000),
  ]) assert.throws(() => parseStrictDocument(text), /Invalid FLOW document/)
})

test('templates reject unknown attributes, nesting, resource hints and mutable CSS', () => {
  for (const body of [
    '<script type="application/flow">x</script>', '<img id="a" src="data:,">',
    '<link rel="dns-prefetch" href="//invalid.invalid">', '<style>*{color:red}</style>',
    '<iframe id="evil"></iframe>', '<svg id="a"></svg>', '<span><b>nested</b></span>',
    '<button id="x" onclick="alert(1)">Go</button>', '<span>oops</label>',
    '<button id="a" id="b">Go</button>', '<output id="a b"></output>',
    '<label for="missing">Name</label>', '<label for="x">Name</label><output id="x"></output>',
    '<span style="color:red"></span>', '<span style="padding:257px"></span>',
    '<span style="padding:1px:2px"></span>', '<span style="gap:1px;gap:0"></span>',
    '<section style="display:inline;cursor:url(https://invalid.invalid)"></section>',
    '<span style="background-color:url(https://invalid.invalid)"></span>',
    '<span style="color:var(--text)"></span>', '<span style="color:#fff!important"></span>',
    '<span style="color:&#35;abc"></span>', '<span style="display:fl\\65x"></span>',
    '<canvas id="x" width="1.5" height="1"></canvas>',
    '<canvas id="x" width="0" height="2"></canvas>',
    '<canvas id="x" width="1025" height="1"></canvas>',
    '<canvas id="x" width="10" height="10">raw</canvas>',
    '<span>' + 'x'.repeat(257) + '</span>', '<span></span>'.repeat(129),
    '<section>'.repeat(9) + '</section>'.repeat(9),
    slider + slider, slider.replace('range', 'url'), slider.replace('0.5', '0'),
    slider.replace('-1', '1'), slider.replace('0.5', '3'), slider.replace('0.5', '1e-1'),
    slider.replace('value="0"', 'value="2"'), slider.replace('id="a"', "id='a'"),
  ]) assert.throws(() => parseStrictDocument(template(body)), /FLOW/, body)
})
