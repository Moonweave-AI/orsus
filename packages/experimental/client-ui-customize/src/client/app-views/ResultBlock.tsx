/**
 * `ResultBlock`: renders one untrusted read result according to an app's `ResultView` (`items`, `messages`, `files`,
 * `agenda`, `figures`, `table`, `document`, `image`), falling back cleanly to `table` and then readable plain text.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/app-views/ResultBlock
 */

import { useMemo, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, ExternalLink } from 'lucide-react'
import {
  Button, CodeBlock, MarkdownDelegateProvider, MarkdownText, useMarkdownDelegate, type MarkdownLabels,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import {
  extractObjectRows, formatScalarOrList, readField, readText, safeResultUrl, tintOf, type JsonObject,
} from './fields.ts'
import { pickLocalText, useAppViewsLocale, type AppViewsT } from './locales.ts'
import { AgendaView, FiguresView, FilesView } from './ResultMediaParts.tsx'
import { ItemsView, MessagesView, SafeExternalLink, type RowActionRenderers } from './ResultParts.tsx'
import css from './app-views.module.css'

/** Default number of rows rendered before offering `"Show more"`. */
export const DEFAULT_RESULT_ROW_LIMIT = 200

/** Props of {@link ResultBlock}. */
export interface ResultBlockProps {
  /** Declared result layout; absent or mismatched data falls back to `table`, then readable text. */
  readonly view?: ResultView | undefined
  /** Untrusted JSON result data from the connected app. */
  readonly data: JsonValue
  /** App accent hex (`#rrggbb`), softened through {@link tintOf}. */
  readonly accent?: string | undefined
  /** Maximum rows rendered initially (and revealed per step) for list/table forms; defaults to `200`. */
  readonly limit?: number | undefined
  /** Whether to render the inline `"Show more"` button beside the remaining-rows note; defaults to `true`. */
  readonly showMoreButton?: boolean | undefined
  /** Optional link handler invoked when a validated result address is opened. */
  readonly onOpen?: ((url: string) => void) | undefined
  /** Optional connection base address so same-origin `http:` links on self-hosted servers are permitted. */
  readonly baseUrl?: string | undefined
  /** Optional translator override. */
  readonly t?: AppViewsT | undefined
  /** Internal row-action slot used by `LiveViews`. */
  readonly rowActions?: RowActionRenderers | undefined
  /** Optional row selection callback for drill-down navigation (e.g. opening chat messages). */
  readonly onSelectRow?: ((row: JsonObject, index: number) => void) | undefined
}

const UNSAFE_COLS = new Set(['__proto__', 'constructor', 'prototype'])

interface TableColumn {
  readonly field: string
  readonly label: string
}

function formatCell(value: JsonValue | undefined): string {
  if (value === undefined || value === null) return ''
  const scalar = formatScalarOrList(value)
  if (scalar !== undefined) return scalar
  if (Array.isArray(value) && value.length === 0) return ''
  return JSON.stringify(value)
}

function compareCells(left: JsonValue | undefined, right: JsonValue | undefined, dir: 'asc' | 'desc'): number {
  const leftEmpty = left === undefined || left === null || left === ''
  const rightEmpty = right === undefined || right === null || right === ''
  if (leftEmpty && rightEmpty) return 0
  if (leftEmpty) return 1
  if (rightEmpty) return -1
  const sign = dir === 'asc' ? 1 : -1
  if (typeof left === 'number' && typeof right === 'number' && Number.isFinite(left) && Number.isFinite(right)) {
    return (left - right) * sign
  }
  return formatCell(left).localeCompare(formatCell(right), undefined, { numeric: true, sensitivity: 'base' }) * sign
}

function TableView({ columns, rows, t, rowActions }: {
  readonly columns: readonly TableColumn[]
  readonly rows: readonly JsonObject[]
  readonly t: AppViewsT
  readonly rowActions?: RowActionRenderers | undefined
}): ReactNode {
  const [sort, setSort] = useState<{ readonly field: string; readonly dir: 'asc' | 'desc' } | null>(null)
  const indexed = useMemo(() => {
    const base = rows.map((row, index) => ({ row, index }))
    if (sort === null) return base
    return [...base].sort((a, b) => compareCells(readField(a.row, sort.field), readField(b.row, sort.field), sort.dir))
  }, [rows, sort])

  const cycleSort = (field: string): void => {
    setSort((current) => {
      if (current === null || current.field !== field) return { field, dir: 'asc' }
      if (current.dir === 'asc') return { field, dir: 'desc' }
      return null
    })
  }

  return (
    <div className={css.tableScroll} role="region" tabIndex={0} aria-label={t('view.table')}>
      <table className={css.table}>
        <thead>
          <tr>
            {columns.map((col) => {
              const active = sort?.field === col.field ? sort.dir : undefined
              const ariaSort = active === 'asc' ? 'ascending' : active === 'desc' ? 'descending' : 'none'
              return (
                <th key={col.field} className={css.th} scope="col" aria-sort={ariaSort}>
                  <button
                    type="button"
                    className={css.sortBtn}
                    aria-label={t('view.sortBy', { column: col.label })}
                    onClick={() => { cycleSort(col.field) }}
                  >
                    <span>{col.label}</span>
                    {active === 'asc'
                      ? <ArrowUp size={12} aria-hidden="true" />
                      : active === 'desc'
                        ? <ArrowDown size={12} aria-hidden="true" />
                        : <ArrowUpDown size={12} aria-hidden="true" />}
                  </button>
                </th>
              )
            })}
            {rowActions !== undefined && <th className={css.th} scope="col" aria-hidden="true" />}
          </tr>
        </thead>
        <tbody>
          {indexed.map(({ row, index }) => {
            const below = rowActions?.renderBelow(row, index)
            return [
              <tr key={`row-${String(index)}`}>
                {columns.map((col) => {
                  const val = readField(row, col.field)
                  const numeric = typeof val === 'number' && Number.isFinite(val)
                  return (
                    <td key={col.field} className={`${css.td ?? ''}${numeric ? ` ${css.tdNum ?? ''}` : ''}`}>
                      {formatCell(val)}
                    </td>
                  )
                })}
                {rowActions !== undefined && <td className={css.td}>{rowActions.renderEnd(row, index)}</td>}
              </tr>,
              below !== null && below !== undefined ? (
                <tr key={`below-${String(index)}`}>
                  <td className={css.td} colSpan={columns.length + 1}>{below}</td>
                </tr>
              ) : null,
            ]
          })}
        </tbody>
      </table>
    </div>
  )
}

function DocumentView({ view, data, t, baseUrl, onOpen, fallback }: {
  readonly view: Extract<ResultView, { readonly kind: 'document' }>
  readonly data: JsonValue
  readonly t: AppViewsT
  readonly baseUrl?: string | undefined
  readonly onOpen?: ((url: string) => void) | undefined
  /** Draws data that holds no document text. */
  readonly fallback: () => ReactNode
}): ReactNode {
  const outerDelegate = useMarkdownDelegate()
  const mdLabels: MarkdownLabels = useMemo(() => ({
    code: { copyLabel: t('view.copy'), copiedLabel: t('view.copied') },
    footnotes: t('view.footnote'),
  }), [t])
  const rawText = view.text.trim() === '' && typeof data === 'string' ? data : readField(data, view.text)
  if (typeof rawText !== 'string') return fallback()
  const title = readText(data, view.title)
  const href = view.url === undefined ? undefined : safeResultUrl(readField(data, view.url), baseUrl)

  const openCheckedLink = (candidate: string): void => {
    const safe = safeResultUrl(candidate, baseUrl)
    if (safe === undefined) return
    if (onOpen !== undefined) {
      onOpen(safe)
      return
    }
    if (outerDelegate.openExternalLink !== undefined) {
      outerDelegate.openExternalLink(safe)
      return
    }
    window.open(safe, '_blank', 'noopener,noreferrer')
  }

  return (
    <div>
      {(title !== undefined || href !== undefined) && (
        <div className={css.docHead}>
          {title !== undefined ? <h3 className={css.docTitle}>{title}</h3> : <span />}
          {href !== undefined && (
            <SafeExternalLink href={href} onOpen={onOpen} className={css.safeLinkAccent}>
              <ExternalLink size={12} aria-hidden="true" />
              <span>{t('view.open')}</span>
            </SafeExternalLink>
          )}
        </div>
      )}
      {view.format === 'markdown' ? (
        <MarkdownDelegateProvider
          openExternalLink={openCheckedLink}
          filterUrl={candidate => (candidate.startsWith('#') ? true : safeResultUrl(candidate, baseUrl))}
          holdRemoteImages={(host, alt) => t('view.holdImage', { host, alt })}
        >
          <MarkdownText text={rawText} labels={mdLabels} />
        </MarkdownDelegateProvider>
      ) : view.format === 'code' ? (
        <CodeBlock code={rawText} copyLabel={t('view.copy')} copiedLabel={t('view.copied')} />
      ) : (
        <pre className={css.plainDoc}>{rawText}</pre>
      )}
    </div>
  )
}

function ImageView({ view, data, t }: {
  readonly view: Extract<ResultView, { readonly kind: 'image' }>
  readonly data: JsonValue
  readonly t: AppViewsT
}): ReactNode | null {
  const rawSvg = view.svg.trim() === '' && typeof data === 'string' ? data : readField(data, view.svg)
  if (typeof rawSvg !== 'string' || !/<svg[\s>]/i.test(rawSvg)) return null
  const title = readText(data, view.title)
  const src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(rawSvg)}`
  return (
    <figure className={css.imageFigure}>
      <img className={css.svgImage} src={src} alt={title ?? t('view.imageAlt')} />
      {title !== undefined && <figcaption className={css.imageCaption}>{title}</figcaption>}
    </figure>
  )
}

function formatReadableText(data: JsonValue): string | undefined {
  if (data === null) return undefined
  if (typeof data === 'string') return data.trim() === '' ? undefined : data
  if (typeof data === 'number') return Number.isFinite(data) ? String(data) : undefined
  if (typeof data === 'boolean') return String(data)
  if (Array.isArray(data)) {
    if (data.length === 0) return undefined
    const scalar = formatScalarOrList(data)
    return scalar ?? JSON.stringify(data, null, 2)
  }
  const entries = Object.entries(data).filter(([key, val]) => !UNSAFE_COLS.has(key) && val !== null)
  if (entries.length === 0) return undefined
  const allFlat = entries.every(([, val]) => formatScalarOrList(val) !== undefined)
  if (allFlat) {
    return entries.map(([key, val]) => `${key}: ${formatScalarOrList(val) ?? ''}`).join('\n')
  }
  return JSON.stringify(data, null, 2)
}

function inferColumns(rows: readonly JsonObject[]): readonly TableColumn[] {
  const first = rows[0]
  if (first === undefined) return []
  return Object.keys(first)
    .filter(key => !UNSAFE_COLS.has(key))
    .map(key => ({ field: key, label: key }))
}

function clipRows(rows: readonly JsonObject[], limit: number | undefined): {
  readonly shown: readonly JsonObject[]
  readonly hidden: number
} {
  if (limit === undefined || !Number.isFinite(limit) || limit <= 0 || rows.length <= limit) {
    return { shown: rows, hidden: 0 }
  }
  const cap = Math.trunc(limit)
  return { shown: rows.slice(0, cap), hidden: rows.length - cap }
}

/**
 * Render the untrusted data of one read operation according to its {@link ResultView}.
 * Missing or ill-typed fields leave their slot empty; unknown or mismatched payloads fall back to a sortable table and
 * then to readable plain text.
 * @param props - view definition, data, accent colour, optional row limit, link callback, and base URL.
 * @returns the rendered result block.
 */
export function ResultBlock(props: ResultBlockProps): ReactNode {
  const { view, data, accent, limit, showMoreButton = true, onOpen, baseUrl, rowActions, onSelectRow } = props
  const { t, zh } = useAppViewsLocale(props.t)
  const style = useMemo(() => tintOf(accent), [accent])
  const step = limit !== undefined && Number.isFinite(limit) && limit > 0 ? Math.trunc(limit) : DEFAULT_RESULT_ROW_LIMIT
  const [extraState, setExtraState] = useState<{ readonly data: JsonValue; readonly extra: number }>({ data, extra: 0 })
  const extra = extraState.data === data ? extraState.extra : 0
  const effectiveLimit = step + extra

  const renderMore = (hidden: number): ReactNode => (
    hidden <= 0 ? null : (
      <div className={css.moreBar}>
        <p className={css.moreNote}>{t('view.moreRows', { n: hidden })}</p>
        {showMoreButton && (
          <Button size="xs" variant="secondary" onClick={() => { setExtraState({ data, extra: extra + step }) }}>
            {t('live.showMore')}
          </Button>
        )}
      </div>
    )
  )

  const fallback = (): ReactNode => {
    const extracted = extractObjectRows(data)
    if (extracted.status === 'ok') {
      if (extracted.rows.length === 0) return <p className={css.emptyLine}>{t('view.empty')}</p>
      const columns = inferColumns(extracted.rows)
      if (columns.length > 0) {
        const { shown, hidden } = clipRows(extracted.rows, effectiveLimit)
        return (
          <>
            <TableView columns={columns} rows={shown} t={t} rowActions={rowActions} />
            {renderMore(hidden)}
          </>
        )
      }
    }
    const readable = formatReadableText(data)
    return readable === undefined
      ? <p className={css.emptyLine}>{t('view.empty')}</p>
      : <pre className={css.plainDoc}>{readable}</pre>
  }

  const renderBody = (): ReactNode => {
    if (view === undefined) return fallback()
    switch (view.kind) {
      case 'document':
        return <DocumentView view={view} data={data} t={t} baseUrl={baseUrl} onOpen={onOpen} fallback={fallback} />
      case 'image': {
        const img = ImageView({ view, data, t })
        return img ?? fallback()
      }
      case 'items':
      case 'messages':
      case 'files':
      case 'agenda':
      case 'figures':
      case 'table': {
        const extracted = extractObjectRows(data, view.rows)
        if (extracted.status === 'invalid') return fallback()
        if (extracted.rows.length === 0) return <p className={css.emptyLine}>{t('view.empty')}</p>
        const { shown, hidden } = clipRows(extracted.rows, effectiveLimit)
        let body: ReactNode
        switch (view.kind) {
          case 'items':
            body = (
              <ItemsView
                view={view}
                rows={shown}
                t={t}
                zh={zh}
                baseUrl={baseUrl}
                onOpen={onOpen}
                rowActions={rowActions}
                onSelectRow={onSelectRow}
              />
            )
            break
          case 'messages':
            body = <MessagesView view={view} rows={shown} t={t} baseUrl={baseUrl} onOpen={onOpen} />
            break
          case 'files':
            body = <FilesView view={view} rows={shown} t={t} baseUrl={baseUrl} onOpen={onOpen} />
            break
          case 'agenda':
            body = <AgendaView view={view} rows={shown} t={t} zh={zh} baseUrl={baseUrl} onOpen={onOpen} />
            break
          case 'figures':
            body = <FiguresView view={view} rows={shown} zh={zh} />
            break
          case 'table': {
            const columns = view.columns !== undefined && view.columns.length > 0
              ? view.columns.map(col => ({ field: col.field, label: pickLocalText(col.label, zh) }))
              : inferColumns(shown)
            if (columns.length === 0) return fallback()
            body = <TableView columns={columns} rows={shown} t={t} rowActions={rowActions} />
            break
          }
        }
        return (
          <>
            {body}
            {renderMore(hidden)}
          </>
        )
      }
    }
  }

  return (
    <div className={css.root} style={style}>
      {renderBody()}
    </div>
  )
}
