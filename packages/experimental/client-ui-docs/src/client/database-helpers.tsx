/**
 * Notion-grade database engine helpers and configuration dialogs: safe formula evaluator, rollup evaluator,
 * number formatting, option color badges, type-change cell conversion, rich date/time/reminder popover,
 * column configuration dialog, row template editor, and TSV range copy/paste helpers.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/database-helpers
 */

import { useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, Clock, Download, Paperclip, Play, Plus, Trash2, Upload } from 'lucide-react'
import { Button, CATEGORY_HUES, Dialog, MenuSurface, ProgressTrack, QuietField, isComposingKey, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { parseDbNumber, splitList } from './database-csv.ts'
import { EmbeddedDocumentViewer } from './EmbeddedDocumentViewer.tsx'
import type { DocsT } from './locales.ts'
import type {
  DbCellValue, DbPropertyEntity, DbPropertyType, DbRowEntity, DbRowTemplateEntity, DocEntity, DocumentAssetPreview, Person,
} from './types.ts'
import css from './Docs.module.css'

const { Badge, DatePicker, IconButton, Popover, SelectMenu } = kit

/** Supported number display formats stored in `col.format`. */
export const NUMBER_FORMATS = ['plain', 'commas', 'percent', 'dollar', 'yuan', 'euro', 'bar'] as const
export type DbNumberFormat = (typeof NUMBER_FORMATS)[number]

/** Supported date reminder presets stored alongside date metadata. */
export const DATE_REMINDERS = ['none', 'at_time', '15m', '1h', '1d'] as const
export type DbDateReminder = (typeof DATE_REMINDERS)[number]

/** Maximum file size (15 MB) accepted by document and database asset uploads. */
export const MAX_DB_FILE_ASSET_BYTES = 15 * 1024 * 1024

/** Configuration stored as JSON in `col.format` for `rollup` columns. */
export interface DbRollupConfig {
  readonly relationCol: string
  readonly targetProp: string
  readonly agg: 'show_original' | 'count' | 'sum' | 'avg' | 'min' | 'max'
  readonly targetDb?: string
}

/** Parsed item inside a `files` column cell (`row.values[colId]`). */
export interface DbFileEntry {
  readonly raw: string
  readonly name: string
  readonly uri?: string
  readonly size?: number
  readonly mediaType?: string
}

/** Asset upload/fetch methods used by {@link FilesCellEditor}. */
export interface FilesCellAssetBridge {
  uploadDocAsset(input: {
    readonly name: string
    readonly mediaType: string
    readonly dataBase64: string
    readonly docId?: string
  }): Promise<{
    readonly id: string
    readonly name: string
    readonly mediaType: string
    readonly size: number
    readonly uri: string
    readonly dataUrl?: string
  } | null>
  getDocAsset(idOrUri: string, includeData?: boolean, includePreview?: boolean): Promise<{
    readonly id: string
    readonly name: string
    readonly mediaType: string
    readonly size: number
    readonly uri: string
    readonly dataUrl?: string
    readonly preview?: DocumentAssetPreview
  } | null>
  getCachedDocAsset?(idOrUri: string): {
    readonly name: string
    readonly mediaType: string
    readonly size: number
    readonly uri: string
    readonly dataUrl?: string
  } | undefined
  previewDocAsset(idOrUri: string): Promise<DocumentAssetPreview | null>
}

/** Configuration stored as JSON in `col.format` for `button` columns. */
export interface DbButtonConfig {
  readonly label: string
  readonly action: 'set_prop' | 'dup_row' | 'open_page'
  readonly propId?: string
  readonly value?: string
}

/** Metadata stored in `row.values[`${colId}__meta`]` for rich date cells (end date, time, reminder). */
export interface DbDateMeta {
  readonly endDate?: string
  readonly time?: string
  readonly endTime?: string
  readonly reminder?: DbDateReminder
}

/**
 * Parse JSON stored in `col.format` for `rollup` columns.
 * @param raw - stored format string.
 * @param schema - database columns for default selection.
 * @returns normalized rollup config.
 */
export function parseRollupConfig(raw: string | undefined, schema: readonly DbPropertyEntity[]): DbRollupConfig {
  const defaultRel = schema.find(c => c.type === 'relation')?.id ?? ''
  if (!raw) return { relationCol: defaultRel, targetProp: 'title', agg: 'show_original' }
  try {
    const parsed = JSON.parse(raw) as Partial<DbRollupConfig>
    const agg = parsed.agg === 'count' || parsed.agg === 'sum' || parsed.agg === 'avg' || parsed.agg === 'min' || parsed.agg === 'max'
      ? parsed.agg
      : 'show_original'
    return {
      relationCol: typeof parsed.relationCol === 'string' ? parsed.relationCol : defaultRel,
      targetProp: typeof parsed.targetProp === 'string' && parsed.targetProp !== '' ? parsed.targetProp : 'title',
      agg,
      ...(typeof parsed.targetDb === 'string' && parsed.targetDb !== '' ? { targetDb: parsed.targetDb } : {}),
    }
  } catch (err) {
    void err
    return { relationCol: defaultRel, targetProp: 'title', agg: 'show_original' }
  }
}

/**
 * Serialize an uploaded `doc_asset` item for storage in a `files` column cell array.
 * @param asset - uploaded asset descriptor.
 * @returns serialized string entry.
 */
export function serializeDbFileEntry(asset: {
  readonly uri: string
  readonly name: string
  readonly size?: number
  readonly mediaType?: string
}): string {
  return JSON.stringify({
    uri: asset.uri,
    name: asset.name,
    ...(asset.size === undefined ? {} : { size: asset.size }),
    ...(asset.mediaType === undefined ? {} : { mediaType: asset.mediaType }),
  })
}

/**
 * Parse a stored `files` column entry (either an uploaded `doc_asset` JSON/URI or a legacy typed filename).
 * @param raw - stored array item string.
 * @param assets - optional asset cache bridge for bare `orsus://doc_asset/<id>` URIs.
 * @returns structured file entry with human-readable filename.
 */
export function parseDbFileEntry(
  raw: string,
  assets?: Pick<FilesCellAssetBridge, 'getCachedDocAsset'>,
): DbFileEntry {
  const trimmed = raw.trim()
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      if (typeof obj['uri'] === 'string' && obj['uri'].startsWith('orsus://doc_asset/')) {
        const cached = assets?.getCachedDocAsset?.(obj['uri'])
        const name = typeof obj['name'] === 'string' && obj['name'].trim() !== ''
          ? obj['name'].trim()
          : (cached?.name ?? 'File')
        return {
          raw,
          name,
          uri: obj['uri'],
          ...(typeof obj['size'] === 'number' ? { size: obj['size'] } : cached ? { size: cached.size } : {}),
          ...(typeof obj['mediaType'] === 'string' ? { mediaType: obj['mediaType'] } : cached ? { mediaType: cached.mediaType } : {}),
        }
      }
    } catch (err) {
      void err
    }
  }
  if (trimmed.startsWith('orsus://doc_asset/')) {
    const cached = assets?.getCachedDocAsset?.(trimmed)
    return {
      raw,
      name: cached?.name ?? 'File',
      uri: trimmed,
      ...(cached === undefined ? {} : { size: cached.size, mediaType: cached.mediaType }),
    }
  }
  return { raw, name: trimmed }
}

/**
 * Resolve the display title for a `relation` cell target id, returning `deletedPageText` when the
 * target page or database row was trashed or removed so a raw id is never shown.
 * @param targetId - stored relation target id.
 * @param docs - Space documents snapshot.
 * @param deletedPageText - localized `"Deleted page"` / `"已删除页面"` label.
 * @returns resolved human-readable label and whether the target is missing/trashed.
 */
export function resolveRelationLabel(
  targetId: string,
  docs: readonly DocEntity[],
  deletedPageText: string,
): { readonly label: string; readonly deleted: boolean } {
  const id = targetId.trim()
  if (id === '') return { label: '', deleted: false }
  const activeDoc = docs.find(d => d.id === id && d.trashed !== true)
  if (activeDoc !== undefined) return { label: activeDoc.title, deleted: false }
  for (const d of docs) {
    if (d.trashed === true || d.db === undefined) continue
    const matchedRow = d.db.rows.find(r => r.id === id || r.rowPageId === id)
    if (matchedRow !== undefined) {
      if (matchedRow.rowPageId !== undefined) {
        const linked = docs.find(p => p.id === matchedRow.rowPageId)
        if (linked?.trashed === true) return { label: deletedPageText, deleted: true }
      }
      return { label: matchedRow.title, deleted: false }
    }
  }
  return { label: deletedPageText, deleted: true }
}

/**
 * Resolve the related database document(s) for a `relation` column from its `format`, existing row links, or Space databases.
 * @param relCol - relation property definition.
 * @param rows - rows of the current database.
 * @param docs - all Space documents.
 * @param currentDocId - id of the current database document.
 * @returns primary related database (if any) and all active databases in the Space.
 */
export function resolveRelatedDatabases(
  relCol: DbPropertyEntity | undefined,
  rows: readonly DbRowEntity[],
  docs: readonly DocEntity[],
  currentDocId?: string,
): { readonly primaryDb: DocEntity | undefined; readonly activeDbs: readonly DocEntity[] } {
  const activeDbs = docs.filter(d => d.kind === 'db' && d.db !== undefined && d.trashed !== true)
  if (activeDbs.length === 0) return { primaryDb: undefined, activeDbs }
  if (relCol?.format) {
    const pinned = activeDbs.find(d => d.id === relCol.format)
    if (pinned !== undefined) return { primaryDb: pinned, activeDbs }
  }
  if (relCol !== undefined) {
    for (const r of rows) {
      const val = r.values?.[relCol.id]
      const ids = Array.isArray(val) ? val.map(String) : typeof val === 'string' && val.trim() !== '' ? splitList(val) : []
      for (const targetId of ids) {
        const directDb = activeDbs.find(d => d.id === targetId)
        if (directDb !== undefined) return { primaryDb: directDb, activeDbs }
        for (const dbDoc of activeDbs) {
          if (dbDoc.db?.rows.some(sub => sub.id === targetId || sub.rowPageId === targetId)) {
            return { primaryDb: dbDoc, activeDbs }
          }
        }
        const targetPage = docs.find(d => d.id === targetId && d.trashed !== true)
        if (targetPage?.parent) {
          const parentDb = activeDbs.find(d => d.id === targetPage.parent)
          if (parentDb !== undefined) return { primaryDb: parentDb, activeDbs }
        }
      }
    }
  }
  const otherDb = activeDbs.find(d => d.id !== currentDocId)
  return { primaryDb: otherDb ?? activeDbs[0], activeDbs }
}

/**
 * Parse JSON stored in `col.format` for `button` columns.
 * @param raw - stored format string.
 * @param defaultLabel - localized default button label.
 * @returns normalized button config.
 */
export function parseButtonConfig(raw: string | undefined, defaultLabel: string): DbButtonConfig {
  if (!raw) return { label: defaultLabel, action: 'open_page' }
  try {
    const parsed = JSON.parse(raw) as Partial<DbButtonConfig>
    const action = parsed.action === 'set_prop' || parsed.action === 'dup_row' ? parsed.action : 'open_page'
    return {
      label: typeof parsed.label === 'string' && parsed.label.trim() !== '' ? parsed.label.trim() : defaultLabel,
      action,
      ...(typeof parsed.propId === 'string' ? { propId: parsed.propId } : {}),
      ...(typeof parsed.value === 'string' ? { value: parsed.value } : {}),
    }
  } catch (_err) {
    return { label: defaultLabel, action: 'open_page' }
  }
}

/**
 * Parse rich date metadata stored at `row.values[`${colId}__meta`]`.
 * @param row - database row.
 * @param colId - date column id.
 * @returns parsed date metadata.
 */
export function readDateMeta(row: DbRowEntity, colId: string): DbDateMeta {
  const rawMeta = row.values?.[`${colId}__meta`]
  let parsed: DbDateMeta = {}
  if (typeof rawMeta === 'string' && rawMeta.startsWith('{')) {
    try {
      const obj = JSON.parse(rawMeta) as Record<string, unknown>
      parsed = {
        ...(typeof obj['endDate'] === 'string' && obj['endDate'] !== '' ? { endDate: obj['endDate'] } : {}),
        ...(typeof obj['time'] === 'string' && obj['time'] !== '' ? { time: obj['time'] } : {}),
        ...(typeof obj['endTime'] === 'string' && obj['endTime'] !== '' ? { endTime: obj['endTime'] } : {}),
        ...(typeof obj['reminder'] === 'string' && DATE_REMINDERS.includes(obj['reminder'] as DbDateReminder)
          ? { reminder: obj['reminder'] as DbDateReminder }
          : {}),
      }
    } catch (_err) {
      parsed = {}
    }
  }
  if (colId === 'date' && row.endDate && !parsed.endDate) {
    return { ...parsed, endDate: row.endDate }
  }
  return parsed
}

/**
 * Resolve deterministic categorical hue for a select/multi-select/status option.
 * @param col - property column.
 * @param option - option label.
 * @returns token hue name from `CATEGORY_HUES`.
 */
export function optionHue(col: DbPropertyEntity, option: string): string {
  const explicit = col.optionColors?.[option]
  if (explicit !== undefined && (CATEGORY_HUES as readonly string[]).includes(explicit)) return explicit
  let hash = 0
  for (let i = 0; i < option.length; i += 1) hash = ((hash << 5) - hash + option.charCodeAt(i)) | 0
  return CATEGORY_HUES[Math.abs(hash) % CATEGORY_HUES.length] ?? 'indigo'
}

/**
 * Render a colored option pill using `--dsw-cat-*` design tokens.
 * @param props - column and option value.
 * @returns colored option pill element.
 */
export function OptionPill({ col, option }: { readonly col: DbPropertyEntity; readonly option: string }): ReactNode {
  const hue = optionHue(col, option)
  return (
    <span
      className={css.dbOptPill}
      style={{ '--opt-c': `var(--dsw-cat-${hue})` } as CSSProperties}
    >
      <span className={css.dbOptDot} aria-hidden="true" />
      <span className={css.trunc}>{option}</span>
    </span>
  )
}

/**
 * Format a numeric database cell value according to `col.format`.
 * @param num - finite numeric value.
 * @param format - number format identifier.
 * @param lang - active UI locale.
 * @returns formatted text string.
 */
export function formatDbNumberText(num: number, format: string | undefined, lang: string): string {
  const locale = lang.startsWith('zh') ? 'zh-CN' : 'en-US'
  switch (format) {
    case 'commas':
      return new Intl.NumberFormat(locale).format(num)
    case 'percent': {
      const scaled = Math.abs(num) <= 1 && num !== 0 && !Number.isInteger(num) ? num : num / 100
      return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(scaled)
    }
    case 'dollar':
      return new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' }).format(num)
    case 'yuan':
      return new Intl.NumberFormat(locale, { style: 'currency', currency: 'CNY' }).format(num)
    case 'euro':
      return new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(num)
    case 'bar':
      return `${Math.round(num)}%`
    default:
      return String(num)
  }
}

/**
 * Render a numeric cell value, including visual progress bar when `format === 'bar'`.
 * @param num - finite numeric value.
 * @param format - number format identifier.
 * @param lang - active UI locale.
 * @param label - accessible column label.
 * @returns React node for the cell.
 */
export function renderFormattedDbNumber(num: number, format: string | undefined, lang: string, label: string): ReactNode {
  if (format === 'bar') {
    const ratio = Math.max(0, Math.min(1, num > 1 ? num / 100 : num < 0 ? 0 : num))
    const pctText = `${Math.round(ratio * 100)}%`
    return (
      <span className={css.dbNumBarWrap}>
        <ProgressTrack value={ratio} label={label} valueText={pctText} />
        <span className={css.caption}>{pctText}</span>
      </span>
    )
  }
  return <span className={`${css.trunc} ${css.dbNumVal}`}>{formatDbNumberText(num, format, lang)}</span>
}

/**
 * Format a row's unique ID value with optional prefix (`TASK-1` or `1`).
 * @param row - database row.
 * @param rowIndex - 0-based fallback index when `__uid` is absent.
 * @param prefix - optional prefix stored in `col.format`.
 * @returns formatted unique ID string.
 */
export function formatUniqueId(row: DbRowEntity, rowIndex: number, prefix: string | undefined): string {
  const rawSeq = row.uid ?? row.values?.['__uid']
  const seq = typeof rawSeq === 'number' && Number.isFinite(rawSeq) ? Math.trunc(rawSeq) : rowIndex + 1
  const cleanPrefix = (prefix ?? 'ID').trim().replace(/-+$/u, '')
  return cleanPrefix === '' ? String(seq) : `${cleanPrefix}-${seq}`
}

/* ---------- Safe Recursive-Descent Formula Evaluator ---------- */

type FormulaVal = string | number | boolean

interface Tok {
  readonly kind: 'num' | 'str' | 'bool' | 'id' | 'op' | 'punc'
  readonly text: string
}

function tokenizeFormula(src: string): Tok[] {
  const out: Tok[] = []
  let i = 0
  while (i < src.length) {
    const ch = src.charAt(i)
    if (/\s/u.test(ch)) { i += 1; continue }
    if (ch === '"' || ch === "'") {
      const quote = ch
      i += 1
      let buf = ''
      while (i < src.length && src[i] !== quote) {
        if (src[i] === '\\' && i + 1 < src.length) { buf += src.charAt(i + 1); i += 2 }
        else { buf += src.charAt(i); i += 1 }
      }
      i += 1
      out.push({ kind: 'str', text: buf })
      continue
    }
    if (/[0-9]/u.test(ch) || (ch === '.' && /[0-9]/u.test(src.charAt(i + 1)))) {
      const start = i
      while (i < src.length && /[0-9.]/u.test(src.charAt(i))) i += 1
      out.push({ kind: 'num', text: src.slice(start, i) })
      continue
    }
    const two = src.slice(i, i + 2)
    if (two === '==' || two === '!=' || two === '>=' || two === '<=' || two === '&&' || two === '||') {
      out.push({ kind: 'op', text: two })
      i += 2
      continue
    }
    if ('+-*/%><!'.includes(ch)) {
      out.push({ kind: 'op', text: ch })
      i += 1
      continue
    }
    if ('(),'.includes(ch)) {
      out.push({ kind: 'punc', text: ch })
      i += 1
      continue
    }
    if (/[A-Za-z_\u4e00-\u9fff]/u.test(ch)) {
      const start = i
      while (i < src.length && /[A-Za-z0-9_\u4e00-\u9fff]/u.test(src.charAt(i))) i += 1
      const word = src.slice(start, i)
      if (word === 'true' || word === 'false') out.push({ kind: 'bool', text: word })
      else out.push({ kind: 'id', text: word })
      continue
    }
    throw new Error(`Unexpected formula token: ${ch}`)
  }
  return out
}

function truthy(v: FormulaVal): boolean {
  return typeof v === 'boolean' ? v : typeof v === 'number' ? v !== 0 && !Number.isNaN(v) : v !== ''
}

function toNum(v: FormulaVal): number {
  if (typeof v === 'number') return v
  if (typeof v === 'boolean') return v ? 1 : 0
  const parsed = parseDbNumber(v)
  return parsed ?? 0
}

function toNumStrict(v: FormulaVal): number {
  if (typeof v === 'number') return v
  if (typeof v === 'boolean') return v ? 1 : 0
  if (v.trim() === '') return 0
  const parsed = parseDbNumber(v)
  if (parsed === null) throw new Error('Non-numeric formula operand')
  return parsed
}

class FormulaCycleError extends Error {
  constructor() {
    super('Circular formula reference')
  }
}

/** Optional evaluation context for formula and rollup columns. */
export interface DbFormulaOptions {
  readonly docs?: readonly DocEntity[]
  readonly selfColId?: string | undefined
  readonly visiting?: ReadonlySet<string>
  readonly cycleText?: string
  readonly deletedPageText?: string
}

function evaluateDbFormulaRaw(
  expr: string,
  row: DbRowEntity,
  schema: readonly DbPropertyEntity[],
  people: readonly Person[],
  options: DbFormulaOptions | undefined,
): FormulaVal {
  const trimmed = expr.trim()
  if (trimmed === '') return ''
  const baseVisiting = new Set<string>(options?.visiting)
  if (options?.selfColId !== undefined && options.selfColId !== '') {
    baseVisiting.add(options.selfColId)
  }
  const docs = options?.docs ?? []
  const deletedPageText = options?.deletedPageText ?? ''

  const lookupProp = (rawKey: string): FormulaVal => {
    const key = rawKey.trim()
    const lower = key.toLowerCase()
    const col = schema.find(c => c.name.toLowerCase() === lower || c.id.toLowerCase() === lower)
    if (col === undefined) {
      if (lower === 'title' || lower === 'name') return row.title
      if (lower === 'status' && schema.some(c => c.id === 'status')) return row.status
      if (lower === 'risk' && schema.some(c => c.id === 'risk')) return row.risk
      if ((lower === 'date' || lower === 'target') && schema.some(c => c.id === 'date')) return row.date
      if (lower === 'owner' && schema.some(c => c.id === 'owner')) {
        return people.find(p => p.id === row.owner)?.name ?? row.owner
      }
      return ''
    }
    if (col.id === 'name') return row.title
    if (col.type === 'formula') {
      if (baseVisiting.has(col.id)) throw new FormulaCycleError()
      const subExpr = col.format ?? (typeof row.values?.[col.id] === 'string' ? (row.values[col.id] as string) : (col.options?.[0] ?? ''))
      if (subExpr.trim() === '') return ''
      const nextVisiting = new Set(baseVisiting)
      nextVisiting.add(col.id)
      return evaluateDbFormulaRaw(subExpr, row, schema, people, {
        ...options,
        selfColId: col.id,
        visiting: nextVisiting,
      })
    }
    if (col.type === 'rollup') {
      if (baseVisiting.has(col.id)) throw new FormulaCycleError()
      const nextVisiting = new Set(baseVisiting)
      nextVisiting.add(col.id)
      const rolled = evaluateDbRollupInternal(col, row, schema, docs, people, {
        ...options,
        visiting: nextVisiting,
      })
      const cfg = parseRollupConfig(col.format, schema)
      if (cfg.agg !== 'show_original') {
        const num = parseDbNumber(rolled)
        if (num !== null) return num
      } else if (rolled.trim() !== '') {
        const num = parseDbNumber(rolled)
        if (num !== null && String(num) === rolled.trim()) return num
      }
      return rolled
    }
    if (col.id === 'status' && row.values?.['status'] === undefined) return row.status
    if (col.id === 'owner' && row.values?.['owner'] === undefined) return people.find(p => p.id === row.owner)?.name ?? row.owner
    if (col.id === 'date' && row.values?.['date'] === undefined) return row.date
    if (col.id === 'area' && row.values?.['area'] === undefined) return row.area.join(', ')
    if (col.id === 'risk' && row.values?.['risk'] === undefined) return row.risk
    const val = row.values?.[col.id]
    if (val === undefined) return col.type === 'number' ? 0 : col.type === 'checkbox' ? false : ''
    if (col.type === 'relation') {
      const ids = Array.isArray(val) ? val.map(String) : typeof val === 'string' && val.trim() !== '' ? splitList(val) : []
      return ids.map(id => resolveRelationLabel(id, docs, deletedPageText).label).filter(Boolean).join(', ')
    }
    if (col.type === 'files') {
      const items = Array.isArray(val) ? val.map(String) : typeof val === 'string' && val.trim() !== '' ? [val] : []
      return items.map(item => parseDbFileEntry(item).name).filter(Boolean).join(', ')
    }
    if (typeof val === 'object') return val.join(', ')
    if (col.type === 'person' && typeof val === 'string') {
      return people.find(p => p.id === val)?.name ?? val
    }
    return val
  }

  const replacedBraces = trimmed.replace(/\{([^}]+)\}/gu, (_m, inner: string) => {
    const escaped = inner.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
    return `prop("${escaped}")`
  })

  try {
    const tokens = tokenizeFormula(replacedBraces)
    if (tokens.length === 0) return ''
    let pos = 0
    const peek = (): Tok | undefined => tokens[pos]
    const next = (): Tok | undefined => tokens[pos++]
    /** Take the next token when it is one of these operators. */
    const takeOp = (...ops: readonly string[]): string | undefined => {
      const tok = peek()
      if (tok?.kind !== 'op' || !ops.includes(tok.text)) return undefined
      pos += 1
      return tok.text
    }
    const atPunc = (text: string): boolean => { const tok = peek(); return tok?.kind === 'punc' && tok.text === text }

    const parseExpr = (): FormulaVal => parseOr()
    const parseOr = (): FormulaVal => {
      let left = parseAnd()
      while (peek()?.kind === 'op' && peek()?.text === '||') {
        next()
        const right = parseAnd()
        left = truthy(left) || truthy(right)
      }
      return left
    }
    const parseAnd = (): FormulaVal => {
      let left = parseCmp()
      while (peek()?.kind === 'op' && peek()?.text === '&&') {
        next()
        const right = parseCmp()
        left = truthy(left) && truthy(right)
      }
      return left
    }
    const parseCmp = (): FormulaVal => {
      let left = parseAdd()
      for (let op = takeOp('==', '!=', '>', '>=', '<', '<='); op !== undefined; op = takeOp('==', '!=', '>', '>=', '<', '<=')) {
        const right = parseAdd()
        if (op === '==') left = String(left) === String(right)
        else if (op === '!=') left = String(left) !== String(right)
        else {
          const ln = typeof left === 'number' ? left : parseDbNumber(String(left))
          const rn = typeof right === 'number' ? right : parseDbNumber(String(right))
          if (ln !== null && rn !== null) {
            left = op === '>' ? ln > rn : op === '>=' ? ln >= rn : op === '<' ? ln < rn : ln <= rn
          } else {
            const c = String(left).localeCompare(String(right))
            left = op === '>' ? c > 0 : op === '>=' ? c >= 0 : op === '<' ? c < 0 : c <= 0
          }
        }
      }
      return left
    }
    const parseAdd = (): FormulaVal => {
      let left = parseMul()
      for (let op = takeOp('+', '-'); op !== undefined; op = takeOp('+', '-')) {
        const right = parseMul()
        if (op === '+' && (typeof left === 'string' || typeof right === 'string')) {
          const ln = typeof left === 'number' ? left : parseDbNumber(String(left))
          const rn = typeof right === 'number' ? right : parseDbNumber(String(right))
          if (typeof left === 'number' && rn !== null) left = left + rn
          else if (typeof right === 'number' && ln !== null) left = ln + right
          else left = `${String(left)}${String(right)}`
        } else {
          left = op === '+' ? toNumStrict(left) + toNumStrict(right) : toNumStrict(left) - toNumStrict(right)
        }
      }
      return left
    }
    const parseMul = (): FormulaVal => {
      let left = parseUnary()
      for (let op = takeOp('*', '/', '%'); op !== undefined; op = takeOp('*', '/', '%')) {
        const right = parseUnary()
        const ln = toNumStrict(left)
        const rn = toNumStrict(right)
        if (op === '*') left = ln * rn
        else if (op === '/') left = rn === 0 ? 0 : Math.round((ln / rn) * 10000) / 10000
        else left = rn === 0 ? 0 : ln % rn
      }
      return left
    }
    const parseUnary = (): FormulaVal => {
      const op = takeOp('-', '!', '+')
      if (op !== undefined) {
        const val = parseUnary()
        if (op === '-') return -toNumStrict(val)
        if (op === '!') return !truthy(val)
        return toNumStrict(val)
      }
      return parsePrimary()
    }
    const parsePrimary = (): FormulaVal => {
      const tok = next()
      if (!tok) throw new Error('Unexpected end of formula')
      if (tok.kind === 'num') return Number(tok.text)
      if (tok.kind === 'str') return tok.text
      if (tok.kind === 'bool') return tok.text === 'true'
      if (tok.kind === 'punc' && tok.text === '(') {
        const val = parseExpr()
        if (!atPunc(')')) throw new Error('Unclosed group')
        next()
        return val
      }
      if (tok.kind === 'id') {
        if (atPunc('(')) {
          next()
          const args: FormulaVal[] = []
          if (!atPunc(')')) {
            args.push(parseExpr())
            while (atPunc(',')) {
              next()
              args.push(parseExpr())
            }
          }
          if (atPunc(')')) next()
          const fn = tok.text.toLowerCase()
          if (fn === 'prop') return lookupProp(String(args[0] ?? ''))
          if (fn === 'if') return truthy(args[0] ?? false) ? (args[1] ?? '') : (args[2] ?? '')
          if (fn === 'concat') return args.map(a => String(a)).join('')
          if (fn === 'upper') return String(args[0] ?? '').toUpperCase()
          if (fn === 'lower') return String(args[0] ?? '').toLowerCase()
          if (fn === 'round') {
            const digits = args[1] !== undefined ? Math.max(0, Math.min(8, Math.trunc(toNum(args[1])))) : 0
            const factor = 10 ** digits
            return Math.round(toNum(args[0] ?? 0) * factor) / factor
          }
          if (fn === 'floor') return Math.floor(toNum(args[0] ?? 0))
          if (fn === 'ceil') return Math.ceil(toNum(args[0] ?? 0))
          if (fn === 'abs') return Math.abs(toNum(args[0] ?? 0))
          if (fn === 'min') return args.length === 0 ? 0 : Math.min(...args.map(toNum))
          if (fn === 'max') return args.length === 0 ? 0 : Math.max(...args.map(toNum))
          if (fn === 'len' || fn === 'length') return String(args[0] ?? '').length
          if (fn === 'empty') return String(args[0] ?? '').trim() === ''
          return ''
        }
        const word = tok.text.toLowerCase()
        if (!['title', 'name'].includes(word) && !schema.some(c => c.name.toLowerCase() === word || c.id.toLowerCase() === word)) {
          throw new Error(`Unknown formula column: ${tok.text}`)
        }
        return lookupProp(tok.text)
      }
      throw new Error('Unexpected primary token')
    }

    const result = parseExpr()
    if (pos < tokens.length) {
      return trimmed.replace(/\{([^}]+)\}/gu, (_m, inner: string) => String(lookupProp(inner)))
    }
    return result
  } catch (err) {
    if (err instanceof FormulaCycleError) throw err
    return trimmed.replace(/\{([^}]+)\}/gu, (_m, inner: string) => String(lookupProp(inner)))
  }
}

/**
 * Evaluate a database formula expression against `row` and `schema`.
 * Supports `{Column}` / `prop("Column")` references (including other `formula` and `rollup` columns with
 * cycle detection), arithmetic `+ - * / %`, comparisons, booleans, and functions `if`, `concat`, `upper`,
 * `lower`, `round`, `floor`, `ceil`, `abs`, `min`, `max`, `len`, `empty`.
 * @param expr - formula expression string.
 * @param row - target database row.
 * @param schema - database columns.
 * @param people - Space members/agents for resolving person display names.
 * @param options - optional Space docs, owning column id, and localized cycle/deleted-page messages.
 * @returns evaluated string representation for display and summary calculations.
 */
export function evaluateDbFormula(
  expr: string,
  row: DbRowEntity,
  schema: readonly DbPropertyEntity[],
  people: readonly Person[] = [],
  options?: DbFormulaOptions,
): string {
  try {
    return String(evaluateDbFormulaRaw(expr, row, schema, people, options))
  } catch (err) {
    if (err instanceof FormulaCycleError) {
      return options?.cycleText ?? ''
    }
    return ''
  }
}

function readRowPropForRollup(
  subRow: DbRowEntity,
  subSchema: readonly DbPropertyEntity[],
  targetProp: string,
  docs: readonly DocEntity[],
  people: readonly Person[],
  options: DbFormulaOptions | undefined,
): string | undefined {
  const lower = targetProp.toLowerCase()
  if (lower === 'title' || lower === 'name') return subRow.title
  const subCol = subSchema.find(c => c.id === targetProp || c.name.toLowerCase() === lower)
  if (subCol !== undefined) {
    if (subCol.id === 'name') return subRow.title
    if (subCol.type === 'formula') {
      const subExpr = subCol.format ?? (typeof subRow.values?.[subCol.id] === 'string' ? (subRow.values[subCol.id] as string) : (subCol.options?.[0] ?? ''))
      if (subExpr.trim() === '') return undefined
      const v = evaluateDbFormulaRaw(subExpr, subRow, subSchema, people, {
        ...options,
        docs,
        selfColId: undefined,
      })
      return String(v)
    }
    if (subCol.type === 'rollup') {
      return evaluateDbRollupInternal(subCol, subRow, subSchema, docs, people, options)
    }
    if (subCol.id === 'status' && subRow.values?.['status'] === undefined) return subRow.status
    if (subCol.id === 'owner' && subRow.values?.['owner'] === undefined) return people.find(p => p.id === subRow.owner)?.name ?? subRow.owner
    if (subCol.id === 'date' && subRow.values?.['date'] === undefined) return subRow.date
    if (subCol.id === 'area' && subRow.values?.['area'] === undefined) return subRow.area.join(', ')
    if (subCol.id === 'risk' && subRow.values?.['risk'] === undefined) return subRow.risk
    const val = subRow.values?.[subCol.id]
    if (val === undefined) return undefined
    if (subCol.type === 'person' && typeof val === 'string') return people.find(p => p.id === val)?.name ?? val
    if (subCol.type === 'relation') {
      const ids = Array.isArray(val) ? val.map(String) : typeof val === 'string' && val.trim() !== '' ? splitList(val) : []
      return ids.map(id => resolveRelationLabel(id, docs, options?.deletedPageText ?? '').label).filter(Boolean).join(', ')
    }
    if (subCol.type === 'files') {
      const items = Array.isArray(val) ? val.map(String) : typeof val === 'string' ? [val] : []
      return items.map(item => parseDbFileEntry(item).name).filter(Boolean).join(', ')
    }
    return Array.isArray(val) ? val.join(', ') : String(val)
  }
  if (lower === 'status') return subRow.status
  if (lower === 'owner') return people.find(p => p.id === subRow.owner)?.name ?? subRow.owner
  if (lower === 'date') return subRow.date
  if (lower === 'risk') return subRow.risk
  const fallback = subRow.values?.[targetProp]
  if (fallback === undefined) return undefined
  return Array.isArray(fallback) ? fallback.join(', ') : String(fallback)
}

function evaluateDbRollupInternal(
  col: DbPropertyEntity,
  row: DbRowEntity,
  schema: readonly DbPropertyEntity[],
  docs: readonly DocEntity[],
  people: readonly Person[],
  options: DbFormulaOptions | undefined,
): string {
  const direct = row.values?.[col.id]
  if (!col.format && direct !== undefined && String(direct).trim() !== '') return String(direct)
  const cfg = parseRollupConfig(col.format, schema)
  if (cfg.relationCol === '') return direct !== undefined ? String(direct) : ''
  const rawRel = row.values?.[cfg.relationCol]
  const relIds = Array.isArray(rawRel)
    ? rawRel.map(String).filter(Boolean)
    : typeof rawRel === 'string' && rawRel.trim() !== ''
      ? splitList(rawRel)
      : []
  if (relIds.length === 0) return cfg.agg === 'count' ? '0' : ''

  const extracted: string[] = []
  let liveTargetCount = 0
  for (const targetId of relIds) {
    // 1. Check if targetId refers to a row (by row.id or row.rowPageId) in an active database first,
    // so rows opened as child pages resolve their full database row values rather than only page title.
    let matchedInDb = false
    for (const d of docs) {
      if (!d.db || d.trashed === true) continue
      if (cfg.targetDb !== undefined && cfg.targetDb !== '' && d.id !== cfg.targetDb) continue
      const matchedRow = d.db.rows.find(r => r.id === targetId || r.rowPageId === targetId)
      if (!matchedRow) continue
      if (matchedRow.rowPageId !== undefined) {
        const linked = docs.find(p => p.id === matchedRow.rowPageId)
        if (linked?.trashed === true) continue
      }
      matchedInDb = true
      liveTargetCount += 1
      const val = readRowPropForRollup(matchedRow, d.db.schema, cfg.targetProp, docs, people, options)
      if (val !== undefined && val !== '') extracted.push(val)
      break
    }
    if (matchedInDb) continue

    // 2. Otherwise check if targetId refers to an active database or page document directly.
    const doc = docs.find(d => d.id === targetId && d.trashed !== true)
    if (doc !== undefined) {
      liveTargetCount += 1
      if (doc.db && doc.db.rows.length > 0 && cfg.targetProp !== 'title') {
        for (const subRow of doc.db.rows) {
          if (subRow.rowPageId !== undefined) {
            const linked = docs.find(p => p.id === subRow.rowPageId)
            if (linked?.trashed === true) continue
          }
          const val = readRowPropForRollup(subRow, doc.db.schema, cfg.targetProp, docs, people, options)
          if (val !== undefined && val !== '') extracted.push(val)
        }
      } else if (cfg.targetProp === 'title' || cfg.targetProp === 'name') {
        extracted.push(doc.title)
      } else if (cfg.targetProp === 'status' && doc.status) {
        extracted.push(doc.status)
      } else if (cfg.targetProp === 'owner' && doc.owner) {
        extracted.push(people.find(p => p.id === doc.owner)?.name ?? doc.owner)
      }
    }
  }

  if (cfg.agg === 'count') return String(extracted.length > 0 ? extracted.length : liveTargetCount)
  if (cfg.agg === 'show_original') return extracted.join(', ')
  const nums = extracted.map(s => parseDbNumber(s)).filter((n): n is number => n !== null)
  if (nums.length === 0) return '0'
  if (cfg.agg === 'sum') return String(Math.round(nums.reduce((a, b) => a + b, 0) * 100) / 100)
  if (cfg.agg === 'avg') return String(Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100)
  if (cfg.agg === 'min') return String(Math.min(...nums))
  return String(Math.max(...nums))
}

/**
 * Evaluate a `rollup` column against related Space pages/databases.
 * @param col - rollup property definition.
 * @param row - current database row.
 * @param schema - current database schema.
 * @param docs - all Space documents.
 * @param people - Space members/agents for resolving person display names.
 * @param options - optional formula cycle tracking and localized messages.
 * @returns computed rollup string.
 */
export function evaluateDbRollup(
  col: DbPropertyEntity,
  row: DbRowEntity,
  schema: readonly DbPropertyEntity[],
  docs: readonly DocEntity[],
  people: readonly Person[] = [],
  options?: DbFormulaOptions,
): string {
  try {
    return evaluateDbRollupInternal(col, row, schema, docs, people, options)
  } catch (err) {
    if (err instanceof FormulaCycleError) {
      return options?.cycleText ?? ''
    }
    return ''
  }
}

/**
 * Parse and validate a year-first calendar date (`YYYY-MM-DD`, `YYYY/M/D`, `YYYY.M.D`, `YYYY年M月D日`, or ISO timestamp)
 * into canonical `YYYY-MM-DD`, returning `null` if the string is not a valid calendar date.
 * @param raw - input text.
 * @returns canonical `YYYY-MM-DD` string, or `null` if invalid.
 */
export function parseValidDbDate(raw: string): string | null {
  const trimmed = raw.trim()
  if (trimmed === '') return null
  const match = /^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?:\s*日|\s*T.*)?$/u.exec(trimmed)
  if (match === null) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const check = new Date(Date.UTC(year, month - 1, day))
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** Optional lookup context for cell type conversion. */
export interface CellTypeConversionContext {
  readonly fromType?: DbPropertyType
  readonly people?: readonly Person[]
  readonly docs?: readonly DocEntity[]
  readonly deletedPageText?: string
}

/**
 * Compute the converted cell value when a column changes to `nextType`, reporting whether any stored
 * non-empty value will be cleared or truncated.
 * @param current - existing cell value.
 * @param nextType - target column property type.
 * @param context - optional source type and Space lookups for people/relations/files.
 * @returns converted value (or `null` to clear) and `losesData` flag.
 */
export function planCellTypeConversion(
  current: DbCellValue | undefined,
  nextType: DbPropertyType,
  context?: CellTypeConversionContext,
): { readonly value: DbCellValue | null; readonly losesData: boolean } {
  if (current === undefined || current === '' || (Array.isArray(current) && current.length === 0)) {
    return { value: null, losesData: false }
  }
  const fromType = context?.fromType
  const readableItems = (arr: readonly string[]): string[] =>
    arr
      .map((item) => {
        if (fromType === 'files') return parseDbFileEntry(item).name
        if (fromType === 'relation' && context?.docs !== undefined) {
          return resolveRelationLabel(item, context.docs, context.deletedPageText ?? '').label
        }
        if (fromType === 'person' && context?.people !== undefined) {
          return context.people.find(p => p.id === item)?.name ?? item
        }
        return item.trim()
      })
      .filter(Boolean)

  const asText = Array.isArray(current)
    ? readableItems(current.map(String)).join(', ')
    : fromType === 'files' && typeof current === 'string'
      ? parseDbFileEntry(current).name
      : fromType === 'relation' && typeof current === 'string' && context?.docs !== undefined
        ? resolveRelationLabel(current, context.docs, context.deletedPageText ?? '').label
        : fromType === 'person' && typeof current === 'string' && context?.people !== undefined
          ? (context.people.find(p => p.id === current)?.name ?? current)
          : String(current)

  switch (nextType) {
    case 'number': {
      if (typeof current === 'number' && Number.isFinite(current)) return { value: current, losesData: false }
      if (typeof current === 'boolean') return { value: current ? 1 : 0, losesData: false }
      const parsed = parseDbNumber(asText)
      return parsed !== null
        ? { value: parsed, losesData: false }
        : { value: null, losesData: asText.trim() !== '' }
    }
    case 'date': {
      if (typeof current === 'number' || typeof current === 'boolean') {
        return { value: null, losesData: current !== false }
      }
      const iso = parseValidDbDate(asText)
      return iso !== null
        ? { value: iso, losesData: false }
        : { value: null, losesData: asText.trim() !== '' }
    }
    case 'checkbox': {
      if (typeof current === 'boolean') return { value: current, losesData: false }
      if (typeof current === 'number') return { value: current !== 0, losesData: false }
      const trimmed = asText.trim()
      if (/^(true|yes|1|done|checked|是|✓)$/iu.test(trimmed)) return { value: true, losesData: false }
      if (/^(false|no|0|unchecked|否)$/iu.test(trimmed)) return { value: false, losesData: false }
      return { value: null, losesData: trimmed !== '' }
    }
    case 'multi':
    case 'multi_select': {
      if (Array.isArray(current)) {
        const items = readableItems(current.map(String))
        return { value: items.length === 0 ? null : items, losesData: false }
      }
      if (fromType === 'select' || fromType === 'status') {
        const trimmed = asText.trim()
        return { value: trimmed === '' ? null : [trimmed], losesData: false }
      }
      const items = splitList(asText)
      return { value: items.length === 0 ? null : items, losesData: false }
    }
    case 'files': {
      if (Array.isArray(current)) {
        const items = current.map(String).filter(s => s.trim() !== '')
        return { value: items.length === 0 ? null : items, losesData: false }
      }
      const items = splitList(asText)
      return { value: items.length === 0 ? null : items, losesData: false }
    }
    case 'select':
    case 'status': {
      if (Array.isArray(current)) {
        const items = readableItems(current.map(String))
        if (items.length === 0) return { value: null, losesData: false }
        return { value: items[0] ?? null, losesData: items.length > 1 }
      }
      const trimmed = asText.trim()
      return { value: trimmed === '' ? null : trimmed, losesData: false }
    }
    case 'person': {
      const trimmed = asText.trim()
      if (trimmed === '') return { value: null, losesData: false }
      if (context?.people === undefined) return { value: trimmed, losesData: false }
      const match = context.people.find(p => p.id === trimmed || p.name.trim().toLowerCase() === trimmed.toLowerCase())
      return match !== undefined
        ? { value: match.id, losesData: false }
        : { value: null, losesData: true }
    }
    case 'relation': {
      const trimmed = asText.trim()
      if (trimmed === '') return { value: null, losesData: false }
      if (context?.docs === undefined) return { value: trimmed, losesData: false }
      const activeDocs = context.docs.filter(d => d.trashed !== true)
      const match = activeDocs.find(d => d.id === trimmed || d.title.trim().toLowerCase() === trimmed.toLowerCase())
      return match !== undefined
        ? { value: match.id, losesData: false }
        : { value: null, losesData: true }
    }
    case 'created_time':
    case 'last_edited_time':
    case 'created_by':
    case 'last_edited_by':
    case 'unique_id':
    case 'button':
    case 'formula':
    case 'rollup':
      return { value: null, losesData: current !== false }
    default: {
      const trimmed = asText.trim()
      return { value: trimmed === '' ? null : trimmed, losesData: false }
    }
  }
}

/**
 * Convert an existing cell value when a column changes to `nextType`.
 * @param current - existing cell value.
 * @param nextType - target column property type.
 * @param context - optional source type and Space lookups for people/relations/files.
 * @returns converted cell value, or `null` to clear incompatible empty state.
 */
export function convertCellForTypeChange(
  current: DbCellValue | undefined,
  nextType: DbPropertyType,
  context?: CellTypeConversionContext,
): DbCellValue | null {
  return planCellTypeConversion(current, nextType, context).value
}

/* ---------- TSV Range Copy / Paste Helpers ---------- */

/**
 * Serialize a 2D array of cell texts into clipboard-safe TSV.
 * @param grid - rows of column cell strings.
 * @returns tab-separated text.
 */
export function serializeCellsToTsv(grid: readonly (readonly string[])[]): string {
  return grid
    .map(row => row.map(cell => cell.replace(/[\t\r\n]+/gu, ' ').trim()).join('\t'))
    .join('\n')
}

/**
 * Parse clipboard TSV text into a 2D grid of cell strings.
 * @param text - clipboard plain text.
 * @returns non-empty 2D array of trimmed cell values.
 */
export function parseTsvCells(text: string): string[][] {
  const normalized = text.replace(/\r\n/gu, '\n').replace(/\r/gu, '\n')
  const lines = normalized.endsWith('\n') ? normalized.slice(0, -1).split('\n') : normalized.split('\n')
  return lines.filter(line => line.length > 0).map(line => line.split('\t'))
}

/* ---------- Rich Date Cell Popover ---------- */

/**
 * Date cell editor: a month calendar for the start date, an optional end date and an optional time.
 * A stored reminder is kept as it is.
 * @param props - current date values, display trigger node, and save callback.
 * @returns trigger button and portalled date popover.
 */
export function DateCellEditor({
  t,
  label,
  locale,
  startDate,
  meta,
  display,
  onSave,
}: {
  readonly t: DocsT
  readonly label: string
  readonly locale: string
  readonly startDate: string
  readonly meta: DbDateMeta
  readonly display: ReactNode
  readonly onSave: (nextDate: string, nextMeta: DbDateMeta | null) => void
}): ReactNode {
  const anchorRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [end, setEnd] = useState<'start' | 'end'>('start')

  const dayText = (iso: string): string => iso === ''
    ? t('prop.empty')
    : new Date(`${iso}T00:00:00`).toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' })

  const save = (date: string, next: DbDateMeta): void => {
    onSave(date, date === '' || Object.values(next).every(v => v === undefined) ? null : next)
  }

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={css.dbTagTrigger}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); setEnd('start'); setOpen(!open) }}
      >
        {display}
        {meta.time && <span className={css.caption}>{meta.time}</span>}
      </button>
      {open && (
        <Popover anchor={anchorRef} open onClose={() => { setOpen(false) }} align="start" width={268} label={label}>
          <MenuSurface compact>
            <div className={css.dbDatePop} onClick={(e) => { e.stopPropagation() }} onMouseDown={(e) => { e.stopPropagation() }}>
              {meta.endDate !== undefined && (
                <div className={css.dbDateRow}>
                  <Button variant="ghost" size="xs" aria-pressed={end === 'start'} onClick={() => { setEnd('start') }}>{dayText(startDate)}</Button>
                  <Button variant="ghost" size="xs" aria-pressed={end === 'end'} aria-label={t('db.col.endDate')} onClick={() => { setEnd('end') }}>{dayText(meta.endDate)}</Button>
                </div>
              )}
              <DatePicker
                key={end}
                locale={locale}
                value={(end === 'end' ? meta.endDate : startDate) || null}
                onPick={(picked) => {
                  if (end === 'end' && meta.endDate !== undefined) save(startDate, { ...meta, endDate: picked })
                  else save(picked, meta)
                  if (meta.endDate === undefined) setOpen(false)
                }}
              />
              {startDate !== '' && (
                <>
                  <label className={css.dbDateToggle}>
                    <span>{t('db.date.includeEnd')}</span>
                    <input
                      type="checkbox"
                      checked={meta.endDate !== undefined}
                      onChange={(e) => {
                        setEnd(e.target.checked ? 'end' : 'start')
                        const { endDate: _end, ...rest } = meta
                        save(startDate, e.target.checked ? { ...rest, endDate: startDate } : rest)
                      }}
                    />
                  </label>
                  <label className={css.dbDateToggle}>
                    <span>{t('db.date.includeTime')}</span>
                    <input
                      type="checkbox"
                      checked={meta.time !== undefined}
                      onChange={(e) => {
                        const { time: _time, ...rest } = meta
                        save(startDate, e.target.checked ? { ...rest, time: '09:00' } : rest)
                      }}
                    />
                  </label>
                  {meta.time !== undefined && (
                    <div className={css.dbDateRow}>
                      <Clock size={14} className={css.dim} />
                      <input
                        type="time"
                        className={css.dbRuleInput}
                        aria-label={t('db.date.includeTime')}
                        value={meta.time}
                        onChange={(e) => { if (e.target.value !== '') save(startDate, { ...meta, time: e.target.value }) }}
                      />
                    </div>
                  )}
                  <Button variant="ghost" size="xs" onClick={() => { save('', {}); setOpen(false) }}>
                    {t('db.date.clear')}
                  </Button>
                </>
              )}
            </div>
          </MenuSurface>
        </Popover>
      )}
    </>
  )
}

/* ---------- Column Configuration Dialog (Options / Formula / Relation / Rollup / Unique ID / Button) ---------- */

/**
 * Configuration modal for a column's options & colors (`select`, `multi_select`, `status`),
 * `formula` expression, `relation` target database, `rollup` aggregation, `unique_id` prefix, or `button` automation.
 * @param props - target column, schema, Space docs/rows/people, and save/close handlers.
 * @returns configuration dialog element.
 */
export function ColumnConfigModal({
  t,
  col,
  schema,
  sampleRow,
  people,
  docs = [],
  rows = [],
  docId,
  initialOptions,
  onSave,
  onClose,
}: {
  readonly t: DocsT
  readonly col: DbPropertyEntity
  readonly schema: readonly DbPropertyEntity[]
  readonly sampleRow: DbRowEntity | undefined
  readonly people: readonly Person[]
  readonly docs?: readonly DocEntity[]
  readonly rows?: readonly DbRowEntity[]
  readonly docId?: string
  readonly initialOptions: readonly string[]
  readonly onSave: (
    nextCol: DbPropertyEntity,
    renamedOptions?: ReadonlyArray<{ readonly from: string; readonly to: string }>,
  ) => void
  readonly onClose: () => void
}): ReactNode {
  const isOptions = col.type === 'select' || col.type === 'multi' || col.type === 'multi_select' || col.type === 'status'
  const [opts, setOpts] = useState<{ readonly orig: string; readonly name: string; readonly hue: string }[]>(() =>
    initialOptions.map(opt => ({ orig: opt, name: opt, hue: optionHue(col, opt) })),
  )
  const [newOpt, setNewOpt] = useState('')
  const [formulaDraft, setFormulaDraft] = useState(col.format ?? col.options?.[0] ?? '')
  const [relTargetDb, setRelTargetDb] = useState(col.format ?? '')
  const [rollupCfg, setRollupCfg] = useState<DbRollupConfig>(() => parseRollupConfig(col.format, schema))
  const [uidPrefix, setUidPrefix] = useState(col.format ?? 'ID')
  const [btnCfg, setBtnCfg] = useState<DbButtonConfig>(() => parseButtonConfig(col.format, t('db.btn.runDefault')))

  const activeRelCol = schema.find(c => c.id === rollupCfg.relationCol)
  const { primaryDb: inferredRelDb, activeDbs } = resolveRelatedDatabases(activeRelCol, rows, docs, docId)
  const selectedRelDb = (rollupCfg.targetDb ? activeDbs.find(d => d.id === rollupCfg.targetDb) : undefined) ?? inferredRelDb
  const relatedDbColumns: readonly { readonly id: string; readonly label: string }[] = selectedRelDb?.db?.schema.length
    ? selectedRelDb.db.schema.map(c => ({ id: c.id, label: c.name }))
    : [
      { id: 'title', label: t('db.col.name') },
      { id: 'status', label: t('db.col.status') },
      { id: 'owner', label: t('db.col.owner') },
    ]
  const resolvedRollupTarget = (() => {
    if (relatedDbColumns.some(opt => opt.id === rollupCfg.targetProp)) return rollupCfg.targetProp
    if (rollupCfg.targetProp === 'title' && relatedDbColumns.some(opt => opt.id === 'name')) return 'name'
    const byName = relatedDbColumns.find(opt => opt.label.toLowerCase() === rollupCfg.targetProp.toLowerCase())
    if (byName !== undefined) return byName.id
    return relatedDbColumns[0]?.id ?? 'title'
  })()

  const enterAdds = (e: KeyboardEvent): void => {
    if (e.key !== 'Enter' || isComposingKey(e)) return
    e.preventDefault()
    addOpt()
  }

  const addOpt = (): void => {
    const trimmed = newOpt.trim()
    if (trimmed === '' || opts.some(o => o.name.toLowerCase() === trimmed.toLowerCase())) return
    const hue = CATEGORY_HUES[opts.length % CATEGORY_HUES.length] ?? 'indigo'
    setOpts([...opts, { orig: trimmed, name: trimmed, hue }])
    setNewOpt('')
  }

  const moveOpt = (idx: number, step: -1 | 1): void => {
    const target = idx + step
    const moved = opts[idx]
    const other = opts[target]
    if (moved === undefined || other === undefined) return
    setOpts(opts.with(idx, other).with(target, moved))
  }

  const save = (): void => {
    if (isOptions) {
      const cleaned = opts.filter(o => o.name.trim() !== '')
      const optionNames = cleaned.map(o => o.name.trim())
      const optionColors = Object.fromEntries(cleaned.map(o => [o.name.trim(), o.hue]))
      // A removed option is taken out of the rows that hold it, written as a rename to nothing.
      const renames = [
        ...cleaned.filter(o => o.orig !== o.name.trim()).map(o => ({ from: o.orig, to: o.name.trim() })),
        ...initialOptions.filter(opt => !cleaned.some(o => o.orig === opt || o.name.trim() === opt)).map(opt => ({ from: opt, to: '' })),
      ]
      onSave({ ...col, options: optionNames, optionColors }, renames)
      return
    }
    if (col.type === 'formula') {
      const { format: _format, ...plain } = col
      // Without a column formula, each row keeps showing what it stores.
      onSave(formulaDraft.trim() === '' ? plain : { ...col, format: formulaDraft.trim() })
      return
    }
    if (col.type === 'relation') {
      const { format: _format, ...plain } = col
      onSave(relTargetDb === '' ? plain : { ...col, format: relTargetDb })
      return
    }
    if (col.type === 'rollup') {
      const nextCfg: DbRollupConfig = {
        ...rollupCfg,
        targetProp: resolvedRollupTarget,
        ...(selectedRelDb !== undefined ? { targetDb: selectedRelDb.id } : {}),
      }
      onSave({ ...col, format: JSON.stringify(nextCfg) })
      return
    }
    if (col.type === 'unique_id') {
      onSave({ ...col, format: uidPrefix.trim() })
      return
    }
    if (col.type === 'button') {
      onSave({ ...col, format: JSON.stringify(btnCfg) })
      return
    }
    onClose()
  }

  const dialogTitle = isOptions
    ? t('db.opt.title', { name: col.name })
    : col.type === 'formula'
      ? t('db.formula.title', { name: col.name })
      : col.type === 'relation'
        ? t('db.relation.title', { name: col.name })
        : col.type === 'rollup'
          ? t('db.rollup.title', { name: col.name })
          : `${t('db.propConfigure').replace('…', '')} · ${col.name}`

  return (
    <Dialog
      title={dialogTitle}
      size="md"
      onClose={onClose}
      closeLabel={t('close')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" onClick={save}>{t('db.propSaveAction')}</Button>
        </>
      }
    >
      {isOptions && (
        <div className={css.dbOptEditor}>
          <div className={css.row} onKeyDown={enterAdds}>
            <QuietField
              autoFocus
              value={newOpt}
              onChange={setNewOpt}
              placeholder={t('db.opt.addPh')}
              label={t('db.opt.addPh')}
              width="100%"
            />
            <Button variant="secondary" size="sm" icon={<Plus size={14} />} onClick={addOpt}>{t('db.new')}</Button>
          </div>
          <div className={css.dbOptList} role="list">
            {opts.map((opt, idx) => (
              <div key={`${opt.orig}-${idx}`} role="listitem" className={css.dbOptEditRow}>
                <SelectMenu
                  size="sm"
                  matchWidth={false}
                  triggerWidth={86}
                  ariaLabel={t('db.opt.color')}
                  value={opt.hue}
                  onChange={(hue) => { setOpts(prev => prev.map((x, i) => i === idx ? { ...x, hue } : x)) }}
                  options={CATEGORY_HUES.map(h => ({ id: h, label: t(`db.hue.${h}`) }))}
                />
                <input
                  type="text"
                  className={css.dbRuleInput}
                  value={opt.name}
                  aria-label={opt.name}
                  onChange={(e) => { setOpts(prev => prev.map((x, i) => i === idx ? { ...x, name: e.target.value } : x)) }}
                />
                <OptionPill col={{ ...col, optionColors: { [opt.name]: opt.hue } }} option={opt.name || '…'} />
                <IconButton icon={ArrowUp} size="xs" label={t('db.opt.moveUp')} disabled={idx === 0} onClick={() => { moveOpt(idx, -1) }} />
                <IconButton icon={ArrowDown} size="xs" label={t('db.opt.moveDown')} disabled={idx === opts.length - 1} onClick={() => { moveOpt(idx, 1) }} />
                <IconButton icon={Trash2} size="xs" label={t('db.delete')} onClick={() => { setOpts(prev => prev.filter((_, i) => i !== idx)) }} />
              </div>
            ))}
          </div>
        </div>
      )}

      {col.type === 'formula' && (
        <div className={css.dbOptEditor}>
          <textarea
            autoFocus
            rows={3}
            className={css.dbFormulaInput}
            value={formulaDraft}
            placeholder={t('db.formula.ph')}
            aria-label={col.name}
            onChange={(e) => { setFormulaDraft(e.target.value) }}
          />
          <div className={css.caption}>{t('db.formula.insertCol')}</div>
          <div className={css.dbFormulaChips}>
            {schema.filter(c => c.id !== col.id).map(c => (
              <Button
                key={c.id}
                variant="secondary"
                size="xs"
                onClick={() => { setFormulaDraft(prev => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}{${c.name}}`) }}
              >
                {`{${c.name}}`}
              </Button>
            ))}
          </div>
          {sampleRow !== undefined && formulaDraft.trim() !== '' && (
            <div className={css.caption}>
              {`${sampleRow.title}: `}
              <Badge>
                {evaluateDbFormula(formulaDraft, sampleRow, schema, people, {
                  docs,
                  selfColId: col.id,
                  cycleText: t('db.formula.cycle'),
                  deletedPageText: t('db.deletedPage'),
                }) || '∅'}
              </Badge>
            </div>
          )}
        </div>
      )}

      {col.type === 'relation' && (
        <div className={css.dbOptEditor}>
          <div className={css.dbDateRow}>
            <span className={css.grow}>{t('db.relation.targetDb')}</span>
            <SelectMenu
              size="sm"
              matchWidth={false}
              triggerWidth={188}
              ariaLabel={t('db.relation.targetDb')}
              value={relTargetDb}
              onChange={setRelTargetDb}
              options={[
                { id: '', label: t('db.relation.anyPage') },
                ...activeDbs.map(d => ({ id: d.id, label: d.title })),
              ]}
            />
          </div>
        </div>
      )}

      {col.type === 'rollup' && (
        <div className={css.dbOptEditor}>
          <div className={css.dbDateRow}>
            <span className={css.grow}>{t('db.rollup.relation')}</span>
            <SelectMenu
              size="sm"
              matchWidth={false}
              triggerWidth={180}
              ariaLabel={t('db.rollup.relation')}
              value={rollupCfg.relationCol}
              onChange={(relationCol) => {
                const nextRelCol = schema.find(c => c.id === relationCol)
                const nextInferred = resolveRelatedDatabases(nextRelCol, rows, docs, docId).primaryDb
                const { targetDb: _prevDb, ...restCfg } = rollupCfg
                setRollupCfg({
                  ...restCfg,
                  relationCol,
                  ...(nextInferred === undefined ? {} : { targetDb: nextInferred.id }),
                })
              }}
              options={[
                { id: '', label: t('prop.empty') },
                ...schema.filter(c => c.type === 'relation').map(c => ({ id: c.id, label: c.name })),
              ]}
            />
          </div>
          {activeDbs.length > 1 && !activeRelCol?.format && (
            <div className={css.dbDateRow}>
              <span className={css.grow}>{t('db.rollup.targetDb')}</span>
              <SelectMenu
                size="sm"
                matchWidth={false}
                triggerWidth={180}
                ariaLabel={t('db.rollup.targetDb')}
                value={selectedRelDb?.id ?? ''}
                onChange={(targetDb) => {
                  const pickedDb = activeDbs.find(d => d.id === targetDb)
                  const nextFirstCol = pickedDb?.db?.schema[0]?.id ?? 'title'
                  setRollupCfg({ ...rollupCfg, targetDb, targetProp: nextFirstCol })
                }}
                options={activeDbs.map(d => ({ id: d.id, label: d.title }))}
              />
            </div>
          )}
          <div className={css.dbDateRow}>
            <span className={css.grow}>{t('db.rollup.target')}</span>
            <SelectMenu
              size="sm"
              matchWidth={false}
              triggerWidth={180}
              ariaLabel={t('db.rollup.target')}
              value={resolvedRollupTarget}
              onChange={(targetProp) => {
                setRollupCfg({
                  ...rollupCfg,
                  targetProp,
                  ...(selectedRelDb === undefined ? {} : { targetDb: selectedRelDb.id }),
                })
              }}
              options={[...relatedDbColumns]}
            />
          </div>
          <div className={css.dbDateRow}>
            <span className={css.grow}>{t('db.rollup.agg')}</span>
            <SelectMenu<DbRollupConfig['agg']>
              size="sm"
              matchWidth={false}
              triggerWidth={180}
              ariaLabel={t('db.rollup.agg')}
              value={rollupCfg.agg}
              onChange={(agg) => { setRollupCfg({ ...rollupCfg, agg }) }}
              options={[
                { id: 'show_original', label: t('db.rollup.showOriginal') },
                { id: 'count', label: t('db.calc.count') },
                { id: 'sum', label: t('db.calc.sum') },
                { id: 'avg', label: t('db.calc.avg') },
                { id: 'min', label: t('db.calc.min') },
                { id: 'max', label: t('db.calc.max') },
              ]}
            />
          </div>
        </div>
      )}

      {col.type === 'unique_id' && (
        <div className={css.dbOptEditor}>
          <div className={css.caption}>{t('db.uid.prefix')}</div>
          <QuietField
            autoFocus
            value={uidPrefix}
            onChange={setUidPrefix}
            placeholder={t('db.uid.prefixPh')}
            label={t('db.uid.prefix')}
            width="100%"
          />
        </div>
      )}

      {col.type === 'button' && (
        <div className={css.dbOptEditor}>
          <div className={css.dbDateRow}>
            <span className={css.grow}>{t('db.btn.label')}</span>
            <input
              type="text"
              className={css.dbRuleInput}
              value={btnCfg.label}
              aria-label={t('db.btn.label')}
              onChange={(e) => { setBtnCfg({ ...btnCfg, label: e.target.value }) }}
            />
          </div>
          <div className={css.dbDateRow}>
            <span className={css.grow}>{t('db.btn.action')}</span>
            <SelectMenu<DbButtonConfig['action']>
              size="sm"
              matchWidth={false}
              triggerWidth={188}
              ariaLabel={t('db.btn.action')}
              value={btnCfg.action}
              onChange={(action) => { setBtnCfg({ ...btnCfg, action }) }}
              options={[
                { id: 'set_prop', label: t('db.btn.actSetProp') },
                { id: 'dup_row', label: t('db.btn.actDupRow') },
                { id: 'open_page', label: t('db.btn.actOpenPage') },
              ]}
            />
          </div>
          {btnCfg.action === 'set_prop' && (
            <>
              <div className={css.dbDateRow}>
                <span className={css.grow}>{t('db.btn.targetProp')}</span>
                <SelectMenu
                  size="sm"
                  matchWidth={false}
                  triggerWidth={188}
                  ariaLabel={t('db.btn.targetProp')}
                  value={btnCfg.propId ?? ''}
                  onChange={(propId) => { setBtnCfg({ ...btnCfg, propId }) }}
                  options={[
                    { id: '', label: t('prop.empty') },
                    ...schema.filter(c => c.id !== col.id && c.type !== 'button').map(c => ({ id: c.id, label: c.name })),
                  ]}
                />
              </div>
              <div className={css.dbDateRow}>
                <span className={css.grow}>{t('db.btn.targetVal')}</span>
                <input
                  type="text"
                  className={css.dbRuleInput}
                  value={btnCfg.value ?? ''}
                  aria-label={t('db.btn.targetVal')}
                  onChange={(e) => { setBtnCfg({ ...btnCfg, value: e.target.value }) }}
                />
              </div>
            </>
          )}
        </div>
      )}
    </Dialog>
  )
}

/* ---------- Database Row Template Dialog ---------- */

/**
 * Dialog for creating or editing a reusable Database Row Template (default row title, property defaults, and page body).
 */
export function RowTemplateModal({
  t,
  schema,
  initial,
  onSave,
  onDelete,
  onClose,
}: {
  readonly t: DocsT
  readonly schema: readonly DbPropertyEntity[]
  readonly initial: DbRowTemplateEntity | null
  readonly onSave: (tpl: DbRowTemplateEntity) => void
  readonly onDelete?: (id: string) => void
  readonly onClose: () => void
}): ReactNode {
  const [name, setName] = useState(initial?.name ?? '')
  const [title, setTitle] = useState(initial?.title ?? '')
  const [body, setBody] = useState(initial?.body ?? '')
  const [vals, setVals] = useState<Record<string, string>>(() => {
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(initial?.values ?? {})) {
      out[k] = Array.isArray(v) ? v.join(', ') : String(v)
    }
    return out
  })

  const editableCols = schema.filter(c =>
    c.id !== 'name'
    && !['created_time', 'last_edited_time', 'created_by', 'last_edited_by', 'unique_id', 'button', 'formula', 'rollup'].includes(c.type),
  )

  const commit = (): void => {
    const cleanName = name.trim() || title.trim() || t('title.untitled')
    const values: Record<string, DbCellValue> = {}
    for (const col of editableCols) {
      const raw = (vals[col.id] ?? '').trim()
      if (raw === '') continue
      const converted = convertCellForTypeChange(raw, col.type)
      if (converted !== null) values[col.id] = converted
    }
    onSave({
      id: initial?.id ?? `rtpl-${Date.now()}`,
      name: cleanName,
      title: title.trim() || cleanName,
      ...(body.trim() === '' ? {} : { body }),
      ...(Object.keys(values).length === 0 ? {} : { values }),
    })
  }

  return (
    <Dialog
      title={t('db.tpl.title')}
      size="md"
      onClose={onClose}
      closeLabel={t('close')}
      footer={
        <>
          {initial !== null && onDelete !== undefined && (
            <Button variant="danger-text" onClick={() => { onDelete(initial.id) }}>{t('db.delete')}</Button>
          )}
          <span className={css.grow} />
          <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" onClick={commit}>{t('db.propSaveAction')}</Button>
        </>
      }
    >
      <div className={css.dbOptEditor}>
        <div className={css.dbDateRow}>
          <span className={css.grow}>{t('db.tpl.name')}</span>
          <input
            autoFocus
            type="text"
            className={css.dbRuleInput}
            value={name}
            placeholder={t('db.tpl.name')}
            aria-label={t('db.tpl.name')}
            onChange={(e) => { setName(e.target.value) }}
          />
        </div>
        <div className={css.dbDateRow}>
          <span className={css.grow}>{t('db.tpl.defaultTitle')}</span>
          <input
            type="text"
            className={css.dbRuleInput}
            value={title}
            placeholder={t('title.untitled')}
            aria-label={t('db.tpl.defaultTitle')}
            onChange={(e) => { setTitle(e.target.value) }}
          />
        </div>
        {editableCols.map(col => (
          <div key={col.id} className={css.dbDateRow}>
            <span className={css.grow}>{col.name}</span>
            <input
              type="text"
              className={css.dbRuleInput}
              value={vals[col.id] ?? ''}
              aria-label={col.name}
              onChange={(e) => { setVals(prev => ({ ...prev, [col.id]: e.target.value })) }}
            />
          </div>
        ))}
        <div className={css.caption}>{t('db.tpl.body')}</div>
        <textarea
          rows={4}
          className={css.dbFormulaInput}
          value={body}
          placeholder={t('db.row.pageBodyPh')}
          aria-label={t('db.tpl.body')}
          onChange={(e) => { setBody(e.target.value) }}
        />
      </div>
    </Dialog>
  )
}

/**
 * Render an inline action button cell for `button` database columns.
 * @param props - button label, disabled flag, and click handler.
 * @returns inline action button element.
 */
export function DbActionButtonCell({
  label,
  disabled,
  onTrigger,
}: {
  readonly label: string
  readonly disabled: boolean
  readonly onTrigger: () => void
}): ReactNode {
  return (
    <Button
      variant="secondary"
      size="xs"
      disabled={disabled}
      icon={<Play size={11} />}
      onClick={(e) => { e.stopPropagation(); onTrigger() }}
    >
      {label}
    </Button>
  )
}

function readBrowserFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error('FileReader produced non-string result'))
    }
    reader.onerror = () => { reject(reader.error ?? new Error('Failed to read file')) }
    reader.readAsDataURL(file)
  })
}

/**
 * Interactive Files & media cell editor backed by `uploadDocAsset` / `getDocAsset`.
 * Supports uploading multiple files, opening uploaded files in a preview dialog, removing items,
 * enforcing the 15 MB size limit with a localized message, and rendering legacy typed names.
 * @param props - current cell entries, asset bridge, owning docId, read-only flag, and save callback.
 * @returns files trigger button, management popover, and preview modal.
 */
export function FilesCellEditor({
  t,
  label,
  docId,
  rawEntries,
  commands,
  readOnly = false,
  onSave,
}: {
  readonly t: DocsT
  readonly label: string
  readonly docId: string
  readonly rawEntries: readonly string[]
  readonly commands: FilesCellAssetBridge
  readonly readOnly?: boolean
  readonly onSave: (next: string[] | null) => void
}): ReactNode {
  const anchorRef = useRef<HTMLButtonElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [previewing, setPreviewing] = useState<{
    readonly uri: string
    readonly name: string
    readonly mediaType: string
    readonly dataUrl: string
  } | null>(null)

  const entries = rawEntries.map(item => parseDbFileEntry(item, commands))

  const openEntry = async (entry: DbFileEntry): Promise<void> => {
    if (entry.uri === undefined) return
    const asset = await commands.getDocAsset(entry.uri, true, false)
    if (asset === null) return
    setPreviewing({
      uri: entry.uri,
      name: entry.name || asset.name,
      mediaType: entry.mediaType ?? asset.mediaType,
      dataUrl: asset.dataUrl ?? '',
    })
  }

  const handleFiles = async (fileList: FileList | readonly File[] | null): Promise<void> => {
    if (readOnly || fileList === null || fileList.length === 0) return
    const picked = Array.from(fileList)
    setError(null)
    setUploading(true)
    const nextList = [...rawEntries]
    let changed = false
    let hadFailure = false
    try {
      for (const file of picked) {
        if (file.size > MAX_DB_FILE_ASSET_BYTES) {
          hadFailure = true
          continue
        }
        try {
          const dataUrl = await readBrowserFileAsDataUrl(file)
          const uploaded = await commands.uploadDocAsset({
            name: file.name || 'file',
            mediaType: file.type || 'application/octet-stream',
            dataBase64: dataUrl,
            docId,
          })
          if (uploaded === null) {
            hadFailure = true
            continue
          }
          nextList.push(serializeDbFileEntry({
            uri: uploaded.uri,
            name: uploaded.name || file.name || 'file',
            size: uploaded.size || file.size,
            mediaType: uploaded.mediaType || file.type || 'application/octet-stream',
          }))
          changed = true
        } catch (err) {
          void err
          hadFailure = true
        }
      }
    } finally {
      setUploading(false)
    }
    if (hadFailure) {
      setError(t('block.media.uploadFailed'))
      setOpen(true)
    }
    if (changed) {
      onSave(nextList.length === 0 ? null : nextList)
    }
  }

  const removeAt = (idx: number): void => {
    if (readOnly) return
    const next = rawEntries.filter((_, i) => i !== idx)
    onSave(next.length === 0 ? null : next)
  }

  const previewDialog = previewing !== null && (
    <Dialog
      title={previewing.name}
      size="lg"
      onClose={() => { setPreviewing(null) }}
      closeLabel={t('close')}
      footer={
        <>
          {previewing.dataUrl !== '' && (
            <a
              href={previewing.dataUrl}
              download={previewing.name}
              className={css.link}
              onClick={(e) => { e.stopPropagation() }}
            >
              <Download size={14} /> {t('db.files.download')}
            </a>
          )}
          <span className={css.grow} />
          <Button variant="primary" onClick={() => { setPreviewing(null) }}>{t('close')}</Button>
        </>
      }
    >
      {previewing.mediaType.startsWith('image/') && previewing.dataUrl !== '' ? (
        <img src={previewing.dataUrl} alt={previewing.name} className={css.dbFilesPreviewMedia} />
      ) : previewing.mediaType.startsWith('video/') && previewing.dataUrl !== '' ? (
        <video src={previewing.dataUrl} controls className={css.dbFilesPreviewMedia} />
      ) : previewing.mediaType.startsWith('audio/') && previewing.dataUrl !== '' ? (
        <audio src={previewing.dataUrl} controls />
      ) : (
        <EmbeddedDocumentViewer
          url={previewing.uri}
          resolvedUrl={previewing.dataUrl}
          name={previewing.name}
          mime={previewing.mediaType}
          commands={commands}
          t={t}
        />
      )}
    </Dialog>
  )

  if (readOnly) {
    return (
      <>
        {entries.length === 0 ? (
          <span className={css.dim}>{t('prop.empty')}</span>
        ) : (
          <span className={css.row}>
            {entries.map((entry, idx) =>
              entry.uri !== undefined ? (
                <button
                  key={`${entry.raw}-${idx}`}
                  type="button"
                  className={css.dbTagTrigger}
                  aria-label={t('db.files.open', { name: entry.name })}
                  onClick={(e) => { e.stopPropagation(); void openEntry(entry) }}
                >
                  <Badge><Paperclip size={12} />{entry.name}</Badge>
                </button>
              ) : (
                <Badge key={`${entry.raw}-${idx}`}><Paperclip size={12} />{entry.name}</Badge>
              ))}
          </span>
        )}
        {previewDialog}
      </>
    )
  }

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={css.dbTagTrigger}
        aria-label={entries.length === 0 ? label : [label, ...entries.map(e => e.name)].join(' · ')}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); setError(null); setOpen(v => !v) }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault()
            e.stopPropagation()
          }
        }}
        onDrop={(e) => {
          if (e.dataTransfer.files.length > 0) {
            e.preventDefault()
            e.stopPropagation()
            void handleFiles(e.dataTransfer.files)
          }
        }}
      >
        {entries.length === 0 ? (
          <span className={css.dim}>{t('prop.empty')}</span>
        ) : (
          <span className={css.row}>
            {entries.map((entry, idx) => (
              <Badge key={`${entry.raw}-${idx}`}><Paperclip size={12} />{entry.name}</Badge>
            ))}
          </span>
        )}
      </button>
      {open && (
        <Popover anchor={anchorRef} open onClose={() => { setOpen(false) }} align="start" width={296} label={label}>
          <MenuSurface compact>
            <div className={css.dbFilesPop} onClick={(e) => { e.stopPropagation() }} onMouseDown={(e) => { e.stopPropagation() }}>
              {entries.length === 0 ? (
                <div className={css.caption}>{t('db.files.empty')}</div>
              ) : (
                <div className={css.dbFilesList} role="list">
                  {entries.map((entry, idx) => (
                    <div key={`${entry.raw}-${idx}`} role="listitem" className={css.dbFilesRow}>
                      {entry.uri !== undefined ? (
                        <button
                          type="button"
                          className={css.dbFilesOpenBtn}
                          aria-label={t('db.files.open', { name: entry.name })}
                          onClick={() => { void openEntry(entry) }}
                        >
                          <Paperclip size={13} />
                          <span className={css.trunc}>{entry.name}</span>
                        </button>
                      ) : (
                        <span className={css.dbFilesName}>
                          <Paperclip size={13} />
                          <span className={css.trunc}>{entry.name}</span>
                        </span>
                      )}
                      <IconButton
                        icon={Trash2}
                        size="xs"
                        label={t('db.files.removeName', { name: entry.name })}
                        onClick={() => { removeAt(idx) }}
                      />
                    </div>
                  ))}
                </div>
              )}
              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                aria-label={t('db.files.add')}
                onChange={(e) => {
                  const files = e.target.files
                  void handleFiles(files)
                  e.target.value = ''
                }}
              />
              <button
                type="button"
                className={css.dbFilesDrop}
                data-over={dragOver || undefined}
                disabled={uploading}
                onClick={() => { fileInputRef.current?.click() }}
                onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setDragOver(true) }}
                onDragLeave={() => { setDragOver(false) }}
                onDrop={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  setDragOver(false)
                  void handleFiles(e.dataTransfer.files)
                }}
              >
                <Upload size={13} />
                <span>{uploading ? t('db.files.uploading') : t('db.files.add')}</span>
              </button>
              {error !== null && <p role="alert" className={css.dropError}>{error}</p>}
            </div>
          </MenuSurface>
        </Popover>
      )}
      {previewDialog}
    </>
  )
}
