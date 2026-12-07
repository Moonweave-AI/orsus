/**
 * BibTeX and CSL JSON projections of bibliographic sources.
 * @module @moonweaveai/cantilune-experimental-evidence/bibliography
 */

import { assertNever } from '@moonweaveai/cantilune-util-values'
import { EvidenceError } from './errors.ts'
import { MAX_EPOCH_MS } from './ids.ts'
import type { CslItem, SourceRecord } from './types.ts'

/** Fields shared by the BibTeX and CSL projections of one source. */
interface BibliographyEntry {
  readonly key: string
  readonly title: string
  readonly url?: string
  readonly doi?: string
  readonly arxivId?: string
  readonly accessed: readonly [number, number, number]
  readonly cslType: string
}

function accessedParts(retrievedAt: number): readonly [number, number, number] {
  if (!Number.isFinite(retrievedAt) || Math.abs(retrievedAt) > MAX_EPOCH_MS) {
    throw new EvidenceError(`retrievedAt must be a finite epoch millisecond count within ±${MAX_EPOCH_MS}`, 'EVIDENCE_INPUT_INVALID')
  }
  const date = new Date(retrievedAt)
  /* v8 ignore next -- finite values within ±MAX_EPOCH_MS always construct a valid Date. */
  if (Number.isNaN(date.getTime())) throw new EvidenceError('retrievedAt is not a valid Date', 'EVIDENCE_INPUT_INVALID')
  return [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()]
}

function entryOf(source: SourceRecord): BibliographyEntry | undefined {
  const key = `source-${source.id.slice('source-'.length, 'source-'.length + 12)}`
  const accessed = accessedParts(source.retrievedAt)
  switch (source.kind) {
    case 'doi':
      return { key, title: `DOI ${source.locator}`, doi: source.locator, url: `https://doi.org/${source.locator}`, accessed, cslType: 'article-journal' }
    case 'arxiv':
      return { key, title: `arXiv:${source.locator}`, arxivId: source.locator, url: `https://arxiv.org/abs/${source.locator}`, accessed, cslType: 'article' }
    case 'url':
      return { key, title: source.locator, url: source.locator, accessed, cslType: 'webpage' }
    case 'dataset':
      return { key, title: source.locator, accessed, cslType: 'dataset' }
    case 'file':
    case 'session-event':
    case 'experiment-run':
      return undefined
    /* v8 ignore next 3 -- SourceKind is closed and every member is handled above. */
    default:
      return assertNever(source.kind)
  }
}

function bibliographyEntries(sources: readonly SourceRecord[]): readonly BibliographyEntry[] {
  return sources.flatMap(source => entryOf(source) ?? [])
}

const TEXT_ESCAPES = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  '&': '\\&',
  '%': '\\%',
  '$': '\\$',
  '#': '\\#',
  '_': '\\_',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
} as const

/** Escape LaTeX-special characters of a field that BibTeX styles typeset. */
function escapeText(value: string): string {
  return value.replace(/[\\{}&%$#_~^]/g, match => TEXT_ESCAPES[match as keyof typeof TEXT_ESCAPES])
}

/** Escape only the braces and backslashes that would unbalance a verbatim field. */
function escapeVerbatim(value: string): string {
  return value.replace(/[\\{}]/g, match => `\\${match}`)
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * Project sources into BibTeX. Only `doi`, `arxiv`, `url`, and `dataset` sources are bibliographic;
 * the title falls back to the locator because the ledger stores no bibliographic metadata.
 * @param sources - sources in output order.
 * @returns BibTeX text with one `@misc` entry per bibliographic source, or an empty string.
 */
export function formatBibTeX(sources: readonly SourceRecord[]): string {
  return bibliographyEntries(sources).map((entry) => {
    const fields: [string, string][] = [['title', escapeText(entry.title)]]
    if (entry.doi !== undefined) fields.push(['doi', escapeVerbatim(entry.doi)])
    if (entry.arxivId !== undefined) fields.push(['eprint', escapeVerbatim(entry.arxivId)], ['archiveprefix', 'arXiv'])
    if (entry.url !== undefined) fields.push(['url', escapeVerbatim(entry.url)])
    fields.push(['urldate', `${entry.accessed[0]}-${pad(entry.accessed[1])}-${pad(entry.accessed[2])}`])
    const body = fields.map(([name, value]) => `  ${name} = {${value}}`).join(',\n')
    return `@misc{${entry.key},\n${body}\n}\n`
  }).join('\n')
}

/**
 * Project sources into CSL JSON items under the same rules as {@link formatBibTeX}.
 * @param sources - sources in output order.
 * @returns one CSL item per bibliographic source.
 */
export function formatCslJson(sources: readonly SourceRecord[]): readonly CslItem[] {
  return bibliographyEntries(sources).map(entry => ({
    id: entry.key,
    type: entry.cslType,
    title: entry.title,
    ...(entry.doi === undefined ? {} : { DOI: entry.doi }),
    ...(entry.arxivId === undefined ? {} : { archive: 'arXiv', archive_location: entry.arxivId }),
    ...(entry.url === undefined ? {} : { URL: entry.url }),
    accessed: { 'date-parts': [[...entry.accessed]] },
  }))
}
