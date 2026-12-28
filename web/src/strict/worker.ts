import { installControlledGuest } from '../guest.ts'
import { connectDisplay } from './display.ts'
import type { StrictDocument } from './document.ts'
import { createInterpreter, type Invocation } from './interpreter.ts'

interface Launch {
  document: StrictDocument
  port: MessagePort
  uiPort: MessagePort
}

function failure() {
  self.postMessage('failure')
  self.close()
}

/** The frame supervises this worker independently of the VM's interrupts. */
async function installStrictGuest({ port, document, uiPort }: Launch) {
  const vm = await createInterpreter(document.source)
  let broken = false
  const { api, control, stage } = installControlledGuest(port, () => {
    uiPort.close()
    vm.dispose()
    // Every terminal close retires the worker, including a clean peer close.
    self.postMessage('closed')
  })
  const present = connectDisplay(document.surface, uiPort, event => {
    control(() => { run({ name: 'control', meta: event }) })
  }, failure)

  function run(request: Invocation, awaitReceipt = false) {
    self.postMessage('busy')
    try {
      const [result, signals, changes] = vm.call(request)
      for (const [meta, data] of signals) {
        if (!api.signal(meta, data)) throw new Error('Rejected FLOW signal')
      }
      present(changes, awaitReceipt ? stage : undefined)
      return result[0]
    } catch (error) {
      broken = true
      throw error
    } finally {
      self.postMessage('idle')
    }
  }

  api.define(vm.description, {
    // Transport negotiation belongs to the binding. Keep the one-document
    // author's original Open map and continuous input layout.
    open({ carrier: _carrier, ...offer }) {
      run({ name: 'open', meta: offer })
    },
    process({ input, auxiliary, output, start, count, meta, carrier }) {
      return run({ name: 'process', input, auxiliary, output, meta: { start, count, meta } }, carrier === 'native')
    },
    signal(meta, input) {
      run({ name: 'signal', meta, input })
    },
    close() {
      if (!broken) run({ name: 'close' })
    },
  })
  self.postMessage('ready')
}

self.onmessage = ({ data }: MessageEvent<Launch>) => {
  self.onmessage = null
  void installStrictGuest(data).catch(failure)
}
