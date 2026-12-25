// Paste into a secure page that permits Blob workers and WebAssembly.
// Run await workerCompilationProbe('async') and, on a fresh page,
// await workerCompilationProbe('sync'). Each should return "passed".
async function workerCompilationProbe(mode) {
  if (mode !== 'async' && mode !== 'sync') throw new TypeError('Expected async or sync')

  // One fixed memory and one function () -> i32. The function either
  // returns 65536 + offset or traps on its first instruction.
  function binary(pages, offset, trap) {
    const section = (id, ...payload) => [id, payload.length, ...payload]
    const ascii = name => Array.from(name, letter => letter.charCodeAt(0))
    const body = [0, ...(trap ? [0] : []), 0x41, 0x80 + offset, 0x80, 4, 0x0b]
    return Uint8Array.of(
      0, 97, 115, 109, 1, 0, 0, 0,
      ...section(1, 1, 0x60, 0, 1, 0x7f),
      ...section(3, 1, 0),
      ...section(5, 1, 1, pages, pages),
      ...section(7, 2, 6, ...ascii('memory'), 2, 0, 3, ...ascii('run'), 0, 0),
      ...section(10, 1, body.length, ...body),
    )
  }

  function workerMain() {
    self.onmessage = async ({ data: { helper, bytes, mode, early } }) => {
      let calling = false
      try {
        await crypto.subtle.digest('SHA-256', bytes)
        const first = mode === 'sync' ? new WebAssembly.Instance(helper) : await WebAssembly.instantiate(helper)
        new Uint8Array(first.exports.memory.buffer).set(bytes)
        if (first.exports.run() !== 65536) return postMessage('wrong helper value')
        if (early) return postMessage('early')
        const second = mode === 'sync'
          ? new WebAssembly.Instance(new WebAssembly.Module(bytes))
          : (await WebAssembly.instantiate(bytes)).instance
        calling = true
        postMessage(second.exports.run())
      } catch (error) {
        postMessage(calling && error instanceof WebAssembly.RuntimeError ? 'trap' : error.name)
      }
    }
  }

  const helper = await WebAssembly.compile(binary(86, 0, false))
  const script = '(' + workerMain.toString() + ')()'
  async function launch(bytes, early) {
    const url = URL.createObjectURL(new Blob([script], { type: 'text/javascript' }))
    const worker = new Worker(url)
    const { port1, port2 } = new MessageChannel()
    let timer
    try {
      return await new Promise(resolve => {
        timer = setTimeout(() => resolve('launch-timeout'), 8000)
        worker.onerror = () => resolve('worker-error')
        worker.onmessageerror = () => resolve('message-error')
        worker.onmessage = event => resolve(event.data)
        worker.postMessage({ helper, bytes, mode, early, port: port2 }, [bytes.buffer, port2])
      })
    } finally {
      clearTimeout(timer)
      worker.terminate()
      port1.close()
      URL.revokeObjectURL(url)
    }
  }

  const started = performance.now()
  let slowest = 0
  for (let index = 0; index < 28; index++) {
    const early = index >= 12 && index < 21
    const trap = index >= 25
    const expected = early ? 'early' : trap ? 'trap' : 65536 + index
    const start = performance.now()
    const outcome = await launch(binary(5, trap ? 0 : index, trap), early)
    const elapsed = Math.round(performance.now() - start)
    if (outcome !== expected) return { index, expected, outcome, elapsed }
    slowest = Math.max(slowest, elapsed)
  }
  return { outcome: 'passed', launches: 28, slowest, elapsed: Math.round(performance.now() - started) }
}
