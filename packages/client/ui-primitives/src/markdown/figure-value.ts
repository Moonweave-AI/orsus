/** The size of a figure written with a unit, for sorting table columns. */

/** What one of each unit counts for. `m` is read as million, the usual short form beside `k`; minutes are `min`. */
const UNITS: Readonly<Record<string, number>> = {
  '%': 1, 'k': 1e3, 'm': 1e6, 'mm': 1e6, 'b': 1e9, 'bn': 1e9, 't': 1e12,
  'kb': 1e3, 'mb': 1e6, 'gb': 1e9, 'tb': 1e12,
  'ms': 1e-3, 's': 1, 'min': 60, 'h': 3600, 'd': 86_400,
}

const FIGURE = /^([+\-−]?)\s*[$€£¥]?\s*([+\-−]?)((?:\d+(?:[,\s]\d+)*)?(?:\.\d+)?)(\s*)(%|[a-z]{1,3})?\s*[$€£¥元]?$/i

/**
 * Read a figure such as `$1.2M`, `850 KB`, or `−3%` as a number that compares with the others of its column.
 * @param text - cell text.
 * @returns the number, or undefined for any other text, unknown units included.
 */
export function figureValue(text: string): number | undefined {
  const match = FIGURE.exec(text.trim())
  const digits = match?.[3]?.replace(/[,\s]/g, '') ?? ''
  if (match === null || digits === '') return undefined
  const [, before, inside, , space, unit] = match
  // A spaced `B` is a byte count beside KB and MB; an attached one is billion.
  const factor = unit === undefined || (unit === 'B' && space !== '') ? 1 : UNITS[unit.toLowerCase()]
  if (factor === undefined) return undefined
  const sign = [before, inside].some(mark => mark === '-' || mark === '−') ? -1 : 1
  return sign * Number(digits) * factor
}
