import { connect } from '@sandwichfarm/flow/session'
import { mountIframe } from '@sandwichfarm/flow/iframe'
import { mountWasm } from '@sandwichfarm/flow/wasm'

let generation = 0

// The user selects local bytes. A digest ties the mount to those exact bytes.
// Never grant edits, downloads or these examples an application pin.
async function mount(source, onRevoked) {
  const html = typeof source === 'string'
  const bytes = html ? new TextEncoder().encode(source) : source
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const digest = Array.from(hash, n => n.toString(16).padStart(2, '0')).join('')
  if (html) {
    const container = document.getElementById('binding')
    return mountIframe({ html: source, digest, onRevoked, title: 'Local processor', container })
  }
  return mountWasm({ bytes, digest, onRevoked })
}

/** A one-block host. Wait for the audio profile's handshake after FLOW Ready. */
export async function dispatch(source, profile, work) {
  const { promise, resolve, reject } = Promise.withResolvers()
  const binding = await mount(source, reject)
  const audio = profile === 'wubl.audio/1'
  const offer = { profile, minor: 0, carrier: 'native', rate: audio ? 48000 : 1, capacity: 1, maxBytes: 65536 }
  const timer = setTimeout(() => reject('Processor did not complete the block in time.'), 5000)
  let session
  let sent = false
  function send() {
    sent = true
    if (!session.work(work)) reject('Processor cannot accept this block.')
  }
  try {
    session = connect(binding.port, {
      generation: ++generation, offer,
      onReady({ description, maxBytes }) {
        const role = audio ? 'effect' : 'analysis'
        if (description?.role !== role || maxBytes < Math.max(work.outputBytes, work.input.length)) {
          reject('Processor role or block limit does not fit the example.')
          return
        }
        if (audio) {
          session.signal({
            type: 'configure', protocol: '0.6.0', channels: 2, encoding: 'f32',
            sampleRate: offer.rate, blockFrames: work.count,
          })
        } else send()
      },
      onSignal(meta) {
        if (audio && !sent && meta?.type === 'ready') send()
        else reject('Unexpected processor signal.')
      },
      onClosed: reject,
      onResult({ meta, data, signals }) {
        if (meta !== undefined) reject('Unexpected result metadata for this example.')
        else if (signals) reject('Unexpected processor signal.')
        else resolve(data)
        // The lab displays its own verified output. Decline all guest paints.
        return false
      },
    })
    return await promise
  } finally {
    clearTimeout(timer)
    session?.close()
    binding.dispose()
  }
}
