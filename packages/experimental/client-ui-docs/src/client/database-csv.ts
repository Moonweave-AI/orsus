/**
 * Built-in columns of a database and the reader that turns CSV text into its rows.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/database-csv
 */

import { fromSpreadsheetText } from '@moonweaveai/orsus-client-ui-primitives'
import Papa from 'papaparse'
import { DEFAULT_DB_SCHEMA } from '@moonweaveai/orsus-experimental-workspace-knowledge/db-columns'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { DocsT } from './locales.ts'
import type { DbCellValue, DbPropertyEntity, DbPropertyType, DbRowEntity, DbRowRisk, DbRowStatus } from './types.ts'

/** Columns of a database that stores no schema of its own. */
export const DEFAULT_SCHEMA: readonly DbPropertyEntity[] = DEFAULT_DB_SCHEMA

/** Ids of the columns every row stores as its own fields. */
export const BUILTIN_COL_IDS = new Set(['name', 'status', 'owner', 'date', 'area', 'risk'])

/**
 * Split a typed list at ASCII or Chinese commas.
 * @param raw - typed text.
 * @returns the trimmed, non-empty items.
 */
export function splitList(raw: string): string[] {
  return raw.split(/[,，、]/).map(s => s.trim()).filter(Boolean)
}

/** Row statuses in board order. */
export const STATUS_LIST: readonly DbRowStatus[] = ['todo', 'progress', 'review', 'blocked', 'done']
/** Row risks from low to high. */
export const RISK_LIST: readonly DbRowRisk[] = ['low', 'medium', 'high']

/** Column types whose value the database computes; typed or imported text never writes them. */
export const COMPUTED_COL_TYPES: ReadonlySet<DbPropertyType> = new Set([
  'created_time', 'last_edited_time', 'created_by', 'last_edited_by', 'unique_id', 'button', 'formula', 'rollup',
])

/** Names that typed text may use for members, pages, statuses and risks. */
export interface CellLookups {
  readonly people?: readonly { readonly id: string; readonly name: string }[]
  readonly docs?: readonly { readonly id: string; readonly title: string }[]
  readonly statusLabels?: Readonly<Partial<Record<DbRowStatus, string>>>
  readonly riskLabels?: Readonly<Partial<Record<DbRowRisk, string>>>
}

/**
 * Assemble localized status and risk label maps alongside Space people and pages for cell text parsing.
 * @param t - translator for the `docs` namespace.
 * @param people - Space members and agents.
 * @param docs - Space pages and databases.
 * @returns lookup tables accepted by {@link cellPatchFromText} and {@link parseCsvBundle}.
 */
export function buildCellLookups(
  t: DocsT,
  people: readonly { readonly id: string; readonly name: string }[],
  docs: readonly { readonly id: string; readonly title: string }[],
): CellLookups {
  return {
    people,
    docs,
    statusLabels: Object.fromEntries(STATUS_LIST.map(s => [s, t(`db.status.${s}`)])),
    riskLabels: Object.fromEntries(RISK_LIST.map(r => [r, t(`db.risk.${r}`)])),
  }
}

/**
 * Whether a column is the fixed status or risk choice every row stores as its own field.
 * @param col - column definition.
 * @returns true while the column is a `select` without its own options.
 */
export function isFixedChoice(col: DbPropertyEntity): boolean {
  return (col.id === 'status' || col.id === 'risk') && col.type === 'select' && (col.options?.length ?? 0) === 0
}

const sameText = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

function codeOf<T extends string>(
  codes: readonly T[], labels: Readonly<Partial<Record<T, string>>> | undefined, raw: string): T | undefined {
  return codes.find(code => sameText(code, raw) || sameText(labels?.[code] ?? code, raw))
}

function personId(raw: string, lookups: CellLookups): string | undefined {
  if (lookups.people === undefined) return raw
  return lookups.people.find(p => p.id === raw)?.id ?? lookups.people.find(p => sameText(p.name, raw))?.id
}

const tagsOf = (raw: string): string[] => raw.split(/[;；,，、]/).map(s => s.trim()).filter(Boolean)

/** The row fields typed text stands for. */
export type CellPatch = Partial<Pick<DbRowEntity, 'title' | 'status' | 'owner' | 'date' | 'area' | 'risk'>>
  & { readonly values?: Readonly<Record<string, DbCellValue | null>> }

/**
 * Turn typed or pasted text into the change it makes to one cell. Built-in columns write the row's own
 * field; member names and page titles become ids.
 * @param col - target column.
 * @param raw - typed text.
 * @param lookups - names the text may use.
 * @param row - the row written to, when it exists.
 * @returns the change, or null when the column cannot hold the text.
 */
export function cellPatchFromText(col: DbPropertyEntity, raw: string, lookups: CellLookups, row?: DbRowEntity): CellPatch | null {
  const text = raw.trim()
  if (col.id === 'name') return text === '' ? null : { title: text }
  if (COMPUTED_COL_TYPES.has(col.type)) return null
  const own = row?.values?.[col.id] === undefined
  if (own && isFixedChoice(col)) {
    if (col.id === 'status') {
      const status = codeOf(STATUS_LIST, lookups.statusLabels, text)
      return status === undefined ? null : { status }
    }
    const risk = codeOf(RISK_LIST, lookups.riskLabels, text)
    return risk === undefined ? null : { risk }
  }
  const value = (next: DbCellValue | null): CellPatch => ({ values: { [col.id]: next } })
  switch (col.type) {
    case 'number': {
      const num = parseDbNumber(text)
      return text !== '' && num === null ? null : value(num)
    }
    case 'checkbox': {
      if (/^(true|yes|1|done|checked|是|✓)$/iu.test(text)) return value(true)
      return /^(false|no|0|unchecked|否)?$/iu.test(text) ? value(false) : null
    }
    case 'date': {
      const date = text === '' ? '' : normalizeCsvDate(text)
      if (date !== '' && !/^\d{4}-\d{2}-\d{2}$/u.test(date)) return null
      return own && col.id === 'date' ? { date } : value(date === '' ? null : date)
    }
    case 'person': {
      const id = text === '' ? '' : personId(text, lookups)
      if (id === undefined) return null
      return own && col.id === 'owner' ? { owner: id } : value(id === '' ? null : id)
    }
    case 'relation': {
      const page = lookups.docs?.find(d => d.id === text || sameText(d.title, text))
      return value(text === '' ? null : page?.id ?? text)
    }
    case 'multi':
    case 'multi_select':
    case 'files': {
      const list = tagsOf(text)
      return own && col.id === 'area' ? { area: list } : value(list.length === 0 ? null : list)
    }
    default: return value(text === '' ? null : text)
  }
}

/**
 * Read a typed number with full-width characters or thousands separators.
 * @param raw - typed text.
 * @returns the number, or null when the text is not one.
 */
export function parseDbNumber(raw: string): number | null {
  const text = raw.normalize('NFKC').replaceAll('\u2212', '-').trim()
  const plain = /^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(text) ? text.replaceAll(',', '') : text
  const num = Number(plain)
  return plain === '' || Number.isNaN(num) ? null : num
}

/** A year-first date written with slashes, dots or Chinese units as `YYYY-MM-DD`; other text is kept. */
function normalizeCsvDate(raw: string): string {
  const match = /^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?$/.exec(raw)
  if (match === null) return raw
  return `${match[1]}-${String(match[2]).padStart(2, '0')}-${String(match[3]).padStart(2, '0')}`
}

/** Result of parsing CSV text along with any new schema columns inferred from unmatched headers. */
export interface ParsedCsvBundle {
  readonly rows: JsonValue[]
  readonly addedColumns: DbPropertyEntity[]
}

function inferCsvColumnType(samples: readonly string[]): DbPropertyType {
  const nonEmpty = samples.filter(s => s !== '')
  if (nonEmpty.length === 0) return 'text'
  if (nonEmpty.every(s => /^(?:true|false|yes|no)$/iu.test(s))) return 'checkbox'
  if (nonEmpty.every(s => parseDbNumber(s) !== null)) return 'number'
  if (nonEmpty.every(s => /^\d{4}-\d{2}-\d{2}$/u.test(normalizeCsvDate(s)))) return 'date'
  return 'text'
}

/** Whether every value of a column named like a built-in field fits that field. */
function fitsBuiltin(header: string, samples: readonly string[], lookups: CellLookups): boolean {
  const filled = samples.filter(s => s !== '')
  if (header === 'status') return filled.every(s => codeOf(STATUS_LIST, lookups.statusLabels, s) !== undefined)
  if (header === 'risk') return filled.every(s => codeOf(RISK_LIST, lookups.riskLabels, s) !== undefined)
  if (header === 'date') return filled.every(s => /^\d{4}-\d{2}-\d{2}$/u.test(normalizeCsvDate(s)))
  if (header === 'owner') return filled.every(s => personId(s, lookups) !== undefined)
  return true
}

/**
 * Parse CSV text into database rows and automatically infer new columns for headers absent from `schema`.
 * @param csv - CSV text with a header row.
 * @param schema - current columns of the target database.
 * @param untitled - fallback row title.
 * @param autoCreateColumns - when true, headers not present in `schema` become new columns instead of being ignored.
 * @param lookups - member, page, status and risk names the cells may use.
 * @param retained - column ids rows still hold values under, which a new column must not take over.
 * @returns parsed rows and any newly created column definitions.
 */
export function parseCsvBundle(
  csv: string,
  schema: readonly DbPropertyEntity[],
  untitled: string,
  autoCreateColumns = false,
  lookups: CellLookups = {},
  retained: Iterable<string> = [],
): ParsedCsvBundle {
  const cleanCsv = csv.startsWith('\uFEFF') ? csv.slice(1) : csv
  const [headerRow, ...lines] = Papa.parse<string[]>(cleanCsv, { delimiter: ',', skipEmptyLines: 'greedy' }).data
  if (headerRow === undefined || lines.length === 0) return { rows: [], addedColumns: [] }
  const rawHeaders = headerRow.map(c => fromSpreadsheetText(c.trim()))
  const headers = rawHeaders.map(c => c.toLowerCase())
  const schemaHas = (id: string): boolean => schema.some(c => c.id === id)
  const addedColumns: DbPropertyEntity[] = []
  let nextColNum = schema.length + 1
  const usedColIds = new Set([...schema.map(c => c.id), ...retained])

  let hasExplicitTitle = headers.some(h => h === 'title' || h === 'name' || h === '名称' || h === '标题')
  if (!hasExplicitTitle) {
    const nameCol = schema.find(c => c.id === 'name')
    if (nameCol !== undefined && headers.includes(nameCol.name.toLowerCase())) hasExplicitTitle = true
  }
  if (!hasExplicitTitle) return { rows: [], addedColumns: [] }

  const colByHeader = headers.map((header, idx) => {
    const rawName = rawHeaders[idx] ?? ''
    if (rawName === '') return null
    if (header === 'title' || header === 'name' || header === '名称' || header === '标题') {
      return { kind: 'builtin' as const, id: 'name' }
    }
    const nameCol = schema.find(c => c.id === 'name')
    if (nameCol !== undefined && nameCol.name.toLowerCase() === header) {
      return { kind: 'builtin' as const, id: 'name' }
    }
    if (header === 'note') return { kind: 'note' as const }
    const match = schema.find(c => c.name.toLowerCase() === header || c.id.toLowerCase() === header)
    if (match !== undefined) {
      if (BUILTIN_COL_IDS.has(match.id)) return { kind: 'builtin' as const, id: match.id }
      return { kind: 'custom' as const, col: match }
    }
    const samples = lines.map(line => fromSpreadsheetText((line[idx] ?? '').trim()))
    if (BUILTIN_COL_IDS.has(header)) {
      if (schemaHas(header)) return { kind: 'builtin' as const, id: header }
      // A column whose text the built-in field cannot hold becomes an ordinary column, so nothing is lost.
      if (autoCreateColumns && fitsBuiltin(header, samples, lookups)) {
        const builtinType: DbPropertyType = header === 'date' ? 'date'
          : header === 'owner' ? 'person'
            : header === 'area' ? 'multi_select'
              : 'select'
        usedColIds.add(header)
        addedColumns.push({ id: header, name: rawName, type: builtinType, show: true })
        return { kind: 'builtin' as const, id: header }
      }
    }
    if (!autoCreateColumns) return null
    while (usedColIds.has(`p-${nextColNum}`)) nextColNum += 1
    const colId = `p-${nextColNum++}`
    usedColIds.add(colId)
    const inferredType = inferCsvColumnType(samples)
    const col: DbPropertyEntity = { id: colId, name: rawName, type: inferredType, show: true }
    addedColumns.push(col)
    return { kind: 'custom' as const, col }
  })

  if (!colByHeader.some(column => column?.kind === 'builtin' && column.id === 'name')) {
    return { rows: [], addedColumns: [] }
  }

  const rows = lines.map((line) => {
    const cells = line.map(c => fromSpreadsheetText(c.trim()))
    let title = ''
    let status: DbRowStatus = 'todo'
    let owner = ''
    let date = ''
    let area: string[] = []
    let risk: DbRowRisk = 'low'
    let note: string | undefined
    const values: Record<string, JsonValue> = {}

    for (const [idx, mapping] of colByHeader.entries()) {
      const raw = cells[idx] ?? ''
      if (mapping === null) continue
      if (mapping.kind === 'note') {
        if (raw !== '') note = raw
        continue
      }
      if (mapping.kind === 'builtin') {
        switch (mapping.id) {
          case 'name': title = raw; break
          case 'status': status = codeOf(STATUS_LIST, lookups.statusLabels, raw) ?? 'todo'; break
          case 'owner': owner = personId(raw, lookups) ?? raw; break
          case 'date': date = normalizeCsvDate(raw); break
          case 'area': area = raw.split(/[;；]/u).map(s => s.trim()).filter(Boolean); break
          case 'risk': risk = codeOf(RISK_LIST, lookups.riskLabels, raw) ?? 'low'; break
        }
        continue
      }
      if (raw === '') continue
      const { col } = mapping
      // Exported computed text would hide the computed value. A formula or rollup column without its own
      // setting still shows what each row stores.
      const perRow = (col.type === 'formula' || col.type === 'rollup') && col.format === undefined
      if (COMPUTED_COL_TYPES.has(col.type) && !perRow) continue
      if (col.type === 'person') {
        values[col.id] = personId(raw, lookups) ?? raw
      } else if (col.type === 'relation') {
        values[col.id] = lookups.docs?.find(d => d.id === raw || sameText(d.title, raw))?.id ?? raw
      } else if (col.type === 'number') {
        const num = parseDbNumber(raw)
        if (num !== null) values[col.id] = num
      } else if (col.type === 'checkbox') {
        const lower = raw.toLowerCase()
        values[col.id] = lower === 'true' || lower === '1' || lower === 'yes'
      } else if (col.type === 'date') {
        values[col.id] = normalizeCsvDate(raw)
      } else if (col.type === 'multi' || col.type === 'multi_select') {
        const tags = raw.split(/[;；]/u).map(s => s.trim()).filter(Boolean)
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

  return { rows, addedColumns }
}

/**
 * Read CSV text as rows of a database. Columns match the schema by name or id; a title column is required.
 * @param csv - text with a header line.
 * @param schema - columns of the database.
 * @param untitled - title of a row without one.
 * @returns the rows, or none when the text has no title column or no data line.
 */
export function parseCsvRows(csv: string, schema: readonly DbPropertyEntity[], untitled: string): JsonValue[] {
  return parseCsvBundle(csv, schema, untitled, false).rows
}
