/* oxlint-disable @stylistic/max-len -- compact JSX keeps all database views and filter/sort builders readable */
/**
 * Reusable Notion-grade DatabaseSurface rendered both as a full page (DbPage) and embedded inline inside DocPage
 * for `inline_db` and `linked_db` blocks. Supports all core views (Table, Board, Gallery, List, Feed, Dashboard,
 * Calendar, Timeline, Bar/Line/Donut/Pie Charts, Form) with persisted per-view `filters`, `sorts`, `groupBy`,
 * `hiddenProperties`, and `chartConfig`, arbitrary property filter rules, multi-column sorting, canonical
 * `PersonPicker`/`PersonAvatar`, `EntityRichText` rendering, and opening any row as a full Space page.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/DatabaseSurface
 */

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowLeft, ArrowRight, ArrowUpDown, BarChart3, Calculator, CalendarDays, CalendarPlus, Check as CheckIcon,
  ChevronDown, ChevronLeft, ChevronRight, Clock, Columns3, Copy, Download, ExternalLink, EyeOff, FileSpreadsheet,
  FunctionSquare, GanttChart, Gauge, Hash, Layers, LayoutGrid, Link2, List, ListChecks, ListFilter, Maximize2,
  Ellipsis, Newspaper, PanelRight, Paperclip, Pencil, PieChart, Plus, Rows3, Search, Sigma, Table2, Trash2,
  TrendingUp, Type, Upload, User, X,
} from 'lucide-react'
import { CATEGORY_HUES, ConfirmDialog, Dialog, EntityRichText, MenuSurface, Modal, QuietField, kit, Button, EmptyState, isComposingKey, useUnmountSave, toSpreadsheetText } from '@moonweaveai/orsus-client-ui-primitives'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { serializeDbView, type DocsController, type Outcome } from './controller.ts'
import { ChartDbView, DashboardDbView, FeedDbView, FormDbView, ListDbView, TimelineDbView } from './DatabaseViews.tsx'
import { DatabaseEmbed } from './DatabaseEmbed.tsx'
import { DatabaseImportDialog } from './DatabaseImportDialog.tsx'
import { PropsPopover } from './PropsPopover.tsx'
import { RowExtras } from './RowExtras.tsx'
import { BUILTIN_COL_IDS, DEFAULT_SCHEMA, RISK_LIST, STATUS_LIST, parseCsvRows, parseDbNumber, splitList } from './database-csv.ts'
import { DatabaseRowPage, type OpenMode } from './DatabaseRowPage.tsx'
import { downloadDoc } from './Dialogs.tsx'
import type { DocsKey, DocsT } from './locales.ts'
import { personOf, pickerItems } from './people.ts'
import { formatDocsRowHash } from './route.ts'
import { docIcon } from './tree.ts'
import type {
  DbCellValue, DbChartConfigEntity, DbFilterOp, DbPropertyEntity, DbPropertyType, DbRowEntity, DbRowRisk,
  DbRowStatus, DbViewEntity, DbViewFilterEntity, DbViewKind, DbViewSortEntity, DocEntity, Person,
} from './types.ts'
import css from './Docs.module.css'

const {
  Badge, Check, I, IconButton, InlineProperty, InlineText, Menu, OverlayPanel,
  PersonAvatar, PersonPicker, Picker, Popover, PropertyGrid, PropertyRow, SelectMenu, useIndicator, useRemembered,
} = kit

export type { OpenMode }

const EVENT_HUES = CATEGORY_HUES.slice(0, 9)

/** Categorical token hue of a row's stored 0-359 colour angle. */
const eventHue = (angle: number): string => EVENT_HUES[Math.floor((((angle % 360) + 360) % 360) / 40)] ?? 'slate'

/**
 * A select list opened inside the filter or sort builder is portalled outside it, so a press on one of its
 * options must not count as a press outside the builder.
 */
const choiceListOpen = (): boolean => document.querySelector('[data-popover-portal][role="listbox"]') !== null

/** Calculation mode for the Table view bottom summary row. */
export type CalcMode = 'count' | 'sum' | 'avg' | 'percent_checked'

/** Per-view persisted query/layout configuration shared by full-page views and linked database blocks. */
export type DbViewConfig = Pick<
  DbViewEntity,
  'filters' | 'filterLogic' | 'sorts' | 'groupBy' | 'hiddenProperties' | 'chartConfig' | 'colWidths' | 'colCalcs'
>

/** All supported database view kinds in menu order (including Bar/Line/Donut/Pie charts and Form). */
export const ALL_DB_VIEW_KINDS: readonly DbViewKind[] = [
  'table', 'board', 'gallery', 'list', 'feed', 'dashboard',
  'calendar', 'timeline', 'chart_bar', 'chart_line', 'chart_donut', 'chart_pie', 'form',
]

/** Filter operators exposed in the interactive Filter Builder UI. */
export const FILTER_UI_OPS = [
  'eq', 'neq', 'contains', 'not_contains', 'starts_with', 'ends_with',
  'gt', 'gte', 'lt', 'lte', 'is_empty', 'is_not_empty', 'in', 'not_in',
] as const

/** Properties whose values the filter menu and the list operators offer as checkboxes. */
const CHOICE_PROPERTIES: ReadonlySet<string> = new Set(['status', 'owner', 'risk'])

const isListOp = (op: DbFilterOp): boolean => op === 'in' || op === 'not_in'

/** The values a rule names; a list operator may hold several. */
function filterValues(rule: DbViewFilterEntity): readonly string[] {
  const value = rule.value
  if (value === undefined || value === null || value === '') return []
  return typeof value === 'object' ? value : [String(value)]
}

/** Props of {@link DatabaseSurface}. */
export interface DatabaseSurfaceProps {
  readonly t: DocsT
  readonly lang: string
  readonly now: number
  readonly commands: DocsController
  readonly doc: DocEntity
  /** All Space docs (used for `relation` property values and checking existing row pages). */
  readonly docs?: readonly DocEntity[]
  readonly people: readonly Person[]
  readonly report?: (outcome: Outcome, done?: string) => void
  readonly onOpenDoc: (id: string) => void
  /** Render inside an inline/linked block container with its own independent persisted view/filter/sort state. */
  readonly embedded?: boolean
  /** Initial view kind for linked/embedded database blocks. */
  readonly initialViewKind?: DbViewKind
  /** Optional persisted per-block view config for `inline_db` / `linked_db`. */
  readonly viewConfig?: DbViewConfig
  /** Optional callback when an embedded/linked database changes its active view kind. */
  readonly onViewKindChange?: (kind: DbViewKind) => void
  /** Optional callback when an embedded/linked database updates its persisted filters/sorts/groupBy/hidden/chartConfig. */
  readonly onViewConfigChange?: (config: DbViewConfig) => void
  /** Page head shown above the toolbar of a full-page database. */
  readonly header?: ReactNode
  /** Open the task a row links to. */
  readonly onOpenTask?: (id: string) => void
  /** Optional row id routed via `#/docs/<docId>/row/<rowId>` to open once present. */
  readonly routedRowId?: string
  /** The reader may not write: rows, columns and views cannot be changed. */
  readonly readOnly?: boolean
}

const FALLBACK_VIEW: DbViewEntity = { id: 'v-table', name: 'Table', kind: 'table' }

const DEFAULT_VIEWS: readonly DbViewEntity[] = [
  FALLBACK_VIEW,
  { id: 'v-board', name: 'Board', kind: 'board' },
  { id: 'v-gallery', name: 'Gallery', kind: 'gallery' },
  { id: 'v-calendar', name: 'Calendar', kind: 'calendar' },
]

const DB_PROP_TYPES: readonly DbPropertyType[] = [
  'text', 'number', 'select', 'multi', 'multi_select', 'status', 'date', 'person', 'checkbox', 'url', 'relation',
  'files', 'rollup', 'formula', 'created_time', 'last_edited_time',
]

const DEFAULT_COL_NAMES: Readonly<Record<string, { readonly raw: string; readonly key: DocsKey }>> = {
  name: { raw: 'Name', key: 'db.col.name' },
  status: { raw: 'Status', key: 'db.col.status' },
  owner: { raw: 'Owner', key: 'db.col.owner' },
  date: { raw: 'Target', key: 'db.col.date' },
  area: { raw: 'Area', key: 'db.col.area' },
  risk: { raw: 'Risk', key: 'db.col.risk' },
}

/** Stored names the Host gives the built-in views; a view still carrying one is labeled in the UI language. */
const DEFAULT_VIEW_NAMES: Readonly<Record<string, { readonly raw: string; readonly key: DocsKey }>> = {
  'v-table': { raw: 'Table', key: 'db.table' },
  'v-board': { raw: 'Board', key: 'db.board' },
  'v-gallery': { raw: 'Gallery', key: 'db.gallery' },
  'v-calendar': { raw: 'Calendar', key: 'db.calendar' },
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

const CALC_MODES: readonly CalcMode[] = ['count', 'sum', 'avg', 'percent_checked']

/**
 * Format an ISO `'YYYY-MM-DD'` database date for single-line display in Table, Board, or RowPeek.
 * @param iso - ISO date string.
 * @param lang - active UI locale code.
 * @param mode - `'short'` (`Nov 29, 2026`), `'monthDay'` (`Nov 29`), or `'long'` (`November 29, 2026`).
 * @returns localized formatted date, or the original string if unparseable.
 */
export function formatDbDate(iso: string, lang: string, mode: 'short' | 'monthDay' | 'long' = 'short'): string {
  const match = ISO_DATE_RE.exec(iso.trim())
  if (match === null) return iso
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  const locale = lang.startsWith('zh') ? 'zh-CN' : 'en-US'
  const options: Intl.DateTimeFormatOptions = mode === 'monthDay'
    ? { month: 'short', day: 'numeric' }
    : { month: mode === 'long' ? 'long' : 'short', day: 'numeric', year: 'numeric' }
  return new Intl.DateTimeFormat(locale, options).format(date)
}

/** Local calendar day as `YYYY-MM-DD`. */
function isoDay(day: Date): string {
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
}

function statusTone(status: DbRowStatus): 'accent' | 'success' | 'info' | 'danger' | undefined {
  switch (status) {
    case 'progress': return 'accent'
    case 'done': return 'success'
    case 'review': return 'info'
    case 'blocked': return 'danger'
    case 'todo': return undefined
  }
}

function viewIcon(kind: DbViewKind) {
  switch (kind) {
    case 'table': return Table2
    case 'board': return Columns3
    case 'gallery': return LayoutGrid
    case 'list': return List
    case 'feed': return Newspaper
    case 'dashboard': return Gauge
    case 'calendar': return CalendarDays
    case 'timeline': return GanttChart
    case 'chart':
    case 'chart_bar': return BarChart3
    case 'chart_line': return TrendingUp
    case 'chart_donut':
    case 'chart_pie': return PieChart
    case 'form': return FileSpreadsheet
  }
}

function propTypeIcon(type: DbPropertyType) {
  switch (type) {
    case 'text': return Type
    case 'number': return Hash
    case 'select':
    case 'status': return ChevronRight
    case 'multi':
    case 'multi_select': return ListChecks
    case 'date': return CalendarDays
    case 'person': return User
    case 'checkbox': return CheckIcon
    case 'url':
    case 'relation': return Link2
    case 'files': return Paperclip
    case 'rollup': return Sigma
    case 'formula': return FunctionSquare
    case 'created_time':
    case 'last_edited_time': return Clock
  }
}

/** Minimum width and share of free space of a table column that has no stored width. */
function defaultColTrack(col: DbPropertyEntity): { readonly min: number; readonly weight: number } {
  // The status column holds the widest built-in chip.
  if (col.id === 'status') return { min: 128, weight: 1 }
  if (col.type === 'person') return { min: 120, weight: 1.4 }
  return { min: col.type === 'date' ? 118 : 90, weight: 1 }
}

type WeekStartDay = 'sunday' | 'monday' | 'saturday'

function readDocumentWeekStart(): WeekStartDay {
  if (typeof document === 'undefined') return 'monday'
  const raw = (document.documentElement.dataset.weekStart ?? document.body.dataset.weekStart ?? 'monday').toLowerCase()
  if (raw === 'sunday' || raw === 'saturday' || raw === 'monday') return raw
  return 'monday'
}

function evaluateRowFormula(expr: string, row: DbRowEntity): string {
  const trimmed = expr.trim()
  if (trimmed === '') return ''
  return trimmed
    .replaceAll('{title}', () => row.title)
    .replaceAll('{status}', () => row.status)
    .replaceAll('{risk}', () => row.risk)
    .replaceAll('{date}', () => row.date)
    .replaceAll('{owner}', () => row.owner)
}

function colLabel(col: DbPropertyEntity, t: DocsT): string {
  const def = DEFAULT_COL_NAMES[col.id]
  return def !== undefined && col.name === def.raw ? t(def.key) : col.name
}

function safeExternalUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (trimmed === '') return null
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(\/.*)?$/.test(trimmed)) return `https://${trimmed}`
  return null
}

function rawFieldValue(row: DbRowEntity, property: string): DbCellValue | undefined {
  switch (property) {
    case 'name':
    case 'title': return row.title
    case 'status': return row.status
    case 'owner': return row.owner
    case 'date': return row.date
    case 'area': return row.area
    case 'risk': return row.risk
    case 'note': return row.note
    default: return row.values?.[property]
  }
}

function cellToString(row: DbRowEntity, col: DbPropertyEntity): string {
  const val = rawFieldValue(row, col.id)
  if (val === undefined) return ''
  if (Array.isArray(val)) return val.join('; ')
  return String(val)
}

/**
 * Evaluate one persisted {@link DbViewFilterEntity} predicate against a database row.
 * Supports `eq`, `neq`, `contains`, `not_contains`, `starts_with`, `ends_with`,
 * `gt`, `gte`, `lt`, `lte`, `is_empty`, `is_not_empty`, `in`, and `not_in`.
 * @param row - database row entity.
 * @param filter - filter predicate.
 * @param people - Space members/agents for matching person display names as well as ids.
 * @returns true when the row satisfies `filter`.
 */
export function matchesDbFilter(row: DbRowEntity, filter: DbViewFilterEntity, people: readonly Person[] = []): boolean {
  const raw = rawFieldValue(row, filter.property)
  const isEmpty = raw === undefined
    || raw === ''
    || (Array.isArray(raw) && raw.length === 0)

  if (filter.op === 'is_empty') return isEmpty
  if (filter.op === 'is_not_empty') return !isEmpty

  const needle = filter.value
  if (needle === undefined || needle === null || needle === '') return true

  const rawText = Array.isArray(raw) ? raw.join(' ') : raw === undefined ? '' : String(raw)
  const personName = filter.property === 'owner' && typeof raw === 'string' && raw !== ''
    ? people.find(p => p.id === raw)?.name ?? ''
    : ''
  const rawLower = rawText.toLowerCase()
  const personLower = personName.toLowerCase()
  const needleStr = Array.isArray(needle) ? needle.join(',') : String(needle)
  const needleLower = needleStr.toLowerCase()

  switch (filter.op) {
    case 'eq':
      if (Array.isArray(raw)) return raw.some(item => String(item).toLowerCase() === needleLower)
      return rawLower === needleLower || (personLower !== '' && personLower === needleLower)
    case 'neq':
      if (Array.isArray(raw)) return !raw.some(item => String(item).toLowerCase() === needleLower)
      return rawLower !== needleLower && (personLower === '' || personLower !== needleLower)
    case 'contains':
      return rawLower.includes(needleLower) || (personLower !== '' && personLower.includes(needleLower))
    case 'not_contains':
      return !rawLower.includes(needleLower) && (personLower === '' || !personLower.includes(needleLower))
    case 'starts_with':
      return rawLower.startsWith(needleLower) || (personLower !== '' && personLower.startsWith(needleLower))
    case 'ends_with':
      return rawLower.endsWith(needleLower) || (personLower !== '' && personLower.endsWith(needleLower))
    case 'in': {
      const list = filterValues(filter).map(v => v.trim().toLowerCase()).filter(Boolean)
      if (list.length === 0) return true
      if (Array.isArray(raw)) return raw.some(item => list.includes(String(item).toLowerCase()))
      return list.includes(rawLower) || (personLower !== '' && list.includes(personLower))
    }
    case 'not_in': {
      const list = filterValues(filter).map(v => v.trim().toLowerCase()).filter(Boolean)
      if (list.length === 0) return true
      if (Array.isArray(raw)) return !raw.some(item => list.includes(String(item).toLowerCase()))
      return !list.includes(rawLower) && (personLower === '' || !list.includes(personLower))
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      // An empty cell is neither above nor below a value.
      if (isEmpty) return false
      const aNum = typeof raw === 'number' ? raw : Number(raw)
      const bNum = typeof needle === 'number' ? needle : parseDbNumber(needleStr) ?? Number.NaN
      if (!Number.isNaN(aNum) && !Number.isNaN(bNum)) {
        if (filter.op === 'gt') return aNum > bNum
        if (filter.op === 'gte') return aNum >= bNum
        if (filter.op === 'lt') return aNum < bNum
        return aNum <= bNum
      }
      const cmp = rawLower.localeCompare(needleLower)
      if (filter.op === 'gt') return cmp > 0
      if (filter.op === 'gte') return cmp >= 0
      if (filter.op === 'lt') return cmp < 0
      return cmp <= 0
    }
  }
}

/**
 * Sort database rows according to an ordered list of multi-column {@link DbViewSortEntity} rules.
 * @param rows - rows to sort.
 * @param sorts - ordered sort rules (primary first).
 * @param schema - database schema columns.
 * @returns sorted copy of `rows`.
 */
export function sortDbRows(
  rows: readonly DbRowEntity[],
  sorts: readonly DbViewSortEntity[],
  schema: readonly DbPropertyEntity[],
): readonly DbRowEntity[] {
  if (sorts.length === 0) return rows
  const colById = new Map(schema.map(col => [col.id, col]))
  return [...rows].sort((a, b) => {
    for (const rule of sorts) {
      const dir = rule.dir === 'desc' ? -1 : 1
      const col = colById.get(rule.property)
      let cmp = 0
      if (rule.property === 'name' || rule.property === 'title') {
        cmp = a.title.localeCompare(b.title)
      } else if (rule.property === 'status') {
        cmp = a.status.localeCompare(b.status)
      } else if (rule.property === 'owner') {
        cmp = a.owner.localeCompare(b.owner)
      } else if (rule.property === 'date') {
        cmp = a.date.localeCompare(b.date)
      } else if (rule.property === 'risk') {
        cmp = RISK_LIST.indexOf(a.risk) - RISK_LIST.indexOf(b.risk)
      } else if (col !== undefined && col.type === 'number') {
        const an = typeof a.values?.[col.id] === 'number' ? (a.values[col.id] as number) : Number.NEGATIVE_INFINITY
        const bn = typeof b.values?.[col.id] === 'number' ? (b.values[col.id] as number) : Number.NEGATIVE_INFINITY
        cmp = an - bn
      } else if (col !== undefined && col.type === 'checkbox') {
        cmp = Number(a.values?.[col.id] === true) - Number(b.values?.[col.id] === true)
      } else if (col !== undefined) {
        cmp = cellToString(a, col).localeCompare(cellToString(b, col))
      } else {
        const av = rawFieldValue(a, rule.property)
        const bv = rawFieldValue(b, rule.property)
        cmp = String(av ?? '').localeCompare(String(bv ?? ''))
      }
      if (cmp !== 0) return dir * cmp
    }
    return 0
  })
}

function toCsv(rows: readonly DbRowEntity[], schema: readonly DbPropertyEntity[]): string {
  const esc = (v: string): string => {
    const text = toSpreadsheetText(v)
    return /[,"\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
  }
  const head = [...schema.map(c => c.name), 'Note'].map(esc).join(',')
  const body = rows.map(r => [...schema.map(col => cellToString(r, col)), r.note ?? ''].map(esc).join(','))
  return `${[head, ...body].join('\n')}\n`
}

function serializeCellPatch(val: DbCellValue | null): JsonValue {
  if (val === null) return null
  if (Array.isArray(val)) return val.map(item => String(item))
  return val as string | number | boolean
}

function computeColSummary(rows: readonly DbRowEntity[], col: DbPropertyEntity, mode: CalcMode): string {
  if (mode === 'count') return String(rows.length)
  if (mode === 'percent_checked') {
    if (rows.length === 0) return '0%'
    const checked = col.id === 'status'
      ? rows.filter(r => r.status === 'done').length
      : rows.filter(r => r.values?.[col.id] === true).length
    return `${Math.round((checked / rows.length) * 100)}%`
  }
  const nums = rows
    .map(r => r.values?.[col.id])
    .filter((v): v is number => typeof v === 'number' && !Number.isNaN(v))
  if (nums.length === 0) return '0'
  const sum = nums.reduce((a, b) => a + b, 0)
  return mode === 'sum' ? sum.toLocaleString() : (Math.round((sum / nums.length) * 100) / 100).toLocaleString()
}

/**
 * Reusable Notion-style DatabaseSurface with all core views, persisted per-view filters/sorts/groupBy/hiddenProperties/chartConfig,
 * canonical PersonPicker/PersonAvatar, EntityRichText rendering, and row-to-Space-page opening.
 * @param props - database doc, people, commands, and optional embedded flags.
 * @returns the interactive database workspace.
 */
export function DatabaseSurface(props: DatabaseSurfaceProps): ReactNode {
  const {
    t, lang, now, commands, doc, docs = [], people, report = () => undefined, onOpenDoc,
    embedded = false, initialViewKind, viewConfig, onViewKindChange, onViewConfigChange, header, onOpenTask,
    routedRowId,
  } = props
  // An embedded database has its own access; it is read-only until that is known.
  const [own, setOwn] = useState<{ readonly id: string; readonly writable: boolean } | null>(null)
  const ownAccess = embedded && props.readOnly === undefined
  useEffect(() => {
    if (!ownAccess) return
    let active = true
    void commands.mayWrite(doc.id).then((writable) => { if (active) setOwn({ id: doc.id, writable }) })
    return () => { active = false }
  }, [commands, doc.id, doc.rev, ownAccess])
  const readOnly = props.readOnly ?? (ownAccess && !(own?.id === doc.id && own.writable))
  const [openMode, setOpenMode] = useRemembered<OpenMode>(`docs.db.openMode.${doc.id}`, 'side')
  const db = doc.db
  const storedViews = db?.views.length ? db.views : DEFAULT_VIEWS
  const [optimisticViews, setOptimisticViews] = useState<readonly DbViewEntity[] | null>(null)
  // While a save is under way, the stored views are older than what was typed.
  const savingViews = useRef(0)
  const [root, setRoot] = useState<HTMLElement | null>(null)
  // A reader's view settings are local, so another member's change does not replace them.
  useEffect(() => { if (!readOnly && savingViews.current === 0) setOptimisticViews(null) }, [doc.id, doc.rev, db?.views])
  useEffect(() => { setOptimisticViews(null) }, [doc.id])
  const views = optimisticViews ?? storedViews

  const schema = db?.schema.length ? db.schema : DEFAULT_SCHEMA
  const rawRows = db?.rows ?? []
  const docById = useMemo(() => new Map(docs.map(d => [d.id as string, d])), [docs])
  const rows = useMemo<readonly DbRowEntity[]>(() => {
    const out: DbRowEntity[] = []
    for (const row of rawRows) {
      if (row.rowPageId === undefined) {
        out.push(row)
        continue
      }
      const linked = docById.get(row.rowPageId)
      if (linked === undefined) {
        out.push(row)
        continue
      }
      if (linked.trashed === true) continue
      out.push({
        ...row,
        title: linked.title,
        ...(linked.icon !== undefined ? { icon: linked.icon } : {}),
      })
    }
    return out
  }, [rawRows, docById])

  const [activeViewId, setActiveViewId] = useState<string>(() => {
    if (embedded && initialViewKind !== undefined) {
      return views.find(v => v.kind === initialViewKind)?.id ?? views[0]?.id ?? 'v-table'
    }
    return views[0]?.id ?? 'v-table'
  })
  const [embeddedKind, setEmbeddedKind] = useState<DbViewKind>(initialViewKind ?? views[0]?.kind ?? 'table')
  const [embeddedConfig, setEmbeddedConfig] = useState<DbViewConfig>(() => viewConfig ?? {})
  useEffect(() => {
    // A reader's local view choice outlives the parent's re-renders.
    if (viewConfig !== undefined && onViewConfigChange !== undefined) setEmbeddedConfig(viewConfig)
  }, [viewConfig])

  const [weekStart, setWeekStart] = useState<WeekStartDay>(() => readDocumentWeekStart())
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const sync = (): void => { setWeekStart(readDocumentWeekStart()) }
    sync()
    const obs = new MutationObserver(sync)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-week-start'] })
    obs.observe(document.body, { attributes: true, attributeFilter: ['data-week-start'] })
    return () => { obs.disconnect() }
  }, [])

  const [rowId, setRowId] = useState<string | null>(null)
  useEffect(() => {
    if (routedRowId === undefined || db === undefined) return
    if (rows.some(row => row.id === routedRowId)) setRowId(routedRowId)
    else report({ ok: false, key: 'reason.doc.not-found' })
    commands.consumePendingRow(doc.id, routedRowId)
  }, [commands, db, doc.id, routedRowId, rows])
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const [sortOpen, setSortOpen] = useState(false)
  const filterBtnRef = useRef<HTMLSpanElement>(null)
  const sortBtnRef = useRef<HTMLButtonElement>(null)

  const [checked, setChecked] = useState<readonly string[]>([])
  const [renamingView, setRenamingView] = useState<{ readonly id: string; readonly name: string } | null>(null)
  const owed = useUnmountSave()
  const [deletingView, setDeletingView] = useState<string | null>(null)
  const [deletingRows, setDeletingRows] = useState<readonly string[] | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [calMonthOffset, setCalMonthOffset] = useState(0)
  const [renamingProp, setRenamingProp] = useState<{ readonly id: string; readonly name: string } | null>(null)
  const [liveColWidths, setLiveColWidths] = useState<Readonly<Record<string, number>> | null>(null)
  const [draggingRowId, setDraggingRowId] = useState<string | null>(null)
  /** Counts refused row writes; remounting the text fields puts the stored text back. */
  const [refused, setRefused] = useState(0)

  const viewName = (view: DbViewEntity): string => {
    const builtin = DEFAULT_VIEW_NAMES[view.id]
    return builtin !== undefined && view.name === builtin.raw ? t(builtin.key) : view.name
  }
  const matchedStoredView: DbViewEntity = views.find(v => v.id === activeViewId) ?? views[0] ?? FALLBACK_VIEW
  const currentView: DbViewEntity = embedded
    ? {
      ...matchedStoredView,
      id: matchedStoredView.id,
      kind: embeddedKind,
      ...embeddedConfig,
    }
    : matchedStoredView

  const activeFilters: readonly DbViewFilterEntity[] = currentView.filters ?? []
  const activeFilterLogic: 'and' | 'or' = currentView.filterLogic === 'or' ? 'or' : 'and'
  const activeSorts: readonly DbViewSortEntity[] = currentView.sorts ?? []
  const activeGroupBy: string = currentView.groupBy ?? 'status'
  const activeHiddenSet = useMemo(() => new Set(currentView.hiddenProperties ?? []), [currentView.hiddenProperties])
  const colWidths: Readonly<Record<string, number>> = liveColWidths ?? currentView.colWidths ?? {}
  const colCalcs: Readonly<Record<string, CalcMode>> = currentView.colCalcs ?? {}

  const tabsRef = useIndicator<HTMLDivElement>('[aria-selected="true"]', currentView.id)
  const dateLocale = lang.startsWith('zh') ? 'zh-CN' : 'en-US'
  const nameCol = schema.find(col => col.id === 'name')
  const nonNameSchema = useMemo(() => schema.filter(col => col.id !== 'name'), [schema])
  const visibleCols = useMemo(
    () => nonNameSchema.filter(col => col.show && !activeHiddenSet.has(col.id)),
    [nonNameSchema, activeHiddenSet],
  )
  // A rule may outlive its column; every row has the built-in fields.
  const liveFilters = activeFilters.filter(rule => BUILTIN_COL_IDS.has(rule.property)
    || rule.property === 'title' || rule.property === 'note' || schema.some(col => col.id === rule.property))
  const nFilters = activeFilters.reduce((count, rule) => count + (isListOp(rule.op) ? filterValues(rule).length : 1), 0)
  const nSorts = activeSorts.length

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = rows.filter((r) => {
      const matchesQuery = q === ''
        || r.title.toLowerCase().includes(q)
        || (r.note ?? '').toLowerCase().includes(q)
        || nonNameSchema.some(col => cellToString(r, col).toLowerCase().includes(q))
      if (!matchesQuery) return false
      if (liveFilters.length === 0) return true
      return activeFilterLogic === 'or'
        ? liveFilters.some(rule => matchesDbFilter(r, rule, people))
        : liveFilters.every(rule => matchesDbFilter(r, rule, people))
    })
    return sortDbRows(filtered, activeSorts, schema)
  }, [rows, query, activeFilters, activeFilterLogic, activeSorts, schema, nonNameSchema, people])

  const selected = checked.filter(id => rows.some(r => r.id === id))
  const selectedRow = rowId === null ? null : rows.find(r => r.id === rowId) ?? null

  const toggleIn = <T,>(list: readonly T[], value: T): readonly T[] =>
    list.includes(value) ? list.filter(x => x !== value) : [...list, value]

  const pickerPeople: readonly kit.PersonPickerItem[] = useMemo(
    () => pickerItems(people),
    [people],
  )

  const personAvatar = (person: Person, size: number): ReactNode =>
    <PersonAvatar id={person.id} name={person.name} kind={person.kind} avatar={person.avatar}
      online={person.kind === 'agent' && person.online} size={size} presence />

  const statusOpts = STATUS_LIST.map(s => ({ id: s, label: t(`db.status.${s}`) }))
  const riskOpts = RISK_LIST.map(r => ({ id: r, label: t(`db.risk.${r}`) }))
  const propTypeOpts = DB_PROP_TYPES.map(type => ({ id: type, label: t(`db.propType.${type}`), icon: propTypeIcon(type) }))

  const patchRow = async (
    id: string,
    patch: Partial<Omit<DbRowEntity, 'values'>> & { readonly values?: Readonly<Record<string, DbCellValue | null>> },
  ): Promise<void> => {
    const cleanPatch: Record<string, JsonValue> = {}
    if (patch.title !== undefined) cleanPatch.title = patch.title
    if (patch.status !== undefined) cleanPatch.status = patch.status
    if (patch.owner !== undefined) cleanPatch.owner = patch.owner
    if (patch.date !== undefined) cleanPatch.date = patch.date
    if (patch.endDate !== undefined) cleanPatch.endDate = patch.endDate
    if (patch.area !== undefined) cleanPatch.area = [...patch.area]
    if (patch.risk !== undefined) cleanPatch.risk = patch.risk
    if (patch.note !== undefined) cleanPatch.note = patch.note
    if (patch.task !== undefined) cleanPatch.task = patch.task
    if (patch.hue !== undefined) cleanPatch.hue = patch.hue
    if (patch.cover !== undefined) cleanPatch.cover = patch.cover
    if (patch.icon !== undefined) cleanPatch.icon = patch.icon
    if (patch.rowPageId !== undefined) cleanPatch.rowPageId = patch.rowPageId
    if (patch.values !== undefined) {
      cleanPatch.values = Object.fromEntries(Object.entries(patch.values).map(([k, v]) => [k, serializeCellPatch(v)]))
    }
    const outcome = await commands.run('updateDbRow', { docId: doc.id, rowId: id, patch: cleanPatch })
    report(outcome)
    if (!outcome.ok) setRefused(count => count + 1)
  }

  const patchValue = async (id: string, propId: string, value: DbCellValue | null): Promise<void> => {
    await patchRow(id, { values: { [propId]: value } })
  }

  const addRow = async (init?: Partial<DbRowEntity>): Promise<boolean> => {
    if (readOnly) return false
    const payload: Record<string, JsonValue> = {
      docId: doc.id,
      title: init?.title ?? t('title.untitled'),
      status: init?.status ?? 'todo',
      ...(init?.owner === undefined ? {} : { owner: init.owner }),
      ...(init?.date === undefined || init.date === '' ? {} : { date: init.date }),
      ...(init?.risk === undefined ? {} : { risk: init.risk }),
      ...(init?.note === undefined ? {} : { note: init.note }),
      ...(init?.values === undefined ? {} : {
        values: Object.fromEntries(Object.entries(init.values).map(([k, v]) => [k, serializeCellPatch(v)])),
      }),
    }
    const outcome = await commands.run('createDbRow', payload)
    report(outcome, t('db.rowCreated'))
    if (outcome.ok && !embedded) {
      const created = outcome.value as { readonly id?: string } | null
      if (created?.id) setRowId(created.id)
    }
    return outcome.ok
  }

  const openRowPage = async (row: DbRowEntity): Promise<void> => {
    if (row.rowPageId !== undefined) {
      const existing = docs.find(d => d.id === row.rowPageId && d.trashed !== true)
      if (existing !== undefined || docs.length === 0) {
        onOpenDoc(row.rowPageId)
        return
      }
    }
    // Creating the row's page is a write, so a reader gets the row itself.
    if (readOnly) { setRowId(row.id); return }
    const outcome = await commands.run('openDbRowPage', { docId: doc.id, rowId: row.id })
    if (outcome.ok) {
      const val = outcome.value as { readonly pageId?: string } | null
      if (val?.pageId) {
        onOpenDoc(val.pageId)
        return
      }
    }
    const created = await commands.run('createDoc', { title: row.title || t('title.untitled'), parent: doc.id, kind: 'page' })
    if (created.ok) {
      const newPageId = (created.value as { readonly id?: string } | null)?.id
      if (newPageId) {
        await patchRow(row.id, { rowPageId: newPageId })
        onOpenDoc(newPageId)
      }
    }
  }

  const dupRow = async (row: DbRowEntity): Promise<void> => {
    report(await commands.run('duplicateDbRow', { docId: doc.id, rowId: row.id, suffix: ` (${t('menu.copySuffix')})` }), t('db.rowDuplicated'))
  }

  const removeRows = async (ids: readonly string[]): Promise<void> => {
    const outcome = await commands.run('deleteDbRows', { docId: doc.id, rowIds: [...ids] })
    report(outcome, t('db.rowsDeleted', { count: ids.length }))
    setDeletingRows(null)
    // A refused delete keeps the selection.
    if (!outcome.ok) return
    setChecked(prev => prev.filter(id => !ids.includes(id)))
    if (rowId !== null && ids.includes(rowId)) setRowId(null)
  }

  const saveViews = async (nextViews: readonly DbViewEntity[], nextSchema: readonly DbPropertyEntity[] = schema, done?: string): Promise<void> => {
    setOptimisticViews(nextViews)
    // A reader's filters, sorts and widths stay in this window.
    if (readOnly) return
    savingViews.current += 1
    report(await commands.run('saveDbViews', {
      docId: doc.id,
      views: nextViews.map(serializeDbView),
      schema: nextSchema.map(s => ({
        id: s.id,
        name: s.name,
        type: s.type,
        show: s.show,
        ...(s.locked === undefined ? {} : { locked: s.locked }),
        ...(s.options === undefined ? {} : { options: [...s.options] }),
      })),
    }).finally(() => { savingViews.current -= 1 }), done)
  }

  const renameView = (id: string, name: string): void => {
    const view = views.find(item => item.id === id)
    const trimmed = name.trim()
    if (view === undefined || trimmed === '' || trimmed === viewName(view)) return
    void saveViews(views.map(item => item.id === id ? { ...item, name: trimmed } : item))
  }
  // A save held for unmount must write over the newest views, not the ones shown while typing.
  const renameViewRef = useRef(renameView)
  renameViewRef.current = renameView

  const updateCurrentViewConfig = (patch: Partial<DbViewConfig>): void => {
    const merged: DbViewConfig = {
      ...(currentView.filters === undefined ? {} : { filters: currentView.filters }),
      ...(currentView.filterLogic === undefined ? {} : { filterLogic: currentView.filterLogic }),
      ...(currentView.sorts === undefined ? {} : { sorts: currentView.sorts }),
      ...(currentView.groupBy === undefined ? {} : { groupBy: currentView.groupBy }),
      ...(currentView.hiddenProperties === undefined ? {} : { hiddenProperties: currentView.hiddenProperties }),
      ...(currentView.chartConfig === undefined ? {} : { chartConfig: currentView.chartConfig }),
      ...(currentView.colWidths === undefined ? {} : { colWidths: currentView.colWidths }),
      ...(currentView.colCalcs === undefined ? {} : { colCalcs: currentView.colCalcs }),
      ...patch,
    }
    if (embedded) {
      setEmbeddedConfig(merged)
      onViewConfigChange?.(merged)
      return
    }
    const nextViews = views.map(v => v.id === currentView.id ? { ...v, ...merged } : v)
    void saveViews(nextViews)
  }

  const ensureOption = (col: DbPropertyEntity, option: string): void => {
    const trimmed = option.trim()
    if (trimmed === '') return
    const existing = col.options ?? []
    if (existing.includes(trimmed)) return
    const nextSchema = schema.map(c => c.id === col.id ? { ...c, options: [...existing, trimmed] } : c)
    void saveViews(views, nextSchema)
  }

  const addProperty = (type: DbPropertyType): void => {
    let number = schema.length + 1
    while (schema.some(col => col.id === `p-${number}`)) number += 1
    const name = t('db.propDefaultName', { count: number })
    void saveViews(views, [...schema, { id: `p-${number}`, name, type, show: true }], t('db.propCreated', { name }))
  }

  const commitRenameProp = (): void => {
    if (renamingProp === null) return
    const trimmed = renamingProp.name.trim()
    setRenamingProp(null)
    const col = schema.find(c => c.id === renamingProp.id)
    if (trimmed === '' || (col !== undefined && trimmed === colLabel(col, t))) return
    void saveViews(views, schema.map(c => c.id === renamingProp.id ? { ...c, name: trimmed } : c))
  }

  const addView = (kind: DbViewKind): void => {
    const base = t(`db.${kind}`)
    let n = 2
    let name = views.some(v => v.name === base) ? `${base} ${n}` : base
    while (views.some(v => v.name === name)) name = `${base} ${++n}`
    const id = `v-${kind}-${Date.now()}`
    const next: readonly DbViewEntity[] = [...views, { id, name, kind }]
    void saveViews(next)
    setActiveViewId(id)
    if (embedded) {
      setEmbeddedKind(kind)
      onViewKindChange?.(kind)
    }
  }

  const exportCsv = (subset: readonly DbRowEntity[]): void => {
    downloadDoc(`${doc.title.replace(/\s+/g, '-').toLowerCase() || 'database'}.csv`, toCsv(subset, schema), 'text/csv;charset=utf-8')
    report({ ok: true, value: null }, t('db.exportedCsv', { count: subset.length }))
  }

  const importRows = async (parsed: readonly JsonValue[]): Promise<void> => {
    setImportOpen(false)
    const outcome = await commands.run('importDbCsv', { docId: doc.id, rows: [...parsed] })
    report(outcome, t('db.importedCsv', { count: parsed.length }))
  }

  const renderStatusBadge = (status: DbRowStatus): ReactNode => {
    const tone = statusTone(status)
    return <Badge dot={tone ?? 'neutral'}>{t(`db.status.${status}`)}</Badge>
  }

  const renderRiskBadge = (risk: DbRowRisk): ReactNode => (
    <Badge {...(risk === 'high' ? { dot: 'warning' as const } : {})}>{t(`db.risk.${risk}`)}</Badge>
  )

  const collectOptionsFor = (col: DbPropertyEntity): string[] => {
    const set = new Set<string>(col.options ?? [])
    if (col.id === 'area') {
      for (const r of rows) for (const tag of r.area) if (tag.trim() !== '') set.add(tag)
    } else {
      for (const r of rows) {
        const v = r.values?.[col.id]
        if (typeof v === 'string') {
          if (v.trim() !== '') set.add(v)
        } else if (Array.isArray(v)) {
          for (const tag of v) {
            const text = String(tag)
            if (text.trim() !== '') set.add(text)
          }
        }
      }
    }
    return [...set]
  }

  const startResizeCol = (colId: string, e: React.MouseEvent): void => {
    // A column without a stored width is fluid, so the drag starts from its rendered width.
    // The resize handle is a child of its header cell.
    const startPx = colWidths[colId] ?? (e.currentTarget.parentElement as HTMLElement).offsetWidth
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    let latestWidths: Record<string, number> = { ...colWidths }
    const onMove = (ev: MouseEvent): void => {
      const next = Math.max(76, Math.min(420, startPx + (ev.clientX - startX)))
      latestWidths = { ...latestWidths, [colId]: next }
      setLiveColWidths(latestWidths)
    }
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      setLiveColWidths(null)
      updateCurrentViewConfig({ colWidths: latestWidths })
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const renderPersonCellPicker = (
    label: string,
    currentId: string,
    onPick: (nextId: string | null) => void,
    hideLabel: boolean,
  ): ReactNode => {
    const person = currentId === '' ? null : personOf(people, currentId)
    const agentMark = !hideLabel && person?.kind === 'agent' ? <Badge>{t('person.agent')}</Badge> : null
    const picker = (
      <PersonPicker
        presence
        people={pickerPeople}
        value={currentId || null}
        allowUnassigned
        unassignedLabel={t('prop.empty')}
        ariaLabel={label}
        agentBadgeLabel={t('person.agent')}
        onChange={onPick}
        trigger={tp => (
          <button
            ref={tp.ref}
            type="button"
            className={css.dbTagTrigger}
            aria-label={`${label} · ${person?.name ?? t('prop.empty')}`}
            aria-haspopup="listbox"
            aria-expanded={tp.open}
            onClick={(e) => { e.stopPropagation(); tp.onClick() }}
          >
            {person === null
              ? <span className={css.dim}>{t('prop.empty')}</span>
              : <span className={css.dbCellPerson} data-kind={person.kind}>{personAvatar(person, 20)}<span className={css.trunc}>{person.name}</span>{agentMark}</span>}
          </button>
        )}
      />
    )
    return hideLabel ? picker : <PropertyRow key={label} label={label}>{picker}</PropertyRow>
  }

  const renderStoredValue = (row: DbRowEntity, col: DbPropertyEntity): ReactNode => {
    const raw = rawFieldValue(row, col.id)
    const empty = <span className={css.dim}>{t('prop.empty')}</span>
    if (col.id === 'status') return renderStatusBadge(row.status)
    if (col.id === 'risk') return renderRiskBadge(row.risk)
    if (col.id === 'owner' || col.type === 'person') {
      if (typeof raw !== 'string' || raw === '') return empty
      const person = personOf(people, raw)
      return <span className={css.dbCellPerson} data-kind={person.kind}>{personAvatar(person, 20)}<span className={css.trunc}>{person.name}</span></span>
    }
    if (col.id === 'date' || col.type === 'date') {
      return typeof raw === 'string' && raw !== '' ? <span className={css.dbDate}>{formatDbDate(raw, lang, 'short')}</span> : empty
    }
    if (col.type === 'checkbox') return <Check on={raw === true} />
    const text = col.type === 'relation'
      ? docById.get(String(raw ?? ''))?.title ?? String(raw ?? '')
      : col.type === 'formula' && typeof raw === 'string' && raw !== '' ? evaluateRowFormula(raw, row) : cellToString(row, col)
    const href = col.type === 'url' ? safeExternalUrl(text) : null
    if (href !== null) return <a href={href} target="_blank" rel="noreferrer noopener" className={`${css.link} ${css.trunc}`}>{text}</a>
    return text === '' ? empty : <span className={css.trunc}>{text}</span>
  }

  const renderPropertyControl = (row: DbRowEntity, col: DbPropertyEntity, hideLabel: boolean): ReactNode => {
    // The preview names these two built-in columns differently while they keep their default name.
    const peek = col.id === 'date' ? { short: 'db.peek.date', full: 'db.col.date' } as const
      : col.id === 'area' ? { short: 'db.peek.area', full: 'db.col.area' } as const : null
    const label = hideLabel || peek === null || colLabel(col, t) !== t(peek.full) ? colLabel(col, t) : t(peek.short)
    const wrapRow = (control: ReactNode): ReactNode => hideLabel ? control : <PropertyRow key={col.id} label={label}>{control}</PropertyRow>
    if (readOnly) return wrapRow(<span key={col.id} aria-label={label}>{renderStoredValue(row, col)}</span>)

    if (col.id === 'status') {
      return (
        <InlineProperty
          key={col.id}
          hideLabel={hideLabel}
          kind="select"
          label={label}
          value={row.status}
          options={statusOpts}
          onChange={(next) => { void patchRow(row.id, { status: next as DbRowStatus }) }}
          display={renderStatusBadge(row.status)}
        />
      )
    }

    if (col.id === 'risk') {
      return (
        <InlineProperty
          key={col.id}
          hideLabel={hideLabel}
          kind="select"
          label={label}
          value={row.risk}
          options={riskOpts}
          onChange={(next) => { void patchRow(row.id, { risk: next as DbRowRisk }) }}
          display={renderRiskBadge(row.risk)}
        />
      )
    }

    if (col.id === 'owner') {
      const picker = renderPersonCellPicker(label, row.owner, (next) => { void patchRow(row.id, { owner: next ?? '' }) }, hideLabel)
      // A labelled row is already two cells of the property grid; a wrapper would merge them into one.
      return hideLabel ? <span key={col.id}>{picker}</span> : picker
    }

    if (col.id === 'date') {
      return (
        <InlineProperty
          key={col.id}
          hideLabel={hideLabel}
          kind="date"
          locale={dateLocale}
          label={label}
          value={row.date || null}
          onChange={(next) => { void patchRow(row.id, { date: next ?? '' }) }}
          display={<span className={css.dbDate}>{row.date ? formatDbDate(row.date, lang, hideLabel ? 'short' : 'long') : t('prop.empty')}</span>}
        />
      )
    }

    if (col.id === 'area' || col.type === 'multi' || col.type === 'multi_select') {
      const rawVal = col.id === 'area' ? row.area : row.values?.[col.id]
      const currentTags: string[] = Array.isArray(rawVal) ? rawVal.map(item => String(item)) : []
      const options = collectOptionsFor(col).map(tag => ({ id: tag, label: tag }))
      const commitTags = (next: string[]): void => {
        if (col.id === 'area') void patchRow(row.id, { area: next })
        else void patchValue(row.id, col.id, next.length === 0 ? null : next)
      }
      return wrapRow(
        <Picker
          multiple
          searchable
          ariaLabel={label}
          value={currentTags}
          options={options}
          width={240}
          matchWidth={false}
          onChange={commitTags}
          createSlot={(typed, close) => (
            <button
              type="button"
              className={css.dbCreateBtn}
              onClick={() => {
                const next = currentTags.includes(typed) ? currentTags : [...currentTags, typed]
                commitTags(next)
                ensureOption(col, typed)
                close()
              }}
            >
              <Plus size={14} />{t('db.createTag', { name: typed })}
            </button>
          )}
          trigger={tp => (
            <button
              ref={tp.ref}
              type="button"
              className={css.dbTagTrigger}
              aria-label={[label, ...currentTags].join(' · ')}
              aria-haspopup="listbox"
              aria-expanded={tp.open}
              onClick={tp.onClick}
            >
              {currentTags.length === 0
                ? <span className={css.dim}>{t('prop.empty')}</span>
                : hideLabel
                  ? <span className={css.trunc}>{currentTags.join(', ')}</span>
                  : currentTags.map(tag => <Badge key={tag}>{tag}</Badge>)}
            </button>
          )}
        />,
      )
    }

    const raw = row.values?.[col.id]
    const textCell = (value: string) => ({
      kind: 'text' as const,
      label,
      value,
      onChange: (next: string) => { void patchValue(row.id, col.id, next === '' ? null : next) },
    })
    switch (col.type) {
      case 'text': {
        const val = typeof raw === 'string' ? raw : ''
        return (
          <InlineProperty
            key={col.id}
            hideLabel={hideLabel}
            {...textCell(val)}
            display={val === '' ? undefined : <span className={css.trunc}><EntityRichText text={val} size="sm" /></span>}
          />
        )
      }
      case 'number': {
        const val = typeof raw === 'number' ? raw : null
        const text = val === null ? '' : String(val)
        return (
          <InlineProperty
            key={col.id}
            hideLabel={hideLabel}
            kind="text"
            label={label}
            value={text}
            onChange={(next) => {
              const num = parseDbNumber(next)
              // Text that is not a number leaves the cell as it was.
              if (num !== null || next === '') void patchValue(row.id, col.id, num)
            }}
          />
        )
      }
      case 'url': {
        const val = typeof raw === 'string' ? raw : ''
        const href = safeExternalUrl(val)
        return (
          <InlineProperty
            key={col.id}
            hideLabel={hideLabel}
            {...textCell(val)}
            display={val === ''
              ? undefined
              : href === null
                ? <span className={css.trunc}>{val}</span>
                : (
                  <a
                    href={href}
                    target="_blank"
                    rel="noreferrer noopener"
                    className={`${css.link} ${css.trunc}`}
                    title={t('db.openUrl')}
                    onClick={(e) => { e.stopPropagation() }}
                  >
                    {val}
                  </a>
                )}
          />
        )
      }
      case 'relation': {
        const val = typeof raw === 'string' ? raw : ''
        const related = docs.find(d => d.id === val && d.trashed !== true)
        const docOptions = docs
          .filter(d => d.trashed !== true && d.id !== doc.id)
          .map(d => ({ id: d.id, label: d.title }))
        return wrapRow(
          <Picker
            searchable
            ariaLabel={label}
            value={val === '' ? [] : [val]}
            options={docOptions}
            width={240}
            matchWidth={false}
            onChange={(next) => { void patchValue(row.id, col.id, next[0] ?? null) }}
            trigger={tp => (
              <button
                ref={tp.ref}
                type="button"
                className={css.dbTagTrigger}
                aria-label={label}
                aria-haspopup="listbox"
                aria-expanded={tp.open}
                onClick={tp.onClick}
              >
                {related ? (
                  <Badge>{related.title}</Badge>
                ) : val ? (
                  <Badge>{val}</Badge>
                ) : (
                  <span className={css.dim}>{t('prop.empty')}</span>
                )}
              </button>
            )}
          />,
        )
      }
      case 'checkbox': {
        const on = raw === true
        return wrapRow(
          <button
            type="button"
            role="checkbox"
            aria-checked={on}
            aria-label={label}
            className={css.dbCheckBtn}
            onClick={(e) => { e.stopPropagation(); void patchValue(row.id, col.id, !on) }}
          >
            <Check on={on} />
          </button>,
        )
      }
      case 'date': {
        const val = typeof raw === 'string' ? raw : ''
        return (
          <InlineProperty
            key={col.id}
            hideLabel={hideLabel}
            kind="date"
            locale={dateLocale}
            label={label}
            value={val || null}
            onChange={(next) => { void patchValue(row.id, col.id, next) }}
            display={<span className={css.dbDate}>{val ? formatDbDate(val, lang, hideLabel ? 'short' : 'long') : t('prop.empty')}</span>}
          />
        )
      }
      case 'person': {
        const val = typeof raw === 'string' ? raw : ''
        return (
          <span key={col.id}>
            {renderPersonCellPicker(label, val, (next) => { void patchValue(row.id, col.id, next) }, hideLabel)}
          </span>
        )
      }
      case 'files': {
        const list: string[] = Array.isArray(raw)
          ? raw.map(item => String(item))
          : typeof raw === 'string' && raw.trim() !== ''
            ? [raw]
            : []
        return (
          <InlineProperty
            key={col.id}
            hideLabel={hideLabel}
            kind="text"
            label={label}
            value={list.join(', ')}
            onChange={(next) => {
              const items = splitList(next)
              void patchValue(row.id, col.id, items.length === 0 ? null : items)
            }}
            display={list.length === 0
              ? <span className={css.dim}>{t('prop.empty')}</span>
              : <span className={css.row}>{list.map(file => <Badge key={file}><Paperclip size={12} />{file}</Badge>)}</span>}
          />
        )
      }
      case 'rollup': {
        const rollupText = (typeof raw === 'string' && raw.trim() !== '') || (typeof raw === 'number' && Number.isFinite(raw))
          ? String(raw)
          : ''
        return wrapRow(rollupText === '' ? <span className={css.dim}>{t('prop.empty')}</span> : <Badge>{rollupText}</Badge>)
      }
      case 'formula': {
        const expr = typeof raw === 'string' ? raw : (col.options?.[0] ?? '')
        const computed = expr !== '' ? evaluateRowFormula(expr, row) : ''
        return (
          <InlineProperty
            key={col.id}
            hideLabel={hideLabel}
            kind="text"
            label={label}
            value={expr}
            onChange={(next) => { void patchValue(row.id, col.id, next === '' ? null : next) }}
            display={computed === '' ? <span className={css.dim}>{t('prop.empty')}</span> : <span className={css.trunc}>{computed}</span>}
          />
        )
      }
      case 'created_time':
      case 'last_edited_time': {
        const ts = typeof raw === 'number' && Number.isFinite(raw)
          ? new Intl.DateTimeFormat(dateLocale, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(raw)
          : typeof raw === 'string' && raw.trim() !== ''
            ? raw
            : ''
        return wrapRow(ts === '' ? <span className={css.dim}>{t('prop.empty')}</span> : <span className={`${css.dbDate} ${css.trunc}`}>{ts}</span>)
      }
      case 'select':
      case 'status': {
        const val = typeof raw === 'string' ? raw : ''
        const options = collectOptionsFor(col).map(opt => ({ id: opt, label: opt }))
        return wrapRow(
          <Picker
            searchable
            ariaLabel={label}
            value={val === '' ? [] : [val]}
            options={options}
            width={240}
            matchWidth={false}
            onChange={(next) => { void patchValue(row.id, col.id, next[0] ?? null) }}
            footer={val === '' ? undefined : (
              <Button variant="ghost" size="xs" onClick={() => { void patchValue(row.id, col.id, null) }}>
                {t('db.clearValue')}
              </Button>
            )}
            createSlot={(typed, close) => (
              <button
                type="button"
                className={css.dbCreateBtn}
                onClick={() => {
                  void patchValue(row.id, col.id, typed)
                  ensureOption(col, typed)
                  close()
                }}
              >
                <Plus size={14} />{t('db.createTag', { name: typed })}
              </button>
            )}
            trigger={tp => (
              <button
                ref={tp.ref}
                type="button"
                className={css.dbTagTrigger}
                aria-label={label}
                aria-haspopup="listbox"
                aria-expanded={tp.open}
                onClick={tp.onClick}
              >
                {val === '' ? <span className={css.dim}>{t('prop.empty')}</span> : <Badge>{val}</Badge>}
              </button>
            )}
          />,
        )
      }
    }
  }

  const renderBoardChip = (row: DbRowEntity, col: DbPropertyEntity): ReactNode => {
    if (col.id === activeGroupBy || col.id === 'name') return null
    if (col.id === 'status') return <span key={col.id}>{renderStatusBadge(row.status)}</span>
    if (col.id === 'area') return row.area.map(a => <Badge key={`${col.id}:${a}`}>{a}</Badge>)
    if (col.id === 'risk') return <span key={col.id}>{renderRiskBadge(row.risk)}</span>
    if (col.id === 'date') return row.date ? <span key={col.id} className={css.dbDate}>{formatDbDate(row.date, lang, 'monthDay')}</span> : null
    if (col.id === 'owner') return row.owner ? <span key={col.id}>{personAvatar(personOf(people, row.owner), 18)}</span> : null
    const raw = row.values?.[col.id]
    if (raw === undefined) return null
    if ((col.type === 'multi' || col.type === 'multi_select') && Array.isArray(raw)) return raw.map(tag => <Badge key={`${col.id}:${tag}`}>{tag}</Badge>)
    if (col.type === 'checkbox') return raw === true ? <Badge key={col.id}>{colLabel(col, t)}</Badge> : null
    if (col.type === 'date' && typeof raw === 'string') return <span key={col.id} className={css.dbDate}>{formatDbDate(raw, lang, 'monthDay')}</span>
    if (col.type === 'person' && typeof raw === 'string') return <span key={col.id}>{personAvatar(personOf(people, raw), 18)}</span>
    return <Badge key={col.id}>{String(raw)}</Badge>
  }

  const tracks = [
    { min: 232, weight: 3, width: colWidths.name },
    ...visibleCols.map(c => ({ ...defaultColTrack(c), width: colWidths[c.id] })),
  ]
  // Each row is its own grid: tracks and the row's minimum width must not depend on the row's content.
  const tableStyle = {
    gridTemplateColumns: tracks.map(track => (track.width === undefined ? `minmax(${track.min}px, ${track.weight}fr)` : `${track.width}px`)).join(' '),
    minWidth: tracks.reduce((sum, track) => sum + (track.width ?? track.min) + 12, 4),
  }

  const colMenuItems = (col: DbPropertyEntity): kit.MenuEntry[] => {
    const isCustom = !BUILTIN_COL_IDS.has(col.id)
    const items: kit.MenuEntry[] = [
      {
        type: 'submenu' as const,
        id: 'calc',
        label: t('db.calc.label'),
        icon: Calculator,
        items: CALC_MODES.map(mode => ({
          id: `calc-${col.id}-${mode}`,
          label: t(`db.calc.${mode}`),
          checked: colCalcs[col.id] === mode,
          role: 'menuitemradio' as const,
          onSelect: () => {
            const next = Object.fromEntries(Object.entries(colCalcs).filter(([id]) => id !== col.id))
            updateCurrentViewConfig({ colCalcs: colCalcs[col.id] === mode ? next : { ...next, [col.id]: mode } })
          },
        })),
      },
      { id: 'rename', label: t('db.propRename'), icon: Pencil, onSelect: () => { setRenamingProp({ id: col.id, name: colLabel(col, t) }) } },
      ...(isCustom ? [{
        type: 'submenu' as const,
        id: 'type',
        label: t('db.propChangeType'),
        icon: propTypeIcon(col.type),
        items: DB_PROP_TYPES.map(type => ({
          id: `t-${type}`,
          label: t(`db.propType.${type}`),
          icon: propTypeIcon(type),
          checked: col.type === type,
          role: 'menuitemradio' as const,
          onSelect: () => {
            void saveViews(views, schema.map(c => c.id === col.id ? { ...c, type } : c))
          },
        })),
      }] : []),
      {
        id: 'hide',
        label: t('db.propHide'),
        icon: EyeOff,
        disabled: col.locked === true,
        onSelect: () => {
          const nextHidden = [...new Set([...(currentView.hiddenProperties ?? []), col.id])]
          updateCurrentViewConfig({ hiddenProperties: nextHidden })
        },
      },
      ...(isCustom ? [
        { type: 'sep' as const },
        {
          id: 'del',
          label: t('db.propDelete'),
          icon: Trash2,
          danger: true,
          onSelect: () => {
            void saveViews(views, schema.filter(c => c.id !== col.id), t('db.propDeleted', { name: col.name }))
          },
        },
      ] : []),
    ]
    return readOnly ? items.filter(item => 'id' in item && (item.id === 'calc' || item.id === 'hide')) : items
  }

  const stepRow = (direction: 1 | -1): void => {
    const list = shown.some(r => r.id === rowId) ? shown : rows
    const next = list[(list.findIndex(r => r.id === rowId) + direction + list.length) % list.length]
    // The open row is in `list`, so the neighbour index is in range.
    setRowId((next as DbRowEntity).id)
  }

  const openPageItem = (row: DbRowEntity): kit.MenuEntry =>
    ({ id: 'open-page', label: t('db.openFullPage'), icon: ExternalLink, onSelect: () => { void openRowPage(row) } })
  const rowMenu = (row: DbRowEntity): kit.MenuEntry[] => readOnly ? [openPageItem(row)] : [
    openPageItem(row),
    { id: 'dup', label: t('db.dupRow'), icon: Copy, onSelect: () => { void dupRow(row) } },
    ...(row.endDate ? [] : [{ id: 'end', label: t('db.setEndDate'), icon: CalendarPlus, onSelect: () => { void patchRow(row.id, { endDate: row.date || isoDay(new Date(now)) }) } }]),
    { type: 'sep' },
    { id: 'del', label: t('db.delRow'), icon: Trash2, danger: true, onSelect: () => { setDeletingRows([row.id]) } },
  ]

  /** Copy the direct link to this database row without creating a separate page. */
  const copyRowLink = async (targetRowId: string): Promise<void> => {
    const url = `${window.location.origin}${window.location.pathname}${formatDocsRowHash(doc.id, targetRowId)}`
    await (navigator as { readonly clipboard?: Clipboard }).clipboard?.writeText(url).then(() => { report({ ok: true, value: null }, t('db.linkCopied')) })
      .catch(() => { report({ ok: false, key: 'reason.generic' }) })
  }

  const renderRowDetail = (row: DbRowEntity, variant: OpenMode): ReactNode => (
    <DatabaseRowPage
      t={t}
      variant={variant}
      onClose={() => { setRowId(null) }}
      onStep={stepRow}
      onToggleMode={() => { setOpenMode(variant === 'side' ? 'center' : 'side') }}
      menu={rowMenu(row)}
      onCopyLink={() => { void copyRowLink(row.id) }}
    >
      <InlineText
        key={`title:${row.id}:${refused}`}
        readOnly={readOnly}
        as="h2"
        className={css.rowTitle}
        value={row.title}
        onCommit={(next) => { if (next.trim() !== '' && next !== row.title) void patchRow(row.id, { title: next.trim() }) }}
        placeholder={t('title.untitled')}
        ariaLabel={t('db.rowTitle')}
      />
      <PropertyGrid key={row.id}>
        {nonNameSchema.map(col => renderPropertyControl(row, col, false))}
        {row.endDate ? (
          <InlineProperty
            readOnly={readOnly}
            key="endDate"
            kind="date"
            locale={dateLocale}
            label={t('db.col.endDate')}
            value={row.endDate}
            onChange={(next) => { void patchRow(row.id, { endDate: next ?? '' }) }}
            display={<span className={css.dbDate}>{formatDbDate(row.endDate, lang, 'long')}</span>}
          />
        ) : null}
      </PropertyGrid>
      <div className={css.rowDivider} />
      <InlineText
        key={`note:${row.id}:${refused}`}
        readOnly={readOnly}
        as="p"
        multiline
        className={css.rowNote}
        value={row.note ?? ''}
        onCommit={(next) => { if (next !== (row.note ?? '')) void patchRow(row.id, { note: next }) }}
        placeholder={t('db.rowNotePh')}
        ariaLabel={t('db.rowNote')}
      />
      <RowExtras key={row.id} t={t} lang={lang} now={now} commands={commands} docId={doc.id} rev={doc.rev} row={row} people={people} report={report} readOnly={readOnly} onOpenTask={onOpenTask} />
    </DatabaseRowPage>
  )

  const propertyDialogs = (
    <>
      {renamingProp !== null && (
        <Dialog
          title={t('db.propRename')}
          size="sm"
          onClose={() => { setRenamingProp(null) }}
          closeLabel={t('close')}
          footer={
            <>
              <Button variant="ghost" onClick={() => { setRenamingProp(null) }}>{t('cancel')}</Button>
              <Button variant="primary" disabled={renamingProp.name.trim() === ''} onClick={commitRenameProp}>{t('db.propSaveAction')}</Button>
            </>
          }
        >
          <QuietField
            autoFocus
            value={renamingProp.name}
            onChange={(name) => { setRenamingProp({ id: renamingProp.id, name }) }}
            label={t('db.propName')}
            width="100%"
          />
        </Dialog>
      )}
    </>
  )

  const calBase = new Date(now)
  const calFirst = new Date(calBase.getFullYear(), calBase.getMonth() + calMonthOffset, 1)
  const weekStartDow = weekStart === 'sunday' ? 0 : weekStart === 'saturday' ? 6 : 1
  const calStartOffset = (calFirst.getDay() - weekStartDow + 7) % 7
  const daysInMonth = new Date(calFirst.getFullYear(), calFirst.getMonth() + 1, 0).getDate()
  const calTotalCells = calStartOffset + daysInMonth > 35 ? 42 : 35
  const calStart = new Date(calFirst.getFullYear(), calFirst.getMonth(), 1 - calStartOffset)
  const calDays = Array.from({ length: calTotalCells }, (_, idx) => new Date(calStart.getFullYear(), calStart.getMonth(), calStart.getDate() + idx))
  const calWeekdays = Array.from({ length: 7 }, (_, idx) =>
    new Intl.DateTimeFormat(lang, { weekday: lang.startsWith('zh') ? 'narrow' : 'short' }).format(new Date(calStart.getFullYear(), calStart.getMonth(), calStart.getDate() + idx)),
  )

  const groupableOptions = useMemo(() => [
    { id: 'status', label: t('db.col.status') },
    { id: 'risk', label: t('db.col.risk') },
    { id: 'owner', label: t('db.col.owner') },
    ...schema
      .filter(c => !BUILTIN_COL_IDS.has(c.id) && (c.type === 'select' || c.type === 'status'))
      .map(c => ({ id: c.id, label: c.name })),
  ], [schema, t])

  const boardGroups = useMemo(() => {
    if (activeGroupBy === 'status') {
      return STATUS_LIST.map(s => ({
        key: s,
        label: renderStatusBadge(s),
        rows: shown.filter(r => r.status === s),
        patchForDrop: (): Partial<DbRowEntity> => ({ status: s }),
        initForAdd: (): Partial<DbRowEntity> => ({ status: s }),
      }))
    }
    if (activeGroupBy === 'risk') {
      return RISK_LIST.map(risk => ({
        key: risk,
        label: renderRiskBadge(risk),
        rows: shown.filter(r => r.risk === risk),
        patchForDrop: (): Partial<DbRowEntity> => ({ risk }),
        initForAdd: (): Partial<DbRowEntity> => ({ risk }),
      }))
    }
    if (activeGroupBy === 'owner') {
      const ownerGroups = people.map(p => ({
        key: p.id,
        label: <span className={css.row}>{personAvatar(p, 16)}<span className={css.name}>{p.name}</span></span>,
        rows: shown.filter(r => r.owner === p.id),
        patchForDrop: (): Partial<DbRowEntity> => ({ owner: p.id }),
        initForAdd: (): Partial<DbRowEntity> => ({ owner: p.id }),
      }))
      const unassigned = shown.filter(r => r.owner === '' || !people.some(p => p.id === r.owner))
      return [
        ...ownerGroups,
        {
          key: '__unassigned__',
          label: <Badge>{t('prop.empty')}</Badge>,
          rows: unassigned,
          patchForDrop: (): Partial<DbRowEntity> => ({ owner: '' }),
          initForAdd: (): Partial<DbRowEntity> => ({ owner: '' }),
        },
      ]
    }
    const customCol = schema.find(c => c.id === activeGroupBy)
    const opts = customCol ? collectOptionsFor(customCol) : []
    return [
      ...opts.map(opt => ({
        key: opt,
        label: <Badge>{opt}</Badge>,
        rows: shown.filter(r => String(r.values?.[activeGroupBy] ?? '') === opt),
        patchForDrop: (): Partial<DbRowEntity> => ({ values: { [activeGroupBy]: opt } }),
        initForAdd: (): Partial<DbRowEntity> => ({ values: { [activeGroupBy]: opt } }),
      })),
      {
        key: '__empty__',
        label: <Badge>{t('prop.empty')}</Badge>,
        rows: shown.filter((r) => {
          const val = r.values?.[activeGroupBy]
          return val === undefined || val === ''
        }),
        patchForDrop: (): Partial<DbRowEntity> => ({ values: { [activeGroupBy]: '' } }),
        initForAdd: (): Partial<DbRowEntity> => ({}),
      },
    ]
  }, [activeGroupBy, shown, people, schema, t])

  const sharedViewProps = {
    t,
    lang,
    now,
    rows: shown,
    schema,
    people,
    renderStatusBadge,
    readOnly,
    onSelectRow: (id: string) => { setRowId(id) },
    onOpenRowPage: (row: DbRowEntity) => { void openRowPage(row) },
    onAddRow: (init?: Partial<DbRowEntity>) => { void addRow(init) },
    onPatchRow: (id: string, patch: Partial<DbRowEntity>) => { void patchRow(id, patch) },
  }

  const showEmptyWhenNoRows = currentView.kind !== 'calendar' && currentView.kind !== 'form' && currentView.kind !== 'dashboard'
  const isChartKind = currentView.kind === 'chart'
    || currentView.kind === 'chart_bar'
    || currentView.kind === 'chart_line'
    || currentView.kind === 'chart_donut'
    || currentView.kind === 'chart_pie'

  const addFilterRule = (): void => {
    const defaultProp = schema.find(c => c.id === 'status')?.id ?? schema[0]?.id ?? 'status'
    updateCurrentViewConfig({
      filters: [...activeFilters, { property: defaultProp, op: 'eq', value: '' }],
    })
  }

  const updateFilterRule = (idx: number, patch: Partial<DbViewFilterEntity>): void => {
    const next = activeFilters.map((rule, i) => {
      if (i !== idx) return rule
      const merged: DbViewFilterEntity = { ...rule, ...patch }
      if (merged.op === 'is_empty' || merged.op === 'is_not_empty') {
        return { property: merged.property, op: merged.op }
      }
      return merged
    })
    updateCurrentViewConfig({ filters: next })
  }

  const removeFilterRule = (idx: number): void => {
    updateCurrentViewConfig({ filters: activeFilters.filter((_, i) => i !== idx) })
  }

  /** Rules the filter menu's checkboxes stand for. */
  const isMenuRule = (rule: DbViewFilterEntity, property: string): boolean =>
    rule.property === property && (rule.op === 'in' || rule.op === 'eq')
  const menuValues = (property: string): readonly string[] =>
    activeFilters.filter(rule => isMenuRule(rule, property)).flatMap(filterValues)
  const toggleMenuValue = (property: string, value: string): void => {
    const next = toggleIn(menuValues(property), value)
    const others = activeFilters.filter(rule => !isMenuRule(rule, property))
    updateCurrentViewConfig({ filters: next.length === 0 ? others : [...others, { property, op: 'in', value: next }] })
  }
  const menuGroup = (property: string, options: readonly { readonly id: string; readonly label: string }[]): kit.MenuEntry[] => [
    { type: 'label', label: t(`db.col.${property}` as DocsKey) },
    ...options.map(option => ({
      id: `f-${property}-${option.id}`,
      label: option.label,
      checked: menuValues(property).includes(option.id),
      onSelect: () => { toggleMenuValue(property, option.id) },
    })),
  ]
  const choiceOptions = (property: string): readonly { readonly id: string; readonly label: string }[] =>
    property === 'status' ? statusOpts : property === 'risk' ? riskOpts : people.map(p => ({ id: p.id, label: p.name }))

  const addSortRule = (): void => {
    const unused = schema.find(c => !activeSorts.some(s => s.property === c.id)) ?? schema[0]
    if (unused === undefined) return
    updateCurrentViewConfig({ sorts: [...activeSorts, { property: unused.id, dir: 'asc' }] })
  }

  const updateSortRule = (idx: number, patch: Partial<DbViewSortEntity>): void => {
    updateCurrentViewConfig({ sorts: activeSorts.map((s, i) => i === idx ? { ...s, ...patch } : s) })
  }

  const removeSortRule = (idx: number): void => {
    updateCurrentViewConfig({ sorts: activeSorts.filter((_, i) => i !== idx) })
  }

  const addRowRef = useRef(addRow)
  addRowRef.current = addRow
  useEffect(() => {
    if (embedded) return
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target instanceof Element ? event.target : null
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
      if (target?.closest('input,textarea,select,[contenteditable],[role=dialog],[role=menu]') != null) return
      if (event.key === 'Escape') setRowId(null)
      else if (event.key === 'n' || event.key === 'N') { event.preventDefault(); void addRowRef.current() }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [embedded])

  const openIcons = { side: PanelRight, center: Maximize2, page: ExternalLink } as const
  const openLabels = { side: t('db.openSide'), center: t('db.openCenter'), page: t('db.openPage') } as const
  const calcText = visibleCols.concat(nameCol === undefined ? [] : [nameCol]).flatMap((col) => {
    const mode = colCalcs[col.id]
    return mode === undefined ? [] : [`${colLabel(col, t)} · ${t(`db.calc.${mode}`)} ${computeColSummary(shown, col, mode)}`]
  })

  const surface = (
    <>
      {embedded && (
        <div className={css.dbEmbeddedHead}>
          <span className={css.row}>
            {docIcon(doc, 16)}
            <strong className={css.name}>{doc.title}</strong>
          </span>
          <span className={css.grow} />
          <Button variant="ghost" size="xs" icon={<ExternalLink size={14} />} onClick={() => { onOpenDoc(doc.id) }}>
            {t('db.openSource')}
          </Button>
        </div>
      )}

      <div className={css.dbBar}>
        <div ref={tabsRef} className={css.dbTabs} role="tablist" aria-label={t('db.views')}>
          {views.map((view) => {
            const Ic = viewIcon(view.kind)
            const isSelected = currentView.id === view.id
            if (!embedded && renamingView?.id === view.id) {
              const commitName = (name = renamingView.name): void => {
                owed.drop()
                renameViewRef.current(view.id, name)
                setRenamingView(null)
              }
              return (
                <span
                  key={view.id}
                  onKeyDown={(e) => {
                    if (isComposingKey(e)) return
                    if (e.key === 'Enter') { e.preventDefault(); commitName() }
                    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); owed.drop(); setRenamingView(null) }
                  }}
                >
                  <QuietField
                    autoFocus
                    value={renamingView.name}
                    label={t('db.viewName')}
                    width={140}
                    onChange={(name) => { setRenamingView({ id: view.id, name }); owed.hold(() => { commitName(name) }) }}
                    onBlur={() => { commitName() }}
                  />
                </span>
              )
            }
            return (
              <Button variant="ghost" size="sm"
                key={view.id}
                role="tab"
                className={css.dbTab}
                aria-selected={isSelected}
                onClick={() => {
                  setActiveViewId(view.id)
                  if (embedded) {
                    setEmbeddedKind(view.kind)
                    onViewKindChange?.(view.kind)
                  }
                }}
                onDoubleClick={() => { if (!embedded && !readOnly) setRenamingView({ id: view.id, name: viewName(view) }) }}
              >
                <I icon={Ic} size={14} />{viewName(view)}
              </Button>
            )
          })}
          {!readOnly && <Menu
            align="start"
            label={t('db.addView')}
            trigger={p => <IconButton ref={p.ref} icon={Plus} label={t('db.addView')} aria-expanded={p.open} onClick={p.onClick} />}
            items={[
              { type: 'label', label: t('db.newView') },
              ...ALL_DB_VIEW_KINDS.map(kind => ({
                id: `add-${kind}`,
                label: t(`db.${kind}`),
                icon: viewIcon(kind),
                onSelect: () => { addView(kind) },
              })),
              ...(!embedded ? [
                { type: 'sep' as const },
                { id: 'ren', label: t('db.renameView'), icon: Pencil, onSelect: () => { setRenamingView({ id: currentView.id, name: viewName(currentView) }) } },
                {
                  id: 'dup',
                  label: t('db.dupView'),
                  icon: Copy,
                  onSelect: () => {
                    const id = `${currentView.id}-c${Date.now()}`
                    void saveViews([...views, { ...currentView, id, name: `${viewName(currentView)} ${t('menu.copySuffix')}` }])
                    setActiveViewId(id)
                  },
                },
                { id: 'del', label: t('db.delView'), icon: Trash2, danger: true, disabled: views.length < 2, onSelect: () => { setDeletingView(currentView.id) } },
              ] : []),
            ]}
          />}
        </div>

        <span className={`${css.grow} ${css.dbBarGrow}`} />

        {/* Filter menu; the builder below holds the conditions the menu has no checkbox for. */}
        <span ref={filterBtnRef}>
          <Menu
            align="end"
            label={t('db.filter')}
            width={240}
            trigger={p => (
              <Button variant="ghost" size="sm"
                ref={p.ref}
                className={css.dbChip}
                {...(nFilters > 0 ? { 'aria-pressed': true } : { 'data-add': true })}
                aria-label={t('db.filter')}
                aria-haspopup="menu"
                aria-expanded={p.open}
                onClick={p.onClick}
              >
                <I icon={ListFilter} size={14} />
                <span className={css.dbLabel}>{nFilters > 0 ? t('db.filterCount', { count: nFilters }) : t('db.filter')}</span>
              </Button>
            )}
            items={[
              ...menuGroup('status', statusOpts),
              ...menuGroup('owner', choiceOptions('owner')),
              { type: 'sep' },
              { id: 'f-advanced', label: t('db.filterAdvanced'), onSelect: () => { setFilterOpen(true) } },
              ...(activeFilters.length === 0 ? [] : [{ id: 'f-clear', label: t('db.clearFilters'), onSelect: () => { updateCurrentViewConfig({ filters: [] }) } }]),
            ]}
          />
        </span>
        <Popover anchor={filterBtnRef} open={filterOpen} onClose={() => { if (!choiceListOpen()) setFilterOpen(false) }} align="end" width={400} label={t('db.filter')}>
          <MenuSurface compact>
            <div className={css.dbRulePop}>
              {activeFilters.length === 0 ? (
                <div className={css.caption}>{t('db.filterEmpty')}</div>
              ) : activeFilters.map((rule, idx) => {
                const needsVal = rule.op !== 'is_empty' && rule.op !== 'is_not_empty'
                const valStr = typeof rule.value === 'string' || typeof rule.value === 'number' ? String(rule.value) : ''
                return (
                  <div key={idx} className={css.dbRuleRow}>
                    <SelectMenu
                      size="sm"
                      matchWidth={false}
                      triggerWidth={116}
                      ariaLabel={t('db.filterProp')}
                      value={rule.property}
                      onChange={(property) => { updateFilterRule(idx, { property, value: isListOp(rule.op) ? [] : '' }) }}
                      options={schema.map(col => ({ id: col.id, label: colLabel(col, t) }))}
                    />
                    <SelectMenu<DbFilterOp>
                      size="sm"
                      matchWidth={false}
                      triggerWidth={116}
                      ariaLabel={t('db.filterOp')}
                      value={rule.op}
                      onChange={(op) => {
                        const values = filterValues(rule)
                        updateFilterRule(idx, { op, value: isListOp(op) ? [...values] : values[0] ?? '' })
                      }}
                      options={FILTER_UI_OPS.map(op => ({ id: op, label: t(`db.filterOp.${op}`) }))}
                    />
                    {needsVal && (
                      isListOp(rule.op) ? (
                        CHOICE_PROPERTIES.has(rule.property) ? (
                          <span role="group" aria-label={t('db.filterVal')} className={css.row}>
                            {choiceOptions(rule.property).map(option => (
                              <label key={option.id} className={css.row}>
                                <input
                                  type="checkbox"
                                  checked={filterValues(rule).includes(option.id)}
                                  onChange={() => { updateFilterRule(idx, { value: [...toggleIn(filterValues(rule), option.id)] }) }}
                                />
                                {option.label}
                              </label>
                            ))}
                          </span>
                        ) : (
                          <input
                            type="text"
                            className={css.dbRuleInput}
                            aria-label={t('db.filterVal')}
                            placeholder={t('db.filterValPh')}
                            value={filterValues(rule).join(',')}
                            onChange={(e) => { updateFilterRule(idx, { value: e.target.value.split(',') }) }}
                          />
                        )
                      ) : rule.property === 'status' || rule.property === 'risk' || rule.property === 'owner' ? (
                        <SelectMenu
                          size="sm"
                          matchWidth={false}
                          triggerWidth={128}
                          ariaLabel={t('db.filterVal')}
                          value={valStr}
                          onChange={(value) => { updateFilterRule(idx, { value }) }}
                          options={[
                            { id: '', label: t('db.filterAny') },
                            ...(rule.property === 'status' ? STATUS_LIST.map(s => ({ id: s, label: t(`db.status.${s}`) }))
                              : rule.property === 'risk' ? RISK_LIST.map(r => ({ id: r, label: t(`db.risk.${r}`) }))
                                : people.map(p => ({ id: p.id, label: p.name }))),
                          ]}
                        />
                      ) : (
                        <input
                          type="text"
                          className={css.dbRuleInput}
                          aria-label={t('db.filterVal')}
                          placeholder={t('db.filterValPh')}
                          value={valStr}
                          onChange={(e) => { updateFilterRule(idx, { value: e.target.value }) }}
                        />
                      )
                    )}
                    <IconButton icon={X} size="xs" label={t('db.removeRule')} onClick={() => { removeFilterRule(idx) }} />
                  </div>
                )
              })}
              <div className={css.dbRuleFoot}>
                <Button variant="ghost" size="xs" icon={<Plus size={14} />} onClick={addFilterRule}>{t('db.addFilter')}</Button>
                {activeFilters.length > 1 && (
                  <SelectMenu<'and' | 'or'>
                    size="sm"
                    matchWidth={false}
                    triggerWidth={116}
                    ariaLabel={t('db.filterLogic')}
                    value={activeFilterLogic}
                    onChange={(filterLogic) => { updateCurrentViewConfig({ filterLogic }) }}
                    options={[{ id: 'and', label: t('db.filterLogic.and') }, { id: 'or', label: t('db.filterLogic.or') }]}
                  />
                )}
                <span className={css.grow} />
                {nFilters > 0 && (
                  <Button variant="ghost" size="xs" onClick={() => { updateCurrentViewConfig({ filters: [] }) }}>{t('db.clearFilters')}</Button>
                )}
              </div>
            </div>
          </MenuSurface>
        </Popover>

        {/* Multi-Column Sort Builder Popover */}
        <Button variant="ghost" size="sm"
          ref={sortBtnRef}
          className={css.dbChip}
          {...(nSorts > 0 ? { 'aria-pressed': true } : { 'data-add': true })}
          aria-label={t('db.sort')}
          aria-expanded={sortOpen}
          onClick={() => { setSortOpen(v => !v) }}
        >
          <I icon={ArrowUpDown} size={14} />
          <span className={css.dbLabel}>{nSorts > 0 ? t('db.sorted') : t('db.sort')}</span>
        </Button>
        <Popover anchor={sortBtnRef} open={sortOpen} onClose={() => { if (!choiceListOpen()) setSortOpen(false) }} align="end" width={340} label={t('db.sort')}>
          <MenuSurface compact>
            <div className={css.dbRulePop}>
              {activeSorts.length === 0 ? (
                <div className={css.caption}>{t('db.sortEmpty')}</div>
              ) : activeSorts.map((rule, idx) => (
                <div key={idx} className={css.dbRuleRow}>
                  <SelectMenu
                    size="sm"
                    matchWidth={false}
                    triggerWidth={132}
                    ariaLabel={t('db.sortProp')}
                    value={rule.property}
                    onChange={(property) => { updateSortRule(idx, { property }) }}
                    options={schema.map(col => ({ id: col.id, label: colLabel(col, t) }))}
                  />
                  <SelectMenu<'asc' | 'desc'>
                    size="sm"
                    matchWidth={false}
                    triggerWidth={132}
                    ariaLabel={t('db.sortDir')}
                    value={rule.dir}
                    onChange={(dir) => { updateSortRule(idx, { dir }) }}
                    options={[{ id: 'asc', label: t('db.sortAsc') }, { id: 'desc', label: t('db.sortDesc') }]}
                  />
                  <IconButton icon={X} size="xs" label={t('db.removeRule')} onClick={() => { removeSortRule(idx) }} />
                </div>
              ))}
              <div className={css.dbRuleFoot}>
                <Button variant="ghost" size="xs" icon={<Plus size={14} />} onClick={addSortRule}>{t('db.addSort')}</Button>
                <span className={css.grow} />
                {nSorts > 0 && (
                  <Button variant="ghost" size="xs" onClick={() => { updateCurrentViewConfig({ sorts: [] }) }}>{t('db.clearSort')}</Button>
                )}
              </div>
            </div>
          </MenuSurface>
        </Popover>

        {searching || query !== '' ? (
          <QuietField
            autoFocus
            value={query}
            onChange={setQuery}
            placeholder={t('db.search')}
            label={t('db.search')}
            width={160}
            onBlur={() => { if (query === '') setSearching(false) }}
          />
        ) : (
          <IconButton icon={Search} size="xs" label={t('db.searchOpen')} onClick={() => { setSearching(true) }} />
        )}

        {embedded ? null : (
          <Menu
            align="end"
            label={t('db.openWhen')}
            numberKeys
            width={200}
            trigger={p => (
              <Button ref={p.ref} variant="ghost" size="sm" aria-label={t('db.openWhen')} aria-expanded={p.open} onClick={p.onClick}>
                <I icon={openIcons[openMode]} size={14} />
                <span className={css.dbLabel}>{t('db.openIn')}{openLabels[openMode]}</span>
                <I icon={ChevronDown} size={12} />
              </Button>
            )}
            items={(['side', 'center', 'page'] as const).map(mode => ({
              id: mode,
              label: openLabels[mode],
              icon: openIcons[mode],
              checked: openMode === mode,
              role: 'menuitemradio' as const,
              onSelect: () => { setOpenMode(mode) },
            }))}
          />
        )}

        {!readOnly && <PropsPopover
          t={t}
          rows={schema.map(col => ({ col, name: colLabel(col, t), icon: propTypeIcon(col.type), visible: col.show && !activeHiddenSet.has(col.id) }))}
          types={propTypeOpts}
          onAdd={addProperty}
          onRename={(col, name) => { void saveViews(views, schema.map(c => c.id === col.id ? { ...c, name } : c)) }}
          onType={(col, type) => { void saveViews(views, schema.map(c => c.id === col.id ? { ...c, type } : c)) }}
          onDelete={(col) => { void saveViews(views, schema.filter(c => c.id !== col.id), t('db.propDeleted', { name: colLabel(col, t) })) }}
          onToggle={(col) => {
            const isVisible = col.show && !activeHiddenSet.has(col.id)
            const nextHidden = isVisible
              ? [...new Set([...(currentView.hiddenProperties ?? []), col.id])]
              : (currentView.hiddenProperties ?? []).filter(id => id !== col.id)
            if (!col.show && !isVisible) {
              const nextSchema = schema.map(c => c.id === col.id ? { ...c, show: true } : c)
              void saveViews(views.map(v => v.id === currentView.id ? { ...v, hiddenProperties: nextHidden } : v), nextSchema)
            } else {
              updateCurrentViewConfig({ hiddenProperties: nextHidden })
            }
          }}
        />}

        {!embedded && (
          <Menu
            align="end"
            label={t('db.more')}
            trigger={p => <IconButton ref={p.ref} icon={Ellipsis} label={t('db.more')} aria-expanded={p.open} onClick={p.onClick} />}
            items={[
              { id: 'exp', label: t('db.exportCsv'), icon: Download, onSelect: () => { exportCsv(shown) } },
              ...(readOnly ? [] : [{ id: 'imp', label: t('db.importCsv'), icon: Upload, onSelect: () => { setImportOpen(true) } }]),
              ...(currentView.kind === 'board' ? [{
                type: 'submenu' as const,
                id: 'group',
                label: t('db.groupBy'),
                icon: Layers,
                items: groupableOptions.map(opt => ({
                  id: `grp-${opt.id}`,
                  label: opt.label,
                  checked: activeGroupBy === opt.id,
                  role: 'menuitemradio' as const,
                  onSelect: () => { updateCurrentViewConfig({ groupBy: opt.id }) },
                })),
              }] : []),
              {
                id: 'dup',
                label: t('db.duplicate'),
                icon: Copy,
                onSelect: () => {
                  void commands.duplicate(doc, `${doc.title} ${t('menu.copySuffix')}`).then((outcome) => {
                    report(outcome)
                    if (outcome.ok) onOpenDoc((outcome.value as { readonly id: string }).id)
                  })
                },
              },
            ]}
          />
        )}

        {!readOnly && <Button className={css.dbNew} variant="secondary" size="sm" icon={<I icon={Plus} size={14} />} {...(embedded ? {} : { kbd: 'N' })} onClick={() => { void addRow() }}>{t('db.new')}</Button>}
      </div>

      <div className={css.dbBody}>
        {selected.length > 0 && (
          <div className={css.dbBulk} role="toolbar" aria-label={t('db.bulkActions')}>
            <span className={css.dbBulkCount}>{t('db.selectedCount', { count: selected.length })}</span>
            <span className={css.grow} />
            {!readOnly && <>
              <Menu
                align="end"
                label={t('db.setStatus')}
                trigger={p => <Button ref={p.ref} variant="secondary" size="sm" onClick={p.onClick}>{t('db.setStatus')}</Button>}
                items={STATUS_LIST.map(s => ({
                  id: s,
                  label: t(`db.status.${s}`),
                  onSelect: () => { for (const id of selected) void patchRow(id, { status: s }) },
                }))}
              />
              <PersonPicker
                presence
                people={pickerPeople}
                value={null}
                allowUnassigned
                unassignedLabel={t('prop.empty')}
                ariaLabel={t('db.setOwner')}
                agentBadgeLabel={t('person.agent')}
                align="end"
                onChange={(nextOwner) => { for (const id of selected) void patchRow(id, { owner: nextOwner ?? '' }) }}
                trigger={tp => (
                  <Button ref={tp.ref} variant="secondary" size="sm" onClick={tp.onClick}>{t('db.setOwner')}</Button>
                )}
              />
            </>}
            <Button variant="secondary" size="sm" icon={<I icon={Download} size={14} />} onClick={() => { exportCsv(rows.filter(r => selected.includes(r.id))) }}>{t('db.exportSelected')}</Button>
            {!readOnly && <Button variant="danger-text" size="sm" icon={<I icon={Trash2} size={14} />} onClick={() => { setDeletingRows(selected) }}>{t('db.delete')}</Button>}
            <IconButton icon={X} label={t('db.clearSelection')} onClick={() => { setChecked([]) }} />
          </div>
        )}

        {rows.length === 0 && showEmptyWhenNoRows ? (
          <EmptyState
            illustration="tasks"
            title={t('db.noRowsTitle')}
            body={t('db.noRowsDesc')}
            action={readOnly ? undefined : <Button variant="primary" icon={<Plus size={16} />} onClick={() => { void addRow() }}>{t('db.newRow')}</Button>}
            secondary={readOnly ? undefined : <Button variant="secondary" icon={<Upload size={16} />} onClick={() => { setImportOpen(true) }}>{t('db.importCsv')}</Button>}
          />
        ) : shown.length === 0 && showEmptyWhenNoRows ? (
          <EmptyState
            illustration="search-none"
            title={t('db.noMatchTitle')}
            body={t('db.noMatchDesc', { count: rows.length })}
            action={<Button variant="secondary" onClick={() => { updateCurrentViewConfig({ filters: [] }); setQuery('') }}>{t('db.clearFilters')}</Button>}
          />
        ) : (
          <>
            {currentView.kind === 'table' && (
              <div role="table" aria-label={doc.title} className={css.dbTable}>
                <div role="row" className={`${css.dbRow} ${css.dbHeadRow}`} style={tableStyle}>
                  <span role="columnheader" className={`${css.dbGridCell} ${css.row}`}>
                    <Rows3 size={12} />
                    <span className={css.trunc}>{nameCol ? colLabel(nameCol, t) : t('db.col.name')}</span>
                    <span
                      className={css.dbColResize}
                      onMouseDown={(e) => { startResizeCol('name', e) }}
                    />
                  </span>
                  {visibleCols.map(col => (
                    <span key={col.id} role="columnheader" className={css.dbGridCell}>
                      <Menu
                        align="start"
                        label={t('db.propActions')}
                        trigger={p => (
                          <button
                            ref={p.ref}
                            type="button"
                            className={css.dbColHeadBtn}
                            aria-haspopup="menu"
                            aria-expanded={p.open}
                            onClick={p.onClick}
                          >
                            <span className={css.trunc}>{colLabel(col, t)}</span>
                          </button>
                        )}
                        items={colMenuItems(col)}
                      />
                      <span
                        className={css.dbColResize}
                        onMouseDown={(e) => { startResizeCol(col.id, e) }}
                      />
                    </span>
                  ))}
                </div>
                {shown.map((row) => {
                  const isChecked = checked.includes(row.id)
                  return (
                    <div
                      key={row.id}
                      role="row"
                      tabIndex={0}
                      className={css.dbRow}
                      style={tableStyle}
                      data-sel={rowId === row.id || undefined}
                      aria-selected={isChecked}
                      onClick={() => { setRowId(row.id) }}
                      onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) setRowId(row.id) }}
                    >
                      <span role="cell" className={`${css.dbGridCell} ${css.dbNameCell}`}>
                        <button
                          type="button"
                          className={css.dbRowChk}
                          data-any={checked.length > 0 || undefined}
                          aria-label={t('db.selectRow')}
                          aria-pressed={isChecked}
                          onClick={(e) => { e.stopPropagation(); setChecked(prev => toggleIn(prev, row.id)) }}
                        >
                          <Check on={isChecked} />
                        </button>
                        <span className={css.dbNameText}>{row.title}</span>
                        <Button variant="secondary" size="xs"
                          className={css.dbOpenPill}
                          onClick={(e) => { e.stopPropagation(); void openRowPage(row) }}
                        >
                          {t('db.open')}<ChevronRight size={12} />
                        </Button>
                        <span className={css.dbRowMenu} onClick={(e) => { e.stopPropagation() }}>
                          <Menu
                            align="end"
                            label={t('db.rowActions')}
                            trigger={p => <IconButton ref={p.ref} icon={Ellipsis} size="xs" label={t('db.rowActions')} aria-expanded={p.open} onClick={p.onClick} />}
                            items={readOnly ? [openPageItem(row)] : [
                              openPageItem(row),
                              { id: 'dup', label: t('db.dupRow'), icon: Copy, onSelect: () => { void dupRow(row) } },
                              { type: 'sep' },
                              { id: 'del', label: t('db.delRow'), icon: Trash2, danger: true, onSelect: () => { setDeletingRows([row.id]) } },
                            ]}
                          />
                        </span>
                      </span>
                      {visibleCols.map(col => (
                        <span key={col.id} role="cell" className={`${css.dbGridCell} ${css.dbCell}`} onClick={(e) => { e.stopPropagation() }}>
                          {renderPropertyControl(row, col, true)}
                        </span>
                      ))}
                    </div>
                  )
                })}
                {!readOnly && <button type="button" className={css.dbAddRow} onClick={() => { void addRow() }}>
                  <Plus size={14} />{t('db.newRow')}
                </button>}
                <div className={css.dbFoot}>
                  <span>{nFilters > 0 || query !== '' ? t('db.rowCountFiltered', { shown: shown.length, total: rows.length }) : t('db.rowCount', { count: rows.length })}</span>
                  {calcText.map(text => <span key={text}>{text}</span>)}
                </div>
              </div>
            )}

            {currentView.kind === 'board' && (
              <div className={css.dbBoard}>
                {boardGroups.map((group, groupIdx) => (
                  <div
                    key={group.key}
                    className={css.dbCol}
                    onDragOver={(e) => { e.preventDefault() }}
                    onDrop={(e) => {
                      e.preventDefault()
                      const droppedId = draggingRowId ?? e.dataTransfer.getData('text/plain')
                      if (droppedId && !readOnly) void patchRow(droppedId, group.patchForDrop())
                      setDraggingRowId(null)
                    }}
                  >
                    <div className={css.dbColHead}>
                      {group.label}
                      <span className={css.grow} />
                      <span className={css.dbColCount}>{group.rows.length}</span>
                      {!readOnly && <IconButton icon={Plus} size="xs" label={t('db.new')} onClick={() => { void addRow(group.initForAdd()) }} />}
                    </div>
                    {group.rows.map(row => (
                      <div
                        key={row.id}
                        draggable={!readOnly}
                        className={css.dbCard}
                        data-blocked={row.status === 'blocked' || undefined}
                        data-sel={rowId === row.id || undefined}
                        tabIndex={0}
                        onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) setRowId(row.id) }}
                        onDragStart={(e) => { setDraggingRowId(row.id); e.dataTransfer.setData('text/plain', row.id) }}
                        onDragEnd={() => { setDraggingRowId(null) }}
                        onClick={() => { setRowId(row.id) }}
                      >
                        <span className={css.dbCardTitle}><EntityRichText text={row.title} size="sm" /></span>
                        <span className={css.dbCardFoot}>
                          {row.area.map(tag => <Badge key={tag}>{tag}</Badge>)}
                          {visibleCols.filter(col => !['status', 'area', 'date', 'owner', 'risk'].includes(col.id)).map(col => renderBoardChip(row, col))}
                          <span className={css.grow} />
                          {row.date ? <span className={css.dbDate}>{formatDbDate(row.date, lang, 'monthDay')}</span> : null}
                          {row.owner ? personAvatar(personOf(people, row.owner), 20) : null}
                        </span>
                        {!readOnly && <div className={css.dbCardMove} onClick={(e) => { e.stopPropagation() }}>
                          {groupIdx > 0 && (
                            <IconButton size="xs" icon={ArrowLeft} label={t('db.movePrev')} onClick={() => {
                              const prev = boardGroups[groupIdx - 1]
                              if (prev !== undefined) void patchRow(row.id, prev.patchForDrop())
                            }} />
                          )}
                          {groupIdx < boardGroups.length - 1 && (
                            <IconButton size="xs" icon={ArrowRight} label={t('db.moveNext')} onClick={() => {
                              const next = boardGroups[groupIdx + 1]
                              if (next !== undefined) void patchRow(row.id, next.patchForDrop())
                            }} />
                          )}
                        </div>}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}

            {currentView.kind === 'gallery' && (
              <div className={css.dbGallery}>
                {shown.map((row) => {
                  const owner = personOf(people, row.owner)
                  return (
                    <button key={row.id} type="button" className={css.dbGCard} data-sel={rowId === row.id || undefined} onClick={() => { setRowId(row.id) }}>
                      <span
                        className={css.dbGThumb}
                        style={row.cover ? { backgroundImage: `url(${JSON.stringify(row.cover)})`, backgroundSize: 'cover', backgroundPosition: 'center' } : undefined}
                      >
                        {row.area[0] ?? ''}
                      </span>
                      <span className={css.dbGBody}>
                        <span className={`${css.dbGTitle} ${css.trunc}`}>{row.title}</span>
                        <span className={`${css.caption} ${css.trunc}`}>{row.note ?? ''}</span>
                        <span className={css.dbGFoot}>
                          {renderStatusBadge(row.status)}
                          <span className={css.grow} />
                          {row.owner ? personAvatar(owner, 20) : null}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            )}

            {currentView.kind === 'list' && <ListDbView {...sharedViewProps} />}
            {currentView.kind === 'feed' && <FeedDbView {...sharedViewProps} />}
            {currentView.kind === 'dashboard' && <DashboardDbView {...sharedViewProps} />}
            {currentView.kind === 'timeline' && <TimelineDbView {...sharedViewProps} {...readOnly ? { onPatchRow: undefined } : {}} />}
            {isChartKind && (
              <ChartDbView
                {...sharedViewProps}
                kind={currentView.kind}
                {...(currentView.chartConfig === undefined ? {} : { chartConfig: currentView.chartConfig })}
                onChartConfigChange={(nextChartConfig: DbChartConfigEntity) => {
                  updateCurrentViewConfig({ chartConfig: nextChartConfig })
                }}
              />
            )}
            {currentView.kind === 'form' && !readOnly && (
              <FormDbView
                t={t}
                title={doc.title}
                schema={schema}
                people={people}
                onSubmitRow={payload => addRow(payload)}
              />
            )}

            {currentView.kind === 'calendar' && (
              <div>
                <div className={css.dbCalHead}>
                  <span className={css.dbCalMonth}>
                    {new Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric' }).format(calFirst)}
                  </span>
                  <IconButton icon={ChevronLeft} size="xs" label={t('db.prevMonth')} onClick={() => { setCalMonthOffset(m => m - 1) }} />
                  <Button variant="ghost" size="xs" onClick={() => { setCalMonthOffset(0) }}>{t('db.today')}</Button>
                  <IconButton icon={ChevronRight} size="xs" label={t('db.nextMonth')} onClick={() => { setCalMonthOffset(m => m + 1) }} />
                </div>
                <div className={css.dbCalGrid}>
                  {calWeekdays.map((wd, idx) => <div key={idx} className={css.dbCalDow}>{wd}</div>)}
                  {calDays.map((day) => {
                    const iso = isoDay(day)
                    const dayRows = shown.filter(r => r.date === iso)
                    return (
                      <div
                        key={iso}
                        className={css.dbCalCell}
                        data-cal-date={iso}
                        data-out={day.getMonth() !== calFirst.getMonth() || undefined}
                        data-today={iso === isoDay(calBase) || undefined}
                        data-weekend={day.getDay() % 6 === 0 || undefined}
                        onDragOver={(e) => { e.preventDefault() }}
                        onDrop={(e) => {
                          e.preventDefault()
                          const droppedId = draggingRowId ?? e.dataTransfer.getData('text/plain')
                          if (droppedId && !readOnly) void patchRow(droppedId, { date: iso })
                          setDraggingRowId(null)
                        }}
                      >
                        <span className={css.dbCalDay}>{day.getDate()}</span>
                        {!readOnly && <button
                          type="button"
                          className={css.dbCalAdd}
                          aria-label={`${t('db.newRow')} ${iso}`}
                          onClick={() => { void addRow({ date: iso }) }}
                        >
                          <I icon={Plus} size={14} />
                        </button>}
                        {dayRows.map(r => (
                          <button
                            key={r.id}
                            type="button"
                            draggable={!readOnly}
                            className={`${css.dbCalEvent} ${css.trunc}`}
                            data-done={r.status === 'done' || undefined}
                            style={{ '--ev': `var(--dsw-cat-${eventHue(r.hue ?? (rows.findIndex(x => x.id === r.id) * 57 + 210) % 360)})` } as CSSProperties}
                            onDragStart={(e) => { setDraggingRowId(r.id); e.dataTransfer.setData('text/plain', r.id) }}
                            onDragEnd={() => { setDraggingRowId(null) }}
                            onClick={() => { setRowId(r.id) }}
                          >
                            {r.title}
                          </button>
                        ))}
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {deletingRows !== null && (
        <ConfirmDialog
          title={t('db.delRowsConfirm', { count: deletingRows.length })}
          confirmLabel={t('db.delete')}
          cancelLabel={t('cancel')}
          closeLabel={t('close')}
          onClose={() => { setDeletingRows(null) }}
          onConfirm={() => { void removeRows(deletingRows) }}
        >
          {t('db.delRowsDesc')}
        </ConfirmDialog>
      )}

      {deletingView !== null && (
        <ConfirmDialog
          title={t('db.delViewConfirm')}
          confirmLabel={t('db.delete')}
          cancelLabel={t('cancel')}
          closeLabel={t('close')}
          onClose={() => { setDeletingView(null) }}
          onConfirm={() => {
            const rest = views.filter(v => v.id !== deletingView)
            if (rest.length > 0 && rest[0] !== undefined) {
              void saveViews(rest)
              setActiveViewId(rest[0].id)
            }
            setDeletingView(null)
          }}
        >
          {t('db.delViewDesc')}
        </ConfirmDialog>
      )}

      {importOpen && (
        <DatabaseImportDialog
          t={t}
          parse={csv => parseCsvRows(csv, schema, t('title.untitled'))}
          onImport={(parsed) => { void importRows(parsed) }}
          onClose={() => { setImportOpen(false) }}
        />
      )}

      {propertyDialogs}
    </>
  )

  const fullRow = !embedded && selectedRow !== null && openMode === 'page' ? selectedRow : null
  /** The preview in the middle dims the page panel it belongs to and leaves the sidebar usable. */
  const centerPeek = (row: DbRowEntity): ReactNode => (
    <Modal open headless container={root?.closest('main')} title={row.title} className={kit.cx(css.rowCenterCard)} style={{ width: 'min(760px, calc(100vw - 64px))' }} onClose={() => { setRowId(null) }}>
      {renderRowDetail(row, 'center')}
    </Modal>
  )
  const sidePeek = (
    <OverlayPanel open={selectedRow !== null && openMode !== 'center' && fullRow === null} onClose={() => { setRowId(null) }} dockKey="peek.docs.db" besideBar width={440} label={selectedRow?.title ?? doc.title}>
      {selectedRow === null ? null : renderRowDetail(selectedRow, 'side')}
    </OverlayPanel>
  )

  if (embedded) {
    /** The page that shows this database; its row preview stands beside the page's text. */
    const page = root?.closest('[data-doc-page]') ?? null
    // A page shows the table and board views as a compact card; the other view kinds keep the database's full surface.
    const cardViews = (['table', 'board'] as const).flatMap(kind => views.find(view => view.kind === kind) ?? [])
    const card = currentView.kind === 'table' || currentView.kind === 'board'
    return (
      <div ref={setRoot} className={card ? undefined : css.dbEmbedded}>
        {!card ? surface : (
          <DatabaseEmbed
            t={t}
            title={doc.title}
            rows={shown}
            filtered={nFilters > 0}
            views={cardViews}
            view={currentView.kind === 'board' ? 'board' : 'table'}
            viewName={viewName}
            personOf={id => (id === '' ? undefined : personOf(people, id))}
            statusBadge={renderStatusBadge}
            formatDate={iso => formatDbDate(iso, lang, 'monthDay')}
            onView={(view) => {
              setActiveViewId(view.id)
              setEmbeddedKind(view.kind)
              onViewKindChange?.(view.kind)
            }}
            onRow={(id) => {
              if (commands.ui.getSnapshot().commentsOpen) commands.toggleComments()
              setOpenMode('side')
              setRowId(id)
            }}
            onOpen={() => { onOpenDoc(doc.id) }}
            {...(readOnly ? {} : { onAdd: () => { void addRow() } })}
          />
        )}
        {selectedRow !== null && (page === null || openMode === 'center') ? centerPeek(selectedRow) : null}
        {page === null ? null : createPortal(sidePeek, page)}
      </div>
    )
  }

  return (
    <article ref={setRoot} className={css.dbSplit} aria-label={doc.title}>
      <div className={css.dbScroll} data-page-scroll="" hidden={fullRow !== null}>
        <div className={css.dbPage}>
          {header}
          {surface}
        </div>
      </div>
      {fullRow === null ? null : renderRowDetail(fullRow, 'page')}
      {sidePeek}
      {selectedRow !== null && openMode === 'center' ? centerPeek(selectedRow) : null}
    </article>
  )
}
