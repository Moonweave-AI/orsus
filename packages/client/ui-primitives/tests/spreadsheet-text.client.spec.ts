/** CSV text cells that a spreadsheet must not read as formulas. */
import { describe, expect, it } from 'vitest'
import { fromSpreadsheetText, toSpreadsheetText } from '../src/index.ts'

describe('spreadsheet text', () => {
  it('prefixes text that a spreadsheet would run', () => {
    for (const value of ['=1+1', '+A1', '-cmd', '@SUM(A1)', '\tx', '\rx']) {
      expect(toSpreadsheetText(value)).toBe(`'${value}`)
      expect(fromSpreadsheetText(toSpreadsheetText(value))).toBe(value)
    }
  })

  it('leaves numbers and ordinary text as they are', () => {
    for (const value of ['', 'plain', '-3', '+4.5', '-1e3', "'quoted'"]) {
      expect(toSpreadsheetText(value)).toBe(value)
      expect(fromSpreadsheetText(value)).toBe(value)
    }
  })

  it('brings back text that already starts with the prefix', () => {
    expect(fromSpreadsheetText(toSpreadsheetText("'=1"))).toBe("'=1")
  })
})
