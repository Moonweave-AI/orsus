/** The serialization, segmentation, citation, and Retain receipt rules that both memory stores share. */
import { describe, expect, it } from 'vitest'
import {
  canonicalJsonText,
  countCodePoints,
  isRetainSessionSourceSummary,
  isRetainWindowSourceReceipt,
  partitionLosslessText,
  summarizeRetainSources,
  uncitedPassages,
} from '../src/index.ts'

describe('canonical JSON', () => {
  const serialize = (value: unknown) => canonicalJsonText(value, (reason, type) => new Error(`${reason} ${type}`))

  it('writes equal payloads identically and drops absent members', () => {
    expect(serialize({ b: [true, null, undefined], a: { d: 'x', c: 1 }, gone: undefined }))
      .toBe('{"a":{"c":1,"d":"x"},"b":[true,null,null]}')
    expect(serialize({ a: 1, b: 2 })).toBe(serialize({ b: 2, a: 1 }))
  })

  it('refuses a number without a JSON form and a value of another type', () => {
    expect(() => serialize(Number.NaN)).toThrow('non-finite number')
    expect(() => serialize({ run: () => 1 })).toThrow('unsupported function')
  })
})

describe('lossless segmentation', () => {
  const pieces = (text: string, limit: number) => partitionLosslessText(text, piece => countCodePoints(piece) <= limit)

  it('returns nothing for empty text', () => {
    expect(pieces('', 4)).toEqual([])
  })

  it('splits a character built from several code points when it alone exceeds the limit', () => {
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'
    const text = `ab ${family}`
    const spans = pieces(text, 2)
    expect(spans.map(span => span.text).join('')).toBe(text)
    expect(spans.every(span => countCodePoints(span.text) <= 2)).toBe(true)
    expect(spans.at(-1)?.end_code_point).toBe(countCodePoints(text))
  })

  it('keeps trailing spaces with the word before them in an oversized sentence', () => {
    expect(pieces('alpha   beta', 9).map(span => span.text)).toEqual(['alpha   ', 'beta'])
  })

  it('counts an unpaired surrogate as one code point', () => {
    expect(countCodePoints('\uD800a')).toBe(2)
    expect(countCodePoints('\u{1F600}a')).toBe(2)
  })
})

describe('uncited passages', () => {
  const passages = [
    { passage_id: 'first', observation_id: 'note', start: 0, end: 10 },
    { passage_id: 'second', observation_id: 'note', start: 10, end: 20 },
  ]

  it('reaches the passages a range overlaps and, without a range, the whole observation', () => {
    expect(uncitedPassages(passages, [{ observationId: 'note', start: 2, end: 8 }])).toEqual(['second'])
    expect(uncitedPassages(passages, [{ observationId: 'note', start: 12 }])).toEqual(['first'])
    expect(uncitedPassages(passages, [{ observationId: 'note', end: 10 }])).toEqual(['second'])
    expect(uncitedPassages(passages, [{ observationId: 'note' }])).toEqual([])
    expect(uncitedPassages(passages, [{ observationId: 'other' }])).toEqual(['first', 'second'])
  })

  it('reaches only the passage a citation names', () => {
    expect(uncitedPassages(passages, [{ observationId: 'note', passageId: 'second' }])).toEqual(['first'])
  })
})

describe('Retain source receipts', () => {
  const receipt = {
    schema_version: 'retain-window-sources.v2' as const, seq_start: 1, seq_end: 1,
    source_dispositions: [{ sequence: 1, disposition: 'unresolved' as const }],
  }

  it('accepts a failure cause only for an unresolved source', () => {
    const withCause = (disposition: string, cause: string) => ({
      ...receipt, source_dispositions: [{ sequence: 1, disposition, cause }],
    })
    expect(isRetainWindowSourceReceipt(withCause('unresolved', 'invalid_model_result'))).toBe(true)
    expect(isRetainWindowSourceReceipt(withCause('grounded', 'invalid_model_result'))).toBe(false)
    expect(isRetainWindowSourceReceipt(withCause('unresolved', 'other'))).toBe(false)
  })

  it('accepts a stored summary only with exactly its counters, each a whole number', () => {
    const summary = summarizeRetainSources(undefined, receipt, 1, 1)
    expect(isRetainSessionSourceSummary(summary)).toBe(true)
    expect(isRetainSessionSourceSummary('summary')).toBe(false)
    expect(isRetainSessionSourceSummary({ ...summary, extra: 1 })).toBe(false)
    expect(isRetainSessionSourceSummary({ ...summary, grounded_source_count: -1 })).toBe(false)
  })

  it('marks the history incomplete when a window completes without a receipt', () => {
    const first = summarizeRetainSources(undefined, receipt, 1, 1)
    expect(summarizeRetainSources(first, undefined, 2, 3)).toMatchObject({
      completed_through_sequence: 3, unknown_prefix: true, unresolved_source_count: 1,
    })
    expect(summarizeRetainSources(undefined, undefined, 1, 1)).toBeUndefined()
  })
})
