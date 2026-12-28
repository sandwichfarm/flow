import assert from 'node:assert/strict'
import test from 'node:test'
import { encodeValue } from '../src/cbor.ts'
import { Op } from '../src/types.ts'
import { asExecutor, checkLength, MAILBOX_LIMIT, type Processor } from '../src/wasm/mailbox.ts'

const descriptor = { name: 'Probe', role: 'analysis', profile: 'lab/1' }
const ready = { profile: 'lab/1', minor: 0, capacity: 2, maxBytes: 65536 }
const offer = { ...ready, rate: 1 }

function fixture(call: Processor['call'], maxBytes = ready.maxBytes) {
  const terminal: string[] = []
  const processor = { call, maxBytes }
  const guest = asExecutor(processor, descriptor, reason => terminal.push(reason))
  return { guest, terminal }
}

function hex(text: string) {
  return new Uint8Array(Buffer.from(text.replaceAll(' ', ''), 'hex'))
}

test('Open and Work match independently written bytes, with no wire generation or ordinal', () => {
  const writes: [number, Uint8Array][] = []
  const { guest, terminal } = fixture((op, bytes) => {
    writes.push([op, bytes])
    if (op === Op.Open) return encodeValue({ ...ready, description: descriptor })
    if (op === Op.Work && writes.length === 2) return hex('05 01')
    return new Uint8Array()
  })
  assert.deepEqual(guest.open(offer), { ...ready, description: descriptor })
  const input = hex('00 09 08 07 ff').subarray(1, 4)
  const block = { start: 0x1_ffeeddaa, count: 0x199, input, outputBytes: 2, meta: 'hey' }
  assert.deepEqual(guest.process(block), { data: hex('05 01') })
  guest.process({ start: 0, count: 1, outputBytes: 0 })
  guest.close('closed')
  assert.deepEqual(terminal, ['closed'])
  assert.deepEqual(writes, [
    [1, hex('a5 6472617465 01 656d696e6f72 00 6770726f66696c65 656c61622f31 ' +
      '686361706163697479 02 686d61784279746573 1a00010000')],
    [3, hex('aaddeeff01000000 99010000 04000000 03000000 02000000 6368657900000000 090807')],
    [3, hex('0000000000000000 01000000 00000000 00000000 00000000')],
    [9, new Uint8Array()],
  ])
})

test('Signals align data from byte zero, preserve subarray boundaries and allow silence', () => {
  const writes: Uint8Array[] = []
  const { guest } = fixture((op, bytes) => {
    assert.equal(op, Op.Signal)
    writes.push(bytes)
    if (writes.length === 3) return new Uint8Array()
    const result = new Uint8Array(bytes.length + 2).fill(255)
    result.set(bytes, 1)
    return result.subarray(1, -1)
  })
  assert.deepEqual(guest.signal('ping', hex('de ad')), { meta: 'ping', data: hex('de ad') })
  assert.deepEqual(guest.signal(false), { meta: false, data: undefined })
  assert.equal(guest.signal(null), undefined)
  assert.deepEqual(writes, [
    hex('05000000 6470696e67 00000000000000 dead'),
    hex('01000000 f4 000000'),
    hex('01000000 f6 000000'),
  ])
})

test('Malformed Signal lengths, nonzero padding and invalid metadata cannot reach a host', () => {
  for (const bad of ['00', '00000000', 'ffffffff', '01000000 f6', '01000000 f6 000100', '01000000 ff 000000']) {
    const { guest } = fixture(() => hex(bad))
    assert.throws(() => guest.signal('ping'), /invalid-signal|Invalid FLOW metadata/)
  }
})

test('Reject incompatible setup before work or reinterpretation of identity', () => {
  const launch = () => encodeValue(ready)
  const { guest } = fixture(launch)
  assert.deepEqual(guest.open(offer), ready)
  assert.throws(() => guest.open({ ...offer, profile: 'other/1' }), /profile-mismatch/)
  assert.throws(() => fixture(launch, ready.maxBytes - 1).guest.open(offer), /insufficient-space/)
  for (const change of [{ role: 'other' }, { name: 'Wrong' }]) {
    const description = { ...descriptor, ...change }
    const { guest } = fixture(() => encodeValue({ ...ready, description }))
    assert.throws(() => guest.open(offer), /descriptor-mismatch/)
  }
  assert.throws(() => guest.process({ start: 0, count: 1, outputBytes: 1 }), /invalid-length/)
})

test('Close is best effort, never reenters a failed instance and forbids a response', () => {
  const bad = fixture(() => hex('00'))
  bad.guest.close('closed')
  assert.deepEqual(bad.terminal, ['invalid-length'])
  const trap = fixture(() => { throw new WebAssembly.RuntimeError('unreachable') })
  trap.guest.close('closed')
  assert.deepEqual(trap.terminal, ['trap'])
  const failed = fixture(() => assert.fail('Reentered a failed processor'))
  failed.guest.close('exhaustion')
  assert.deepEqual(failed.terminal, ['exhaustion'])
})

test('Only host metering can issue interpreter status codes', () => {
  assert.equal(checkLength(MAILBOX_LIMIT, MAILBOX_LIMIT), MAILBOX_LIMIT)
  assert.throws(() => checkLength(MAILBOX_LIMIT + 1, MAILBOX_LIMIT), /invalid-length/)
  const errors = ['unsupported-configuration', 'invalid-input', 'insufficient-space', 'processor-error',
    'invalid-module', 'invalid-region', 'trap', 'exhaustion', 'invalid-state']
  for (const [index, code] of errors.entries()) {
    assert.throws(() => checkLength(-1 - index, 0, true), new RegExp(code))
    assert.throws(() => checkLength(-1 - index, 0), new RegExp(index < 4 ? code : 'unknown-status'))
  }
  assert.throws(() => checkLength(-10, 0, true), /unknown-status/)
})
