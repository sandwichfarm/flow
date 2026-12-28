import { instrument, probes } from './web-source.mjs'

export const facade = 'web/src/strict/facade.ts'
export const supervisor = 'web/src/strict/interpreter.ts'

// Keep the guest free of host callbacks and extra globals. The private
// dispatcher already belongs to the supervisor. Attach its statement bitmap
// to that handle only, inside a closure around the original QuickJS program.
function embedded(text, block, path, dispatch) {
  const padding = '\n'.repeat(text.slice(0, block.index).split('\n').length)
  const source = padding + (dispatch ? 'const dispatch = ' : '') + block[1]
  const { code, lines } = instrument(path, source)
  const size = text.split('\n').length + 1
  const wrapper = [
    '(() => {',
    'const __flowProbeScope = {};',
    code,
    'const bitmap = new Uint8Array(' + size + ');',
    'const data = __flowProbeScope.files[' + JSON.stringify(path) + '];',
    '(' + probes.toString() + ')(data, (counts, key, line) => {',
    '  if (counts[key]) bitmap[line] = 1;',
    '  Object.defineProperty(counts, key, {get: () => 0, set() { bitmap[line] = 1 }});',
    '});',
    dispatch ? 'return Object.defineProperty(dispatch, "__lines", {value: bitmap.buffer})' : 'return bitmap.buffer',
    '})()',
  ].join('\n')
  return { wrapper, lines }
}

export function quickjsSource(text) {
  const block = /String\.raw`\n([\s\S]+)\n`/.exec(text)
  if (!block || block[1].includes('${')) throw Error('Expected a literal QuickJS facade')
  const { wrapper, lines } = embedded(text, block, 'facade.js', true)
  const replaced = text.replace(block[0], () => JSON.stringify(wrapper))
  return { text: replaced, lines }
}

export function exampleSource(text, { id, token, path }) {
  const block = /<script type="application\/flow">\n([\s\S]+)\n<\/script>/.exec(text)
  if (!block || block[1].includes('</script>')) throw Error('Expected one FLOW script in ' + path)
  const { wrapper, lines } = embedded(text, block, path, false)
  const tagged = '/*' + token + '|' + id + '*/' + wrapper
  return { text: text.replace(block[1], () => tagged), lines }
}

// Run this after registration failures as well as successful calls. Scope
// disposes resources in reverse order, while the dispatch handle is live.
function trace(emit, guest, token) {
  const contexts = new WeakMap()
  function observe(context, buffer, id) {
    const life = contexts.get(context)
    const bits = life.manage(buffer)
    life.manage({
      alive: true,
      dispose() {
        const bytes = context.getArrayBuffer(bits)
        try {
          bytes.value.forEach((value, line) => {
            if (value) emit(id, line)
          })
        } finally {
          bytes.dispose()
        }
        this.alive = false
      },
    })
  }
  return {
    dispatcher(context, life, dispatch) {
      contexts.set(context, life)
      observe(context, context.getProp(dispatch, '__lines'), guest)
      return dispatch
    },
    registered(context, source, handle) {
      const prefix = '/*' + token + '|'
      const script = source.trimStart()
      if (script.startsWith(prefix)) observe(context, handle, Number(script.slice(prefix.length, script.indexOf('*/'))))
      else handle.dispose()
    },
  }
}

export function observeSupervisor(text) {
  const dispatch = 'life.manage(evaluate(context, facade))'
  const setup = 'evaluate(context, source).dispose()'
  if (text.split(dispatch).length !== 2 || text.split(setup).length !== 2) {
    throw Error('Expected one QuickJS dispatcher and registration')
  }
  return text.replace(dispatch, '__trace.dispatcher(context, life, ' + dispatch + ')')
    .replace(setup, '__trace.registered(context, source, evaluate(context, source))')
}

export function observer({ node, guest, token }) {
  const emit = node
    ? '(id,line)=>globalThis[Symbol.for("' + token + '")](id,line,"quickjs")'
    : '(id,line)=>console.debug(["' + token + '","quickjs",id,line].join("|"))'
  return 'const __trace = (' + trace.toString() + ')(' + emit + ', ' + guest + ', "' + token + '");\n'
}
