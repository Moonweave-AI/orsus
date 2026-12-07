/**
 * Money and date parsing for statements and receipts. Amounts are integers in minor currency units so that sums and
 * comparisons never meet floating-point rounding.
 * @module @moonweaveai/cantilune-experimental-pack-life/money
 */

/** Decimal digits of the ISO 4217 currencies that do not use two; every other currency uses two. */
const ZERO_EXPONENT = new Set(['JPY', 'KRW', 'VND', 'CLP', 'ISK', 'UGX', 'XAF', 'XOF'])
const THREE_EXPONENT = new Set(['BHD', 'JOD', 'KWD', 'OMR', 'TND'])

/**
 * Decimal digits of a currency.
 * @param currency - upper-case ISO 4217 code.
 * @returns 0, 2, or 3.
 */
export function currencyExponent(currency: string): number {
  if (ZERO_EXPONENT.has(currency)) return 0
  return THREE_EXPONENT.has(currency) ? 3 : 2
}

/**
 * Parse a printed amount into minor units. Accepts currency symbols and codes, thousands separators of either style,
 * a leading minus, and accounting parentheses.
 * @param raw - text such as `¥1,234.50`, `(12.30)`, `-9,99 €`, or `1.234,50`.
 * @param currency - upper-case ISO 4217 code that fixes the number of decimals.
 * @returns the amount in minor units, or `undefined` when the text holds no unambiguous number.
 */
export function parseAmountMinor(raw: string, currency: string): number | undefined {
  const exponent = currencyExponent(currency)
  let text = raw.trim()
  const negative = /^\(.*\)$/u.test(text) || text.includes('-')
  text = text.replaceAll(/[^\d.,]/gu, '')
  if (text === '' || !/\d/u.test(text)) return undefined
  const separator = Math.max(text.lastIndexOf('.'), text.lastIndexOf(','))
  const tail = separator < 0 ? '' : text.slice(separator + 1)
  const decimal = separator >= 0 && tail.length > 0 && tail.length <= Math.max(2, exponent)
  const whole = decimal ? text.slice(0, separator) : text
  const fraction = decimal ? tail : ''
  const digits = whole.replaceAll(/[.,]/gu, '')
  const overflow = fraction.slice(exponent)
  if (/[1-9]/u.test(overflow)) return undefined
  const minor = Number(`${digits === '' ? '0' : digits}${fraction.slice(0, exponent).padEnd(exponent, '0')}`)
  if (!Number.isSafeInteger(minor)) return undefined
  return negative ? -minor : minor
}

/**
 * Print minor units as a decimal string.
 * @param minor - amount in minor units; may be negative.
 * @param currency - upper-case ISO 4217 code.
 * @returns for example `12.30`.
 */
export function formatMinor(minor: number, currency: string): string {
  const exponent = currencyExponent(currency)
  const sign = minor < 0 ? '-' : ''
  const digits = String(Math.abs(minor)).padStart(exponent + 1, '0')
  return exponent === 0 ? `${sign}${digits}` : `${sign}${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`
}

/** Order of the numbers in a date written with slashes. */
export type SlashDateOrder = 'mdy' | 'dmy'

const ISO_DATE = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/u
const CJK_DATE = /^(\d{4})年(\d{1,2})月(\d{1,2})日?/u
const SLASH_DATE = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})(?!\d)/u

function validDate(year: number, month: number, day: number): string | undefined {
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return undefined
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/**
 * Parse the date at the start of a text; a time of day after it is ignored.
 * @param raw - `2026-12-01`, `2026/12/01 10:22:33`, `2026年12月1日`, or a slash date in `order`.
 * @param order - meaning of `01/02/2026`.
 * @returns `YYYY-MM-DD`, or `undefined` when the text starts with no valid calendar date.
 */
export function parseDate(raw: string, order: SlashDateOrder): string | undefined {
  const text = raw.trim()
  const iso = ISO_DATE.exec(text) ?? CJK_DATE.exec(text)
  if (iso !== null) return validDate(Number(iso[1]), Number(iso[2]), Number(iso[3]))
  const slash = SLASH_DATE.exec(text)
  if (slash === null) return undefined
  const [first, second] = [Number(slash[1]), Number(slash[2])]
  return order === 'mdy' ? validDate(Number(slash[3]), first, second) : validDate(Number(slash[3]), second, first)
}
