/** Distinguish a Feishu workspace selection from the existing remote MCP selections. */
import type { FeedFlow } from './types.ts'

const SITE = 'https:\\/\\/[A-Za-z0-9.-]+\\.feishu\\.cn'
const DOC = SITE + '\\/docx\\/[A-Za-z0-9]{8,96}\\/?'
const BASE = SITE + '\\/base\\/[A-Za-z0-9]{8,96}\\/?\\?table=tbl[A-Za-z0-9]{4,96}(?:&view=vew[A-Za-z0-9]{4,96})?'
const AUTHOR = 'ou_[A-Za-z0-9_-]{8,96}'
const OFFSET = '(?:0|[1-9][0-9]{0,6})'
const VERSION = '[1-9][0-9]{0,19}'
const RECORD_HISTORY = 'history/rec[A-Za-z0-9]{4,96}'

/** Exact resource selections for the Feishu OpenAPI user grant. */
export const feishuWorkspacePatterns = {
  F2: new RegExp(`^(?:${DOC}\\|history|${BASE}(?:\\|(?:offset/${OFFSET}|${RECORD_HISTORY}))?)$`),
  F5: new RegExp(`^(?:${DOC}\\|history(?:/${AUTHOR})?|${BASE}\\|(?:${RECORD_HISTORY}(?:/before/${VERSION})?|author/${AUTHOR}(?:/offset/${OFFSET})?))$`),
}

type FeishuWorkspaceSelection =
  | { kind: 'records'; url: URL; base: string; table: string; view?: string; author?: string; offset?: number }
  | { kind: 'record-history'; url: URL; base: string; table: string; record: string; before?: string }
  | { kind: 'document-history'; url: URL; document: string; author?: string }

/** Parse a direct Feishu Base or document history selection.
 * @param flow - Requested feed flow.
 * @param resource - Explicitly selected document, table, view, or record.
 * @returns The fixed workspace selection if it requires the OpenAPI grant.
 */
export function feishuWorkspaceSelection(flow: FeedFlow, resource: string | undefined): FeishuWorkspaceSelection | undefined {
  if (resource === undefined || (flow !== 'F2' && flow !== 'F5') || feishuWorkspacePatterns[flow].exec(resource)?.[0] !== resource) return undefined
  const [link = '', suffix] = resource.split('|')
  const url = URL.parse(link)
  if (!url || url.username || url.password || url.port || url.hash || !url.hostname.endsWith('.feishu.cn')) return undefined
  const [, type, id] = url.pathname.split('/')
  if (!id) return undefined
  const [mode, selector, continuation, cursor] = suffix?.split('/') ?? []
  if (type === 'docx') return { kind: 'document-history', url, document: id, ...(selector && { author: selector }) }
  const table = url.searchParams.get('table')
  if (!table) return undefined
  if (mode === 'history' && selector) return { kind: 'record-history', url, base: id, table, record: selector, ...(cursor && { before: cursor }) }
  const view = url.searchParams.get('view')
  const offset = mode === 'offset' ? selector : continuation === 'offset' ? cursor : undefined
  return { kind: 'records', url, base: id, table, ...(view && { view }), ...(mode === 'author' && selector && { author: selector }),
    ...(offset && { offset: Number(offset) }) }
}
