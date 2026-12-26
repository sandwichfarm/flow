import { isApplicationPin, verifyDigest } from './admission.ts'
import { checkedDocument } from './iframe-budget.ts'
import { ownFields } from './negotiation.ts'
import type { IframeOptions } from './types.ts'

/** A distinct, reviewed processor build paired with one exact application document. */
export interface ReviewedProcessor {
  /** Self-contained, synchronous JavaScript. No markup or imported resources. */
  source: string
  /** SHA-256 of the UTF-8 program, before wrapping. */
  digest: string
  /** The application's independently reviewed program pin. */
  applicationPin: string
  /** The document authorized to use this particular program. */
  documentPin: string
}

const sourceLimit = 512 * 1024
let reserved = 0

/** Read all four own data values before either digest can yield to the caller. */
export function snapshotProcessor(value: ReviewedProcessor): ReviewedProcessor {
  const { source, digest, applicationPin, documentPin } = ownFields(value, [
    'source', 'digest', 'applicationPin', 'documentPin',
  ])
  if (typeof source !== 'string' || typeof digest !== 'string' ||
      typeof applicationPin !== 'string' || typeof documentPin !== 'string') {
    throw new TypeError('Expected processor source, digest and independent pins')
  }
  return Object.freeze({ source, digest, applicationPin, documentPin })
}

/** Bound pending admission and live supervisors together, before verifying either digest. */
export function reserveProcessor(): (() => void) | undefined {
  if (reserved >= 4) return
  reserved++
  let held = true
  return () => {
    if (held) reserved--
    held = false
  }
}

function policy(nonce: string): string {
  const sources = [
    "default-src 'none'", "connect-src 'none'", "child-src 'none'", "frame-src 'none'",
    "base-uri 'none'", "form-action 'none'", "worker-src blob:", "script-src 'nonce-" + nonce + "'",
  ]
  return '<meta http-equiv="Content-Security-Policy" content="' + sources.join('; ') + '">'
}

/** The document has already passed its own identity check. It is never executed here. */
export async function prepareProcessor(
  options: IframeOptions,
  script: (source: string, attributes: string) => string,
): Promise<string> {
  const { source, digest, applicationPin, documentPin } = options.processor!
  const { signal } = options
  if (!isApplicationPin(options) || documentPin !== options.digest || digest !== applicationPin) {
    throw new Error('Processor requires an independently approved document and program pair')
  }
  if (!source || source.length > sourceLimit || /[\uD800-\uDFFF]/u.test(source)) {
    throw new TypeError('Expected bounded, well-formed processor source')
  }
  const bytes = new TextEncoder().encode(source)
  if (bytes.length > sourceLimit) throw new RangeError('Processor exceeds byte limit')
  await verifyDigest(bytes, digest)
  signal?.throwIfAborted()
  const { processorBootstrap } = await import('../generated/processor-bootstrap.ts')
  signal?.throwIfAborted()
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24))))
  const attrs = ' nonce="' + nonce + '" data-program="' + encodeURIComponent(source) + '"'
  const head = '<!doctype html><html><head>' + policy(nonce) + '</head><body>'
  return checkedDocument(head + script(processorBootstrap, attrs) + '</body></html>')
}
