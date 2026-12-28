import type { Artifact, Preflight } from './control.ts'

/** One module instance has one immutable validator. Retain only its successful
 * static findings for independently pinned bytes, never a guest or its memory. */
export class DirectPreflights {
  readonly #entries = new Map<string, Preflight>()

  lookup({ digest, execution }: Artifact): Preflight | undefined {
    if (execution !== 'direct') return
    const entry = this.#entries.get(digest)
    return entry && structuredClone(entry)
  }

  remember({ digest, execution }: Artifact, result: Omit<Preflight, 'digest'>): void {
    if (execution !== 'direct' || this.#entries.has(digest)) return
    if (this.#entries.size === 16) this.#entries.delete(this.#entries.keys().next().value!)
    const description = structuredClone(result.description)
    this.#entries.set(digest, { digest, description, memoryBytes: result.memoryBytes })
  }
}
