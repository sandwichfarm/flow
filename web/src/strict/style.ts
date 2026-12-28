export type Style = [string, string][]

const color = /^#(?:[\da-fA-F]{3}|[\da-fA-F]{6})$/
const length = /^(?:0|(?:0|[1-9]\d?|1\d\d|2[0-4]\d|25[0-6])px)$/
const values = new Map([
  ['color', color], ['background-color', color], ['accent-color', color],
  ['border-color', color], ['border-width', /^(?:0|[1-8]px)$/],
  ['border-style', /^(?:none|solid|dashed)$/],
  ['display', /^(?:flex|block|inline-block)$/],
  ['flex-direction', /^(?:column|row)$/], ['flex-wrap', /^(?:wrap|nowrap)$/],
  ['align-items', /^(?:start|center|end|stretch)$/],
  ['justify-content', /^(?:start|center|end|space-between|space-around)$/],
  ['gap', length], ['padding', length], ['margin', length],
  ['font-size', /^(?:[89]|[1-5]\d|6[0-4])px$/],
  ['font-family', /^(?:monospace|system-ui|sans-serif|serif)$/],
  ['font-weight', /^(?:normal|bold|[1-9]00)$/],
  ['text-align', /^(?:left|center|right)$/],
])

/** CSS values are whole tokens. No escapes, variables, functions or rules. */
export function parseStyle(text = ''): Style {
  const declarations: Style = []
  for (const raw of text.split(';')) {
    if (!raw.trim()) continue
    const [property, value, extra] = raw.trim().split(/\s*:\s*/)
    if (!property || !value || extra !== undefined || !values.get(property)?.test(value)) {
      throw new Error('Unsupported FLOW style')
    }
    if (declarations.some(([name]) => name === property)) throw new Error('Repeated FLOW style')
    declarations.push([property, value])
  }
  return declarations
}

export function isColor(value: unknown): value is string {
  return typeof value === 'string' && color.test(value)
}
