import { bootstrapSource } from '../generated/bootstrap.ts'
import { isApplicationPin, verifyDigest } from './admission.ts'
import { checkedDocument, strictSourceBytes } from './iframe-budget.ts'
import { forbiddenMarkup } from './iframe-guard.ts'
import { prepareProcessor } from './processor.ts'
import type { IframeOptions } from './types.ts'

const pinnedSourceBytes = 16 * 1024 * 1024

function policy(strict: boolean): string {
  const sources = [
    "default-src 'none'", "connect-src 'none'", "child-src 'none'", "frame-src 'none'",
    "media-src 'none'", "object-src 'none'", "manifest-src 'none'", "base-uri 'none'",
    "form-action 'none'", "style-src 'unsafe-inline'",
    strict ? "worker-src blob:" : "worker-src 'none'",
    "script-src 'unsafe-inline' 'wasm-unsafe-eval'",
  ]
  if (!strict) sources.push('img-src data: blob:', 'font-src data:')
  return '<meta http-equiv="Content-Security-Policy" content="' + sources.join('; ') + '">'
}

function script(source: string, attributes: string): string {
  // A bundled string literal must never be able to terminate its script element.
  return '<script' + attributes + '>' + source.replace(/<\/script/gi, '<\\/script') + '</script>'
}

function pinnedDocument(html: string, dispatch: IframeOptions['dispatch'] = 'deferred'): string {
  if (forbiddenMarkup(html)) {
    throw new Error('Forbidden browsing context, navigation or resource hint')
  }
  const head = /^\s*(?:<!doctype\s+html\s*>\s*)?(?:<html(?:\s+lang="[\w-]+")?\s*>\s*)?<head\s*>/i
  const prefix = html.match(head)?.[0]
  // The parser must never see authored tags if the bootstrap fails. Capture its
  // insertion operation privately, before guardDocument removes the public sink.
  const rest = prefix ? html.slice(prefix.length) : '</head>' + html
  const inert = JSON.stringify(rest).replaceAll('<', '\\u003c')
  const source = '(()=>{const enter=Document.prototype.write.bind(document);\n' +
    bootstrapSource + '\n;enter(' + inert + ')})()'
  return (prefix ?? '<!doctype html><html><head>') + policy(false) +
    script(source, ' data-dispatch="' + dispatch + '"')
}

async function strictDocument(html: string, signal?: AbortSignal): Promise<string> {
  const { parseStrictDocument } = await import('./strict.ts')
  signal?.throwIfAborted()
  const document = parseStrictDocument(html)
  const { strictBootstrapSource } = await import('../generated/strict-bootstrap.ts')
  signal?.throwIfAborted()
  // Only percent-encoded parser output crosses into a quoted data attribute.
  const data = encodeURIComponent(JSON.stringify(document))
  const bootstrap = script(strictBootstrapSource, ' data-document="' + data + '"')
  const page = '<!doctype html><html><head>' + policy(true) + '</head><body>' + bootstrap + '</body></html>'
  return checkedDocument(page)
}

export function approvedDocument(options: IframeOptions): boolean {
  const pinned = isApplicationPin(options)
  const { applicationPin, dispatch, processor } = options
  if (!pinned && (applicationPin !== undefined || dispatch !== undefined || processor !== undefined)) {
    throw new Error('Invalid FLOW application pin for a reviewed document')
  }
  if (dispatch !== undefined && (processor !== undefined || dispatch !== 'guarded' && dispatch !== 'deferred')) {
    throw new Error('Invalid FLOW dispatch selection')
  }
  return pinned
}

export async function prepareIframe(options: IframeOptions): Promise<string> {
  const { html, digest } = options
  const pinned = approvedDocument(options)
  const limit = pinned ? pinnedSourceBytes : strictSourceBytes
  if (typeof html !== 'string' || !html || html.length > limit || /[\uD800-\uDFFF]/u.test(html)) {
    throw new Error('Expected bounded, well-formed HTML text')
  }
  const bytes = new TextEncoder().encode(html)
  if (bytes.length > limit) throw new RangeError('HTML exceeds byte limit')
  await verifyDigest(bytes, digest)
  options.signal?.throwIfAborted()
  if (options.processor !== undefined) return prepareProcessor(options, script)
  return pinned ? pinnedDocument(html, options.dispatch) : strictDocument(html, options.signal)
}

export function requireEmbeddingPolicy(container: HTMLElement): void {
  if (container.ownerDocument !== document || !container.isConnected) {
    throw new Error('FLOW requires a connected container in this document')
  }
  // Response headers cannot be inspected reliably. Require an explicit policy
  // in the embedding head, even when the host also sends one over HTTP.
  for (const meta of document.head.querySelectorAll<HTMLMetaElement>(':scope > meta[http-equiv]')) {
    if (meta.httpEquiv.toLowerCase() !== 'content-security-policy') continue
    for (const directive of meta.content.split(';')) {
      const fields = directive.toLowerCase().split(/[ \t\n\f\r]+/).filter(Boolean)
      if (fields[0] !== 'frame-src') continue
      if (fields.length === 2 && fields[1] === "'none'") return
      break
    }
  }
  throw new Error("Embedding head must enforce frame-src 'none'")
}
