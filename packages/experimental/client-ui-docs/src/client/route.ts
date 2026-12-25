/**
 * URL fragment parsing and formatting for Docs deep links (`#/docs/<id>`, `#/docs/<docId>/row/<rowId>`, and `#/docs/trash`).
 * @module @moonweaveai/orsus-experimental-client-ui-docs/route
 */

/** Parsed `#/docs` location fragment. */
export type DocsRoute =
  | { readonly kind: 'root' }
  | { readonly kind: 'trash' }
  | { readonly kind: 'doc'; readonly docId: string }
  | { readonly kind: 'row'; readonly docId: string; readonly rowId: string }

function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw).trim()
  } catch (_decodeErr: unknown) {
    // Keep malformed percent sequences literal so unknown-doc handling reports not found.
    return raw.trim()
  }
}

/**
 * Parse a browser location hash targeting the Docs panel.
 * @param rawHash - value of `window.location.hash`.
 * @returns the parsed Docs route, or `null` when the fragment targets another panel.
 */
export function parseDocsHash(rawHash: string): DocsRoute | null {
  const withoutQuery = rawHash.replace(/\?.*$/su, '').trim()
  if (!/^#\/docs(?:\/|$)/i.test(withoutQuery)) return null
  const rest = withoutQuery.slice('#/docs'.length).replace(/^\/+|\/+$/g, '')
  if (rest === '') return { kind: 'root' }
  // Reserved word: document ids are generated, so none is `trash`.
  if (rest === 'trash') return { kind: 'trash' }
  const segments = rest.split('/').filter(segment => segment.length > 0)
  const [first, second, third] = segments
  if (segments.length === 1 && first !== undefined) {
    const docId = decodeSegment(first)
    return docId === '' ? { kind: 'root' } : { kind: 'doc', docId }
  }
  if (segments.length === 3 && first !== undefined && second?.toLowerCase() === 'row' && third !== undefined) {
    const docId = decodeSegment(first)
    const rowId = decodeSegment(third)
    if (docId !== '' && rowId !== '') return { kind: 'row', docId, rowId }
  }
  return null
}

/**
 * Build the canonical URL fragment for one doc or database page.
 * @param docId - target document identifier.
 * @returns `#/docs/<encoded docId>`.
 */
export function formatDocsHash(docId: string): string {
  return `#/docs/${encodeURIComponent(docId)}`
}

/**
 * Build the canonical URL fragment for one database row.
 * @param docId - owning database document identifier.
 * @param rowId - target row identifier.
 * @returns `#/docs/<encoded docId>/row/<encoded rowId>`.
 */
export function formatDocsRowHash(docId: string, rowId: string): string {
  return `#/docs/${encodeURIComponent(docId)}/row/${encodeURIComponent(rowId)}`
}

/**
 * Put the shown page or the open Trash into the address while the Docs panel owns it. Passing `null` returns
 * `#/docs/<id>` to `#/docs`.
 * @param docId - shown document, or `null` on the start page.
 * @param trash - whether the Trash is open over the page.
 */
export function writeDocsHash(docId: string | null, trash = false): void {
  const current = parseDocsHash(window.location.hash)
  if (current === null) return
  if (trash || current.kind === 'trash') {
    if (trash && current.kind === 'trash') return
    const next = trash ? '#/docs/trash' : docId === null ? '#/docs' : formatDocsHash(docId)
    window.history.replaceState(window.history.state, '', next)
    return
  }
  if (docId === null) {
    if (current.kind !== 'root') window.location.hash = '#/docs'
    return
  }
  if (current.kind !== 'root' && current.docId === docId) return
  if (current.kind === 'root') window.history.replaceState(window.history.state, '', formatDocsHash(docId))
  else window.location.hash = formatDocsHash(docId)
}
