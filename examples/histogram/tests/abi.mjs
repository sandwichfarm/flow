// An independent host for the local conformance guests. No FLOW imports.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const fixture = json('../vectors.json')
const bytes = hex => Buffer.from(hex, 'hex')

function attach(instance) {
  const { memory, flow_version, flow_region, flow_call } = instance.exports
  assert.equal(flow_version(), fixture.descriptor.abi)
  const buffer = memory.buffer
  const offsets = [0, 1].map(kind => {
    const region = flow_region(kind)
    assert.equal(Number(region >> 32n), fixture.regionBytes)
    const offset = Number(region & 0xffff_ffffn)
    assert.equal(offset % 8, 0)
    assert.ok(offset + fixture.regionBytes <= buffer.byteLength)
    return offset
  })
  const [input, output] = offsets
  assert.ok(Math.abs(input - output) >= fixture.regionBytes)
  assert.equal(flow_region(2), 0n)
  assert.equal(flow_region(-1), 0n)
  return (op, payload = Buffer.alloc(0), length = payload.length) => {
    assert.ok(payload.length <= fixture.regionBytes)
    Buffer.from(buffer, input, fixture.regionBytes).set(payload)
    const result = Buffer.from(buffer, output, fixture.regionBytes)
    result.fill(0xcc)
    const size = flow_call(op, length)
    assert.equal(memory.buffer, buffer)
    for (const [kind, offset] of offsets.entries()) {
      assert.equal(flow_region(kind), (BigInt(fixture.regionBytes) << 32n) | BigInt(offset))
    }
    if (size < 0) return size
    assert.ok(size <= fixture.regionBytes)
    return Buffer.from(result.subarray(0, size))
  }
}

function run(module, observe, test) {
  const instance = new WebAssembly.Instance(module)
  try {
    test(attach(instance))
  } finally {
    observe?.(instance)
  }
}

function activate(call) {
  assert.deepEqual(call(1, bytes(fixture.openHex)), bytes(fixture.readyHex))
}

function expectBins(result, nonzero) {
  const bins = Buffer.alloc(1024)
  for (const [pixel, n] of nonzero) bins.writeUInt32LE(n, pixel * 4)
  assert.deepEqual(result, bins)
}

function fullBlock(count) {
  const work = Buffer.alloc(24 + count)
  work.writeUInt32LE(count, 8)
  work.writeUInt32LE(count, 16)
  work.writeUInt32LE(1024, 20)
  work.fill(255, 24)
  return work
}

// Runs on both the independent WAT implementation and the Rust SDK guest.
// An optional observer receives each real instance before it is discarded.
export function exercise(module, observe) {
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  const sections = WebAssembly.Module.customSections(module, 'flow.descriptor')
  assert.equal(sections.length, 1)
  assert.deepEqual(JSON.parse(Buffer.from(sections[0]).toString()), fixture.descriptor)
  const example = json('../../../spec/examples.json')
  run(module, observe, call => {
    for (const { op, inputHex, outputHex, name } of example.wasm) {
      assert.deepEqual(call(op, bytes(inputHex)), bytes(outputHex), name)
    }
  })
  for (const invalid of example.negative.filter(item => item.layer === 'mailbox')) {
    run(module, observe, call => {
      activate(call)
      assert.equal(call(5, bytes(invalid.hex)), -2, invalid.test)
    })
  }
  run(module, observe, call => {
    activate(call)
    for (const block of fixture.blocks) {
      const result = call(3, bytes(block.workHex))
      if (block.resultHex) assert.deepEqual(result, bytes(block.resultHex))
      expectBins(result, block.nonzero)
    }
    assert.deepEqual(call(5, bytes(fixture.signal.inputHex)), bytes(fixture.signal.outputHex))
    expectBins(call(3, fullBlock(65536)), [[255, 65536]])
    assert.deepEqual(call(9), Buffer.alloc(0))
    assert.deepEqual(call(9), Buffer.alloc(0))
    assert.equal(call(1, bytes(fixture.openHex)), -2)
  })
  for (const failure of fixture.failures) {
    run(module, observe, call => {
      if (failure.state !== 'new') activate(call)
      if (failure.state === 'closed') assert.deepEqual(call(9), Buffer.alloc(0))
      assert.equal(call(failure.op, bytes(failure.inputHex)), failure.code, failure.name)
      assert.equal(call(3, bytes(fixture.blocks[0].workHex)), -2, failure.name)
    })
  }
  for (const length of [-1, fixture.regionBytes + 1]) {
    run(module, observe, call => {
      activate(call)
      assert.equal(call(3, Buffer.alloc(0), length), -3)
      assert.equal(call(3, bytes(fixture.blocks[0].workHex)), -2)
    })
  }
  run(module, observe, call => {
    activate(call)
    assert.equal(call(3, fullBlock(65537)), -3)
  })
}

// The histogram profile accepts only "ping". The SDK must reject malformed
// CBOR before the profile sees it, distinguishing -2/-3 from unsupported -1.
export function exerciseCodec(module, observe) {
  const { valid, invalid } = json('../../../vectors/cbor.json')
  for (const vector of [...valid, ...invalid]) {
    const metadata = bytes(vector.hex)
    const signal = Buffer.alloc(Math.ceil((metadata.length + 4) / 8) * 8)
    signal.writeUInt32LE(metadata.length)
    signal.set(metadata, 4)
    run(module, observe, call => {
      activate(call)
      const result = call(5, signal)
      if (invalid.includes(vector)) assert.ok(result === -2 || result === -3, vector.name)
      else if (vector.value === 'ping') assert.deepEqual(result, signal)
      else assert.equal(result, -1, vector.name)
    })
  }
}
