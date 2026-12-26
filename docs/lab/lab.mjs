import gain from '../../examples/gain.html'
import histogram from '../../examples/histogram/index.html'
import compiled from './histogram.wasm'
import { dispatch } from './dispatch.mjs'
import { request, inspect, trace, preview } from './tone.mjs'

const element = id => document.getElementById(id)
const source = element('source')
const status = element('status')
const player = element('player')
const examples = { gain, histogram }
const drafts = { ...examples }
let selected = 'gain'

function clearResult() {
  if (player.src) {
    player.pause()
    URL.revokeObjectURL(player.src)
    player.removeAttribute('src')
    player.load()
  }
  element('preview').hidden = true
  element('counts').hidden = true
  element('output-line').removeAttribute('points')
  element('peak').textContent = 'Output —'
  status.textContent = 'Ready to run locally.'
  status.classList.remove('error')
}

function select(name) {
  selected = name
  const audio = name === 'gain'
  source.value = drafts[name]
  element('filename').textContent = audio ? 'gain.html' : 'histogram.html'
  element('heading').textContent = audio ? 'Stereo gain' : 'Byte histogram'
  element('audio-settings').hidden = !audio
  element('byte-settings').hidden = audio
  element('scope').hidden = !audio
  element('run').textContent = audio ? 'Run HTML' : 'Compare HTML and Wasm'
  clearResult()
}

async function renderTone() {
  const block = request(element('gain').valueAsNumber)
  const data = await dispatch(source.value, 'wubl.audio/1', block)
  const output = inspect(data)
  element('output-line').setAttribute('points', trace(output.samples))
  element('peak').textContent = `Output peak ${output.peak.toFixed(3)}`
  player.src = URL.createObjectURL(preview(output))
  element('preview').hidden = false
  status.textContent = 'Received 512 frames · 4,096 bytes.'
}

async function compare() {
  const values = element('bytes').value.trim().split(/\s+/)
  if (values.some(value => !/^\d{1,3}$/.test(value) || Number(value) > 255)) {
    throw Error('Use whole decimal bytes between 0 and 255.')
  }
  const block = { start: 0, count: values.length, input: Uint8Array.from(values), outputBytes: 1024 }
  const expected = new Uint32Array(256)
  for (const byte of block.input) expected[byte]++
  const first = await dispatch(source.value, 'flow.histogram/1', block)
  // The first reader borrows the pixels. Only the final reader may detach them.
  const second = await dispatch(compiled, 'flow.histogram/1', { ...block, moveInput: true })
  const bins = new DataView(first.buffer, first.byteOffset, first.byteLength)
  const correct = expected.every((value, i) => value === bins.getUint32(i * 4, true))
  if (!correct || !first.every((byte, i) => byte === second[i])) {
    throw Error('The counters differ from one another or the input. Check the process callback.')
  }
  const counts = []
  for (let bin = 0; bin < 256; bin++) {
    const n = bins.getUint32(bin * 4, true)
    if (n) counts.push(`${String(bin).padStart(3)}  ×  ${n}`)
  }
  element('bins').textContent = counts.join('\n')
  element('counts').hidden = false
  status.textContent = 'All 1,024 bytes match across both guests.'
}

function setBusy(busy) {
  for (const id of ['project', 'run', 'reset', 'gain', 'bytes']) element(id).disabled = busy
  source.readOnly = busy
}

element('run').onclick = async () => {
  setBusy(true)
  clearResult()
  status.textContent = 'Opening a fresh session…'
  try {
    if (selected === 'gain') await renderTone()
    else await compare()
  } catch (reason) {
    status.classList.add('error')
    status.textContent = `Stopped. ${String(reason).slice(0, 360)}`
  } finally {
    setBusy(false)
  }
}

element('project').onchange = event => {
  drafts[selected] = source.value
  select(event.target.value)
}
element('reset').onclick = () => {
  source.value = examples[selected]
  clearResult()
}
element('gain').oninput = event => {
  element('factor').value = `${event.target.valueAsNumber.toFixed(2)}×`
  clearResult()
}
element('bytes').oninput = source.oninput = clearResult
element('input-line').setAttribute('points', trace())
select(document.querySelector('input[name=example]:checked').value)
setBusy(false)
