/**
 * CSV table reading shared by the statement parsers: a delimiter-aware reader and header matching that tolerates the
 * preamble lines Alipay and WeChat Pay exports put above the header row.
 * @module @moonweaveai/cantilune-experimental-pack-life/ledger/table
 */

import Papa from 'papaparse'

/** One parsed row of cells. */
export type Row = readonly string[]

/**
 * Read CSV text into rows.
 * @param text - CSV text; a byte-order mark and blank lines are ignored.
 * @param delimiter - field delimiter; an empty string lets the reader detect comma, semicolon, tab, or pipe.
 * @returns the rows, ragged rows included.
 */
export function readRows(text: string, delimiter: string): readonly Row[] {
  const parsed = Papa.parse<string[]>(text.replace(/^﻿/u, ''), {
    delimiter,
    delimitersToGuess: [',', ';', '\t', '|'],
    skipEmptyLines: 'greedy',
  })
  return parsed.data.map(row => row.map(cell => cell.trim()))
}

/**
 * Normalize a header cell: width, case, spacing, and unit notes such as `(元)` do not matter.
 * @param cell - header text.
 * @returns the comparison key.
 */
export function headerKey(cell: string): string {
  return cell.normalize('NFKC').toLowerCase().replaceAll(/\([^)]*\)/gu, '').replaceAll(/[\s_/-]+/gu, '').replaceAll(/[:：]$/gu, '')
}

/** Header synonyms of the columns a parser reads, keyed by role. */
export type ColumnSpec = Readonly<Record<string, readonly string[]>>

/** Column indexes of the roles a header row names; a role the header lacks is absent. */
export type Columns<S extends ColumnSpec> = { readonly [K in keyof S]?: number }

/**
 * Locate the header row and map roles to columns.
 * @param rows - every row of the document.
 * @param spec - synonyms per role, already in {@link headerKey} form.
 * @param required - roles that must be present; one alternative per inner list is enough.
 * @returns the index of the header row and the mapped columns, or `undefined` when no row names every required role.
 */
export function findHeader<S extends ColumnSpec>(
  rows: readonly Row[], spec: S, required: readonly (readonly (keyof S)[])[],
): { readonly index: number; readonly columns: Columns<S> } | undefined {
  for (const [index, row] of rows.entries()) {
    const keys = row.map(headerKey)
    const columns: { [K in keyof S]?: number } = {}
    for (const role of Object.keys(spec) as (keyof S)[]) {
      const at = keys.findIndex(key => spec[role]?.includes(key) === true)
      if (at >= 0) columns[role] = at
    }
    if (required.every(group => group.some(role => columns[role] !== undefined))) return { index, columns }
  }
  return undefined
}

/**
 * Read one cell.
 * @param row - the row.
 * @param column - column index, or `undefined` when the header lacks the role.
 * @returns the trimmed cell, or an empty string.
 */
export function cell(row: Row, column: number | undefined): string {
  return column === undefined ? '' : row[column]?.trim() ?? ''
}
