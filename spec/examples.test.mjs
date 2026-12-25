import { deepStrictEqual, equal, rejects, throws } from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInThisContext } from 'node:vm'
import { installGuest } from '../web/src/guest.ts'
import { readDescription, readOffer, readReady, readWork } from '../web/src/negotiation.ts'
import { connect } from '../web/src/session.ts'
import { parseStrictDocument } from '../web/src/strict/document.ts'
import { createInterpreter } from '../web/src/strict/interpreter.ts'
import { Op } from '../web/src/types.ts'
import { asExecutor } from '../web/src/wasm/mailbox.ts'
import { decodeRecord, encodeRecord } from '../web/src/wire.ts'

const source = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const snippets = (path, language) => source(path).split('```' + language + '\n').slice(1)
  .map(block => block.split('\n```')[0])
const fixture = JSON.parse(source('examples.json'))
const layout = JSON.parse(source('layout.json'))
const bytes = hex => Uint8Array.from(Buffer.from(hex, 'hex'))
const record = name => bytes(fixture.records.find(entry => entry.name === name).hex)
const hex = data => Buffer.from(data).toString('hex')
const input = bytes(fixture.work.inputHex)
const results = bytes(fixture.wasm.find(call => call.op === Op.Work).outputHex)

test('literal offers, descriptors and Work bytes in the chapters match the transcript', () => {
  const [offer] = snippets('conformance.md', 'json')
  const [description] = snippets('wasm.md', 'json')
  const [, port] = snippets('wire.md', 'text')
  const [mailbox] = snippets('wasm.md', 'text')
  deepStrictEqual(JSON.parse(offer), fixture.offer)
  equal(description, JSON.stringify({ abi: layout.wasm.abi, ...fixture.ready.description }))
  equal(port.replaceAll(/\s/g, ''), hex(record('Work')))
  equal(mailbox.replaceAll(/\s/g, ''), fixture.wasm.find(call => call.op === Op.Work).inputHex)
})

test('both label schemas and the binding agree on blank text, controls and preserved spacing', () => {
  const setup = JSON.parse(source('metadata.schema.json')).$defs.Description.properties
  const descriptor = JSON.parse(source('descriptor.schema.json')).properties
  const range = (start, end) => Array.from({ length: end - start + 1 }, (_, i) => start + i)
  const blanks = [32, 160, 0x1680, ...range(0x2000, 0x200a), 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff]
  for (const field of ['name', 'role']) {
    deepStrictEqual(setup[field], descriptor[field])
    const visible = new RegExp(setup[field].pattern, 'u')
    const forbidden = new RegExp(setup[field].not.pattern, 'u')
    function check(text, accepted) {
      equal(visible.test(text) && !forbidden.test(text), accepted)
      const description = { ...fixture.ready.description, [field]: text }
      if (accepted) equal(readDescription(description)[field], text)
      else throws(() => readDescription(description))
    }
    for (const code of blanks) {
      const space = String.fromCodePoint(code)
      check(' ' + space, false)
      check(space + 'x' + space, true)
    }
    for (const code of [...range(0, 31), ...range(127, 159)]) check('x' + String.fromCodePoint(code), false)
    check('\u180e', true)
    check('\u200b', true)
  }
})

function prefix(format, data) {
  const view = Buffer.from(data)
  let position = 0
  const fields = {}
  for (const { name, offset, type } of format.fields) {
    equal(offset, position)
    const width = Number(type.slice(1)) / 8
    fields[name] = width === 8 ? Number(view.readBigUInt64LE(offset)) : view.readUIntLE(offset, width)
    position += width
  }
  equal(position, format.prefixBytes)
  return fields
}

test('published field offsets, command sequence and bytes agree with the wire', () => {
  for (const { op, name } of layout.operations) equal(Op[name], op)
  for (const { name, hex: encoded } of fixture.records) {
    const data = bytes(encoded)
    const fields = prefix(layout.record, data)
    equal(fields.major, layout.major)
    equal(fields.flags, 0)
    equal(fields.op, Op[name])
    equal(fields.generation, fixture.generation)
    const parsed = decodeRecord(data.buffer)
    equal(fields.id, parsed.id)
    equal(fields.start, parsed.start)
    equal(fields.count, parsed.count)
    equal(fields.dataBytes, parsed.data?.length ?? 0)
    const { prefixBytes: size, dataAlignment: unit } = layout.record
    equal(size + Math.ceil(fields.metadataBytes / unit) * unit + fields.dataBytes, data.length)
    equal(hex(encodeRecord(parsed)), encoded)
  }
  deepStrictEqual(readOffer(decodeRecord(record('Open').buffer).meta), fixture.offer)
  deepStrictEqual(readReady(decodeRecord(record('Ready').buffer).meta, fixture.offer), fixture.ready)
  const { start, count, outputBytes } = fixture.work
  const request = readWork(decodeRecord(record('Work').buffer), fixture.ready.maxBytes)
  deepStrictEqual(request, { start, count, input, outputBytes, meta: undefined })
  deepStrictEqual(decodeRecord(record('Result').buffer).data, results)
  for (const item of fixture.negative.filter(item => item.layer === 'record')) {
    throws(() => decodeRecord(bytes(item.hex).buffer))
  }
})

test('the Wasm adapter consumes the independent call transcript', () => {
  const { start, count, outputBytes } = fixture.work
  const binary = op => bytes(fixture.wasm.find(entry => entry.op === op).inputHex)
  deepStrictEqual(prefix(layout.wasm.work, binary(Op.Work)), {
    start, count, metadataBytes: 0, inputBytes: count, outputBytes,
  })
  deepStrictEqual(prefix(layout.wasm.signal, binary(Op.Signal)), { metadataBytes: 5 })
  const pending = fixture.wasm.slice()
  const executor = asExecutor({
    maxBytes: fixture.ready.maxBytes,
    call(op, data) {
      const expected = pending.shift()
      equal(layout.wasm.calls[expected.name], op)
      equal(expected.op, op)
      equal(expected.inputHex, hex(data))
      return bytes(expected.outputHex)
    },
  }, fixture.ready.description, reason => equal(reason, 'closed'))
  deepStrictEqual(executor.open(fixture.offer), fixture.ready)
  deepStrictEqual(executor.process({ start, count, input, outputBytes }).data, results)
  equal(executor.signal('ping').meta, 'ping')
  executor.close('closed')
  equal(pending.length, 0)
  const invalid = fixture.negative.find(item => item.layer === 'mailbox')
  const corrupt = asExecutor({ call: () => bytes(invalid.hex) }, fixture.ready.description)
  throws(() => corrupt.signal('ping'), /invalid-signal/)
})

function histogram(data) {
  equal(data.length, 1024)
  const bins = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const counts = Array.from({ length: 256 }, (_, i) => [i, bins.getUint32(i * 4, true)])
  deepStrictEqual(counts.filter(([, count]) => count > 0), fixture.work.nonzeroBins)
}

test('the published iframe example executes offline and agrees on every bin', async () => {
  const [html, template] = snippets('iframe.md', 'html')
  const controls = html.replace('<script', template + '\n<script')
  equal(parseStrictDocument(controls).surface.length, 1)
  throws(() => parseStrictDocument(controls.replace('<button ', '<button onclick="x" ')))
  const { source: program } = parseStrictDocument(html)
  const guest = await createInterpreter(program)
  try {
    deepStrictEqual(guest.description, fixture.ready.description)
    guest.call({ name: 'open', meta: fixture.offer })
    const { start, count, outputBytes } = fixture.work
    const output = new Uint8Array(outputBytes)
    guest.call({ name: 'process', meta: { start, count }, input, output })
    histogram(output)
    deepStrictEqual(output, results)
    const [, signals] = guest.call({ name: 'signal', meta: 'ping' })
    deepStrictEqual(signals, [['ping']])
    guest.call({ name: 'close' })
  } finally {
    guest.dispose()
  }
  const { change } = fixture.negative.find(item => item.layer === 'profile')
  const wrong = record('Result')
  wrong[change.offset] = change.value
  throws(() => histogram(decodeRecord(wrong.buffer).data))
})

test('the session rejects an echo mismatch and ignores an old generation', { timeout: 5000 }, async t => {
  const { port1, port2 } = new MessageChannel()
  const received = []
  const closed = Promise.withResolvers()
  const session = connect(port1, {
    generation: fixture.generation,
    offer: fixture.offer,
    onReady() {
      session.work({ ...fixture.work, input })
    },
    onResult: value => received.push(value),
    onClosed: closed.resolve,
    onSignal: t.assert.fail,
  })
  t.after(() => {
    session.close()
    port2.close()
  })
  const next = async name => equal(hex((await once(port2, 'message'))[0]), hex(record(name)))
  const transfer = data => port2.postMessage(data.buffer, [data.buffer])
  await next('Open')
  transfer(record('Ready'))
  await next('Work')
  for (const expect of ['ignore', 'fail']) {
    const { change } = fixture.negative.find(item => item.layer === 'pending' && item.expect === expect)
    const changed = record('Result')
    changed[change.offset] = change.value
    transfer(changed)
  }
  equal(await closed.promise, 'invalid-result')
  deepStrictEqual(received, [])
})

test('host walkthrough accepts a valid result, refuses bad totals and disposes both bindings', async () => {
  // Only the checked-in host function runs here. Guest source stays inside its interpreter.
  const [example] = snippets('host.md', 'js')
  const histogram = runInThisContext('(' + example + ')', { filename: 'spec/host.md' })
  const disposed = []
  function launch(valid) {
    function mount() {
      const { port1, port2 } = new MessageChannel()
      const guest = installGuest(port2)
      guest.define(fixture.ready.description, {
        process({ output }) {
          if (valid) output.set(results)
        },
      })
      return {
        port: port1,
        dispose() {
          disposed.push(valid)
          port1.close()
          port2.close()
        },
      }
    }
    return histogram({ mount, connect, generation: fixture.generation, input })
  }
  const counts = await launch(true)
  const nonzero = counts.map((n, i) => [i, n]).filter(([, n]) => n)
  deepStrictEqual(nonzero, fixture.work.nonzeroBins)
  await rejects(launch(false), /session stopped/)
  deepStrictEqual(disposed, [true, false])
})
