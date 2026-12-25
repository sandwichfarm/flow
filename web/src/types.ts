/** Stable operation numbers for the FLOW 1.0 browser record. */
export const Op = {
  Open: 1, Ready: 2, Work: 3, Result: 4, Signal: 5,
  Cancel: 6, Retired: 7, Fault: 8, Close: 9,
} as const

export type Operation = typeof Op[keyof typeof Op]

/** Omitted numeric fields are zero. The enclosing port defines the instance. */
export interface FlowRecord {
  op: Operation
  generation: number
  id: number
  start?: number
  count?: number
  meta?: unknown
  data?: Uint8Array
}

export interface Offer {
  profile: string
  minor: number
  rate: number
  capacity: number
  maxBytes: number
  config?: unknown
}

export interface Ready {
  profile: string
  minor: number
  capacity: number
  maxBytes: number
  description?: unknown
}

export interface Work {
  start: number
  count: number
  outputBytes: number
  meta?: unknown
  input?: Uint8Array
}

export interface Result {
  id: number
  start: number
  count: number
  meta?: unknown
  data: Uint8Array
}

export interface ConnectOptions {
  stateful?: boolean
  generation: number
  offer: Offer
  timeoutMs?: number
  onReady(ready: Ready): void
  onResult(result: Result): void
  onRetired?(id: number): void
  onSignal(meta: unknown, data?: Uint8Array): void
  onClosed(reason: string): void
}

export interface FlowSession {
  readonly available: number
  /** Returns a positive work ordinal or undefined if admission is blocked. */
  work(request: Work): number | undefined
  signal(meta: unknown, data?: Uint8Array): boolean
  cancel(id: number): boolean
  drain(): void
  close(reason?: string): void
}

export interface Block {
  start: number
  count: number
  meta?: unknown
  input: Uint8Array
  output: Uint8Array
}

export interface Callbacks {
  open?(offer: Offer): void
  process(block: Block): unknown
  signal?(meta: unknown, data?: Uint8Array): void
  close?(): void
}

export interface Description {
  profile: string
  name: string
  role: string
  [key: string]: unknown
}

export interface FlowAPI {
  define(description: Description, callbacks: Callbacks): void
  signal(meta: unknown, data?: Uint8Array): boolean
}

export interface MountOptions {
  /** Withdraw a pending launch, including work in the admission queue. */
  signal?: AbortSignal
  /** Lowercase SHA-256 from the application’s verified artifact record. */
  digest: string
  /** Optional build-time pin held by the application, never read from guest metadata. */
  applicationPin?: string
  timeoutMs?: number
  onRevoked(reason: string): void
}

export interface IframeOptions extends MountOptions {
  html: string
  title: string
  container: HTMLElement
}

export interface Binding {
  port: MessagePort
  dispose(): void
}

export interface FrameBinding extends Binding {
  frame: HTMLIFrameElement
}

export interface WasmOptions extends MountOptions {
  /** Optional host-selected execution policy. The guest cannot change it. */
  execution?: 'interpreter' | 'metered'
  bytes: Uint8Array
}

export interface WasmBinding extends Binding {
  description: Description
}
