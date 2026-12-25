import { describe, expect, it } from 'vitest'
import { readDocumentPreview } from '../src/client/document-preview.ts'

describe('readDocumentPreview', () => {
  it('reads sheets and slides as texts and drops malformed entries', () => {
    expect(readDocumentPreview({
      format: 'xlsx', html: '<p/>', text: 't', truncated: true,
      sheets: [{ name: 'S', rows: [['a', 1, false, null, { b: 1 }], 'no'] }, { name: 2, rows: [] }, null],
      slides: [{ index: 1, lines: ['x', 3] }, { index: 'two', lines: [] }, []],
    })).toStrictEqual({
      format: 'xlsx', html: '<p/>', text: 't', sheets: [{ name: 'S', rows: [['a', '1', 'false', '', '{"b":1}']] }],
      slides: [{ index: 1, lines: ['x'] }], truncated: true,
    })
  })

  it('omits empty parts', () => {
    expect(readDocumentPreview({ format: 'text', sheets: [], slides: 'none', truncated: false })).toStrictEqual({ format: 'text' })
    expect(readDocumentPreview({ format: 'text' })).toStrictEqual({ format: 'text' })
  })

  it('refuses a value without a known format', () => {
    for (const value of [undefined, null, 'docx', [], {}, { format: 'exe' }]) expect(readDocumentPreview(value)).toBeUndefined()
  })
})
