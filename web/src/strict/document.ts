import { parseStyle, type Style } from './style.ts'

interface Range {
  tag: 'input'
  id: string
  min: number
  max: number
  step: number
  value: number
}

export type ElementSpec = { style: Style } & (
  | { tag: 'section', children: ElementSpec[] }
  | { tag: 'label', target: string, text: string }
  | { tag: 'span', text: string }
  | { tag: 'button' | 'output', id: string, text: string }
  | { tag: 'canvas', id: string, width: number, height: number }
  | Range
)

export interface StrictDocument {
  title: string
  surface: ElementSpec[]
  source: string
}

function requireSyntax(ok: unknown, detail: string): asserts ok {
  if (!ok) throw new Error('Invalid FLOW document, ' + detail)
}

type Attributes = Map<string, string>

function take(attrs: Attributes, name: string) {
  const value = attrs.get(name)
  requireSyntax(value, 'missing ' + name)
  attrs.delete(name)
  return value
}

function number(attrs: Attributes, name: string) {
  const token = take(attrs, name)
  requireSyntax(/^-?\d{1,7}(?:\.\d{1,8})?$/.test(token), 'bad ' + name)
  return Number(token)
}

function range(attrs: Attributes, id: string): Range {
  requireSyntax(take(attrs, 'type') === 'range', 'expected a range')
  const min = number(attrs, 'min')
  const max = number(attrs, 'max')
  const value = number(attrs, 'value')
  const step = number(attrs, 'step')
  requireSyntax(min < max && min <= value && value <= max && step > 0 && step <= max - min, 'bad range')
  return { tag: 'input', id, min, max, value, step }
}

/** A consuming scanner, deliberately independent of the platform HTML parser. */
class DocumentReader {
  readonly html: string
  readonly controls = new Set<string>()
  readonly ids = new Set<string>()
  readonly labels: string[] = []
  position = 0
  elements = 0
  pixels = 0

  constructor(html: string) {
    this.html = html
  }

  private match(pattern: RegExp) {
    pattern.lastIndex = this.position
    const result = pattern.exec(this.html)
    if (!result) return ''
    this.position = pattern.lastIndex
    return result[0]
  }

  private space() {
    this.match(/[ \t\r\n]+/y)
  }

  private expect(literal: string) {
    requireSyntax(this.html.startsWith(literal, this.position), 'expected ' + literal)
    this.position += literal.length
  }

  private text(tag: string) {
    const content = this.match(/[^<>&]{0,256}/y)
    this.expect('</' + tag + '>')
    return content
  }

  private attributes() {
    const attrs: Attributes = new Map()
    while (this.match(/[ \t\r\n]+/y) && !this.html.startsWith('>', this.position)) {
      const key = this.match(/[a-z-]{1,24}/y)
      requireSyntax(key && attrs.size < 8 && !attrs.has(key), 'bad or repeated attribute')
      this.expect('="')
      attrs.set(key, this.match(/[^"<>&]{0,512}/y))
      this.expect('"')
    }
    this.expect('>')
    return attrs
  }

  private canvas(attrs: Attributes, id: string, style: Style): ElementSpec {
    const width = number(attrs, 'width')
    const height = number(attrs, 'height')
    const valid = (n: number) => Number.isInteger(n) && n > 0 && n <= 1024
    this.pixels += width * height
    requireSyntax(valid(width) && valid(height) && this.pixels <= 262144, 'canvas too large')
    this.expect('</canvas>')
    return { tag: 'canvas', id, style, width, height }
  }

  private element(tag: string, attrs: Attributes, depth: number): ElementSpec {
    const style = parseStyle(attrs.get('style'))
    attrs.delete('style')
    if (tag === 'section') return { tag, style, children: this.children(tag, depth + 1) }
    if (tag === 'span') return { tag, style, text: this.text(tag) }
    if (tag === 'label') {
      const target = take(attrs, 'for')
      this.labels.push(target)
      return { tag, style, target, text: this.text(tag) }
    }
    const id = take(attrs, 'id')
    requireSyntax(/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(id) && !this.ids.has(id), 'bad or repeated id')
    this.ids.add(id)
    if (tag === 'button' || tag === 'input') this.controls.add(id)
    if (tag === 'input') return { ...range(attrs, id), style }
    if (tag === 'canvas') return this.canvas(attrs, id, style)
    requireSyntax(tag === 'button' || tag === 'output', 'unsupported element')
    return { tag, id, style, text: this.text(tag) }
  }

  private children(parent: string, depth: number) {
    const children: ElementSpec[] = []
    requireSyntax(depth <= 8, 'template too deep')
    this.space()
    while (!this.html.startsWith('</', this.position)) {
      requireSyntax(++this.elements <= 128, 'too many elements')
      this.expect('<')
      const tag = this.match(/[a-z]+/y)
      const attrs = this.attributes()
      children.push(this.element(tag, attrs, depth))
      requireSyntax(attrs.size === 0, 'unexpected attribute')
      this.space()
    }
    this.expect('</' + parent + '>')
    return children
  }

  read(): StrictDocument {
    this.space()
    this.match(/<!doctype html>/iy)
    this.space()
    this.expect('<title>')
    const title = this.text('title').trim()
    requireSyntax(title && title.length <= 128, 'expected a short title')
    this.space()
    const surface = this.match(/<template>/y) ? this.children('template', 0) : []
    requireSyntax(this.labels.every(id => this.controls.has(id)), 'unbound label')
    this.space()
    this.expect('<script type="application/flow">')
    const end = this.html.indexOf('</script>', this.position)
    requireSyntax(end >= 0, 'missing script end')
    const source = this.html.slice(this.position, end)
    requireSyntax(source.trim() && !/<\/?script|<!--/i.test(source), 'empty or ambiguous script')
    this.position = end + '</script>'.length
    this.space()
    requireSyntax(this.position === this.html.length, 'unexpected trailing content')
    return { title, surface, source }
  }
}

export function parseStrictDocument(html: string): StrictDocument {
  const maximum = 1024 * 1024
  requireSyntax(typeof html === 'string' && html.length <= maximum, 'expected at most 1 MiB')
  requireSyntax(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff]/u.test(html), 'invalid text')
  requireSyntax(new TextEncoder().encode(html).length <= maximum, 'expected at most 1 MiB of UTF-8')
  return new DocumentReader(html).read()
}
