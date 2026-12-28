import quickjs from '@jitl/quickjs-singlefile-cjs-release-sync'
import {
  Scope, newQuickJSWASMModuleFromVariant, newVariant,
  type QuickJSContext, type QuickJSHandle, type QuickJSRuntime, type VmCallResult,
} from 'quickjs-emscripten-core'
import { exactBuffer } from '../byte-view.ts'
import { encodeValue } from '../cbor.ts'
import { readDescription } from '../negotiation.ts'
import type { Description } from '../types.ts'
import { facade } from './facade.ts'

export interface Invocation {
  name: 'open' | 'signal' | 'process' | 'control' | 'close'
  meta?: unknown
  input?: Uint8Array
  auxiliary?: Uint8Array
  output?: Uint8Array
}

type Reply = [unknown[], [unknown, Uint8Array?][], unknown[]]

export interface Interpreter {
  description: Description
  call(request: Invocation): Reply
  dispose(): void
}

function metered<T>(runtime: QuickJSRuntime, setup: boolean, action: () => T): T {
  const end = performance.now() + (setup ? 250 : 100)
  let polls = setup ? 1024 : 256
  runtime.setInterruptHandler(() => --polls <= 0 || performance.now() >= end)
  const value = action()
  if (polls <= 0 || performance.now() >= end || runtime.hasPendingJob()) {
    throw new Error('Exceeded synchronous FLOW execution budget')
  }
  return value
}

// Never stringify a thrown guest value. Even an exception can contain accessors.
function success(result: VmCallResult<QuickJSHandle>): QuickJSHandle {
  if (result.error) {
    result.error.dispose()
    throw new Error('FLOW script failed or was interrupted')
  }
  return result.value
}

function evaluate(context: QuickJSContext, source: string) {
  return success(context.evalCode(source, 'processor.js', { type: 'global', strict: true }))
}

function serialize(_key: string, value: unknown): unknown {
  return value instanceof Uint8Array ? { constructor: Array.from(value) } : value
}

function deserialize(_key: string, value: unknown): unknown {
  if (value && typeof value === 'object' && Object.hasOwn(value, 'constructor')) {
    const bytes: unknown = value.constructor
    if (Array.isArray(bytes)) return new Uint8Array(bytes)
  }
  return value
}

function invoke(context: QuickJSContext, dispatch: QuickJSHandle, request: Invocation): Reply {
  return Scope.withScope(scope => {
    const { name, input, auxiliary, output, meta } = request
    const label = scope.manage(context.newString(name))
    const args = scope.manage(context.newString(JSON.stringify(meta, serialize) ?? ''))
    // newArrayBuffer makes a synchronous copy into private VM memory. Never
    // give it adjacent bytes. The facade allocates the author's zeroed output.
    const copy = (view?: Uint8Array) =>
      view ? scope.manage(context.newArrayBuffer(exactBuffer(view, false))) : context.undefined
    const source = copy(input?.length ? input : auxiliary ?? input)
    const extra = copy(input?.length ? auxiliary : undefined)
    const target = copy(output)
    const reply = scope.manage(success(context.callFunction(dispatch, context.undefined, label, args, source, target, extra)))
    const parsed: Reply = JSON.parse(context.getString(reply), deserialize)
    if (parsed[0].length) encodeValue(parsed[0][0])
    if (output?.length) output.set(scope.manage(context.getArrayBuffer(target)).value)
    return parsed
  })
}

function register(context: QuickJSContext, dispatch: QuickJSHandle, source: string) {
  evaluate(context, source).dispose()
  return Scope.withScope(scope => {
    const label = scope.manage(context.newString('describe'))
    const result = scope.manage(success(context.callFunction(dispatch, context.undefined, label)))
    const info: unknown = JSON.parse(context.getString(result), deserialize)
    encodeValue(info)
    return readDescription(info)
  })
}

/** One fixed-memory Wasm instance per worker, with its own smaller guest heap. */
export async function createInterpreter(source: string): Promise<Interpreter> {
  // Node ESM wraps this CJS dependency one level deeper than browser bundlers.
  const variant = (quickjs as { default?: typeof quickjs }).default ?? quickjs
  const wasmMemory = new WebAssembly.Memory({ initial: 512, maximum: 512 })
  const module = await newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmMemory }))
  const life = new Scope()
  try {
    const runtime = life.manage(module.newRuntime())
    runtime.setMemoryLimit(16 * 1024 * 1024)
    runtime.setMaxStackSize(256 * 1024)
    const context = life.manage(runtime.newContext({
      intrinsics: { BaseObjects: true, Eval: true, TypedArrays: true, JSON: true, MapSet: true, Promise: true },
    }))
    return metered(runtime, true, () => {
      const dispatch = life.manage(evaluate(context, facade))
      return {
        description: register(context, dispatch, source),
        call: request => metered(runtime, false, () => invoke(context, dispatch, request)),
        dispose: () => life.dispose(),
      }
    })
  } catch (error) {
    life.dispose()
    throw error
  }
}
