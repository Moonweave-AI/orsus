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
  Fingerprint, FunctionSquare, GanttChart, Gauge, GripVertical, Hash, Layers, LayoutGrid, Link2, List, ListChecks, ListFilter, Mail, Maximize2, Phone,
  Ellipsis, Newspaper, PanelRight, Paperclip, Pencil, PieChart, Play, Plus, Rows3, Search, Sigma, SlidersHorizontal, Table2, Trash2,
  TrendingUp, Type, Undo2, Upload, User, UserCheck, X,
} from 'lucide-react'
import { ErrorBar, CATEGORY_HUES, ConfirmDialog, Dialog, EntityRichText, MenuSurface, Modal, QuietField, kit, Button, EmptyState, isComposingKey, useUnmountSave, toSpreadsheetText } from '@moonweaveai/orsus-client-ui-primitives'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { serializeDbView, type DocsController, type Outcome } from './controller.ts'
import { ChartDbView, DashboardDbView, FeedDbView, FormDbView, ListDbView, TimelineDbView, type DbRowGroupBucket } from './DatabaseViews.tsx'
import { DatabaseImportDialog } from './DatabaseImportDialog.tsx'
import {
  ColumnConfigModal, DateCellEditor, DbActionButtonCell, FilesCellEditor, NUMBER_FORMATS, OptionPill, RowTemplateModal,
  evaluateDbFormula, evaluateDbRollup, formatDbNumberText, formatUniqueId,
  parseButtonConfig, parseDbFileEntry, parseTsvCells, planCellTypeConversion, readDateMeta, renderFormattedDbNumber,
  resolveRelationLabel, serializeCellsToTsv,
} from './database-helpers.tsx'
import { PropsPopover } from './PropsPopover.tsx'
import { RowExtras } from './RowExtras.tsx'
import {
  BUILTIN_COL_IDS, DEFAULT_SCHEMA, RISK_LIST, STATUS_LIST, buildCellLookups, cellPatchFromText, isFixedChoice, parseCsvBundle, parseDbNumber, splitList,
  type CellPatch, type ParsedCsvBundle,
} from './database-csv.ts'
import { DatabaseRowPage, type OpenMode } from './DatabaseRowPage.tsx'
import { downloadDoc } from './Dialogs.tsx'
import type { DocsKey, DocsT } from './locales.ts'
import { personOf, pickerItems } from './people.ts'
import { formatDocsRowHash } from './route.ts'
import { docIcon } from './tree.ts'
import type {
  DbCellValue, DbChartConfigEntity, DbColCalcMode, DbFilterOp, DbPropertyEntity, DbPropertyType, DbRowEntity, DbRowRisk,
  DbRowStatus, DbRowTemplateEntity, DbViewEntity, DbViewFilterEntity, DbViewFilterGroupEntity, DbViewKind, DbViewSortEntity, DocEntity, Person,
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
export type CalcMode = DbColCalcMode

/** Per-view persisted query/layout configuration shared by full-page views and linked database blocks. */
export type DbViewConfig = Pick<
  DbViewEntity,
  'filters' | 'filterLogic' | 'filterGroups' | 'sorts' | 'groupBy' | 'hiddenProperties' | 'chartConfig' | 'colWidths' | 'colCalcs'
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
  'text', 'number', 'select', 'multi_select', 'status', 'date', 'person', 'files', 'checkbox', 'url', 'email', 'phone',
  'formula', 'relation', 'rollup', 'created_time', 'created_by', 'last_edited_time', 'last_edited_by', 'unique_id', 'button',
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

const CALC_MODES: readonly CalcMode[] = [
  'count', 'count_values', 'count_empty', 'sum', 'avg', 'min', 'max', 'percent_checked',
]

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
    case 'created_by':
    case 'last_edited_by': return UserCheck
    case 'checkbox': return CheckIcon
    case 'email': return Mail
    case 'phone': return Phone
    case 'url':
    case 'relation': return Link2
    case 'files': return Paperclip
    case 'rollup': return Sigma
    case 'formula': return FunctionSquare
    case 'created_time':
    case 'last_edited_time': return Clock
    case 'unique_id': return Fingerprint
    case 'button': return Play
  }
}

/** Minimum width and share of free space of a table column that has no stored width. */
function defaultColTrack(col: DbPropertyEntity): { readonly min: number; readonly weight: number } {
  if (col.id === 'name') return { min: 232, weight: 3 }
  if (col.id === 'status') return { min: 128, weight: 1 }
  if (col.type === 'person' || col.type === 'created_by' || col.type === 'last_edited_by') return { min: 124, weight: 1.3 }
  if (col.type === 'unique_id' || col.type === 'button') return { min: 96, weight: 0.9 }
  return { min: col.type === 'date' ? 124 : 104, weight: 1 }
}

type WeekStartDay = 'sunday' | 'monday' | 'saturday'

function readDocumentWeekStart(): WeekStartDay {
  if (typeof document === 'undefined') return 'monday'
  const raw = (document.documentElement.dataset.weekStart ?? document.body.dataset.weekStart ?? 'monday').toLowerCase()
  if (raw === 'sunday' || raw === 'saturday' || raw === 'monday') return raw
  return 'monday'
}

/** The options a new status column starts with, in the language of the page. */
function newStatusOptions(t: DocsT): string[] {
  return STATUS_LIST.filter(status => status !== 'blocked').map(status => t(`db.status.${status}`))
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

function cellHref(type: DbPropertyType, value: string): string | null {
  const text = value.trim()
  if (type === 'email' && /^[^\s@?&#%]+@[^\s@?&#%]+\.[^\s@?&#%]+$/.test(text)) return `mailto:${text}`
  if (type === 'phone' && /^\+?[0-9][0-9 ().-]*$/.test(text)) return `tel:${text.replace(/[^0-9+]/g, '')}`
  return type === 'url' ? safeExternalUrl(text) : null
}

function rawFieldValue(row: DbRowEntity, property: string, col?: DbPropertyEntity): DbCellValue | undefined {
  if (col !== undefined) {
    if (col.type === 'created_time') return row.values?.[col.id] ?? row.createdAt ?? row.values?.['__createdAt']
    if (col.type === 'last_edited_time') return row.values?.[col.id] ?? row.editedAt ?? row.values?.['__editedAt']
    if (col.type === 'created_by') return row.values?.[col.id] ?? row.createdBy ?? row.values?.['__createdBy'] ?? row.owner
    if (col.type === 'last_edited_by') return row.values?.[col.id] ?? row.editedBy ?? row.values?.['__editedBy'] ?? row.owner
    if (col.type === 'unique_id') return formatUniqueId(row, 0, col.format)
    // If a legacy column id was converted to another type and holds a custom value, prefer row.values[col.id]
    if (row.values?.[col.id] !== undefined) return row.values[col.id]
  }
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

function cellToString(
  row: DbRowEntity,
  col: DbPropertyEntity,
  schema: readonly DbPropertyEntity[] = [],
  docs: readonly DocEntity[] = [],
  people: readonly Person[] = [],
  rowIdx = 0,
  labels?: { readonly deletedPage?: string; readonly cycle?: string },
): string {
  const deletedPageText = labels?.deletedPage ?? ''
  const cycleText = labels?.cycle ?? ''
  if (col.type === 'unique_id') return formatUniqueId(row, rowIdx, col.format)
  if (col.type === 'formula') {
    const expr = col.format ?? (typeof row.values?.[col.id] === 'string' ? (row.values[col.id] as string) : (col.options?.[0] ?? ''))
    return expr !== ''
      ? evaluateDbFormula(expr, row, schema, people, { docs, selfColId: col.id, cycleText, deletedPageText })
      : ''
  }
  if (col.type === 'rollup') return evaluateDbRollup(col, row, schema, docs, people, { cycleText, deletedPageText })
  if (col.type === 'button') return parseButtonConfig(col.format, 'Run').label
  const val = rawFieldValue(row, col.id, col)
  if (val === undefined) return ''
  if ((col.type === 'created_time' || col.type === 'last_edited_time') && typeof val === 'number') {
    return new Date(val).toISOString().slice(0, 16).replace('T', ' ')
  }
  if ((col.id === 'owner' || col.type === 'person' || col.type === 'created_by' || col.type === 'last_edited_by') && typeof val === 'string' && val !== '') {
    return people.find(p => p.id === val)?.name ?? val
  }
  if (col.type === 'relation') {
    const ids = Array.isArray(val) ? val.map(String).filter(Boolean) : typeof val === 'string' && val !== '' ? splitList(val) : []
    return ids.map(id => resolveRelationLabel(id, docs, deletedPageText).label).filter(Boolean).join(', ')
  }
  if (col.type === 'files') {
    const items = Array.isArray(val) ? val.map(String) : typeof val === 'string' && val !== '' ? [val] : []
    return items.map(item => parseDbFileEntry(item).name).filter(Boolean).join('; ')
  }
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
export function matchesDbFilter(
  row: DbRowEntity,
  filter: DbViewFilterEntity,
  people: readonly Person[] = [],
  schema: readonly DbPropertyEntity[] = [],
  docs: readonly DocEntity[] = [],
): boolean {
  const col = schema.find(c => c.id === filter.property)
  const stored = col !== undefined
    ? (col.type === 'formula' || col.type === 'rollup' || col.type === 'unique_id'
      ? cellToString(row, col, schema, docs, people)
      : rawFieldValue(row, filter.property, col))
    : rawFieldValue(row, filter.property)
  // A box never touched is unchecked, not empty.
  const raw = col?.type === 'checkbox' ? stored === true : stored
  const isEmpty = raw === undefined
    || raw === ''
    || (Array.isArray(raw) && raw.length === 0)

  if (filter.op === 'is_empty') return isEmpty
  if (filter.op === 'is_not_empty') return !isEmpty

  const needle = filter.value
  if (needle === undefined || needle === null || needle === '') return true

  const rawText = Array.isArray(raw) ? raw.join(' ') : raw === undefined ? '' : String(raw)
  const isPersonField = filter.property === 'owner'
    || col?.type === 'person'
    || col?.type === 'created_by'
    || col?.type === 'last_edited_by'
  const personName = isPersonField && typeof raw === 'string' && raw !== ''
    ? people.find(p => p.id === raw)?.name ?? ''
    : ''
  const rawLower = rawText.toLowerCase()
  const personLower = personName.toLowerCase()
  const needleStr = Array.isArray(needle) ? needle.join(',') : String(needle)
  const needleLower = needleStr.toLowerCase()

  if (typeof raw === 'number' && (filter.op === 'eq' || filter.op === 'neq')) {
    const wanted = parseDbNumber(needleStr)
    if (wanted !== null) return (raw === wanted) === (filter.op === 'eq')
  }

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
  docs: readonly DocEntity[] = [],
  people: readonly Person[] = [],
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
      } else if (rule.property === 'status' && a.values?.['status'] === undefined && b.values?.['status'] === undefined) {
        cmp = a.status.localeCompare(b.status)
      } else if (rule.property === 'owner' && a.values?.['owner'] === undefined && b.values?.['owner'] === undefined) {
        cmp = a.owner.localeCompare(b.owner)
      } else if (rule.property === 'date' && a.values?.['date'] === undefined && b.values?.['date'] === undefined) {
        cmp = a.date.localeCompare(b.date)
      } else if (rule.property === 'risk' && a.values?.['risk'] === undefined && b.values?.['risk'] === undefined) {
        cmp = RISK_LIST.indexOf(a.risk) - RISK_LIST.indexOf(b.risk)
      } else if (col !== undefined && col.type === 'number') {
        const an = typeof a.values?.[col.id] === 'number' ? (a.values[col.id] as number) : Number.NEGATIVE_INFINITY
        const bn = typeof b.values?.[col.id] === 'number' ? (b.values[col.id] as number) : Number.NEGATIVE_INFINITY
        cmp = an - bn
      } else if (col !== undefined && col.type === 'checkbox') {
        cmp = Number(a.values?.[col.id] === true) - Number(b.values?.[col.id] === true)
      } else if (col !== undefined) {
        cmp = cellToString(a, col, schema, docs, people).localeCompare(cellToString(b, col, schema, docs, people))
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

function toCsv(
  rows: readonly DbRowEntity[],
  schema: readonly DbPropertyEntity[],
  docs: readonly DocEntity[],
  people: readonly Person[],
  labels: { readonly deletedPage: string; readonly cycle: string },
): string {
  const esc = (v: string): string => {
    const text = toSpreadsheetText(v)
    return /[,"\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
  }
  const head = [...schema.map(c => c.name), 'Note'].map(esc).join(',')
  const body = rows.map((r, idx) => [...schema.map(col => cellToString(r, col, schema, docs, people, idx, labels)), r.note ?? ''].map(esc).join(','))
  return `${[head, ...body].join('\n')}\n`
}

function serializeCellPatch(val: DbCellValue | null): JsonValue {
  if (val === null) return null
  if (Array.isArray(val)) return val.map(item => String(item))
  return val as string | number | boolean
}

function computeColSummary(
  rows: readonly DbRowEntity[],
  col: DbPropertyEntity,
  mode: CalcMode,
  schema: readonly DbPropertyEntity[] = [],
  docs: readonly DocEntity[] = [],
  people: readonly Person[] = [],
  lang = 'en',
): string {
  if (mode === 'count') return String(rows.length)
  if (mode === 'count_values' || mode === 'count_empty') {
    const filled = rows.filter((r, idx) => {
      if (col.type === 'checkbox') return r.values?.[col.id] === true
      return cellToString(r, col, schema, docs, people, idx).trim() !== ''
    }).length
    return mode === 'count_values' ? String(filled) : String(Math.max(0, rows.length - filled))
  }
  if (mode === 'percent_checked') {
    if (rows.length === 0) return '0%'
    const checked = col.id === 'status' && col.type === 'select'
      ? rows.filter(r => r.status === 'done').length
      : col.type === 'checkbox'
        ? rows.filter(r => r.values?.[col.id] === true).length
        : rows.filter((r, idx) => cellToString(r, col, schema, docs, people, idx).trim() !== '').length
    return `${Math.round((checked / rows.length) * 100)}%`
  }
  const nums = rows
    .map((r, idx) => {
      const raw = r.values?.[col.id]
      if (typeof raw === 'number' && Number.isFinite(raw)) return raw
      return parseDbNumber(cellToString(r, col, schema, docs, people, idx))
    })
    .filter((v): v is number => v !== null && Number.isFinite(v))
  if (nums.length === 0) return '0'
  const sum = nums.reduce((a, b) => a + b, 0)
  const val = mode === 'sum'
    ? sum
    : mode === 'avg'
      ? Math.round((sum / nums.length) * 100) / 100
      : mode === 'min'
        ? Math.min(...nums)
        : Math.max(...nums)
  return col.type === 'number' && col.format && col.format !== 'bar'
    ? formatDbNumberText(val, col.format, lang)
    : val.toLocaleString()
}

/**
 * Reusable Notion-style DatabaseSurface with all core views, persisted per-view filters/sorts/groupBy/hiddenProperties/chartConfig,
 * canonical PersonPicker/PersonAvatar, EntityRichText rendering, and row-to-Space-page opening.
 * @param props - database doc, people, commands, and optional embedded flags.
 * @returns the interactive database workspace.
 */
export function DatabaseSurface(props: DatabaseSurfaceProps): ReactNode {
  const {
    t, lang, now, commands, doc, docs = [], people, onOpenDoc,
    embedded = false, initialViewKind, viewConfig, onViewKindChange, onViewConfigChange, header, onOpenTask,
    routedRowId,
  } = props
  const [failure, setFailure] = useState<DocsKey | null>(null)
  const report = props.report ?? ((outcome: Outcome): void => { setFailure(outcome.ok ? null : outcome.key) })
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
  const [rememberedMode, rememberMode] = useRemembered<OpenMode>(`docs.db.openMode.${doc.id}`, 'side')
  const [inlineMode, setInlineMode] = useState<OpenMode>('side')
  const openMode = embedded ? inlineMode : rememberedMode
  const setOpenMode = embedded ? setInlineMode : rememberMode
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
    for (const [at, stored] of rawRows.entries()) {
      // A row without a stored number is numbered by its stored place, whatever the view shows.
      const row = stored.uid === undefined && stored.values?.['__uid'] === undefined ? { ...stored, uid: at + 1 } : stored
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

  const [rowId, selectRow] = useState<string | null>(null)
  const setRowId = (id: string | null): void => {
    if (embedded && id !== null && commands.ui.getSnapshot().commentsOpen) commands.toggleComments()
    selectRow(id)
  }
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
  const [configuringColId, setConfiguringColId] = useState<string | null>(null)
  const [pendingTypeChange, setPendingTypeChange] = useState<{
    readonly col: DbPropertyEntity
    readonly nextType: DbPropertyType
    readonly affectedCount: number
  } | null>(null)
  const [templateModal, setTemplateModal] = useState<{ readonly open: boolean; readonly initial: DbRowTemplateEntity | null }>({ open: false, initial: null })
  const [liveColWidths, setLiveColWidths] = useState<Readonly<Record<string, number>> | null>(null)
  const [draggingRowId, setDraggingRowId] = useState<string | null>(null)
  const [dragOverRowId, setDragOverRowId] = useState<string | null>(null)
  const [draggingColId, setDraggingColId] = useState<string | null>(null)
  const [dragOverColId, setDragOverColId] = useState<string | null>(null)
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(() => new Set())
  const [cellSel, setCellSel] = useState<{ readonly startRow: number; readonly startCol: number; readonly endRow: number; readonly endCol: number } | null>(null)
  const draggingCellSelRef = useRef(false)
  const pendingCsvColsRef = useRef<readonly DbPropertyEntity[]>([])
  const undoStackRef = useRef<Array<() => Promise<Outcome>>>([])
  const [undoDepth, setUndoDepth] = useState(0)
  /** Counts refused row writes; remounting the text fields puts the stored text back. */
  const [refused, setRefused] = useState(0)

  const recordOutcome = (outcome: Outcome, done?: string): void => {
    if (outcome.ok && outcome.undo !== undefined) {
      undoStackRef.current.push(outcome.undo)
      if (undoStackRef.current.length > 40) undoStackRef.current.shift()
      setUndoDepth(undoStackRef.current.length)
    }
    report(outcome, done)
  }

  const performUndo = async (): Promise<void> => {
    const fn = undoStackRef.current.pop()
    setUndoDepth(undoStackRef.current.length)
    if (fn === undefined) return
    const res = await fn()
    report(res)
  }
  const performUndoRef = useRef(performUndo)
  performUndoRef.current = performUndo

  useEffect(() => {
    const up = (): void => { draggingCellSelRef.current = false }
    window.addEventListener('mouseup', up)
    return () => { window.removeEventListener('mouseup', up) }
  }, [])

  const templates = db?.templates ?? []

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
  const activeFilterGroups: readonly DbViewFilterGroupEntity[] = currentView.filterGroups ?? []
  const activeSorts: readonly DbViewSortEntity[] = currentView.sorts ?? []
  const defaultBoardGroup = useMemo(() => {
    if (schema.some(c => c.id === 'status')) return 'status'
    return schema.find(c => c.type === 'status' || c.type === 'select' || c.type === 'person' || c.id === 'owner' || c.id === 'risk')?.id ?? ''
  }, [schema])
  const storedGroupBy = currentView.groupBy
  const activeGroupBy: string = storedGroupBy !== undefined && storedGroupBy !== null
    ? (storedGroupBy === '' || schema.some(c => c.id === storedGroupBy) ? storedGroupBy : (currentView.kind === 'board' ? defaultBoardGroup : ''))
    : (currentView.kind === 'board' ? defaultBoardGroup : '')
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
  const tableGridCols = useMemo(
    () => [...(nameCol ? [nameCol] : [{ id: 'name', name: 'Name', type: 'text' as const, show: true }]), ...visibleCols],
    [nameCol, visibleCols],
  )
  // A rule may outlive its column; every row has the built-in fields.
  const isLiveRule = (rule: DbViewFilterEntity): boolean =>
    rule.property === 'title' || rule.property === 'note' || schema.some(col => col.id === rule.property) || BUILTIN_COL_IDS.has(rule.property)
  const liveFilters = activeFilters.filter(isLiveRule)
  const liveFilterGroups = activeFilterGroups
    .map(g => ({ logic: g.logic, filters: g.filters.filter(isLiveRule) }))
    .filter(g => g.filters.length > 0)
  const nFilters = activeFilters.reduce((count, rule) => count + (isListOp(rule.op) ? filterValues(rule).length : 1), 0)
    + activeFilterGroups.reduce((sum, g) => sum + g.filters.length, 0)
  const nSorts = activeSorts.length

  const cellLabels = useMemo(
    () => ({ deletedPage: t('db.deletedPage'), cycle: t('db.formula.cycle') }),
    [t],
  )

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = rows.filter((r, idx) => {
      const matchesQuery = q === ''
        || r.title.toLowerCase().includes(q)
        || (r.note ?? '').toLowerCase().includes(q)
        || nonNameSchema.some(col => cellToString(r, col, schema, docs, people, idx, cellLabels).toLowerCase().includes(q))
      if (!matchesQuery) return false
      if (liveFilters.length === 0 && liveFilterGroups.length === 0) return true
      const groupOutcomes: boolean[] = []
      if (liveFilters.length > 0) {
        groupOutcomes.push(
          activeFilterLogic === 'or'
            ? liveFilters.some(rule => matchesDbFilter(r, rule, people, schema, docs))
            : liveFilters.every(rule => matchesDbFilter(r, rule, people, schema, docs)),
        )
      }
      for (const grp of liveFilterGroups) {
        groupOutcomes.push(
          grp.logic === 'or'
            ? grp.filters.some(rule => matchesDbFilter(r, rule, people, schema, docs))
            : grp.filters.every(rule => matchesDbFilter(r, rule, people, schema, docs)),
        )
      }
      return activeFilterLogic === 'or' ? groupOutcomes.some(Boolean) : groupOutcomes.every(Boolean)
    })
    return sortDbRows(filtered, activeSorts, schema, docs, people)
  }, [rows, query, activeFilters, activeFilterLogic, activeFilterGroups, activeSorts, schema, nonNameSchema, people, docs])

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
  const userPropTypes = DB_PROP_TYPES.filter(type => type !== 'multi')
  const propTypeOpts = userPropTypes.map(type => ({ id: type, label: t(`db.propType.${type}`), icon: propTypeIcon(type) }))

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
    recordOutcome(outcome)
    if (!outcome.ok) setRefused(count => count + 1)
  }

  const patchValue = async (id: string, propId: string, value: DbCellValue | null): Promise<void> => {
    await patchRow(id, { values: { [propId]: value } })
  }

  const lookups = buildCellLookups(t, people, docs)

  /** The row a set of typed cell texts stands for; cells a column cannot hold are left out. */
  const rowFromText = (cells: ReadonlyArray<readonly [DbPropertyEntity, string]>): CellPatch => {
    let out: CellPatch = {}
    for (const [col, text] of cells) {
      if (text === '') continue
      const patch = cellPatchFromText(col, text, lookups)
      if (patch !== null) out = { ...out, ...patch, ...(patch.values === undefined ? {} : { values: { ...out.values, ...patch.values } }) }
    }
    return out
  }

  const addRow = async (init?: Partial<Omit<DbRowEntity, 'values'>> & CellPatch, opts?: { readonly openPeek?: boolean; readonly initialPageBody?: string }): Promise<boolean> => {
    if (readOnly) return false
    const payload: Record<string, JsonValue> = {
      docId: doc.id,
      title: init?.title ?? t('title.untitled'),
      status: init?.status ?? 'todo',
      ...(init?.owner === undefined ? {} : { owner: init.owner }),
      ...(init?.date === undefined || init.date === '' ? {} : { date: init.date }),
      ...(init?.risk === undefined ? {} : { risk: init.risk }),
      ...(init?.area === undefined ? {} : { area: [...init.area] }),
      ...(init?.note === undefined ? {} : { note: init.note }),
      ...(init?.values === undefined ? {} : {
        values: Object.fromEntries(Object.entries(init.values).flatMap(([k, v]) => v === null ? [] : [[k, serializeCellPatch(v)]])),
      }),
    }
    const outcome = await commands.run('createDbRow', payload)
    recordOutcome(outcome, t('db.rowCreated'))
    if (!outcome.ok) return false
    const createdId = (outcome.value as { readonly id?: string } | null)?.id ?? null
    if (createdId !== null && opts?.initialPageBody && opts.initialPageBody.trim() !== '') {
      const opened = await commands.run('openDbRowPage', { docId: doc.id, rowId: createdId })
      const pageId = opened.ok ? (opened.value as { readonly pageId?: string } | null)?.pageId : undefined
      if (pageId) {
        const body = await commands.readBody(pageId)
        await commands.run('writeDoc', { id: pageId, text: opts.initialPageBody, expectedHeadId: body?.headRevisionId ?? null })
      }
    }
    if (createdId !== null && !embedded && opts?.openPeek !== false) {
      setRowId(createdId)
    }
    return true
  }

  const reorderRowsTo = async (fromId: string, targetId: string, after: boolean): Promise<void> => {
    if (readOnly || fromId === targetId) return
    const currentIds = rows.map(r => r.id)
    const fromIdx = currentIds.indexOf(fromId)
    const toIdx = currentIds.indexOf(targetId)
    if (fromIdx < 0 || toIdx < 0) return
    const without = currentIds.filter(id => id !== fromId)
    const newTargetIdx = without.indexOf(targetId)
    const insertIdx = after ? newTargetIdx + 1 : newTargetIdx
    without.splice(insertIdx, 0, fromId)
    const outcome = await commands.run('reorderDbRows', { docId: doc.id, rowIds: without })
    recordOutcome(outcome)
  }

  const insertRowRelative = async (anchorId: string, after: boolean): Promise<void> => {
    if (readOnly) return
    const outcome = await commands.run('createDbRow', {
      docId: doc.id,
      title: t('title.untitled'),
      status: 'todo',
    })
    recordOutcome(outcome, t('db.rowCreated'))
    const createdId = outcome.ok ? ((outcome.value as { readonly id?: string } | null)?.id ?? null) : null
    if (createdId !== null) {
      const currentIds = rows.map(r => r.id)
      if (!currentIds.includes(createdId)) currentIds.push(createdId)
      const without = currentIds.filter(id => id !== createdId)
      const newTargetIdx = without.indexOf(anchorId)
      if (newTargetIdx >= 0) {
        without.splice(after ? newTargetIdx + 1 : newTargetIdx, 0, createdId)
        await commands.run('reorderDbRows', { docId: doc.id, rowIds: without })
      }
      if (!embedded) setRowId(createdId)
    }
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
    recordOutcome(await commands.run('duplicateDbRow', { docId: doc.id, rowId: row.id, suffix: ` (${t('menu.copySuffix')})` }), t('db.rowDuplicated'))
  }

  const removeRows = async (ids: readonly string[]): Promise<void> => {
    const outcome = await commands.run('deleteDbRows', { docId: doc.id, rowIds: [...ids] })
    recordOutcome(outcome, t('db.rowsDeleted', { count: ids.length }))
    setDeletingRows(null)
    // A refused delete keeps the selection.
    if (!outcome.ok) return
    setChecked(prev => prev.filter(id => !ids.includes(id)))
    if (rowId !== null && ids.includes(rowId)) setRowId(null)
  }

  const buildSaveDbViewsPayload = (
    nextViews: readonly DbViewEntity[],
    nextSchema: readonly DbPropertyEntity[],
    nextTemplates: readonly DbRowTemplateEntity[],
    rowPatches?: readonly Record<string, JsonValue>[],
  ): Record<string, JsonValue> => ({
    docId: doc.id,
    views: nextViews.map(serializeDbView),
    schema: nextSchema.map(s => ({
      id: s.id,
      name: s.name,
      type: s.type,
      show: s.show,
      ...(s.locked === undefined ? {} : { locked: s.locked }),
      ...(s.options === undefined ? {} : { options: [...s.options] }),
      ...(s.optionColors === undefined ? {} : { optionColors: { ...s.optionColors } }),
      ...(s.format === undefined ? {} : { format: s.format }),
    })),
    ...(nextTemplates.length === 0 && db?.templates === undefined ? {} : {
      templates: nextTemplates.map(tpl => ({
        id: tpl.id,
        name: tpl.name,
        title: tpl.title,
        ...(tpl.icon === undefined ? {} : { icon: tpl.icon }),
        ...(tpl.body === undefined ? {} : { body: tpl.body }),
        ...(tpl.values === undefined ? {} : {
          values: Object.fromEntries(Object.entries(tpl.values).map(([k, v]) => [k, serializeCellPatch(v)])),
        }),
      })),
    }),
    ...(rowPatches === undefined || rowPatches.length === 0 ? {} : { rowPatches: [...rowPatches] }),
  })

  const saveViews = async (
    nextViews: readonly DbViewEntity[],
    nextSchema: readonly DbPropertyEntity[] = schema,
    done?: string,
    nextTemplates: readonly DbRowTemplateEntity[] = templates,
  ): Promise<boolean> => {
    setOptimisticViews(nextViews)
    // A reader's filters, sorts and widths stay in this window.
    if (readOnly) return false
    savingViews.current += 1
    const outcome = await commands.run('saveDbViews', buildSaveDbViewsPayload(nextViews, nextSchema, nextTemplates))
      .finally(() => { savingViews.current -= 1 })
    if (!outcome.ok) setOptimisticViews(current => current === nextViews ? null : current)
    recordOutcome(outcome, done)
    return outcome.ok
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
      ...(currentView.filterGroups === undefined ? {} : { filterGroups: currentView.filterGroups }),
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
    const hue = CATEGORY_HUES[existing.length % CATEGORY_HUES.length] ?? 'indigo'
    const nextColors = { ...(col.optionColors ?? {}), [trimmed]: hue }
    const nextSchema = schema.map(c => c.id === col.id ? { ...c, options: [...existing, trimmed], optionColors: nextColors } : c)
    void saveViews(views, nextSchema)
  }

  const allocPropertyId = (): { readonly id: string; readonly count: number } => {
    let number = schema.length + 1
    const retained = new Set(rawRows.flatMap(row => Object.keys(row.values ?? {})))
    while (schema.some(col => col.id === `p-${number}`) || retained.has(`p-${number}`)) number += 1
    return { id: `p-${number}`, count: number }
  }

  const addProperty = (
    type: DbPropertyType,
    customName?: string,
    customOptions?: readonly string[],
    nextViews: (id: string) => readonly DbViewEntity[] = () => views,
  ): DbPropertyEntity => {
    const { id, count } = allocPropertyId()
    const name = customName ?? t('db.propDefaultName', { count })
    const defaultOptions = customOptions ?? (type === 'status' ? newStatusOptions(t) : undefined)
    const col: DbPropertyEntity = {
      id,
      name,
      type,
      show: true,
      ...(defaultOptions === undefined ? {} : {
        options: [...defaultOptions],
        optionColors: Object.fromEntries(defaultOptions.map((opt, idx) => [opt, CATEGORY_HUES[idx % CATEGORY_HUES.length] ?? 'indigo'])),
      }),
      ...(type === 'unique_id' ? { format: 'ID' } : {}),
    }
    void saveViews(nextViews(id), [...schema, col], t('db.propCreated', { name }))
    if (type === 'formula' || type === 'rollup' || type === 'button') {
      setConfiguringColId(id)
    }
    return col
  }

  const duplicateProperty = async (col: DbPropertyEntity): Promise<void> => {
    if (readOnly || col.id === 'name') return
    const { id: newId } = allocPropertyId()
    const copyName = `${colLabel(col, t)} (${t('menu.copySuffix')})`
    const copyCol: DbPropertyEntity = {
      ...col,
      id: newId,
      name: copyName,
      locked: false,
      show: true,
    }
    const idx = schema.findIndex(c => c.id === col.id)
    const nextSchema = [...schema]
    nextSchema.splice(idx >= 0 ? idx + 1 : nextSchema.length, 0, copyCol)
    if (!await saveViews(views, nextSchema, t('db.propDuplicated', { name: copyName }))) return
    for (const r of rows) {
      const existingVal = rawFieldValue(r, col.id, col)
      if (existingVal !== undefined && existingVal !== '') {
        await patchValue(r.id, newId, typeof existingVal === 'object' ? [...existingVal] : existingVal)
      }
    }
  }

  const buildTypeChangePayload = (col: DbPropertyEntity, nextType: DbPropertyType): {
    readonly nextSchema: readonly DbPropertyEntity[]
    readonly rowPatches: readonly Record<string, JsonValue>[]
    readonly affectedCount: number
  } => {
    const keptChoices = new Set<string>(col.options ?? [])
    const rowPatches: Record<string, JsonValue>[] = []
    let affectedCount = 0

    for (const r of rawRows) {
      const prevVal = rawFieldValue(r, col.id, col)
      const hasCustom = r.values?.[col.id] !== undefined
      const isBuiltinPresent = !hasCustom && (
        (col.id === 'date' && r.date !== '')
        || (col.id === 'owner' && r.owner !== '')
        || (col.id === 'area' && r.area.length > 0)
        || ((col.id === 'status' || col.id === 'risk') && isFixedChoice(col))
      )
      if (prevVal === undefined && !isBuiltinPresent) continue

      const { value: converted, losesData } = planCellTypeConversion(prevVal, nextType, {
        fromType: col.type,
        people,
        docs,
        deletedPageText: t('db.deletedPage'),
      })
      if (losesData) affectedCount += 1

      if (nextType === 'select' || nextType === 'status') {
        if (typeof converted === 'string' && converted.trim() !== '') keptChoices.add(converted.trim())
      } else if (nextType === 'multi' || nextType === 'multi_select') {
        if (Array.isArray(converted)) {
          for (const tag of converted) {
            if (typeof tag === 'string' && tag.trim() !== '') keptChoices.add(tag.trim())
          }
        }
      }

      const patch: Record<string, JsonValue> = { rowId: r.id }
      const valPatch: Record<string, JsonValue> = { [col.id]: serializeCellPatch(converted) }
      if (col.type === 'date' && nextType !== 'date' && r.values?.[`${col.id}__meta`] !== undefined) {
        valPatch[`${col.id}__meta`] = null
      }
      if (col.id === 'date') {
        if (nextType === 'date') {
          patch['date'] = typeof converted === 'string' ? converted : ''
          valPatch['date'] = null
        } else {
          patch['date'] = ''
          if (r.endDate !== undefined) patch['endDate'] = null
        }
      } else if (col.id === 'owner') {
        if (nextType === 'person') {
          patch['owner'] = typeof converted === 'string' ? converted : ''
          valPatch['owner'] = null
        } else {
          patch['owner'] = ''
        }
      } else if (col.id === 'area') {
        if (nextType === 'multi' || nextType === 'multi_select') {
          patch['area'] = Array.isArray(converted) ? converted.map(String) : []
          valPatch['area'] = null
        } else {
          patch['area'] = []
        }
      }
      patch['values'] = valPatch
      rowPatches.push(patch)
    }

    const isChoiceTarget = nextType === 'select' || nextType === 'status' || nextType === 'multi' || nextType === 'multi_select'
    let nextOptions: string[] | undefined
    let nextOptionColors: Record<string, string> | undefined
    if (isChoiceTarget) {
      if (nextType === 'status' && keptChoices.size === 0) {
        nextOptions = newStatusOptions(t)
      } else if (keptChoices.size > 0) {
        nextOptions = [...keptChoices]
      }
      if (nextOptions !== undefined) {
        const colors: Record<string, string> = { ...(col.optionColors ?? {}) }
        nextOptions.forEach((opt, idx) => { colors[opt] ??= CATEGORY_HUES[idx % CATEGORY_HUES.length] ?? 'indigo' })
        nextOptionColors = colors
      }
    }

    const keepFormat = col.type === nextType || (col.type === 'multi' && nextType === 'multi_select')
    const nextSchema = schema.map((c): DbPropertyEntity => {
      if (c.id !== col.id) return c
      return {
        id: c.id,
        name: c.name,
        type: nextType,
        show: c.show,
        ...(c.locked === undefined ? {} : { locked: c.locked }),
        ...(nextOptions === undefined ? {} : { options: nextOptions }),
        ...(nextOptionColors === undefined || Object.keys(nextOptionColors).length === 0 ? {} : { optionColors: nextOptionColors }),
        ...(keepFormat && c.format !== undefined ? { format: c.format } : nextType === 'unique_id' ? { format: 'ID' } : {}),
      }
    })

    return { nextSchema, rowPatches, affectedCount }
  }

  const commitPropertyTypeChange = async (col: DbPropertyEntity, nextType: DbPropertyType): Promise<void> => {
    if (readOnly || col.id === 'name' || col.type === nextType) return
    const { nextSchema, rowPatches } = buildTypeChangePayload(col, nextType)
    savingViews.current += 1
    const outcome = await commands.run('saveDbViews', buildSaveDbViewsPayload(views, nextSchema, templates, rowPatches))
      .finally(() => { savingViews.current -= 1 })
    recordOutcome(outcome)
    if (outcome.ok && (nextType === 'formula' || nextType === 'rollup' || nextType === 'button')) {
      setConfiguringColId(col.id)
    }
  }

  const changePropertyType = async (col: DbPropertyEntity, nextType: DbPropertyType): Promise<void> => {
    if (readOnly || col.id === 'name' || col.type === nextType || (col.type === 'multi' && nextType === 'multi_select')) return
    const { affectedCount } = buildTypeChangePayload(col, nextType)
    if (affectedCount > 0) {
      setPendingTypeChange({ col, nextType, affectedCount })
      return
    }
    await commitPropertyTypeChange(col, nextType)
  }

  const reorderColumns = (fromColId: string, toColId: string): void => {
    if (readOnly || fromColId === toColId || fromColId === 'name' || toColId === 'name') return
    const next = [...schema]
    const fromIdx = next.findIndex(c => c.id === fromColId)
    const toIdx = next.findIndex(c => c.id === toColId)
    if (fromIdx < 0 || toIdx < 0) return
    const [moved] = next.splice(fromIdx, 1)
    if (!moved) return
    next.splice(toIdx, 0, moved)
    void saveViews(views, next)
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
    // The byte order mark makes Excel on Windows read the file as UTF-8.
    downloadDoc(`${doc.title.replace(/\s+/g, '-').toLowerCase() || 'database'}.csv`, `\uFEFF${toCsv(subset, schema, docs, people, cellLabels)}`, 'text/csv;charset=utf-8')
    report({ ok: true, value: null }, t('db.exportedCsv', { count: subset.length }))
  }

  const importRows = async (parsed: readonly JsonValue[]): Promise<void> => {
    setImportOpen(false)
    const addedCols = pendingCsvColsRef.current
    pendingCsvColsRef.current = []
    // Rows are not written when their new columns were refused.
    if (addedCols.length > 0 && !await saveViews(views, [...schema, ...addedCols])) return
    const outcome = await commands.run('importDbCsv', { docId: doc.id, rows: [...parsed] })
    recordOutcome(outcome, t('db.importedCsv', { count: parsed.length }))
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

  const renderStoredValue = (row: DbRowEntity, col: DbPropertyEntity, rowIdx = 0): ReactNode => {
    const raw = rawFieldValue(row, col.id, col)
    const empty = <span className={css.dim}>{t('prop.empty')}</span>
    if (col.id === 'status' && row.values?.['status'] === undefined && col.type === 'select') return renderStatusBadge(row.status)
    if (col.id === 'risk' && row.values?.['risk'] === undefined && col.type === 'select') return renderRiskBadge(row.risk)
    if (col.id === 'owner' || col.type === 'person' || col.type === 'created_by' || col.type === 'last_edited_by') {
      if (typeof raw !== 'string' || raw === '') return empty
      const person = personOf(people, raw)
      return <span className={css.dbCellPerson} data-kind={person.kind}>{personAvatar(person, 20)}<span className={css.trunc}>{person.name}</span></span>
    }
    if (col.id === 'date' || col.type === 'date') {
      if (typeof raw !== 'string' || raw === '') return empty
      const meta = readDateMeta(row, col.id)
      const labelText = `${formatDbDate(raw, lang, 'short')}${meta.endDate ? ` → ${formatDbDate(meta.endDate, lang, 'short')}` : ''}`
      return <span className={css.dbDate}>{labelText}</span>
    }
    if (col.type === 'checkbox') return <Check on={raw === true} />
    if (col.type === 'number') {
      return typeof raw === 'number' && Number.isFinite(raw)
        ? renderFormattedDbNumber(raw, col.format, lang, colLabel(col, t))
        : empty
    }
    if (col.type === 'select' || col.type === 'status') {
      return typeof raw === 'string' && raw !== '' ? <OptionPill col={col} option={raw} /> : empty
    }
    if (col.type === 'multi' || col.type === 'multi_select') {
      const list = Array.isArray(raw) ? raw.map(String).filter(Boolean) : []
      return list.length === 0 ? empty : <span className={css.row}>{list.map(tag => <OptionPill key={tag} col={col} option={tag} />)}</span>
    }
    if (col.type === 'files') {
      const list: string[] = Array.isArray(raw)
        ? raw.map(item => String(item))
        : typeof raw === 'string' && raw.trim() !== ''
          ? [raw]
          : []
      return (
        <FilesCellEditor
          t={t}
          label={colLabel(col, t)}
          docId={doc.id}
          rawEntries={list}
          commands={commands}
          readOnly
          onSave={() => undefined}
        />
      )
    }
    if (col.type === 'unique_id') return <Badge>{formatUniqueId(row, rowIdx, col.format)}</Badge>
    if (col.type === 'button') return <Badge>{parseButtonConfig(col.format, t('db.btn.runDefault')).label}</Badge>
    const text = cellToString(row, col, schema, docs, people, rowIdx, cellLabels)
    const href = cellHref(col.type, text)
    if (href !== null) return <a href={href} target="_blank" rel="noreferrer noopener" className={`${css.link} ${css.trunc}`}>{text}</a>
    return text === '' ? empty : <span className={css.trunc}>{text}</span>
  }

  const executeButtonAction = (row: DbRowEntity, col: DbPropertyEntity): void => {
    const cfg = parseButtonConfig(col.format, t('db.btn.runDefault'))
    if (cfg.action === 'dup_row') {
      void dupRow(row)
      return
    }
    if (cfg.action === 'set_prop' && cfg.propId) {
      const targetCol = schema.find(c => c.id === cfg.propId)
      if (targetCol !== undefined) {
        const patch = cellPatchFromText(targetCol, cfg.value ?? '', lookups, row)
        if (patch === null) report({ ok: false, key: 'reason.generic' })
        else void patchRow(row.id, patch)
        return
      }
    }
    void openRowPage(row)
  }

  const renderPropertyControl = (row: DbRowEntity, col: DbPropertyEntity, hideLabel: boolean, rowIdx = 0): ReactNode => {
    const peek = col.id === 'date' ? { short: 'db.peek.date', full: 'db.col.date' } as const
      : col.id === 'area' ? { short: 'db.peek.area', full: 'db.col.area' } as const : null
    const label = hideLabel || peek === null || colLabel(col, t) !== t(peek.full) ? colLabel(col, t) : t(peek.short)
    const wrapRow = (control: ReactNode): ReactNode => hideLabel ? control : <PropertyRow key={col.id} label={label}>{control}</PropertyRow>
    if (readOnly) return wrapRow(<span key={col.id} aria-label={label}>{renderStoredValue(row, col, rowIdx)}</span>)

    if (col.id === 'status' && row.values?.['status'] === undefined && isFixedChoice(col)) {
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

    if (col.id === 'risk' && row.values?.['risk'] === undefined && isFixedChoice(col)) {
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

    if (col.id === 'owner' && col.type === 'person' && row.values?.['owner'] === undefined) {
      const picker = renderPersonCellPicker(label, row.owner, (next) => { void patchRow(row.id, { owner: next ?? '' }) }, hideLabel)
      return hideLabel ? <span key={col.id}>{picker}</span> : picker
    }

    if ((col.id === 'date' && col.type === 'date' && row.values?.['date'] === undefined) || col.type === 'date') {
      const isBuiltinDate = col.id === 'date' && row.values?.['date'] === undefined
      const val = isBuiltinDate ? row.date : (typeof row.values?.[col.id] === 'string' ? (row.values[col.id] as string) : '')
      const meta = readDateMeta(row, col.id)
      const displayNode = val
        ? (
          <span className={css.dbDate}>
            {formatDbDate(val, lang, hideLabel ? 'short' : 'long')}
            {meta.endDate ? ` → ${formatDbDate(meta.endDate, lang, 'short')}` : ''}
          </span>
        )
        : <span className={css.dim}>{t('prop.empty')}</span>
      return wrapRow(
        <DateCellEditor
          key={col.id}
          t={t}
          locale={dateLocale}
          label={label}
          startDate={val}
          meta={meta}
          display={displayNode}
          onSave={(nextDate, nextMeta) => {
            // Only what changed is written, so clearing a date does not touch its other fields.
            const metaJson = nextMeta === null ? null : JSON.stringify(nextMeta)
            const metaKey = `${col.id}__meta`
            const metaPatch = metaJson === (row.values?.[metaKey] ?? null) ? {} : { [metaKey]: metaJson }
            if (isBuiltinDate) {
              const endDate = nextMeta?.endDate ?? ''
              void patchRow(row.id, {
                date: nextDate,
                ...(endDate === (meta.endDate ?? '') ? {} : { endDate }),
                ...(Object.keys(metaPatch).length === 0 ? {} : { values: metaPatch }),
              })
            } else {
              void patchRow(row.id, { values: { [col.id]: nextDate === '' ? null : nextDate, ...metaPatch } })
            }
          }}
        />,
      )
    }

    if ((col.id === 'area' && (col.type === 'multi' || col.type === 'multi_select')) || col.type === 'multi' || col.type === 'multi_select') {
      const isBuiltinArea = col.id === 'area' && row.values?.['area'] === undefined
      const rawVal = isBuiltinArea ? row.area : row.values?.[col.id]
      const currentTags: string[] = Array.isArray(rawVal) ? rawVal.map(item => String(item)) : []
      const options = collectOptionsFor(col).map(tag => ({ id: tag, label: tag }))
      const commitTags = (next: string[]): void => {
        if (isBuiltinArea) void patchRow(row.id, { area: next })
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
          footer={(
            <Button variant="ghost" size="xs" onClick={() => { setConfiguringColId(col.id) }}>
              {t('db.opt.manage')}
            </Button>
          )}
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
                : currentTags.slice(0, hideLabel ? 2 : currentTags.length).map(tag => <OptionPill key={tag} col={col} option={tag} />)}
              {hideLabel && currentTags.length > 2 && <span className={css.caption}>{`+${currentTags.length - 2}`}</span>}
            </button>
          )}
        />,
      )
    }

    const raw = rawFieldValue(row, col.id, col)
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
        const val = typeof raw === 'number' && Number.isFinite(raw) ? raw : null
        const text = val === null ? '' : String(val)
        return (
          <InlineProperty
            key={col.id}
            hideLabel={hideLabel}
            kind="text"
            label={label}
            value={text}
            display={val === null ? undefined : renderFormattedDbNumber(val, col.format, lang, label)}
            onChange={(next) => {
              const num = parseDbNumber(next)
              if (num !== null || next === '') void patchValue(row.id, col.id, num)
            }}
          />
        )
      }
      case 'email':
      case 'phone':
      case 'url': {
        const val = typeof raw === 'string' ? raw : ''
        const href = cellHref(col.type, val)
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
        const val = typeof raw === 'string' ? raw : Array.isArray(raw) ? String(raw[0] ?? '') : ''
        const resolved = val !== '' ? resolveRelationLabel(val, docs, t('db.deletedPage')) : null
        const pinnedDb = col.format ? docs.find(d => d.id === col.format && d.kind === 'db' && d.trashed !== true) : undefined
        const docOptions: { readonly id: string; readonly label: string }[] = []
        const seenIds = new Set<string>()
        const pushOpt = (id: string, optLabel: string): void => {
          if (id === '' || seenIds.has(id)) return
          seenIds.add(id)
          docOptions.push({ id, label: optLabel })
        }
        if (pinnedDb?.db) {
          for (const subRow of pinnedDb.db.rows) {
            if (subRow.rowPageId !== undefined) {
              const linked = docs.find(d => d.id === subRow.rowPageId)
              if (linked?.trashed === true) continue
            }
            pushOpt(subRow.rowPageId ?? subRow.id, subRow.title)
          }
          for (const d of docs) {
            if (d.trashed !== true && d.parent === pinnedDb.id) pushOpt(d.id, d.title)
          }
        } else {
          for (const d of docs) {
            if (d.trashed === true || d.id === doc.id) continue
            pushOpt(d.id, d.title)
            if (d.db) {
              for (const subRow of d.db.rows) {
                if (subRow.rowPageId !== undefined) {
                  const linked = docs.find(p => p.id === subRow.rowPageId)
                  if (linked?.trashed === true) continue
                }
                pushOpt(subRow.rowPageId ?? subRow.id, subRow.title)
              }
            }
          }
        }
        return wrapRow(
          renderSingleCellPicker({
            rowId: row.id,
            colId: col.id,
            label,
            value: val,
            options: docOptions,
            configureLabel: t('db.relation.edit'),
            selectedChip: resolved !== null ? <Badge>{resolved.label}</Badge> : null,
          }),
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
      case 'person': {
        const val = typeof raw === 'string' ? raw : ''
        return (
          <span key={col.id}>
            {renderPersonCellPicker(label, val, (next) => { void patchValue(row.id, col.id, next) }, hideLabel)}
          </span>
        )
      }
      case 'created_by':
      case 'last_edited_by': {
        const val = typeof raw === 'string' ? raw : ''
        if (val === '') return wrapRow(<span className={css.dim}>{t('prop.empty')}</span>)
        const person = personOf(people, val)
        return wrapRow(
          <span className={css.dbCellPerson} data-kind={person.kind}>
            {personAvatar(person, 20)}
            <span className={css.trunc}>{person.name}</span>
          </span>,
        )
      }
      case 'files': {
        const list: string[] = Array.isArray(raw)
          ? raw.map(item => String(item))
          : typeof raw === 'string' && raw.trim() !== ''
            ? [raw]
            : []
        return wrapRow(
          <FilesCellEditor
            key={col.id}
            t={t}
            label={label}
            docId={doc.id}
            rawEntries={list}
            commands={commands}
            onSave={(next) => { void patchValue(row.id, col.id, next) }}
          />,
        )
      }
      case 'rollup': {
        const rollupText = evaluateDbRollup(col, row, schema, docs, people, {
          cycleText: t('db.formula.cycle'),
          deletedPageText: t('db.deletedPage'),
        })
        return wrapRow(
          <button
            type="button"
            className={css.dbTagTrigger}
            aria-label={label}
            onClick={(e) => { e.stopPropagation(); setConfiguringColId(col.id) }}
          >
            {rollupText === '' ? <span className={css.dim}>{t('prop.empty')}</span> : <Badge>{rollupText}</Badge>}
          </button>,
        )
      }
      case 'formula': {
        const expr = col.format ?? (typeof raw === 'string' ? raw : (col.options?.[0] ?? ''))
        const computed = expr !== ''
          ? evaluateDbFormula(expr, row, schema, people, {
            docs,
            selfColId: col.id,
            cycleText: t('db.formula.cycle'),
            deletedPageText: t('db.deletedPage'),
          })
          : ''
        return wrapRow(
          <button
            type="button"
            className={css.dbTagTrigger}
            aria-label={label}
            onClick={(e) => { e.stopPropagation(); setConfiguringColId(col.id) }}
          >
            {computed === '' ? <span className={css.dim}>{t('prop.empty')}</span> : <span className={css.trunc}>{computed}</span>}
          </button>,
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
      case 'unique_id': {
        return wrapRow(<Badge>{formatUniqueId(row, rowIdx, col.format)}</Badge>)
      }
      case 'button': {
        const cfg = parseButtonConfig(col.format, t('db.btn.runDefault'))
        return wrapRow(
          <DbActionButtonCell
            label={cfg.label}
            disabled={false}
            onTrigger={() => { executeButtonAction(row, col) }}
          />,
        )
      }
      case 'select':
      case 'status': {
        const val = typeof raw === 'string' ? raw : ''
        const options = collectOptionsFor(col).map(opt => ({ id: opt, label: opt }))
        return wrapRow(
          renderSingleCellPicker({
            rowId: row.id,
            colId: col.id,
            label,
            value: val,
            options,
            configureLabel: t('db.opt.manage'),
            selectedChip: val === '' ? null : <OptionPill col={col} option={val} />,
            createSlot: (typed, close) => (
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
            ),
          }),
        )
      }
    }
  }

  const renderSingleCellPicker = (params: {
    readonly rowId: string
    readonly colId: string
    readonly label: string
    readonly value: string
    readonly options: Parameters<typeof Picker>[0]['options']
    readonly configureLabel: string
    readonly selectedChip: ReactNode | null
    readonly createSlot?: ((typed: string, close: () => void) => ReactNode) | undefined
  }): ReactNode => (
    <Picker
      searchable
      ariaLabel={params.label}
      value={params.value === '' ? [] : [params.value]}
      options={params.options}
      width={240}
      matchWidth={false}
      onChange={(next) => { void patchValue(params.rowId, params.colId, next[0] ?? null) }}
      footer={(
        <span className={css.row}>
          {params.value !== '' && (
            <Button variant="ghost" size="xs" onClick={() => { void patchValue(params.rowId, params.colId, null) }}>
              {t('db.clearValue')}
            </Button>
          )}
          <Button variant="ghost" size="xs" onClick={() => { setConfiguringColId(params.colId) }}>
            {params.configureLabel}
          </Button>
        </span>
      )}
      {...(params.createSlot === undefined ? {} : { createSlot: params.createSlot })}
      trigger={tp => (
        <button
          ref={tp.ref}
          type="button"
          className={css.dbTagTrigger}
          aria-label={params.label}
          aria-haspopup="listbox"
          aria-expanded={tp.open}
          onClick={tp.onClick}
        >
          {params.selectedChip ?? <span className={css.dim}>{t('prop.empty')}</span>}
        </button>
      )}
    />
  )

  const renderBoardChip = (row: DbRowEntity, col: DbPropertyEntity, rowIdx = 0): ReactNode => {
    if (col.id === activeGroupBy || col.id === 'name') return null
    if (col.id === 'status' && row.values?.['status'] === undefined && isFixedChoice(col)) return <span key={col.id}>{renderStatusBadge(row.status)}</span>
    if (col.id === 'area' && row.values?.['area'] === undefined) return row.area.map(a => <Badge key={`${col.id}:${a}`}>{a}</Badge>)
    if (col.id === 'risk' && row.values?.['risk'] === undefined && isFixedChoice(col)) return <span key={col.id}>{renderRiskBadge(row.risk)}</span>
    if (col.id === 'date' && row.values?.['date'] === undefined) return row.date ? <span key={col.id} className={css.dbDate}>{formatDbDate(row.date, lang, 'monthDay')}</span> : null
    if (col.id === 'owner' && row.values?.['owner'] === undefined) return row.owner ? <span key={col.id}>{personAvatar(personOf(people, row.owner), 18)}</span> : null
    const raw = rawFieldValue(row, col.id, col)
    if (raw === undefined || raw === '') return null
    if (col.type === 'select' || col.type === 'status') return <OptionPill key={col.id} col={col} option={String(raw)} />
    if ((col.type === 'multi' || col.type === 'multi_select') && Array.isArray(raw)) {
      return raw.map(tag => <OptionPill key={`${col.id}:${String(tag)}`} col={col} option={String(tag)} />)
    }
    if (col.type === 'checkbox') return raw === true ? <Badge key={col.id}>{colLabel(col, t)}</Badge> : null
    if (col.type === 'date' && typeof raw === 'string') return <span key={col.id} className={css.dbDate}>{formatDbDate(raw, lang, 'monthDay')}</span>
    if ((col.type === 'person' || col.type === 'created_by' || col.type === 'last_edited_by') && typeof raw === 'string') {
      return <span key={col.id}>{personAvatar(personOf(people, raw), 18)}</span>
    }
    if (col.type === 'number' && typeof raw === 'number') {
      return <Badge key={col.id}>{formatDbNumberText(raw, col.format, lang)}</Badge>
    }
    const text = cellToString(row, col, schema, docs, people, rowIdx, cellLabels)
    return text === '' ? null : <Badge key={col.id}>{text}</Badge>
  }

  const tracks = [
    { min: 232, weight: 3, width: colWidths.name },
    ...visibleCols.map(c => ({ ...defaultColTrack(c), width: colWidths[c.id] })),
    ...(readOnly ? [] : [{ min: 40, weight: 0, width: 40 }]),
  ]
  // Each row is its own grid: tracks and the row's minimum width must not depend on the row's content.
  const tableStyle = {
    gridTemplateColumns: tracks.map(track => (track.width === undefined ? `minmax(${track.min}px, ${track.weight}fr)` : `${track.width}px`)).join(' '),
    minWidth: tracks.reduce((sum, track) => sum + (track.width ?? track.min) + 12, 4),
  }

  const clearColCalc = (colId: string): void => {
    const next = Object.fromEntries(Object.entries(colCalcs).filter(([id]) => id !== colId))
    updateCurrentViewConfig({ colCalcs: next })
  }

  const colCalcMenuItems = (colId: string, activeMode: CalcMode | undefined, toggleActive: boolean): kit.MenuEntry[] => [
    {
      id: toggleActive ? `calc-${colId}-clear` : `cc-none-${colId}`,
      label: t('db.calc.clear'),
      checked: activeMode === undefined,
      role: 'menuitemradio' as const,
      onSelect: () => { clearColCalc(colId) },
    },
    ...CALC_MODES.map(m => ({
      id: toggleActive ? `calc-${colId}-${m}` : `cc-${colId}-${m}`,
      label: t(`db.calc.${m}`),
      checked: activeMode === m,
      role: 'menuitemradio' as const,
      onSelect: () => {
        if (toggleActive && activeMode === m) {
          clearColCalc(colId)
          return
        }
        updateCurrentViewConfig({ colCalcs: { ...colCalcs, [colId]: m } })
      },
    })),
  ]

  const colMenuItems = (col: DbPropertyEntity): kit.MenuEntry[] => {
    const isName = col.id === 'name'
    const locked = col.locked === true
    const index = visibleCols.indexOf(col)
    const move = (step: -1 | 1): kit.MenuEntry => {
      const neighbor = visibleCols[index + step]
      return {
        id: step === -1 ? 'left' : 'right',
        label: t(step === -1 ? 'db.moveLeft' : 'db.moveRight'),
        icon: step === -1 ? ArrowLeft : ArrowRight,
        disabled: isName || locked || !neighbor || neighbor.locked === true,
        onSelect: () => {
          if (!neighbor || locked || neighbor.locked === true) return
          void saveViews(views, schema.map(item => item === col ? neighbor : item === neighbor ? col : item))
        },
      }
    }
    // The fixed status and risk columns have no options of their own; saving an empty list would hide every row's value.
    const configurable = (col.type === 'select' && !isFixedChoice(col)) || col.type === 'multi' || col.type === 'multi_select'
      || col.type === 'status' || col.type === 'formula' || col.type === 'relation' || col.type === 'rollup'
      || col.type === 'unique_id' || col.type === 'button'
    const configLabel = col.type === 'formula'
      ? t('db.formula.edit')
      : col.type === 'relation'
        ? t('db.relation.edit')
        : col.type === 'rollup'
          ? t('db.rollup.edit')
          : (col.type === 'select' || col.type === 'multi' || col.type === 'multi_select' || col.type === 'status')
            ? t('db.opt.manage')
            : t('db.propConfigure')
    const items: kit.MenuEntry[] = [
      ...(!locked ? [{ id: 'rename', label: t('db.propRename'), icon: Pencil, onSelect: () => { setRenamingProp({ id: col.id, name: colLabel(col, t) }) } }] : []),
      ...(configurable && !locked ? [{
        id: 'config',
        label: configLabel,
        icon: SlidersHorizontal,
        onSelect: () => { setConfiguringColId(col.id) },
      }] : []),
      ...(col.type === 'number' && !locked ? [{
        type: 'submenu' as const,
        id: 'num-fmt',
        label: t('db.numFmt.label'),
        icon: Hash,
        items: NUMBER_FORMATS.map(fmt => ({
          id: `nf-${fmt}`,
          label: t(`db.numFmt.${fmt}`),
          checked: (col.format ?? 'plain') === fmt,
          role: 'menuitemradio' as const,
          onSelect: () => {
            void saveViews(views, schema.map(c => c.id === col.id ? { ...c, format: fmt } : c))
          },
        })),
      }] : []),
      ...(!isName && !locked ? [{
        type: 'submenu' as const,
        id: 'type',
        label: t('db.propChangeType'),
        icon: propTypeIcon(col.type),
        items: userPropTypes.map(type => ({
          id: `t-${type}`,
          label: t(`db.propType.${type}`),
          icon: propTypeIcon(type),
          checked: col.type === type || (col.type === 'multi' && type === 'multi_select'),
          role: 'menuitemradio' as const,
          onSelect: () => { void changePropertyType(col, type) },
        })),
      }] : []),
      {
        type: 'submenu' as const,
        id: 'calc',
        label: t('db.calc.label'),
        icon: Calculator,
        items: colCalcMenuItems(col.id, colCalcs[col.id], true),
      },
      ...(!isName ? [
        move(-1),
        move(1),
        ...(!locked ? [{ id: 'dup-col', label: t('db.propDuplicate'), icon: Copy, onSelect: () => { void duplicateProperty(col) } }] : []),
        {
          id: 'hide',
          label: t('db.propHide'),
          icon: EyeOff,
          disabled: locked,
          onSelect: () => {
            if (locked) return
            const nextHidden = [...new Set([...(currentView.hiddenProperties ?? []), col.id])]
            updateCurrentViewConfig({ hiddenProperties: nextHidden })
          },
        },
        ...(!locked ? [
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
          <div onKeyDown={(e) => { if (e.key === 'Enter' && !isComposingKey(e)) { e.preventDefault(); commitRenameProp() } }}>
            <QuietField
              autoFocus
              value={renamingProp.name}
              onChange={(name) => { setRenamingProp({ id: renamingProp.id, name }) }}
              label={t('db.propName')}
              width="100%"
            />
          </div>
        </Dialog>
      )}
      {configuringColId !== null && (() => {
        const targetCol = schema.find(c => c.id === configuringColId)
        if (targetCol === undefined) return null
        return (
          <ColumnConfigModal
            t={t}
            col={targetCol}
            schema={schema}
            sampleRow={shown[0] ?? rows[0]}
            people={people}
            docs={docs}
            rows={rows}
            docId={doc.id}
            initialOptions={collectOptionsFor(targetCol)}
            onClose={() => { setConfiguringColId(null) }}
            onSave={(nextCol, renamedOptions) => {
              setConfiguringColId(null)
              void saveViews(views, schema.map(c => c.id === nextCol.id ? nextCol : c)).then(async () => {
                if (!renamedOptions || renamedOptions.length === 0) return
                const renameMap = new Map(renamedOptions.map(r => [r.from, r.to]))
                for (const r of rows) {
                  if (nextCol.id === 'area' && r.values?.['area'] === undefined) {
                    if (r.area.some(x => renameMap.has(x))) {
                      await patchRow(r.id, { area: r.area.map(x => renameMap.get(x) ?? x).filter(Boolean) })
                    }
                    continue
                  }
                  const v = r.values?.[nextCol.id]
                  if (typeof v === 'string' && renameMap.has(v)) {
                    await patchValue(r.id, nextCol.id, renameMap.get(v) || null)
                  } else if (Array.isArray(v) && v.some(x => renameMap.has(String(x)))) {
                    await patchValue(r.id, nextCol.id, v.map(x => renameMap.get(String(x)) ?? String(x)).filter(Boolean))
                  }
                }
              })
            }}
          />
        )
      })()}
      {templateModal.open && (
        <RowTemplateModal
          t={t}
          schema={schema}
          initial={templateModal.initial}
          onClose={() => { setTemplateModal({ open: false, initial: null }) }}
          onDelete={(tplId) => {
            setTemplateModal({ open: false, initial: null })
            void saveViews(views, schema, undefined, templates.filter(tpl => tpl.id !== tplId))
          }}
          onSave={(tpl) => {
            setTemplateModal({ open: false, initial: null })
            const exists = templates.some(x => x.id === tpl.id)
            const nextTpls = exists ? templates.map(x => x.id === tpl.id ? tpl : x) : [...templates, tpl]
            void saveViews(views, schema, t('db.tpl.saved', { name: tpl.name }), nextTpls)
          }}
        />
      )}
      {pendingTypeChange !== null && (
        <ConfirmDialog
          title={t('db.typeChange.confirmTitle', { name: colLabel(pendingTypeChange.col, t) })}
          confirmLabel={t('db.typeChange.confirmAction')}
          cancelLabel={t('cancel')}
          closeLabel={t('close')}
          onClose={() => { setPendingTypeChange(null) }}
          onConfirm={() => {
            const target = pendingTypeChange
            setPendingTypeChange(null)
            void commitPropertyTypeChange(target.col, target.nextType)
          }}
        >
          {t('db.typeChange.confirmBody', {
            count: pendingTypeChange.affectedCount,
            type: t(`db.propType.${pendingTypeChange.nextType}`),
          })}
        </ConfirmDialog>
      )}
    </>
  )

  const calDateCol = useMemo(
    () => schema.find(c => c.id === 'date' && c.type === 'date') ?? schema.find(c => c.type === 'date'),
    [schema],
  )
  const rowCalendarDate = (r: DbRowEntity): string => {
    if (calDateCol === undefined) return ''
    if (calDateCol.id === 'date' && r.values?.['date'] === undefined) return r.date
    const v = r.values?.[calDateCol.id]
    return typeof v === 'string' ? v : ''
  }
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

  const groupableOptions = useMemo(() => {
    const out: { readonly id: string; readonly label: string }[] = []
    for (const c of schema) {
      if (['status', 'risk', 'owner'].includes(c.id) || ['select', 'status', 'person', 'checkbox'].includes(c.type)) {
        out.push({ id: c.id, label: colLabel(c, t) })
      }
    }
    return out
  }, [schema, t])

  const boardGroups = useMemo(() => {
    if (activeGroupBy === '') return []
    const groupCol = schema.find(c => c.id === activeGroupBy)
    if (activeGroupBy === 'status' && groupCol !== undefined && isFixedChoice(groupCol)) {
      return STATUS_LIST.map(s => ({
        key: s,
        label: renderStatusBadge(s),
        rows: shown.filter(r => r.status === s),
        patchForDrop: (): Partial<DbRowEntity> => ({ status: s }),
        initForAdd: (): Partial<DbRowEntity> => ({ status: s }),
      }))
    }
    if (activeGroupBy === 'risk' && groupCol !== undefined && isFixedChoice(groupCol)) {
      return RISK_LIST.map(risk => ({
        key: risk,
        label: renderRiskBadge(risk),
        rows: shown.filter(r => r.risk === risk),
        patchForDrop: (): Partial<DbRowEntity> => ({ risk }),
        initForAdd: (): Partial<DbRowEntity> => ({ risk }),
      }))
    }
    if (activeGroupBy === 'owner' || groupCol?.type === 'person') {
      const isBuiltinOwner = activeGroupBy === 'owner'
      const readPerson = (r: DbRowEntity): string => isBuiltinOwner && r.values?.['owner'] === undefined
        ? r.owner
        : String(r.values?.[activeGroupBy] ?? '')
      const ownerGroups = people.map(p => ({
        key: p.id,
        label: <span className={css.row}>{personAvatar(p, 16)}<span className={css.name}>{p.name}</span></span>,
        rows: shown.filter(r => readPerson(r) === p.id),
        patchForDrop: (): Partial<DbRowEntity> => isBuiltinOwner ? ({ owner: p.id }) : ({ values: { [activeGroupBy]: p.id } }),
        initForAdd: (): Partial<DbRowEntity> => isBuiltinOwner ? ({ owner: p.id }) : ({ values: { [activeGroupBy]: p.id } }),
      }))
      const unassigned = shown.filter((r) => {
        const pid = readPerson(r)
        return pid === '' || !people.some(p => p.id === pid)
      })
      return [
        ...ownerGroups,
        {
          key: '__unassigned__',
          label: <Badge>{t('prop.empty')}</Badge>,
          rows: unassigned,
          patchForDrop: (): Partial<DbRowEntity> => isBuiltinOwner ? ({ owner: '' }) : ({ values: { [activeGroupBy]: '' } }),
          initForAdd: (): Partial<DbRowEntity> => isBuiltinOwner ? ({ owner: '' }) : ({}),
        },
      ]
    }
    if (groupCol?.type === 'checkbox') {
      return [
        {
          key: 'true',
          label: <Badge><Check on />{colLabel(groupCol, t)}</Badge>,
          rows: shown.filter(r => r.values?.[activeGroupBy] === true),
          patchForDrop: (): Partial<DbRowEntity> => ({ values: { [activeGroupBy]: true } }),
          initForAdd: (): Partial<DbRowEntity> => ({ values: { [activeGroupBy]: true } }),
        },
        {
          key: 'false',
          label: <Badge>{t('db.unchecked')}</Badge>,
          rows: shown.filter(r => r.values?.[activeGroupBy] !== true),
          patchForDrop: (): Partial<DbRowEntity> => ({ values: { [activeGroupBy]: false } }),
          initForAdd: (): Partial<DbRowEntity> => ({ values: { [activeGroupBy]: false } }),
        },
      ]
    }
    const opts = groupCol ? collectOptionsFor(groupCol) : []
    return [
      ...opts.map(opt => ({
        key: opt,
        label: groupCol ? <OptionPill col={groupCol} option={opt} /> : <Badge>{opt}</Badge>,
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

  const activeGroupsForView: readonly DbRowGroupBucket[] | undefined =
    activeGroupBy !== '' && boardGroups.length > 0 ? boardGroups : undefined

  const sharedViewProps = {
    t,
    lang,
    now,
    rows: shown,
    schema,
    docs,
    people,
    groups: activeGroupsForView,
    renderStatusBadge,
    readOnly,
    onSelectRow: (id: string) => { setRowId(id) },
    onOpenRowPage: (row: DbRowEntity) => { void openRowPage(row) },
    onAddRow: (init?: Partial<DbRowEntity>) => { void addRow(init) },
    onAddDateColumn: readOnly ? undefined : () => { addProperty('date', t('db.col.date')) },
    onPatchRow: (id: string, patch: Partial<Omit<DbRowEntity, 'values'>> & { readonly values?: Readonly<Record<string, DbCellValue | null>> }) => { void patchRow(id, patch) },
  }

  const showEmptyWhenNoRows = currentView.kind !== 'calendar'
    && currentView.kind !== 'form'
    && currentView.kind !== 'dashboard'
    && !(currentView.kind === 'timeline' && calDateCol === undefined)
  const isChartKind = currentView.kind === 'chart'
    || currentView.kind === 'chart_bar'
    || currentView.kind === 'chart_line'
    || currentView.kind === 'chart_donut'
    || currentView.kind === 'chart_pie'

  /** The values a column offers to pick from, or null for one that takes typed text. */
  const choicesFor = (property: string): readonly { readonly id: string; readonly label: string }[] | null => {
    const col = schema.find(c => c.id === property)
    if (col === undefined) return property === 'status' ? statusOpts : property === 'risk' ? riskOpts : null
    if (isFixedChoice(col)) return property === 'status' ? statusOpts : riskOpts
    if (col.id === 'owner' || col.type === 'person' || col.type === 'created_by' || col.type === 'last_edited_by') {
      return people.map(p => ({ id: p.id, label: p.name }))
    }
    if (col.type === 'checkbox') return [{ id: 'true', label: t('db.checked') }, { id: 'false', label: t('db.unchecked') }]
    if (col.type === 'select' || col.type === 'status') return collectOptionsFor(col).map(option => ({ id: option, label: option }))
    return null
  }

  /** A new rule asks "is" of a column with choices and "contains" of one with text. */
  const newRule = (property: string): DbViewFilterEntity => ({ property, op: choicesFor(property) === null ? 'contains' : 'eq', value: '' })

  const addFilterRule = (): void => {
    const defaultProp = schema.find(c => c.id === 'status')?.id ?? schema[0]?.id ?? 'name'
    updateCurrentViewConfig({ filters: [...activeFilters, newRule(defaultProp)] })
  }

  const addFilterGroup = (): void => {
    const nextGroup: DbViewFilterGroupEntity = {
      logic: activeFilterLogic === 'and' ? 'or' : 'and',
      filters: [newRule(schema[0]?.id ?? 'name')],
    }
    updateCurrentViewConfig({ filterGroups: [...activeFilterGroups, nextGroup] })
  }

  const updateGroupLogic = (gIdx: number, logic: 'and' | 'or'): void => {
    updateCurrentViewConfig({
      filterGroups: activeFilterGroups.map((g, i) => i === gIdx ? { ...g, logic } : g),
    })
  }

  const addRuleToGroup = (gIdx: number): void => {
    updateCurrentViewConfig({
      filterGroups: activeFilterGroups.map((g, i) =>
        i === gIdx ? { ...g, filters: [...g.filters, newRule(schema[0]?.id ?? 'name')] } : g),
    })
  }

  const updateGroupRule = (gIdx: number, rIdx: number, patch: Partial<DbViewFilterEntity>): void => {
    updateCurrentViewConfig({
      filterGroups: activeFilterGroups.map((g, i) => {
        if (i !== gIdx) return g
        return {
          ...g,
          filters: g.filters.map((rule, j) => {
            if (j !== rIdx) return rule
            const merged: DbViewFilterEntity = { ...rule, ...patch }
            return merged.op === 'is_empty' || merged.op === 'is_not_empty'
              ? { property: merged.property, op: merged.op }
              : merged
          }),
        }
      }),
    })
  }

  const removeGroupRule = (gIdx: number, rIdx: number): void => {
    const nextGroups = activeFilterGroups
      .map((g, i) => i === gIdx ? { ...g, filters: g.filters.filter((_, j) => j !== rIdx) } : g)
      .filter(g => g.filters.length > 0)
    updateCurrentViewConfig({ filterGroups: nextGroups })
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
    { type: 'label', label: colLabel(schema.find(c => c.id === property) as DbPropertyEntity, t) },
    ...options.map(option => ({
      id: `f-${property}-${option.id}`,
      label: option.label,
      checked: menuValues(property).includes(option.id),
      onSelect: () => { toggleMenuValue(property, option.id) },
    })),
  ]
  const renderRuleValue = (rule: DbViewFilterEntity, onValue: (value: string | string[]) => void): ReactNode => {
    if (rule.op === 'is_empty' || rule.op === 'is_not_empty') return null
    const choices = choicesFor(rule.property)
    const valStr = typeof rule.value === 'string' || typeof rule.value === 'number' || typeof rule.value === 'boolean' ? String(rule.value) : ''
    if (isListOp(rule.op) && choices !== null) {
      return (
        <span role="group" aria-label={t('db.filterVal')} className={css.row}>
          {choices.map(option => (
            <label key={option.id} className={css.row}>
              <input type="checkbox" checked={filterValues(rule).includes(option.id)} onChange={() => { onValue([...toggleIn(filterValues(rule), option.id)]) }} />
              {option.label}
            </label>
          ))}
        </span>
      )
    }
    if (choices !== null && (rule.op === 'eq' || rule.op === 'neq')) {
      return (
        <SelectMenu
          size="sm"
          matchWidth={false}
          triggerWidth={128}
          ariaLabel={t('db.filterVal')}
          value={valStr}
          onChange={onValue}
          options={[{ id: '', label: t('db.filterAny') }, ...choices]}
        />
      )
    }
    return (
      <input
        type="text"
        className={css.dbRuleInput}
        aria-label={t('db.filterVal')}
        placeholder={t('db.filterValPh')}
        value={isListOp(rule.op) ? filterValues(rule).join(',') : valStr}
        onChange={(e) => { onValue(isListOp(rule.op) ? e.target.value.split(',') : e.target.value) }}
      />
    )
  }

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

  const cellSelBounds = useMemo(() => {
    if (cellSel === null) return null
    return {
      r0: Math.min(cellSel.startRow, cellSel.endRow),
      r1: Math.max(cellSel.startRow, cellSel.endRow),
      c0: Math.min(cellSel.startCol, cellSel.endCol),
      c1: Math.max(cellSel.startCol, cellSel.endCol),
    }
  }, [cellSel])

  const isCellSelected = (rIdx: number, cIdx: number): boolean =>
    cellSelBounds !== null
    && rIdx >= cellSelBounds.r0 && rIdx <= cellSelBounds.r1
    && cIdx >= cellSelBounds.c0 && cIdx <= cellSelBounds.c1

  const copySelectedCellsToClipboard = async (): Promise<boolean> => {
    if (cellSelBounds === null || currentView.kind !== 'table') return false
    const grid: string[][] = []
    let count = 0
    for (let r = cellSelBounds.r0; r <= cellSelBounds.r1; r += 1) {
      const targetRow = shown[r]
      if (!targetRow) continue
      const rowCells: string[] = []
      for (let c = cellSelBounds.c0; c <= cellSelBounds.c1; c += 1) {
        const targetCol = tableGridCols[c]
        if (!targetCol) continue
        rowCells.push(targetCol.id === 'name' ? targetRow.title : cellToString(targetRow, targetCol, schema, docs, people, r, cellLabels))
        count += 1
      }
      grid.push(rowCells)
    }
    if (grid.length === 0) return false
    const tsv = serializeCellsToTsv(grid)
    const clipboard = (navigator as { readonly clipboard?: Clipboard }).clipboard
    const copied = await clipboard?.writeText(tsv).then(() => true, (_clipError: unknown) => false) ?? false
    if (copied) report({ ok: true, value: null }, t('db.range.copied', { count }))
    else report({ ok: false, key: 'reason.generic' })
    return true
  }

  const pasteCellsFromTsv = async (tsvText: string): Promise<void> => {
    if (readOnly || cellSelBounds === null || currentView.kind !== 'table') return
    const parsed = parseTsvCells(tsvText)
    if (parsed.length === 0) return
    let touchedRows = 0
    for (let dr = 0; dr < parsed.length; dr += 1) {
      const targetRow = shown[cellSelBounds.r0 + dr]
      const cells = (parsed[dr] ?? []).flatMap((text, dc): [DbPropertyEntity, string][] => {
        const col = tableGridCols[cellSelBounds.c0 + dc]
        return col === undefined ? [] : [[col, text]]
      })
      if (targetRow === undefined) {
        const init = rowFromText(cells)
        if (Object.keys(init).length === 0) continue
        await addRow(init, { openPeek: false })
      } else {
        for (const [col, text] of cells) {
          const patch = cellPatchFromText(col, text, lookups, targetRow)
          if (patch !== null) await patchRow(targetRow.id, patch)
        }
      }
      touchedRows += 1
    }
    report({ ok: true, value: null }, t('db.range.pasted', { rows: touchedRows }))
  }

  const copyCellsRef = useRef(copySelectedCellsToClipboard)
  copyCellsRef.current = copySelectedCellsToClipboard
  const pasteCellsRef = useRef(pasteCellsFromTsv)
  pasteCellsRef.current = pasteCellsFromTsv

  useEffect(() => {
    if (embedded) return
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target instanceof Element ? event.target : null
      const inEditable = target?.closest('input,textarea,select,[contenteditable],[role=dialog],[role=menu]') != null
      if (!inEditable && (event.metaKey || event.ctrlKey) && !event.altKey) {
        const lower = event.key.toLowerCase()
        if (lower === 'z' && !event.shiftKey && undoStackRef.current.length > 0) {
          event.preventDefault()
          void performUndoRef.current()
          return
        }
        // Text the person marked elsewhere keeps the ordinary copy.
        if (lower === 'c' && cellSelBounds !== null && (window.getSelection()?.isCollapsed ?? true)) {
          event.preventDefault()
          void copyCellsRef.current()
          return
        }
      }
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
      if (inEditable) return
      if (event.key === 'Escape') {
        if (cellSelBounds !== null) setCellSel(null)
        else setRowId(null)
      } else if (event.key === 'n' || event.key === 'N') {
        event.preventDefault()
        void addRowRef.current()
      }
    }
    const onPaste = (event: ClipboardEvent): void => {
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('input,textarea,select,[contenteditable],[role=dialog],[role=menu]') != null) return
      if (cellSelBounds === null) return
      const text = event.clipboardData?.getData('text/plain') ?? ''
      if (text === '') return
      event.preventDefault()
      void pasteCellsRef.current(text)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('paste', onPaste)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('paste', onPaste)
    }
  }, [embedded, cellSelBounds])

  const openIcons = { side: PanelRight, center: Maximize2, page: ExternalLink } as const
  const openLabels = { side: t('db.openSide'), center: t('db.openCenter'), page: t('db.openPage') } as const
  const calcText = visibleCols.concat(nameCol === undefined ? [] : [nameCol]).flatMap((col) => {
    const mode = colCalcs[col.id]
    return mode === undefined ? [] : [`${colLabel(col, t)} · ${t(`db.calc.${mode}`)} ${computeColSummary(shown, col, mode, schema, docs, people, lang)}`]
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
              ...(schema.some(c => c.id === 'status') ? menuGroup('status', choicesFor('status') ?? []) : []),
              ...(schema.some(c => c.id === 'owner') ? menuGroup('owner', choicesFor('owner') ?? []) : []),
              ...(schema.some(c => c.id === 'status' || c.id === 'owner') ? [{ type: 'sep' as const }] : []),
              { id: 'f-advanced', label: t('db.filterAdvanced'), onSelect: () => { setFilterOpen(true) } },
              ...(nFilters === 0 ? [] : [{ id: 'f-clear', label: t('db.clearFilters'), onSelect: () => { updateCurrentViewConfig({ filters: [], filterGroups: [] }) } }]),
            ]}
          />
        </span>
        <Popover anchor={filterBtnRef} open={filterOpen} onClose={() => { if (!choiceListOpen()) setFilterOpen(false) }} align="end" width={420} label={t('db.filter')}>
          <MenuSurface compact>
            <div className={css.dbRulePop}>
              {activeFilters.length === 0 && activeFilterGroups.length === 0 ? (
                <div className={css.caption}>{t('db.filterEmpty')}</div>
              ) : activeFilters.map((rule, idx) => {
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
                    {renderRuleValue(rule, (value) => { updateFilterRule(idx, { value }) })}
                    <IconButton icon={X} size="xs" label={t('db.removeRule')} onClick={() => { removeFilterRule(idx) }} />
                  </div>
                )
              })}
              {activeFilterGroups.map((group, gIdx) => (
                <div key={`fg-${gIdx}`} className={css.dbFilterGroupBox} role="group" aria-label={t('db.filter.groupLabel')}>
                  <div className={css.row}>
                    <span className={css.caption}>{t('db.filter.groupLabel')}</span>
                    <SelectMenu<'and' | 'or'>
                      size="sm"
                      matchWidth={false}
                      triggerWidth={104}
                      ariaLabel={t('db.filterLogic')}
                      value={group.logic}
                      onChange={(logic) => { updateGroupLogic(gIdx, logic) }}
                      options={[{ id: 'and', label: t('db.filterLogic.and') }, { id: 'or', label: t('db.filterLogic.or') }]}
                    />
                    <span className={css.grow} />
                    <Button variant="ghost" size="xs" icon={<Plus size={12} />} onClick={() => { addRuleToGroup(gIdx) }}>
                      {t('db.addFilter')}
                    </Button>
                  </div>
                  {group.filters.map((rule, rIdx) => {
                    return (
                      <div key={rIdx} className={css.dbRuleRow}>
                        <SelectMenu
                          size="sm"
                          matchWidth={false}
                          triggerWidth={112}
                          ariaLabel={t('db.filterProp')}
                          value={rule.property}
                          onChange={(property) => { updateGroupRule(gIdx, rIdx, { property, value: isListOp(rule.op) ? [] : '' }) }}
                          options={schema.map(col => ({ id: col.id, label: colLabel(col, t) }))}
                        />
                        <SelectMenu<DbFilterOp>
                          size="sm"
                          matchWidth={false}
                          triggerWidth={112}
                          ariaLabel={t('db.filterOp')}
                          value={rule.op}
                          onChange={(op) => {
                            const values = filterValues(rule)
                            updateGroupRule(gIdx, rIdx, { op, value: isListOp(op) ? [...values] : values[0] ?? '' })
                          }}
                          options={FILTER_UI_OPS.map(op => ({ id: op, label: t(`db.filterOp.${op}`) }))}
                        />
                        {renderRuleValue(rule, (value) => { updateGroupRule(gIdx, rIdx, { value }) })}
                        <IconButton icon={X} size="xs" label={t('db.removeRule')} onClick={() => { removeGroupRule(gIdx, rIdx) }} />
                      </div>
                    )
                  })}
                </div>
              ))}
              <div className={css.dbRuleFoot}>
                <Button variant="ghost" size="xs" icon={<Plus size={14} />} onClick={addFilterRule}>{t('db.addFilter')}</Button>
                <Button variant="ghost" size="xs" icon={<Layers size={14} />} onClick={addFilterGroup}>{t('db.filter.addGroup')}</Button>
                {(activeFilters.length > 1 || activeFilterGroups.length > 0) && (
                  <SelectMenu<'and' | 'or'>
                    size="sm"
                    matchWidth={false}
                    triggerWidth={108}
                    ariaLabel={t('db.filterLogic')}
                    value={activeFilterLogic}
                    onChange={(filterLogic) => { updateCurrentViewConfig({ filterLogic }) }}
                    options={[{ id: 'and', label: t('db.filterLogic.and') }, { id: 'or', label: t('db.filterLogic.or') }]}
                  />
                )}
                <span className={css.grow} />
                {nFilters > 0 && (
                  <Button variant="ghost" size="xs" onClick={() => { updateCurrentViewConfig({ filters: [], filterGroups: [] }) }}>{t('db.clearFilters')}</Button>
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

        {groupableOptions.length > 0 && ['table', 'board', 'list', 'gallery'].includes(currentView.kind) && (
          <Menu
            align="end"
            label={t('db.groupBy')}
            width={200}
            trigger={p => (
              <Button
                ref={p.ref}
                variant="ghost"
                size="sm"
                className={css.dbChip}
                {...(activeGroupBy !== '' ? { 'aria-pressed': true } : { 'data-add': true })}
                aria-label={t('db.groupBy')}
                aria-expanded={p.open}
                onClick={p.onClick}
              >
                <I icon={Layers} size={14} />
                <span className={css.dbLabel}>{t('db.groupBy')}</span>
              </Button>
            )}
            items={[
              ...(currentView.kind === 'board' ? [] : [{
                id: 'grp-none',
                label: t('db.group.none'),
                checked: activeGroupBy === '',
                role: 'menuitemradio' as const,
                onSelect: () => { updateCurrentViewConfig({ groupBy: '' }) },
              }]),
              ...groupableOptions.map(opt => ({
                id: `grp-bar-${opt.id}`,
                label: opt.label,
                checked: activeGroupBy === opt.id,
                role: 'menuitemradio' as const,
                onSelect: () => { updateCurrentViewConfig({ groupBy: opt.id }) },
              })),
            ]}
          />
        )}

        {!readOnly && undoDepth > 0 && (
          <IconButton
            icon={Undo2}
            size="xs"
            label={t('undo')}
            onClick={() => { void performUndo() }}
          />
        )}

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
          onType={(col, type) => { void changePropertyType(col, type) }}
          onDuplicate={(col) => { void duplicateProperty(col) }}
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
              ...(groupableOptions.length > 0 && ['table', 'board', 'list', 'gallery'].includes(currentView.kind) ? [{
                type: 'submenu' as const,
                id: 'group',
                label: t('db.groupBy'),
                icon: Layers,
                items: [
                  ...(currentView.kind === 'board' ? [] : [{
                    id: 'grp-menu-none',
                    label: t('db.group.none'),
                    checked: activeGroupBy === '',
                    role: 'menuitemradio' as const,
                    onSelect: () => { updateCurrentViewConfig({ groupBy: '' }) },
                  }]),
                  ...groupableOptions.map(opt => ({
                    id: `grp-${opt.id}`,
                    label: opt.label,
                    checked: activeGroupBy === opt.id,
                    role: 'menuitemradio' as const,
                    onSelect: () => { updateCurrentViewConfig({ groupBy: opt.id }) },
                  })),
                ],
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

        {!readOnly && (
          <span className={css.dbNewSplit}>
            <Button className={css.dbNew} variant="secondary" size="sm" icon={<I icon={Plus} size={14} />} {...(embedded ? {} : { kbd: 'N' })} onClick={() => { void addRow() }}>
              {t('db.new')}
            </Button>
            <Menu
              align="end"
              label={t('db.tpl.menu')}
              width={220}
              trigger={p => (
                <IconButton
                  ref={p.ref}
                  icon={ChevronDown}
                  size="xs"
                  label={t('db.tpl.menu')}
                  aria-expanded={p.open}
                  onClick={p.onClick}
                />
              )}
              items={[
                {
                  id: 'tpl-blank',
                  label: t('db.tpl.blank'),
                  icon: Plus,
                  onSelect: () => { void addRow() },
                },
                ...templates.flatMap(tpl => ([
                  {
                    id: `tpl-use-${tpl.id}`,
                    label: tpl.name,
                    icon: FileSpreadsheet,
                    onSelect: () => {
                      const cells = schema.flatMap((col): [DbPropertyEntity, string][] => {
                        const value = tpl.values?.[col.id]
                        return value === undefined ? [] : [[col, Array.isArray(value) ? value.join('; ') : String(value)]]
                      })
                      void addRow({ ...rowFromText(cells), title: tpl.title }, tpl.body === undefined ? {} : { initialPageBody: tpl.body })
                    },
                  },
                  {
                    id: `tpl-edit-${tpl.id}`,
                    label: `${t('db.propRename')} · ${tpl.name}`,
                    icon: Pencil,
                    onSelect: () => { setTemplateModal({ open: true, initial: tpl }) },
                  },
                ])),
                { type: 'sep' as const },
                {
                  id: 'tpl-create',
                  label: t('db.tpl.new'),
                  icon: Plus,
                  onSelect: () => { setTemplateModal({ open: true, initial: null }) },
                },
              ]}
            />
          </span>
        )}
      </div>

      <div className={css.dbBody}>
        {selected.length > 0 && (
          <div className={css.dbBulk} role="toolbar" aria-label={t('db.bulkActions')}>
            <span className={css.dbBulkCount}>{t('db.selectedCount', { count: selected.length })}</span>
            <span className={css.grow} />
            {!readOnly && <>
              {schema.some(c => c.id === 'status') && (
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
              )}
              {schema.some(c => c.id === 'owner') && (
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
              )}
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
            action={<Button variant="secondary" onClick={() => { updateCurrentViewConfig({ filters: [], filterGroups: [] }); setQuery('') }}>{t('db.clearFilters')}</Button>}
          />
        ) : (
          <>
            {currentView.kind === 'table' && (() => {
              const nameTargetCol = nameCol ?? { id: 'name', name: 'Name', type: 'text' as const, show: true }
              const renderTableRow = (row: DbRowEntity, rIdx: number): ReactNode => {
                const isChecked = checked.includes(row.id)
                return (
                  <div
                    key={row.id}
                    role="row"
                    tabIndex={0}
                    className={css.dbRow}
                    style={tableStyle}
                    data-sel={rowId === row.id || undefined}
                    data-drag-over={dragOverRowId === row.id || undefined}
                    aria-selected={isChecked}
                    onDragOver={(e) => {
                      if (!draggingRowId || draggingRowId === row.id) return
                      e.preventDefault()
                      setDragOverRowId(row.id)
                    }}
                    onDragLeave={() => { if (dragOverRowId === row.id) setDragOverRowId(null) }}
                    onDrop={(e) => {
                      if (!draggingRowId) return
                      e.preventDefault()
                      const rect = e.currentTarget.getBoundingClientRect()
                      const after = e.clientY > rect.top + rect.height / 2
                      void reorderRowsTo(draggingRowId, row.id, after)
                      setDraggingRowId(null)
                      setDragOverRowId(null)
                    }}
                    onClick={() => { setRowId(row.id) }}
                    onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) setRowId(row.id) }}
                  >
                    <span
                      role="cell"
                      className={`${css.dbGridCell} ${css.dbNameCell}`}
                      data-cell-sel={isCellSelected(rIdx, 0) || undefined}
                      onMouseDown={(e) => {
                        if ((e.target as HTMLElement).closest('button,a,input')) return
                        if (e.shiftKey && cellSel !== null) {
                          e.preventDefault()
                          setCellSel({ ...cellSel, endRow: rIdx, endCol: 0 })
                        } else if (e.altKey) {
                          e.preventDefault()
                          draggingCellSelRef.current = true
                          setCellSel({ startRow: rIdx, startCol: 0, endRow: rIdx, endCol: 0 })
                        }
                      }}
                      onMouseEnter={() => {
                        if (draggingCellSelRef.current) {
                          setCellSel(prev => prev === null ? null : { ...prev, endRow: rIdx, endCol: 0 })
                        }
                      }}
                    >
                      {!readOnly && activeSorts.length === 0 && (
                        <button
                          type="button"
                          draggable
                          className={css.dbRowGrip}
                          aria-label={t('db.row.drag')}
                          onClick={(e) => { e.stopPropagation() }}
                          onDragStart={(e) => {
                            e.stopPropagation()
                            setDraggingRowId(row.id)
                            e.dataTransfer.effectAllowed = 'move'
                            e.dataTransfer.setData('text/plain', row.id)
                          }}
                          onDragEnd={() => { setDraggingRowId(null); setDragOverRowId(null) }}
                        >
                          <GripVertical size={13} />
                        </button>
                      )}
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
                            { id: 'above', label: t('db.row.insertAbove'), icon: Plus, onSelect: () => { void insertRowRelative(row.id, false) } },
                            { id: 'below', label: t('db.row.insertBelow'), icon: Plus, onSelect: () => { void insertRowRelative(row.id, true) } },
                            { id: 'dup', label: t('db.dupRow'), icon: Copy, onSelect: () => { void dupRow(row) } },
                            { type: 'sep' },
                            { id: 'del', label: t('db.delRow'), icon: Trash2, danger: true, onSelect: () => { setDeletingRows([row.id]) } },
                          ]}
                        />
                      </span>
                    </span>
                    {visibleCols.map((col, vcIdx) => {
                      const cIdx = vcIdx + 1
                      return (
                        <span
                          key={col.id}
                          role="cell"
                          className={`${css.dbGridCell} ${css.dbCell}`}
                          data-cell-sel={isCellSelected(rIdx, cIdx) || undefined}
                          onClick={(e) => {
                            e.stopPropagation()
                            if (e.shiftKey && cellSel !== null) {
                              setCellSel({ ...cellSel, endRow: rIdx, endCol: cIdx })
                            }
                          }}
                          onMouseDown={(e) => {
                            if (e.shiftKey && cellSel !== null) {
                              e.preventDefault()
                              setCellSel({ ...cellSel, endRow: rIdx, endCol: cIdx })
                            } else if (!(e.target as HTMLElement).closest('input,textarea')) {
                              draggingCellSelRef.current = true
                              setCellSel({ startRow: rIdx, startCol: cIdx, endRow: rIdx, endCol: cIdx })
                            }
                          }}
                          onMouseEnter={() => {
                            if (draggingCellSelRef.current) {
                              setCellSel(prev => prev === null ? null : { ...prev, endRow: rIdx, endCol: cIdx })
                            }
                          }}
                        >
                          {renderPropertyControl(row, col, true, rIdx)}
                        </span>
                      )
                    })}
                    {!readOnly && <span className={css.dbGridCell} />}
                  </div>
                )
              }

              const renderCalcCell = (col: DbPropertyEntity, targetRows: readonly DbRowEntity[]): ReactNode => {
                const mode = colCalcs[col.id]
                return (
                  <span key={`calc-${col.id}`} className={css.dbGridCell}>
                    <Menu
                      align="start"
                      label={t('db.calc.label')}
                      trigger={p => (
                        <button
                          ref={p.ref}
                          type="button"
                          className={css.dbCalcBtn}
                          data-has-calc={mode !== undefined || undefined}
                          aria-expanded={p.open}
                          onClick={p.onClick}
                        >
                          {mode === undefined ? (
                            <span>{t('db.calc.none')}</span>
                          ) : (
                            <span>{`${t(`db.calc.${mode}`)} ${computeColSummary(targetRows, col, mode, schema, docs, people, lang)}`}</span>
                          )}
                          <ChevronDown size={11} />
                        </button>
                      )}
                      items={colCalcMenuItems(col.id, mode, false)}
                    />
                  </span>
                )
              }

              const headRow = (
                <div role="row" className={`${css.dbRow} ${css.dbHeadRow}`} style={tableStyle}>
                  <span role="columnheader" className={`${css.dbGridCell} ${css.row}`}>
                    <Rows3 size={12} />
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
                          <span className={css.trunc}>{colLabel(nameTargetCol, t)}</span>
                        </button>
                      )}
                      items={colMenuItems(nameTargetCol)}
                    />
                    <span
                      className={css.dbColResize}
                      onMouseDown={(e) => { startResizeCol('name', e) }}
                    />
                  </span>
                  {visibleCols.map((col) => {
                    const ColIcon = propTypeIcon(col.type)
                    return (
                      <span
                        key={col.id}
                        role="columnheader"
                        draggable={!readOnly}
                        className={css.dbGridCell}
                        data-col-over={dragOverColId === col.id || undefined}
                        onDragStart={(e) => {
                          if (readOnly) return
                          setDraggingColId(col.id)
                          e.dataTransfer.effectAllowed = 'move'
                          e.dataTransfer.setData('application/x-orsus-db-col', col.id)
                        }}
                        onDragOver={(e) => {
                          if (!draggingColId || draggingColId === col.id) return
                          e.preventDefault()
                          setDragOverColId(col.id)
                        }}
                        onDragLeave={() => { if (dragOverColId === col.id) setDragOverColId(null) }}
                        onDrop={(e) => {
                          if (!draggingColId) return
                          e.preventDefault()
                          reorderColumns(draggingColId, col.id)
                          setDraggingColId(null)
                          setDragOverColId(null)
                        }}
                        onDragEnd={() => { setDraggingColId(null); setDragOverColId(null) }}
                      >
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
                              <ColIcon size={12} className={css.dim} />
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
                    )
                  })}
                  {!readOnly && (
                    <span className={`${css.dbGridCell} ${css.dbAddColCell}`}>
                      <Menu
                        align="end"
                        label={t('db.propAddCol')}
                        width={210}
                        trigger={p => (
                          <IconButton
                            ref={p.ref}
                            icon={Plus}
                            size="xs"
                            label={t('db.propAddCol')}
                            aria-expanded={p.open}
                            onClick={p.onClick}
                          />
                        )}
                        items={propTypeOpts.map(pt => ({
                          id: `add-col-${pt.id}`,
                          label: pt.label,
                          icon: pt.icon,
                          onSelect: () => { addProperty(pt.id) },
                        }))}
                      />
                    </span>
                  )}
                </div>
              )

              if (activeGroupsForView !== undefined) {
                return (
                  <div className={css.dbGroupStack}>
                    {activeGroupsForView.map((grp) => {
                      const collapsed = collapsedGroups.has(grp.key)
                      return (
                        <div key={grp.key} className={css.dbGroupSection}>
                          <div className={css.dbGroupHead}>
                            <button
                              type="button"
                              className={css.dbGroupToggle}
                              aria-expanded={!collapsed}
                              onClick={() => {
                                setCollapsedGroups((prev) => {
                                  const next = new Set(prev)
                                  if (next.has(grp.key)) next.delete(grp.key)
                                  else next.add(grp.key)
                                  return next
                                })
                              }}
                            >
                              {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                              {grp.label}
                              <span className={css.caption}>{grp.rows.length}</span>
                            </button>
                            {!readOnly && (
                              <IconButton icon={Plus} size="xs" label={t('db.newRow')} onClick={() => { void addRow(grp.initForAdd()) }} />
                            )}
                          </div>
                          {!collapsed && (
                            <div role="table" aria-label={doc.title} className={css.dbTable}>
                              {headRow}
                              {grp.rows.map(r => renderTableRow(r, shown.indexOf(r)))}
                              <div className={`${css.dbRow} ${css.dbCalcRow}`} style={tableStyle}>
                                {renderCalcCell(nameTargetCol, grp.rows)}
                                {visibleCols.map(c => renderCalcCell(c, grp.rows))}
                                {!readOnly && <span className={css.dbGridCell} />}
                              </div>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )
              }

              return (
                <div role="table" aria-label={doc.title} className={css.dbTable}>
                  {headRow}
                  {shown.map((row, rIdx) => renderTableRow(row, rIdx))}
                  {!readOnly && <button type="button" className={css.dbAddRow} onClick={() => { void addRow() }}>
                    <Plus size={14} />{t('db.newRow')}
                  </button>}
                  <div className={`${css.dbRow} ${css.dbCalcRow}`} style={tableStyle}>
                    {renderCalcCell(nameTargetCol, shown)}
                    {visibleCols.map(col => renderCalcCell(col, shown))}
                    {!readOnly && <span className={css.dbGridCell} />}
                  </div>
                  <div className={css.dbFoot}>
                    <span>{nFilters > 0 || query !== '' ? t('db.rowCountFiltered', { shown: shown.length, total: rows.length }) : t('db.rowCount', { count: rows.length })}</span>
                    {calcText.map(text => <span key={text}>{text}</span>)}
                  </div>
                </div>
              )
            })()}

            {currentView.kind === 'board' && (
              boardGroups.length === 0 ? (
                <EmptyState
                  illustration="tasks"
                  title={t('db.group.emptyBoard')}
                  action={readOnly ? undefined : (
                    <Button
                      variant="secondary"
                      icon={<Plus size={14} />}
                      onClick={() => {
                        const options = newStatusOptions(t)
                        // One save adds the column and groups by it: a second save would still hold the old columns.
                        const created = addProperty('status', t('db.col.status'), options, id => embedded
                          ? views
                          : views.map(v => v.id === currentView.id ? { ...v, groupBy: id } : v))
                        if (embedded) updateCurrentViewConfig({ groupBy: created.id })
                      }}
                    >
                      {t('db.group.addStatusCol')}
                    </Button>
                  )}
                />
              ) : (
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
                      {group.rows.map((row, rIdx) => (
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
                            {schema.some(c => c.id === 'area') && row.area.map(tag => <Badge key={tag}>{tag}</Badge>)}
                            {visibleCols.filter(col => !['area', 'date', 'owner'].includes(col.id)).map(col => renderBoardChip(row, col, rIdx))}
                            <span className={css.grow} />
                            {schema.some(c => c.id === 'date') && row.date ? <span className={css.dbDate}>{formatDbDate(row.date, lang, 'monthDay')}</span> : null}
                            {schema.some(c => c.id === 'owner') && row.owner ? personAvatar(personOf(people, row.owner), 20) : null}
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
              )
            )}

            {currentView.kind === 'gallery' && (() => {
              const renderGalleryGrid = (subset: readonly DbRowEntity[]): ReactNode => (
                <div className={css.dbGallery}>
                  {subset.map((row, rIdx) => {
                    const hasStatus = schema.some(c => c.id === 'status')
                    const hasOwner = schema.some(c => c.id === 'owner')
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
                            {hasStatus ? renderStatusBadge(row.status) : visibleCols.slice(0, 2).map(c => renderBoardChip(row, c, rIdx))}
                            <span className={css.grow} />
                            {hasOwner && row.owner ? personAvatar(owner, 20) : null}
                          </span>
                        </span>
                      </button>
                    )
                  })}
                </div>
              )
              if (activeGroupsForView !== undefined) {
                return (
                  <div className={css.dbGroupStack}>
                    {activeGroupsForView.map(grp => (
                      <div key={grp.key} className={css.dbGroupSection}>
                        <div className={css.dbGroupHead}>
                          {grp.label}
                          <span className={css.caption}>{grp.rows.length}</span>
                          {!readOnly && <IconButton icon={Plus} size="xs" label={t('db.newRow')} onClick={() => { void addRow(grp.initForAdd()) }} />}
                        </div>
                        {renderGalleryGrid(grp.rows)}
                      </div>
                    ))}
                  </div>
                )
              }
              return renderGalleryGrid(shown)
            })()}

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
                {calDateCol === undefined && (
                  <div className={css.dbDateNotice} role="region" aria-label={t('db.dateView.needDateTitle')}>
                    <div className={css.dbDateNoticeText}>
                      <span className={css.dbDateNoticeTitle}>{t('db.dateView.needDateTitle')}</span>
                      <span className={css.caption}>{t('db.dateView.needDateDesc')}</span>
                    </div>
                    {!readOnly && (
                      <Button
                        variant="primary"
                        size="sm"
                        icon={<Plus size={14} />}
                        onClick={() => { addProperty('date', t('db.col.date')) }}
                      >
                        {t('db.dateView.addDateCol')}
                      </Button>
                    )}
                  </div>
                )}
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
                    const dayRows = calDateCol === undefined ? [] : shown.filter(r => rowCalendarDate(r) === iso)
                    return (
                      <div
                        key={iso}
                        className={css.dbCalCell}
                        data-cal-date={iso}
                        data-out={day.getMonth() !== calFirst.getMonth() || undefined}
                        data-today={iso === isoDay(calBase) || undefined}
                        data-weekend={day.getDay() % 6 === 0 || undefined}
                        onDragOver={(e) => { if (calDateCol !== undefined) e.preventDefault() }}
                        onDrop={(e) => {
                          if (calDateCol === undefined) return
                          e.preventDefault()
                          const droppedId = draggingRowId ?? e.dataTransfer.getData('text/plain')
                          if (droppedId && !readOnly) {
                            if (calDateCol.id !== 'date') {
                              void patchValue(droppedId, calDateCol.id, iso)
                            } else {
                              void patchRow(droppedId, { date: iso })
                            }
                          }
                          setDraggingRowId(null)
                        }}
                      >
                        <span className={css.dbCalDay}>{day.getDate()}</span>
                        {!readOnly && calDateCol !== undefined && <button
                          type="button"
                          className={css.dbCalAdd}
                          aria-label={`${t('db.newRow')} ${iso}`}
                          onClick={() => {
                            if (calDateCol.id !== 'date') {
                              void addRow({ values: { [calDateCol.id]: iso } })
                            } else {
                              void addRow({ date: iso })
                            }
                          }}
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
          parse={(csv) => {
            const retained = rawRows.flatMap(row => Object.keys(row.values ?? {}))
            const bundle: ParsedCsvBundle = parseCsvBundle(csv, schema, t('title.untitled'), true, lookups, retained)
            pendingCsvColsRef.current = bundle.addedColumns
            return bundle.rows
          }}
          onImport={(parsed) => { void importRows(parsed) }}
          onClose={() => { pendingCsvColsRef.current = []; setImportOpen(false) }}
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
    return (
      <div ref={setRoot} className={css.dbEmbedded}>
        {failure && <ErrorBar>{t(failure)}</ErrorBar>}
        {surface}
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
