/**
 * Built-in columns of a database and the reader that turns CSV text into its rows.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/database-csv
 */

import { fromSpreadsheetText } from '@moonweaveai/orsus-client-ui-primitives'
import Papa from 'papaparse'
import { DEFAULT_DB_SCHEMA } from '@moonweaveai/orsus-experimental-workspace-knowledge/db-columns'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { DbPropertyEntity, DbRowRisk, DbRowStatus } from './types.ts'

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

/**
 * Read CSV text as rows of a database. Columns match the schema by name or id; a title column is required.
 * @param csv - text with a header line.
 * @param schema - columns of the database.
 * @param untitled - title of a row without one.
 * @returns the rows, or none when the text has no title column or no data line.
 */
export function parseCsvRows(csv: string, schema: readonly DbPropertyEntity[], untitled: string): JsonValue[] {
  // The delimiter is stated because a one-column file gives the parser nothing to detect it from.
  const [headerRow, ...lines] = Papa.parse<string[]>(csv, { delimiter: ',', skipEmptyLines: 'greedy' }).data
  if (headerRow === undefined || lines.length === 0) return []
  const headers = headerRow.map(c => fromSpreadsheetText(c.trim()).toLowerCase())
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

  if (!colByHeader.some(column => column?.kind === 'builtin' && column.id === 'name')) return []

  return lines.map((line) => {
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
          case 'status': {
            const lower = raw.toLowerCase()
            status = (validStatus.has(lower) ? lower : 'todo') as DbRowStatus
            break
          }
          case 'owner': owner = raw; break
          case 'date': date = normalizeCsvDate(raw); break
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
        const num = parseDbNumber(raw)
        if (num !== null) values[col.id] = num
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
