import { byteView } from './byte-view.ts'
import type { Description, MountOptions } from './types.ts'

export function isDigest(value: string): boolean {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

/** The pin is application policy supplied independently of the artifact. */
export function isApplicationPin({ applicationPin, digest }: MountOptions): boolean {
  return isDigest(digest) && applicationPin === digest
}

function requireBytes(bytes: Uint8Array, limit: number): Uint8Array<ArrayBuffer> {
  if (Object.getPrototypeOf(bytes) !== Uint8Array.prototype) {
    throw new TypeError('Expected an ordinary Uint8Array')
  }
  const view = byteView(bytes)
  if (!view.length || !Number.isSafeInteger(limit) || view.length > limit) {
    throw new RangeError('Artifact must contain bounded, unshared bytes')
  }
  return view
}

/** Copy the selected byte range once before an asynchronous admission step. */
export function snapshotBytes(bytes: Uint8Array, maxBytes: number): Uint8Array<ArrayBuffer> {
  return requireBytes(bytes, maxBytes).slice()
}

/** Build-time inspection only. The bundled verifier checks the module without
 * executing guest code. The returned metadata confers no launch authority. */
export async function readWasmDescription(bytes: Uint8Array): Promise<Description> {
  const source = snapshotBytes(bytes, 4 * 1024 * 1024)
  const { getInterpreterModule } = await import('./wasm/interpreter.ts')
  const { validateArtifact } = await import('./wasm/validation.ts')
  return validateArtifact(await getInterpreterModule(), source, 'direct').description
}

export async function verifyDigest(bytes: Uint8Array, digest: string): Promise<void> {
  const view = requireBytes(bytes, Number.MAX_SAFE_INTEGER)
  if (!isDigest(digest)) throw new TypeError('Expected a lowercase SHA-256 digest')
  const result = await crypto.subtle.digest('SHA-256', view)
  const hex = Array.from(new Uint8Array(result), b => b.toString(16).padStart(2, '0')).join('')
  if (hex !== digest) throw new Error('Artifact SHA-256 mismatch')
}
