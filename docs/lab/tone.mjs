const frames = 512
const rate = 48000
const stride = 8
const tone = new DataView(new ArrayBuffer(frames * stride))

for (let frame = 0; frame < frames; frame++) {
  const sample = Math.sin(frame * Math.PI * 6 / frames) * 0.25
  tone.setFloat32(frame * stride, sample, true)
  tone.setFloat32(frame * stride + 4, sample, true)
}

export function request(value) {
  const events = [{ t: 0, kind: 'param', id: 'gain', value }]
  return {
    start: 0, count: frames, input: new Uint8Array(tone.buffer.slice(0)),
    outputBytes: tone.byteLength, meta: { hasInput: true, events, bpm: 120, playing: true },
  }
}

export function trace(samples = tone) {
  const points = []
  for (let frame = 0; frame < frames; frame++) {
    const sample = samples.getFloat32(frame * stride, true)
    points.push(`${frame},${(88 - 152 * sample).toFixed(2)}`)
  }
  return points.join(' ')
}

export function inspect(data) {
  const samples = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let peak = 0
  for (let i = 0; i < samples.byteLength; i += 4) {
    const sample = Math.abs(samples.getFloat32(i, true))
    if (!(sample <= 4)) throw Error('Expected finite stereo samples between −4 and 4.')
    peak = Math.max(peak, sample)
  }
  return { peak, samples }
}

// A fixed-size preview, with a limiter independent of the processor's gain.
export function preview({ peak, samples }) {
  const size = rate * 4
  const wav = new DataView(new ArrayBuffer(44 + size))
  wav.setUint32(0, 0x52494646) // RIFF
  wav.setUint32(4, size + 36, true)
  wav.setUint32(8, 0x57415645) // WAVE
  wav.setUint32(12, 0x666d7420) // fmt
  wav.setUint32(16, 16, true)
  wav.setUint16(20, 1, true)
  wav.setUint16(22, 2, true)
  wav.setUint32(24, rate, true)
  wav.setUint32(28, size, true)
  wav.setUint16(32, 4, true)
  wav.setUint16(34, 16, true)
  wav.setUint32(36, 0x64617461) // data
  wav.setUint32(40, size, true)
  for (let frame = 0; frame < rate; frame++) {
    const fade = Math.min(1, frame / 480, (rate - 1 - frame) / 480)
    const scale = 32767 * fade * 0.1 / Math.max(0.5, peak)
    const offset = (frame % frames) * stride
    wav.setInt16(44 + frame * 4, samples.getFloat32(offset, true) * scale, true)
    wav.setInt16(46 + frame * 4, samples.getFloat32(offset + 4, true) * scale, true)
  }
  return new Blob([wav.buffer], { type: 'audio/wav' })
}
