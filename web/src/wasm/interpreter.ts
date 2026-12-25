let cached: Promise<WebAssembly.Module> | undefined

async function compileInterpreter(): Promise<WebAssembly.Module> {
  const { meterBase64 } = await import('../../generated/meter.ts')
  const binary = atob(meterBase64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i)
  return WebAssembly.compile(bytes)
}

/**
 * The immutable interpreter compiles once. Withdraw a single waiting launch
 * without holding its artifact or callbacks until the shared load completes.
 */
export function prepareInterpreter(
  start: (module: WebAssembly.Module) => void, unavailable: () => void,
): () => void {
  let withdraw: () => void
  const canceled = new Promise<void>(resolve => { withdraw = resolve })
  const shared = cached ??= compileInterpreter()
  void Promise.race([shared, canceled])
    .then(module => { if (module) start(module) })
    .catch(unavailable)
  return () => withdraw()
}
