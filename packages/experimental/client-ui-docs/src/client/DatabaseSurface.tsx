/* oxlint-disable @stylistic/max-len -- compact JSX keeps all 12 database views readable */
/**
 * Reusable Notion-grade DatabaseSurface rendered both as a full page (DbPage) and embedded inline inside DocPage
 * for `inline_db` and `linked_db` blocks. Supports all 12 views (Table, Board, Gallery, List, Feed, Dashboard,
 * Calendar, Timeline, Bar/Line/Donut Charts, Form), dynamic schema properties, column resizing, summary row
 * calculations, drag/quick-move Kanban, click-to-add Calendar, and opening any row as a full Space page.
 * @module @moonweaveai/dsh-experimental-client-ui-docs/DatabaseSurface
 */

import { useMemo, useState, type ReactNode } from 'react'
import {
  ArrowLeft, ArrowRight, ArrowUpDown, BarChart3, CalendarDays, CheckSquare, ChevronDown, ChevronLeft, ChevronRight,
  CircleDot, Columns3, Copy, Download, ExternalLink, Eye, EyeOff, FileSpreadsheet, FileText, GanttChart, Gauge, Hash,
  LayoutGrid, Link2, List, ListFilter, Maximize2, MoreHorizontal, PanelRight, Pencil, PieChart, Plus, Rows3, Search,
  Table2, Tags, Trash2, TrendingUp, Type, Upload, User, X, Newspaper,
} from 'lucide-react'
import { ConfirmDialog, Dialog, QuietArea, QuietField, lab } from '@moonweaveai/dsh-client-ui-primitives'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type { DocsController, Outcome } from './controller.ts'
import { ChartDbView, DashboardDbView, FeedDbView, FormDbView, ListDbView, TimelineDbView } from './DatabaseViews.tsx'
import type { DocsKey, DocsT } from './locales.ts'
import { personOf } from './people.ts'
import { docIcon } from './tree.ts'
import type {
  DbCellValue, DbPropertyEntity, DbPropertyType, DbRowEntity, DbRowRisk, DbRowStatus, DbViewEntity, DbViewKind,
  DocEntity, Person,
} from './types.ts'
import css from './Docs.module.css'

const {
  AgentAvatar, Avatar, Badge, Button, Check, EmptyState, I, IconButton, InlineProperty, InlineText, Menu, OverlayPanel,
  PageFrame, Picker, PropertyGrid, PropertyRow, SelectMenu, useIndicator,
} = lab

/** Row peek display mode. */
export type OpenMode = 'side' | 'center' | 'page'

/** Calculation mode for the Table view bottom summary row. */
export type CalcMode = 'count' | 'sum' | 'avg' | 'percent_checked'

/** All 12 supported database view kinds in menu order. */
export const ALL_DB_VIEW_KINDS: readonly DbViewKind[] = [
  'table', 'board', 'gallery', 'list', 'feed', 'dashboard',
  'calendar', 'timeline', 'chart_bar', 'chart_line', 'chart_donut', 'form',
]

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
  /** Render inside an inline/linked block container with its own independent view/filter/sort state. */
  readonly embedded?: boolean
  /** Initial view kind for linked/embedded database blocks. */
  readonly initialViewKind?: DbViewKind
  /** Optional callback when an embedded/linked database changes its active view kind. */
  readonly onViewKindChange?: (kind: DbViewKind) => void
}

const DEFAULT_VIEWS: readonly DbViewEntity[] = [
  { id: 'v-table', name: 'Table', kind: 'table' },
  { id: 'v-board', name: 'Board', kind: 'board' },
  { id: 'v-gallery', name: 'Gallery', kind: 'gallery' },
  { id: 'v-calendar', name: 'Calendar', kind: 'calendar' },
]

const DEFAULT_SCHEMA: readonly DbPropertyEntity[] = [
  { id: 'name', name: 'Name', type: 'text', show: true, locked: true },
  { id: 'status', name: 'Status', type: 'select', show: true },
  { id: 'owner', name: 'Owner', type: 'person', show: true },
  { id: 'date', name: 'Target', type: 'date', show: true },
  { id: 'area', name: 'Area', type: 'multi', show: true },
  { id: 'risk', name: 'Risk', type: 'select', show: true },
]

const BUILTIN_COL_IDS = new Set(['name', 'status', 'owner', 'date', 'area', 'risk'])

const DB_PROP_TYPES: readonly DbPropertyType[] = [
  'text', 'number', 'select', 'multi', 'multi_select', 'status', 'date', 'person', 'checkbox', 'url', 'relation',
]

const DEFAULT_COL_NAMES: Readonly<Record<string, { readonly raw: string; readonly key: DocsKey }>> = {
  name: { raw: 'Name', key: 'db.col.name' },
  status: { raw: 'Status', key: 'db.col.status' },
  owner: { raw: 'Owner', key: 'db.col.owner' },
  date: { raw: 'Target', key: 'db.col.date' },
  area: { raw: 'Area', key: 'db.col.area' },
  risk: { raw: 'Risk', key: 'db.col.risk' },
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const STATUS_LIST: readonly DbRowStatus[] = ['todo', 'progress', 'review', 'blocked', 'done']
const RISK_LIST: readonly DbRowRisk[] = ['low', 'medium', 'high']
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

function statusTone(status: DbRowStatus): 'accent' | 'success' | 'warning' | 'danger' | undefined {
  switch (status) {
    case 'progress': return 'accent'
    case 'done': return 'success'
    case 'review': return 'warning'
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
    case 'chart_bar': return BarChart3
    case 'chart_line': return TrendingUp
    case 'chart_donut': return PieChart
    case 'form': return FileSpreadsheet
  }
}

function propTypeIcon(type: DbPropertyType) {
  switch (type) {
    case 'text': return Type
    case 'number': return Hash
    case 'select':
    case 'status': return CircleDot
    case 'multi':
    case 'multi_select': return Tags
    case 'date': return CalendarDays
    case 'person': return User
    case 'checkbox': return CheckSquare
    case 'url':
    case 'relation': return Link2
  }
}

function defaultColPx(col: DbPropertyEntity): number {
  switch (col.type) {
    case 'checkbox': return 92
    case 'number': return 110
    case 'date': return 118
    case 'select':
    case 'status': return col.id === 'risk' ? 88 : 122
    case 'person': return 168
    case 'multi':
    case 'multi_select': return 158
    case 'url':
    case 'relation': return 172
    case 'text': return 152
  }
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

function cellToString(row: DbRowEntity, col: DbPropertyEntity): string {
  switch (col.id) {
    case 'name': return row.title
    case 'status': return row.status
    case 'owner': return row.owner
    case 'date': return row.date
    case 'area': return row.area.join('; ')
    case 'risk': return row.risk
    default: {
      const val = row.values?.[col.id]
      if (val === undefined) return ''
      if (Array.isArray(val)) return val.join('; ')
      return String(val)
    }
  }
}

function toCsv(rows: readonly DbRowEntity[], schema: readonly DbPropertyEntity[]): string {
  const esc = (v: string): string => (/[,"\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v)
  const head = [...schema.map(c => c.name), 'Note'].map(esc).join(',')
  const body = rows.map(r => [...schema.map(col => cellToString(r, col)), r.note ?? ''].map(esc).join(','))
  return `${[head, ...body].join('\n')}\n`
}

function downloadText(filename: string, content: string, mime: string): void {
  if (typeof URL === 'undefined' || typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

function parseCsvRows(csv: string, schema: readonly DbPropertyEntity[], untitled: string): JsonValue[] {
  const lines = csv.replaceAll('\r\n', '\n').split('\n').map(l => l.trim()).filter(Boolean)
  if (lines.length < 2) return []
  const headerLine = lines[0] ?? ''
  const headers = headerLine.split(',').map(c => c.trim().replace(/^"|"$/g, '').toLowerCase())
  const validStatus = new Set<string>(STATUS_LIST)
  const validRisk = new Set<string>(RISK_LIST)
  const colByHeader = headers.map((header) => {
    if (header === 'title' || header === 'name') return { kind: 'builtin' as const, id: 'name' }
    if (header === 'note') return { kind: 'note' as const }
    const match = schema.find(c => c.name.toLowerCase() === header || c.id.toLowerCase() === header)
    if (match === undefined) return null
    if (BUILTIN_COL_IDS.has(match.id)) return { kind: 'builtin' as const, id: match.id }
    return { kind: 'custom' as const, col: match }
  })

  return lines.slice(1).map((line) => {
    const cells = line.split(',').map(c => c.trim().replace(/^"|"$/g, ''))
    let title = ''
    let status: DbRowStatus = 'todo'
    let owner = ''
    let date = ''
    let area: string[] = []
    let risk: DbRowRisk = 'low'
    let note: string | undefined
    const values: Record<string, JsonValue> = {}

    for (let idx = 0; idx < colByHeader.length; idx += 1) {
      const mapping = colByHeader[idx]
      const raw = cells[idx] ?? ''
      if (mapping === null || mapping === undefined) continue
      if (mapping.kind === 'note') {
        if (raw !== '') note = raw
        continue
      }
      if (mapping.kind === 'builtin') {
        switch (mapping.id) {
          case 'name': title = raw; break
          case 'status': {
            const lower = raw.toLowerCase()
            status = (validStatus.has(lower) ? lower : 'todo') as DbRowStatus
            break
          }
          case 'owner': owner = raw; break
          case 'date': date = raw; break
          case 'area': area = raw.split(';').map(s => s.trim()).filter(Boolean); break
          case 'risk': {
            const lower = raw.toLowerCase()
            risk = (validRisk.has(lower) ? lower : 'low') as DbRowRisk
            break
          }
        }
        continue
      }
      if (raw === '') continue
      const { col } = mapping
      if (col.type === 'number') {
        const num = Number(raw)
        if (!Number.isNaN(num)) values[col.id] = num
      } else if (col.type === 'checkbox') {
        const lower = raw.toLowerCase()
        values[col.id] = lower === 'true' || lower === '1' || lower === 'yes'
      } else if (col.type === 'multi' || col.type === 'multi_select') {
        const tags = raw.split(';').map(s => s.trim()).filter(Boolean)
        if (tags.length > 0) values[col.id] = tags
      } else {
        values[col.id] = raw
      }
    }

    const row: Record<string, JsonValue> = {
      title: title || untitled,
      status,
      owner,
      date,
      area,
      risk,
      ...(note === undefined ? {} : { note }),
      ...(Object.keys(values).length === 0 ? {} : { values }),
    }
    return row
  })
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
 * Reusable Notion-style DatabaseSurface with 12 views, inline editing, summary row, column resize,
 * row-to-Space-page opening, and independent embedded state.
 * @param props - database doc, people, commands, and optional embedded flags.
 * @returns the interactive database workspace.
 */
export function DatabaseSurface(props: DatabaseSurfaceProps): ReactNode {
  const {
    t, lang, now, commands, doc, docs = [], people, report = () => undefined, onOpenDoc,
    embedded = false, initialViewKind, onViewKindChange,
  } = props
  const db = doc.db
  const views = db?.views.length ? db.views : DEFAULT_VIEWS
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

  const [activeViewId, setActiveViewId] = useState<string>(views[0]?.id ?? 'v-table')
  const [embeddedKind, setEmbeddedKind] = useState<DbViewKind>(initialViewKind ?? views[0]?.kind ?? 'table')
  const [openMode, setOpenMode] = useState<OpenMode>('side')
  const [rowId, setRowId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [filterStatus, setFilterStatus] = useState<readonly DbRowStatus[]>([])
  const [filterOwner, setFilterOwner] = useState<readonly string[]>([])
  const [sort, setSort] = useState<{ readonly k: string; readonly dir: 1 | -1 } | null>(null)
  const [checked, setChecked] = useState<readonly string[]>([])
  const [renamingView, setRenamingView] = useState<{ readonly id: string; readonly name: string } | null>(null)
  const [deletingView, setDeletingView] = useState<string | null>(null)
  const [deletingRows, setDeletingRows] = useState<readonly string[] | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [csvDraft, setCsvDraft] = useState('')
  const [calMonthOffset, setCalMonthOffset] = useState(0)
  const [addPropOpen, setAddPropOpen] = useState(false)
  const [newPropName, setNewPropName] = useState('')
  const [newPropType, setNewPropType] = useState<DbPropertyType>('text')
  const [newPropOptions, setNewPropOptions] = useState('')
  const [renamingProp, setRenamingProp] = useState<{ readonly id: string; readonly name: string } | null>(null)
  const [colWidths, setColWidths] = useState<Readonly<Record<string, number>>>({})
  const [colCalcs, setColCalcs] = useState<Readonly<Record<string, CalcMode>>>({})
  const [draggingRowId, setDraggingRowId] = useState<string | null>(null)

  const currentView: DbViewEntity = embedded
    ? { id: `emb-${embeddedKind}`, name: t(`db.${embeddedKind}`), kind: embeddedKind }
    : (views.find(v => v.id === activeViewId) ?? views[0] ?? DEFAULT_VIEWS[0] as DbViewEntity)
  const tabsRef = useIndicator<HTMLDivElement>('[aria-selected="true"]', currentView.id)
  const dateLocale = lang.startsWith('zh') ? 'zh-CN' : 'en-US'
  const nameCol = schema.find(col => col.id === 'name')
  const nonNameSchema = useMemo(() => schema.filter(col => col.id !== 'name'), [schema])
  const visibleCols = useMemo(() => nonNameSchema.filter(col => col.show), [nonNameSchema])
  const nFilters = filterStatus.length + filterOwner.length

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    let list = rows.filter(r =>
      (q === ''
        || r.title.toLowerCase().includes(q)
        || (r.note ?? '').toLowerCase().includes(q)
        || nonNameSchema.some(col => cellToString(r, col).toLowerCase().includes(q)))
      && (filterStatus.length === 0 || filterStatus.includes(r.status))
      && (filterOwner.length === 0 || filterOwner.includes(r.owner)),
    )
    if (sort !== null) {
      const sortCol = schema.find(c => c.id === sort.k)
      list = [...list].sort((a, b) => {
        if (sort.k === 'title' || sort.k === 'name') return sort.dir * a.title.localeCompare(b.title)
        if (sort.k === 'status') return sort.dir * a.status.localeCompare(b.status)
        if (sort.k === 'owner') return sort.dir * a.owner.localeCompare(b.owner)
        if (sort.k === 'date') return sort.dir * a.date.localeCompare(b.date)
        if (sortCol !== undefined) {
          if (sortCol.type === 'number') {
            const an = typeof a.values?.[sortCol.id] === 'number' ? a.values[sortCol.id] as number : Number.NEGATIVE_INFINITY
            const bn = typeof b.values?.[sortCol.id] === 'number' ? b.values[sortCol.id] as number : Number.NEGATIVE_INFINITY
            return sort.dir * (an - bn)
          }
          return sort.dir * cellToString(a, sortCol).localeCompare(cellToString(b, sortCol))
        }
        return 0
      })
    }
    return list
  }, [rows, query, filterStatus, filterOwner, sort, schema, nonNameSchema])

  const selectedRow = rowId === null ? null : rows.find(r => r.id === rowId) ?? null

  const toggleIn = <T,>(list: readonly T[], value: T): readonly T[] =>
    list.includes(value) ? list.filter(x => x !== value) : [...list, value]

  const personAvatar = (person: Person, size: number): ReactNode =>
    person.kind === 'agent'
      ? <AgentAvatar agentId={person.id} name={person.name} size={size} presence={false} />
      : <Avatar kind="human" name={person.name} size={size} />

  const statusOpts = STATUS_LIST.map(s => ({ id: s, label: t(`db.status.${s}`) }))
  const riskOpts = RISK_LIST.map(r => ({ id: r, label: t(`db.risk.${r}`) }))
  const peopleOpts = people.map(p => ({ id: p.id, label: p.name, art: personAvatar(p, 16) }))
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
    report(await commands.run('updateDbRow', { docId: doc.id, rowId: id, patch: cleanPatch }))
  }

  const patchValue = async (id: string, propId: string, value: DbCellValue | null): Promise<void> => {
    await patchRow(id, { values: { [propId]: value } })
  }

  const addRow = async (init?: Partial<DbRowEntity>): Promise<boolean> => {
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
    const outcome = await commands.run('openDbRowPage', { docId: doc.id, rowId: row.id })
    if (outcome.ok) {
      const val = outcome.value as { readonly pageId?: string } | null
      if (val?.pageId) {
        onOpenDoc(val.pageId)
        return
      }
    }
    // Fallback when running against a lightweight mock store without openDbRowPage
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
    setChecked(prev => prev.filter(id => !ids.includes(id)))
    if (rowId !== null && ids.includes(rowId)) setRowId(null)
    setDeletingRows(null)
  }

  const saveViews = async (nextViews: readonly DbViewEntity[], nextSchema: readonly DbPropertyEntity[] = schema, done?: string): Promise<void> => {
    report(await commands.run('saveDbViews', {
      docId: doc.id,
      views: nextViews.map(v => ({ id: v.id, name: v.name, kind: v.kind })),
      schema: nextSchema.map(s => ({
        id: s.id,
        name: s.name,
        type: s.type,
        show: s.show,
        ...(s.locked === undefined ? {} : { locked: s.locked }),
        ...(s.options === undefined ? {} : { options: [...s.options] }),
      })),
    }), done)
  }

  const ensureOption = (col: DbPropertyEntity, option: string): void => {
    const trimmed = option.trim()
    if (trimmed === '') return
    const existing = col.options ?? []
    if (existing.includes(trimmed)) return
    const nextSchema = schema.map(c => c.id === col.id ? { ...c, options: [...existing, trimmed] } : c)
    void saveViews(views, nextSchema)
  }

  const openAddProp = (): void => {
    setNewPropName('')
    setNewPropType('text')
    setNewPropOptions('')
    setAddPropOpen(true)
  }

  const commitAddProp = (): void => {
    const trimmed = newPropName.trim()
    if (trimmed === '') return
    const slug = trimmed.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'prop'
    let id = `p-${slug}`
    let suffix = 2
    while (schema.some(c => c.id === id)) id = `p-${slug}-${suffix++}`
    const parsedOptions = (newPropType === 'select' || newPropType === 'multi' || newPropType === 'multi_select' || newPropType === 'status')
      ? [...new Set(newPropOptions.split(',').map(s => s.trim()).filter(Boolean))]
      : []
    const nextCol: DbPropertyEntity = {
      id,
      name: trimmed,
      type: newPropType,
      show: true,
      ...(parsedOptions.length > 0 ? { options: parsedOptions } : {}),
    }
    setAddPropOpen(false)
    void saveViews(views, [...schema, nextCol], t('db.propCreated', { name: trimmed }))
  }

  const commitRenameProp = (): void => {
    if (renamingProp === null) return
    const trimmed = renamingProp.name.trim()
    setRenamingProp(null)
    if (trimmed === '') return
    void saveViews(views, schema.map(c => c.id === renamingProp.id ? { ...c, name: trimmed } : c))
  }

  const addView = (kind: DbViewKind): void => {
    if (embedded) {
      setEmbeddedKind(kind)
      onViewKindChange?.(kind)
      return
    }
    const base = t(`db.${kind}`)
    let n = 2
    let name = views.some(v => v.name === base) ? `${base} ${n}` : base
    while (views.some(v => v.name === name)) name = `${base} ${++n}`
    const id = `v-${kind}-${Date.now()}`
    const next = [...views, { id, name, kind }]
    void saveViews(next)
    setActiveViewId(id)
  }

  const exportCsv = (subset: readonly DbRowEntity[]): void => {
    downloadText(`${doc.title.replace(/\s+/g, '-').toLowerCase() || 'database'}.csv`, toCsv(subset, schema), 'text/csv;charset=utf-8')
    report({ ok: true, value: null }, t('db.exportedCsv', { count: subset.length }))
  }

  const openImportDialog = (): void => {
    setCsvDraft(`${[...schema.map(c => c.name), 'Note'].join(',')}\n`)
    setImportOpen(true)
  }

  const importCsv = async (): Promise<void> => {
    const parsed = parseCsvRows(csvDraft, schema, t('title.untitled'))
    if (parsed.length === 0) { setImportOpen(false); return }
    const outcome = await commands.run('importDbCsv', { docId: doc.id, rows: parsed })
    report(outcome, t('db.importedCsv', { count: parsed.length }))
    setImportOpen(false)
  }

  const renderStatusBadge = (status: DbRowStatus): ReactNode => {
    const tone = statusTone(status)
    return <Badge {...(tone === undefined ? {} : { v: tone })} dot={tone ?? 'neutral'}>{t(`db.status.${status}`)}</Badge>
  }

  const renderRiskBadge = (risk: DbRowRisk): ReactNode => (
    <Badge {...(risk === 'high' ? { v: 'warning' as const } : {})}>{t(`db.risk.${risk}`)}</Badge>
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

  const startResizeCol = (colId: string, startPx: number, e: React.MouseEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const onMove = (ev: MouseEvent): void => {
      const next = Math.max(76, Math.min(420, startPx + (ev.clientX - startX)))
      setColWidths(prev => ({ ...prev, [colId]: next }))
    }
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const renderPropertyControl = (row: DbRowEntity, col: DbPropertyEntity, hideLabel: boolean): ReactNode => {
    const label = colLabel(col, t)
    const wrapRow = (control: ReactNode): ReactNode => hideLabel ? control : <PropertyRow key={col.id} label={label}>{control}</PropertyRow>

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
      const owner = row.owner === '' ? null : personOf(people, row.owner)
      return (
        <InlineProperty
          key={col.id}
          hideLabel={hideLabel}
          kind="person"
          label={label}
          value={row.owner === '' ? [] : [row.owner]}
          options={peopleOpts}
          onChange={(next) => { void patchRow(row.id, { owner: next[0] ?? '' }) }}
          display={owner === null
            ? <span className={css.dim}>{t('prop.empty')}</span>
            : <span className={css.dbCellPerson}>{personAvatar(owner, 18)}<span className={css.trunc}>{owner.name}</span></span>}
        />
      )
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
              <Plus size={13} />{t('db.createTag', { name: typed })}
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
              {currentTags.length === 0
                ? <span className={css.dim}>{t('prop.empty')}</span>
                : currentTags.map(tag => <Badge key={tag}>{tag}</Badge>)}
            </button>
          )}
        />,
      )
    }

    const raw = row.values?.[col.id]
    switch (col.type) {
      case 'text': {
        const val = typeof raw === 'string' ? raw : ''
        return (
          <InlineProperty
            key={col.id}
            hideLabel={hideLabel}
            kind="text"
            label={label}
            value={val}
            onChange={(next) => { void patchValue(row.id, col.id, next === '' ? null : next) }}
          />
        )
      }
      case 'number': {
        const val = typeof raw === 'number' ? raw : null
        return (
          <InlineProperty
            key={col.id}
            hideLabel={hideLabel}
            kind="number"
            label={label}
            value={val}
            onChange={(next) => { void patchValue(row.id, col.id, next) }}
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
            kind="text"
            label={label}
            value={val}
            onChange={(next) => { void patchValue(row.id, col.id, next === '' ? null : next) }}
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
        const person = val === '' ? null : personOf(people, val)
        return (
          <InlineProperty
            key={col.id}
            hideLabel={hideLabel}
            kind="person"
            label={label}
            value={val === '' ? [] : [val]}
            options={peopleOpts}
            onChange={(next) => { void patchValue(row.id, col.id, next[0] ?? null) }}
            display={person === null
              ? <span className={css.dim}>{t('prop.empty')}</span>
              : <span className={css.dbCellPerson}>{personAvatar(person, 18)}<span className={css.trunc}>{person.name}</span></span>}
          />
        )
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
              <Button v="ghost" size="xs" onClick={() => { void patchValue(row.id, col.id, null) }}>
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
                <Plus size={13} />{t('db.createTag', { name: typed })}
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
    if (col.id === 'status' || col.id === 'name') return null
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

  const tableColumns = [
    `${colWidths.name ?? 240}px`,
    ...visibleCols.map(c => `${colWidths[c.id] ?? defaultColPx(c)}px`),
    '36px',
  ].join(' ')

  const colMenuItems = (col: DbPropertyEntity): lab.MenuEntry[] => {
    const isCustom = !BUILTIN_COL_IDS.has(col.id)
    return [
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
          if (col.locked === true) return
          void saveViews(views, schema.map(c => c.id === col.id ? { ...c, show: false } : c))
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
  }

  const renderRowDetail = (row: DbRowEntity): ReactNode => (
    <div className={css.rowPeek}>
      <div className={css.row}>
        <Button v="secondary" size="xs" icon={ExternalLink} onClick={() => { void openRowPage(row) }}>
          {t('db.openFullPage')}
        </Button>
        <span className={css.grow} />
        {openMode !== 'page' && (
          <IconButton
            icon={openMode === 'side' ? Maximize2 : PanelRight}
            size="xs"
            label={t(openMode === 'side' ? 'db.switchCenter' : 'db.switchSide')}
            onClick={() => { setOpenMode(openMode === 'side' ? 'center' : 'side') }}
          />
        )}
        <IconButton icon={X} size="xs" label={t('close')} onClick={() => { setRowId(null) }} />
      </div>
      <InlineText
        as="h2"
        className={css.title}
        value={row.title}
        onCommit={(next) => { if (next.trim() !== '' && next !== row.title) void patchRow(row.id, { title: next.trim() }) }}
        placeholder={t('title.untitled')}
        ariaLabel={t('db.rowTitle')}
      />
      <PropertyGrid>
        {nonNameSchema.map(col => renderPropertyControl(row, col, false))}
        {row.task !== undefined && (
          <PropertyRow label={t('db.linkedTask')}>
            <Badge>{row.task}</Badge>
          </PropertyRow>
        )}
      </PropertyGrid>
      <div>
        <Button v="ghost" size="xs" icon={Plus} onClick={openAddProp}>{t('db.addProperty')}</Button>
      </div>
      <div className={css.hrSoft} />
      <InlineText
        as="p"
        multiline
        value={row.note ?? ''}
        onCommit={(next) => { if (next !== (row.note ?? '')) void patchRow(row.id, { note: next }) }}
        placeholder={t('db.rowNotePh')}
        ariaLabel={t('db.rowNote')}
      />
    </div>
  )

  const propertyDialogs = (
    <>
      {addPropOpen && (
        <Dialog
          title={t('db.addProperty')}
          size="sm"
          onClose={() => { setAddPropOpen(false) }}
          closeLabel={t('close')}
          footer={
            <>
              <Button v="ghost" onClick={() => { setAddPropOpen(false) }}>{t('cancel')}</Button>
              <Button v="primary" disabled={newPropName.trim() === ''} onClick={commitAddProp}>{t('db.propAddAction')}</Button>
            </>
          }
        >
          <div className={css.dbPropForm}>
            <div className={css.dbPropField}>
              <span className={css.caption}>{t('db.propName')}</span>
              <QuietField
                autoFocus
                value={newPropName}
                onChange={setNewPropName}
                label={t('db.propName')}
                placeholder={t('db.propName')}
                width="100%"
              />
            </div>
            <div className={css.dbPropField}>
              <span className={css.caption}>{t('db.propType')}</span>
              <SelectMenu<DbPropertyType>
                value={newPropType}
                options={propTypeOpts}
                onChange={setNewPropType}
                ariaLabel={t('db.propType')}
                triggerWidth="full"
              />
            </div>
            {(newPropType === 'select' || newPropType === 'multi' || newPropType === 'multi_select' || newPropType === 'status') && (
              <div className={css.dbPropField}>
                <span className={css.caption}>{t('db.propOptions')}</span>
                <QuietField
                  value={newPropOptions}
                  onChange={setNewPropOptions}
                  label={t('db.propOptions')}
                  placeholder={t('db.propOptionsPh')}
                  width="100%"
                />
              </div>
            )}
          </div>
        </Dialog>
      )}

      {renamingProp !== null && (
        <Dialog
          title={t('db.propRename')}
          size="sm"
          onClose={() => { setRenamingProp(null) }}
          closeLabel={t('close')}
          footer={
            <>
              <Button v="ghost" onClick={() => { setRenamingProp(null) }}>{t('cancel')}</Button>
              <Button v="primary" disabled={renamingProp.name.trim() === ''} onClick={commitRenameProp}>{t('db.propSaveAction')}</Button>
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

  if (!embedded && openMode === 'page' && selectedRow !== null) {
    return (
      <>
        <PageFrame width="read" pageId={doc.id} fullWidthToggle>
          {renderRowDetail(selectedRow)}
        </PageFrame>
        {propertyDialogs}
      </>
    )
  }

  const calBase = new Date(now)
  const calFirst = new Date(calBase.getFullYear(), calBase.getMonth() + calMonthOffset, 1)
  const calStartOffset = (calFirst.getDay() + 6) % 7
  const calStart = new Date(calFirst.getFullYear(), calFirst.getMonth(), 1 - calStartOffset)
  const calDays = Array.from({ length: 35 }, (_, idx) => new Date(calStart.getFullYear(), calStart.getMonth(), calStart.getDate() + idx))
  const calWeekdays = Array.from({ length: 7 }, (_, idx) =>
    new Intl.DateTimeFormat(lang, { weekday: 'short' }).format(new Date(calStart.getFullYear(), calStart.getMonth(), calStart.getDate() + idx)),
  )

  const openModes: readonly { readonly id: OpenMode; readonly label: string; readonly icon: typeof PanelRight }[] = [
    { id: 'side', label: t('db.openSide'), icon: PanelRight },
    { id: 'center', label: t('db.openCenter'), icon: Maximize2 },
    { id: 'page', label: t('db.openPage'), icon: ExternalLink },
  ]
  const activeMode = openModes.find(m => m.id === openMode) ?? { id: 'side' as const, label: t('db.openSide'), icon: PanelRight }

  const sharedViewProps = {
    t,
    lang,
    now,
    rows: shown,
    schema,
    people,
    renderStatusBadge,
    onSelectRow: (id: string) => { setRowId(id) },
    onOpenRowPage: (row: DbRowEntity) => { void openRowPage(row) },
    onAddRow: (init?: Partial<DbRowEntity>) => { void addRow(init) },
  }

  const showEmptyWhenNoRows = currentView.kind !== 'calendar' && currentView.kind !== 'form' && currentView.kind !== 'dashboard'

  return (
    <div className={embedded ? css.dbEmbedded : undefined}>
      {embedded && (
        <div className={css.dbEmbeddedHead}>
          <span className={css.row}>
            {docIcon(doc, 15)}
            <strong className={css.name}>{doc.title}</strong>
          </span>
          <span className={css.grow} />
          <Button v="ghost" size="xs" icon={ExternalLink} onClick={() => { onOpenDoc(doc.id) }}>
            {t('db.openSource')}
          </Button>
        </div>
      )}

      <div className={css.dbBar}>
        <div ref={tabsRef} className={css.dbTabs} role="tablist" aria-label={t('db.views')}>
          {embedded ? (
            <Menu
              align="start"
              label={t('db.views')}
              trigger={p => (
                <button ref={p.ref} type="button" role="tab" aria-selected="true" className={css.dbTab} onClick={p.onClick}>
                  <I icon={viewIcon(currentView.kind)} size={14} />
                  {t(`db.${currentView.kind}`)}
                  <ChevronDown size={12} />
                </button>
              )}
              items={ALL_DB_VIEW_KINDS.map(kind => ({
                id: `emb-${kind}`,
                label: t(`db.${kind}`),
                icon: viewIcon(kind),
                checked: currentView.kind === kind,
                onSelect: () => { addView(kind) },
              }))}
            />
          ) : (
            <>
              {views.map((view) => {
                const Ic = viewIcon(view.kind)
                if (renamingView?.id === view.id) {
                  return (
                    <QuietField
                      key={view.id}
                      autoFocus
                      value={renamingView.name}
                      label={t('db.viewName')}
                      width={140}
                      onChange={(name) => { setRenamingView({ id: view.id, name }) }}
                      onBlur={() => {
                        const trimmed = renamingView.name.trim()
                        if (trimmed !== '') void saveViews(views.map(v => v.id === view.id ? { ...v, name: trimmed } : v))
                        setRenamingView(null)
                      }}
                    />
                  )
                }
                return (
                  <button
                    key={view.id}
                    type="button"
                    role="tab"
                    className={css.dbTab}
                    aria-selected={currentView.id === view.id}
                    onClick={() => { setActiveViewId(view.id) }}
                    onDoubleClick={() => { setRenamingView({ id: view.id, name: view.name }) }}
                  >
                    <I icon={Ic} size={14} />{view.name}
                  </button>
                )
              })}
              <Menu
                align="start"
                label={t('db.addView')}
                trigger={p => <IconButton ref={p.ref} icon={Plus} size="xs" label={t('db.addView')} aria-expanded={p.open} onClick={p.onClick} />}
                items={[
                  { type: 'label', label: t('db.newView') },
                  ...ALL_DB_VIEW_KINDS.map(kind => ({
                    id: `add-${kind}`,
                    label: t(`db.${kind}`),
                    icon: viewIcon(kind),
                    onSelect: () => { addView(kind) },
                  })),
                  { type: 'sep' },
                  { id: 'ren', label: t('db.renameView'), icon: Pencil, onSelect: () => { setRenamingView({ id: currentView.id, name: currentView.name }) } },
                  {
                    id: 'dup',
                    label: t('db.dupView'),
                    icon: Copy,
                    onSelect: () => {
                      const id = `${currentView.id}-c${Date.now()}`
                      void saveViews([...views, { id, name: `${currentView.name} ${t('menu.copySuffix')}`, kind: currentView.kind }])
                      setActiveViewId(id)
                    },
                  },
                  { id: 'del', label: t('db.delView'), icon: Trash2, danger: true, disabled: views.length < 2, onSelect: () => { setDeletingView(currentView.id) } },
                ]}
              />
            </>
          )}
        </div>

        <span className={css.grow} />

        <Menu
          align="end"
          label={t('db.filter')}
          trigger={p => <Button ref={p.ref} v="ghost" size="sm" icon={ListFilter} onClick={p.onClick}>{nFilters > 0 ? t('db.filterCount', { count: nFilters }) : t('db.filter')}</Button>}
          items={[
            { type: 'label', label: t('db.col.status') },
            ...STATUS_LIST.map(s => ({ id: `fs-${s}`, label: t(`db.status.${s}`), checked: filterStatus.includes(s), onSelect: () => { setFilterStatus(prev => toggleIn(prev, s)) } })),
            { type: 'label', label: t('db.col.owner') },
            ...people.map(p => ({ id: `fo-${p.id}`, label: p.name, checked: filterOwner.includes(p.id), onSelect: () => { setFilterOwner(prev => toggleIn(prev, p.id)) } })),
            ...(nFilters > 0 ? [{ type: 'sep' as const }, { id: 'clr', label: t('db.clearFilters'), onSelect: () => { setFilterStatus([]); setFilterOwner([]) } }] : []),
          ]}
        />

        <Menu
          align="end"
          label={t('db.sort')}
          trigger={p => <Button ref={p.ref} v="ghost" size="sm" icon={ArrowUpDown} onClick={p.onClick}>{sort === null ? t('db.sort') : t('db.sorted')}</Button>}
          items={[
            ...schema.map(col => ({
              id: `s-${col.id}`,
              label: colLabel(col, t),
              checked: sort?.k === col.id,
              onSelect: () => { setSort(prev => prev?.k === col.id ? { k: col.id, dir: (prev.dir * -1) as 1 | -1 } : { k: col.id, dir: 1 }) },
            })),
            ...(sort !== null ? [{ type: 'sep' as const }, { id: 's-clr', label: t('db.clearSort'), onSelect: () => { setSort(null) } }] : []),
          ]}
        />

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
          <IconButton icon={Search} size="xs" label={t('db.search')} onClick={() => { setSearching(true) }} />
        )}

        {!embedded && (
          <Menu
            align="end"
            label={t('db.openIn')}
            trigger={p => <Button ref={p.ref} v="ghost" size="sm" icon={activeMode.icon} onClick={p.onClick}>{`${t('db.openIn')}${activeMode.label}`}<I icon={ChevronDown} size={12} /></Button>}
            items={openModes.map(m => ({ id: m.id, label: m.label, icon: m.icon, checked: openMode === m.id, onSelect: () => { setOpenMode(m.id) } }))}
          />
        )}

        <Menu
          align="end"
          label={t('db.properties')}
          trigger={p => <Button ref={p.ref} v="ghost" size="sm" icon={Eye} onClick={p.onClick}>{t('db.properties')}</Button>}
          items={[
            ...schema.map(col => ({
              id: `prop-${col.id}`,
              label: colLabel(col, t),
              icon: col.show ? Eye : EyeOff,
              checked: col.show,
              disabled: col.locked === true,
              onSelect: () => {
                if (col.locked === true) return
                void saveViews(views, schema.map(s => s.id === col.id ? { ...s, show: !s.show } : s))
              },
            })),
            { type: 'sep' },
            { id: 'add-prop', label: t('db.addProperty'), icon: Plus, onSelect: openAddProp },
          ]}
        />

        {!embedded && (
          <Menu
            align="end"
            label={t('db.more')}
            trigger={p => <IconButton ref={p.ref} icon={MoreHorizontal} size="md" label={t('db.more')} aria-expanded={p.open} onClick={p.onClick} />}
            items={[
              { id: 'exp', label: t('db.exportCsv'), icon: Download, onSelect: () => { exportCsv(shown) } },
              { id: 'imp', label: t('db.importCsv'), icon: Upload, onSelect: openImportDialog },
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

        <Button v="primary" size="sm" icon={Plus} onClick={() => { void addRow() }}>{t('db.new')}</Button>
      </div>

      <div className={css.dbBody}>
        {checked.length > 0 && (
          <div className={css.dbBulk} role="toolbar" aria-label={t('db.bulkActions')}>
            <span className={css.name}>{t('db.selectedCount', { count: checked.length })}</span>
            <span className={css.grow} />
            <Menu
              align="end"
              label={t('db.setStatus')}
              trigger={p => <Button ref={p.ref} v="secondary" size="sm" onClick={p.onClick}>{t('db.setStatus')}</Button>}
              items={STATUS_LIST.map(s => ({
                id: s,
                label: t(`db.status.${s}`),
                onSelect: () => { for (const id of checked) void patchRow(id, { status: s }) },
              }))}
            />
            <Menu
              align="end"
              label={t('db.setOwner')}
              trigger={p => <Button ref={p.ref} v="secondary" size="sm" onClick={p.onClick}>{t('db.setOwner')}</Button>}
              items={people.map(p => ({
                id: p.id,
                label: p.name,
                onSelect: () => { for (const id of checked) void patchRow(id, { owner: p.id }) },
              }))}
            />
            <Button v="secondary" size="sm" icon={Download} onClick={() => { exportCsv(rows.filter(r => checked.includes(r.id))) }}>{t('db.exportSelected')}</Button>
            <Button v="ghost" size="sm" icon={Trash2} onClick={() => { setDeletingRows(checked) }}>{t('db.delete')}</Button>
            <IconButton icon={X} size="xs" label={t('db.clearSelection')} onClick={() => { setChecked([]) }} />
          </div>
        )}

        {rows.length === 0 && showEmptyWhenNoRows ? (
          <EmptyState
            icon={Table2}
            title={t('db.noRowsTitle')}
            desc={t('db.noRowsDesc')}
            action={
              <span className={css.row}>
                <Button v="primary" icon={Plus} onClick={() => { void addRow() }}>{t('db.newRow')}</Button>
                <Button v="secondary" icon={Upload} onClick={openImportDialog}>{t('db.importCsv')}</Button>
              </span>
            }
          />
        ) : shown.length === 0 && showEmptyWhenNoRows ? (
          <EmptyState
            icon={ListFilter}
            title={t('db.noMatchTitle')}
            desc={t('db.noMatchDesc', { count: rows.length })}
            action={<Button v="secondary" onClick={() => { setFilterStatus([]); setFilterOwner([]); setQuery('') }}>{t('db.clearFilters')}</Button>}
          />
        ) : (
          <>
            {currentView.kind === 'table' && (
              <div role="table" aria-label={doc.title} className={css.dbTable}>
                <div role="row" className={`${css.dbRow} ${css.dbHeadRow} ${css.dbGridRow}`} style={{ gridTemplateColumns: tableColumns }}>
                  <span role="columnheader" className={`${css.dbGridCell} ${css.row}`}>
                    <Rows3 size={12} strokeWidth={1.5} />
                    <span className={css.trunc}>{nameCol ? colLabel(nameCol, t) : t('db.col.name')}</span>
                    <span
                      className={css.dbColResize}
                      onMouseDown={(e) => { startResizeCol('name', colWidths.name ?? 240, e) }}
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
                            <I icon={propTypeIcon(col.type)} size={12} />
                            <span className={css.trunc}>{colLabel(col, t)}</span>
                          </button>
                        )}
                        items={colMenuItems(col)}
                      />
                      <span
                        className={css.dbColResize}
                        onMouseDown={(e) => { startResizeCol(col.id, colWidths[col.id] ?? defaultColPx(col), e) }}
                      />
                    </span>
                  ))}
                  <span role="columnheader" className={`${css.dbGridCell} ${css.dbAddPropCell}`}>
                    <IconButton icon={Plus} size="xs" label={t('db.addProperty')} onClick={openAddProp} />
                  </span>
                </div>
                {shown.map((row) => {
                  const isChecked = checked.includes(row.id)
                  return (
                    <div
                      key={row.id}
                      role="row"
                      tabIndex={0}
                      className={`${css.dbRow} ${css.dbGridRow}`}
                      style={{ gridTemplateColumns: tableColumns }}
                      data-sel={rowId === row.id || isChecked || undefined}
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
                        <span className={`${css.grow} ${css.trunc}`} onClick={(e) => { e.stopPropagation() }}>
                          <InlineText
                            value={row.title}
                            onCommit={(next) => { if (next.trim() !== '' && next !== row.title) void patchRow(row.id, { title: next.trim() }) }}
                            ariaLabel={t('db.rowTitle')}
                          />
                        </span>
                        <button
                          type="button"
                          className={css.dbOpenPill}
                          onClick={(e) => { e.stopPropagation(); void openRowPage(row) }}
                        >
                          {t('db.open')}<ChevronRight size={12} strokeWidth={1.75} />
                        </button>
                        <span className={css.dbRowMenu} onClick={(e) => { e.stopPropagation() }}>
                          <Menu
                            align="end"
                            label={t('db.rowActions')}
                            trigger={p => <IconButton ref={p.ref} icon={MoreHorizontal} size="xs" label={t('db.rowActions')} aria-expanded={p.open} onClick={p.onClick} />}
                            items={[
                              { id: 'open-page', label: t('db.openFullPage'), icon: ExternalLink, onSelect: () => { void openRowPage(row) } },
                              { id: 'open-peek', label: t('db.openSide'), icon: PanelRight, onSelect: () => { setRowId(row.id) } },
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
                      <span role="cell" className={css.dbGridCell} />
                    </div>
                  )
                })}
                <button type="button" className={css.dbAddRow} onClick={() => { void addRow() }}>
                  <Plus size={14} />{t('db.newRow')}
                </button>
                <div role="row" className={`${css.dbRow} ${css.dbSummaryRow}`} style={{ gridTemplateColumns: tableColumns }}>
                  <span role="cell" className={css.caption}>
                    {nFilters > 0 || query !== '' ? t('db.rowCountFiltered', { shown: shown.length, total: rows.length }) : t('db.rowCount', { count: rows.length })}
                  </span>
                  {visibleCols.map((col) => {
                    const defaultMode: CalcMode = col.type === 'number' ? 'sum' : col.type === 'checkbox' || col.id === 'status' ? 'percent_checked' : 'count'
                    const mode = colCalcs[col.id] ?? defaultMode
                    const summary = computeColSummary(shown, col, mode)
                    return (
                      <span key={col.id} role="cell" className={css.dbSummaryCell}>
                        <Menu
                          align="start"
                          label={t('db.calc.label')}
                          trigger={p => (
                            <button ref={p.ref} type="button" className={css.dbCalcBtn} onClick={p.onClick}>
                              <span className={css.dim}>{t(`db.calc.${mode}`)}</span>
                              <strong>{summary}</strong>
                            </button>
                          )}
                          items={CALC_MODES.map(m => ({
                            id: `calc-${col.id}-${m}`,
                            label: t(`db.calc.${m}`),
                            checked: mode === m,
                            onSelect: () => { setColCalcs(prev => ({ ...prev, [col.id]: m })) },
                          }))}
                        />
                      </span>
                    )
                  })}
                  <span role="cell" />
                </div>
              </div>
            )}

            {currentView.kind === 'board' && (
              <div className={css.dbBoard}>
                {STATUS_LIST.map((status, statusIdx) => {
                  const colRows = shown.filter(r => r.status === status)
                  return (
                    <div
                      key={status}
                      className={css.dbCol}
                      onDragOver={(e) => { e.preventDefault() }}
                      onDrop={(e) => {
                        e.preventDefault()
                        const droppedId = draggingRowId ?? e.dataTransfer.getData('text/plain')
                        if (droppedId) void patchRow(droppedId, { status })
                        setDraggingRowId(null)
                      }}
                    >
                      <div className={css.dbColHead}>
                        {renderStatusBadge(status)}
                        <span className={css.grow} />
                        <span className={css.caption}>{colRows.length}</span>
                        <IconButton icon={Plus} size="xs" label={t('db.new')} onClick={() => { void addRow({ status }) }} />
                      </div>
                      {colRows.map(row => (
                        <div
                          key={row.id}
                          draggable
                          className={css.dbCard}
                          onDragStart={(e) => { setDraggingRowId(row.id); e.dataTransfer.setData('text/plain', row.id) }}
                          onDragEnd={() => { setDraggingRowId(null) }}
                          onClick={() => { setRowId(row.id) }}
                        >
                          <div className={css.dbCardHead}>
                            <span className={`${css.name} ${css.grow}`}>{row.title}</span>
                            <button
                              type="button"
                              className={css.dbOpenPill}
                              onClick={(e) => { e.stopPropagation(); void openRowPage(row) }}
                            >
                              {t('db.open')}
                            </button>
                          </div>
                          <span className={css.dbCardFoot}>
                            {visibleCols.map(col => renderBoardChip(row, col))}
                          </span>
                          <div className={css.dbCardMove} onClick={(e) => { e.stopPropagation() }}>
                            {statusIdx > 0 && (
                              <button
                                type="button"
                                className={css.dbMoveBtn}
                                aria-label={t('db.movePrev')}
                                onClick={() => {
                                  const prev = STATUS_LIST[statusIdx - 1]
                                  if (prev !== undefined) void patchRow(row.id, { status: prev })
                                }}
                              >
                                <ArrowLeft size={11} />
                              </button>
                            )}
                            {statusIdx < STATUS_LIST.length - 1 && (
                              <button
                                type="button"
                                className={css.dbMoveBtn}
                                aria-label={t('db.moveNext')}
                                onClick={() => {
                                  const next = STATUS_LIST[statusIdx + 1]
                                  if (next !== undefined) void patchRow(row.id, { status: next })
                                }}
                              >
                                <ArrowRight size={11} />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                      <button type="button" className={css.dbAddRow} onClick={() => { void addRow({ status }) }}>
                        <Plus size={13} />{t('db.new')}
                      </button>
                    </div>
                  )
                })}
              </div>
            )}

            {currentView.kind === 'gallery' && (
              <div className={css.dbGallery}>
                {shown.map((row, idx) => {
                  const owner = personOf(people, row.owner)
                  const hue = row.hue ?? ((idx * 57 + 210) % 360)
                  return (
                    <div key={row.id} className={css.dbGCard} onClick={() => { setRowId(row.id) }}>
                      <div
                        className={css.dbGThumb}
                        style={row.cover
                          ? { backgroundImage: `url(${row.cover})`, backgroundSize: 'cover', backgroundPosition: 'center' }
                          : { background: `linear-gradient(135deg, hsla(${hue}, 65%, 55%, 0.24), hsla(${(hue + 40) % 360}, 60%, 45%, 0.12))` }}
                      >
                        <span className={css.dbGIcon}>{row.icon ? docIcon({ kind: 'page', icon: row.icon }, 18) : <FileText size={16} />}</span>
                        <span className={css.grow} />
                        <button
                          type="button"
                          className={css.dbOpenPill}
                          onClick={(e) => { e.stopPropagation(); void openRowPage(row) }}
                        >
                          {t('db.open')}
                        </button>
                      </div>
                      <span className={css.dbGBody}>
                        <span className={`${css.name} ${css.trunc}`}>{row.title}</span>
                        <span className={`${css.caption} ${css.trunc}`}>{row.note ?? (row.area[0] ?? doc.title)}</span>
                        <span className={css.row}>
                          {renderStatusBadge(row.status)}
                          <span className={css.grow} />
                          {personAvatar(owner, 18)}
                        </span>
                      </span>
                    </div>
                  )
                })}
              </div>
            )}

            {currentView.kind === 'list' && <ListDbView {...sharedViewProps} />}
            {currentView.kind === 'feed' && <FeedDbView {...sharedViewProps} />}
            {currentView.kind === 'dashboard' && <DashboardDbView {...sharedViewProps} />}
            {currentView.kind === 'timeline' && <TimelineDbView {...sharedViewProps} />}
            {(currentView.kind === 'chart_bar' || currentView.kind === 'chart_line' || currentView.kind === 'chart_donut') && (
              <ChartDbView {...sharedViewProps} kind={currentView.kind} />
            )}
            {currentView.kind === 'form' && (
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
                  <span className={`${css.name} ${css.grow}`}>
                    {new Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric' }).format(calFirst)}
                  </span>
                  <IconButton icon={ChevronLeft} size="xs" label={t('db.prevMonth')} onClick={() => { setCalMonthOffset(m => m - 1) }} />
                  <Button v="ghost" size="xs" onClick={() => { setCalMonthOffset(0) }}>{t('db.today')}</Button>
                  <IconButton icon={ChevronRight} size="xs" label={t('db.nextMonth')} onClick={() => { setCalMonthOffset(m => m + 1) }} />
                </div>
                <div className={css.dbCalGrid}>
                  {calWeekdays.map((wd, idx) => <div key={idx} className={css.dbCalDow}>{wd}</div>)}
                  {calDays.map((day) => {
                    const iso = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
                    const dayRows = shown.filter(r => r.date === iso)
                    return (
                      <div
                        key={iso}
                        className={css.dbCalCell}
                        data-out={day.getMonth() !== calFirst.getMonth() || undefined}
                        onClick={() => { void addRow({ date: iso }) }}
                      >
                        <div className={css.dbCalDayRow}>
                          <span className={css.dbCalDay}>{day.getDate()}</span>
                          <button
                            type="button"
                            className={css.dbCalAdd}
                            aria-label={`${t('db.newRow')} ${iso}`}
                            onClick={(e) => { e.stopPropagation(); void addRow({ date: iso }) }}
                          >
                            <Plus size={11} />
                          </button>
                        </div>
                        {dayRows.map(r => (
                          <button
                            key={r.id}
                            type="button"
                            className={`${css.dbCalEvent} ${css.trunc}`}
                            onClick={(e) => { e.stopPropagation(); setRowId(r.id) }}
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

      <OverlayPanel open={openMode === 'side' && selectedRow !== null} onClose={() => { setRowId(null) }} dockKey="peek.docs.db" width={400} label={selectedRow?.title ?? doc.title}>
        {selectedRow !== null ? renderRowDetail(selectedRow) : null}
      </OverlayPanel>

      {openMode === 'center' && selectedRow !== null && (
        <Dialog title={selectedRow.title} size="md" onClose={() => { setRowId(null) }} closeLabel={t('close')}>
          {renderRowDetail(selectedRow)}
        </Dialog>
      )}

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
        <Dialog
          title={t('db.importCsv')}
          size="md"
          onClose={() => { setImportOpen(false) }}
          closeLabel={t('close')}
          footer={
            <>
              <Button v="ghost" onClick={() => { setImportOpen(false) }}>{t('cancel')}</Button>
              <Button v="primary" icon={Upload} onClick={() => { void importCsv() }}>{t('db.csvImportAction')}</Button>
            </>
          }
        >
          <QuietArea value={csvDraft} onChange={setCsvDraft} label={t('db.csvPaste')} rows={6} />
        </Dialog>
      )}

      {propertyDialogs}
    </div>
  )
}
