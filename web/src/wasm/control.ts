import type { Description, WasmOptions } from '../types.ts'

export interface Artifact {
  bytes: Uint8Array<ArrayBuffer>
  digest: string
  execution: NonNullable<WasmOptions['execution']> | 'direct'
}

/** Static findings only. The worker must verify the digest again before use. */
export interface Preflight {
  digest: string
  description: Description
  memoryBytes: number
}

/** Private supervisor channel. The guest sees only its memory and call arguments. */
export interface Launch extends Artifact {
  interpreter: WebAssembly.Module
  preflight?: Preflight
  port: MessagePort
  timeoutMs: number
}

export type Notice =
  | { type: 'ready', description: Description, memoryBytes: number }
  | { type: 'begin' | 'end' }
  | { type: 'stop', reason: string }
