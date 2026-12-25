const MIB = 1024 * 1024
const INSTANCE_LIMIT = 128
const METERED_LIMIT = 16
const QUEUE_LIMIT = 128 * MIB
const COMPILE_LIMIT = 4
const GUEST_MEMORY = 32 * MIB
const TOTAL_MEMORY = 512 * MIB

export function launchAborted(): DOMException {
  return new DOMException('Wasm launch aborted', 'AbortError')
}

export interface Reservation {
  activate(memoryBytes: number): void
  release(): void
}

/**
 * Reserve the full guest allowance until preflight reports the actual size.
 * The metered count also bounds interpreter allocations. Direct guests need
 * the parser only during one of the four concurrent launches.
 */
export class LaunchPool {
  private instances = 0
  private metered = 0
  private compiling = 0
  private memory = 0
  private waitingBytes = 0
  private waiting = new Set<() => void>()

  async reserve(size: number, direct: boolean, timeout: number, signal?: AbortSignal): Promise<Reservation> {
    if (signal?.aborted) throw launchAborted()
    if (this.instances >= INSTANCE_LIMIT || (!direct && this.metered >= METERED_LIMIT) ||
        this.waitingBytes + size > QUEUE_LIMIT) {
      throw new RangeError('Wasm admission budget exceeded')
    }
    this.instances++
    if (!direct) this.metered++
    this.waitingBytes += size
    return new Promise((resolve, reject) => {
      const deadline = performance.now() + timeout
      const cancel = () => admit('abort')
      const admit = (reason?: 'abort' | 'timeout') => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        this.waiting.delete(admit)
        this.waitingBytes -= size
        // A release can run before a delayed timer or another abort listener.
        const aborted = signal?.aborted || reason === 'abort'
        if (aborted || reason === 'timeout' || performance.now() >= deadline) {
          this.returnSlot(direct)
          reject(aborted ? launchAborted() : new Error('Wasm queue timeout'))
        } else {
          resolve(this.allocate(direct))
        }
      }
      const timer = setTimeout(() => admit('timeout'), timeout)
      signal?.addEventListener('abort', cancel, { once: true })
      this.waiting.add(admit)
      this.advance()
    })
  }

  private advance() {
    for (const admit of this.waiting) {
      if (this.compiling >= COMPILE_LIMIT || this.memory + GUEST_MEMORY > TOTAL_MEMORY) break
      admit()
    }
  }

  private returnSlot(direct: boolean) {
    this.instances--
    if (!direct) this.metered--
  }

  private allocate(direct: boolean): Reservation {
    this.memory += GUEST_MEMORY
    this.compiling++
    let charge = GUEST_MEMORY
    let launching = true
    return {
      activate: memoryBytes => {
        this.memory += memoryBytes - charge
        charge = memoryBytes
        launching = false
        this.compiling--
        this.advance()
      },
      release: () => {
        this.memory -= charge
        if (launching) this.compiling--
        this.returnSlot(direct)
        this.advance()
      },
    }
  }
}
