/** CSV cell text that a spreadsheet would run as a formula, guarded on export and restored on import. */

/** A leading character that starts a formula, behind any number of guards already there. */
const FORMULA_LEAD = /^'*[=+\-@\t\r]/
/** Text a spreadsheet reads as a number, which stays one. */
const PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i

/**
 * Prefix `'` to text a spreadsheet would run as a formula. Numbers, also signed ones, are returned as they are.
 * @param value - one cell before CSV quoting.
 * @returns the text to write.
 */
export function toSpreadsheetText(value: string): string {
  return FORMULA_LEAD.test(value) && !PLAIN_NUMBER.test(value) ? `'${value}` : value
}

/**
 * Take back the guard of {@link toSpreadsheetText}, so an exported cell imports unchanged.
 * @param cell - one cell after CSV unquoting.
 * @returns the text before export.
 */
export function fromSpreadsheetText(cell: string): string {
  return cell.startsWith("'") && FORMULA_LEAD.test(cell) ? cell.slice(1) : cell
}
