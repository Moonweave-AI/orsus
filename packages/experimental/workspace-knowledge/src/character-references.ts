/** Numeric character references, read the same way from an unfurled HTML page and from office XML. */

/**
 * Replace `&#123;` and `&#x7b;` references with their characters; a code point outside Unicode becomes nothing.
 * @param raw - text of a markup document.
 * @returns the text with numeric references decoded and named references untouched.
 */
export function decodeNumericReferences(raw: string): string {
  const character = (code: number): string => Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  return raw
    .replace(/&#x([0-9a-f]+);/giu, (_, hex: string) => character(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/gu, (_, dec: string) => character(Number.parseInt(dec, 10)))
}
