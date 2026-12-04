/** Normalization helpers shared by the source adapters. */

import { describe, expect, it } from 'vitest'
import {
  absent, arxivIdFromDoi, collapse, dateFromParts, encodePath, invalidIdentifier, latestDay, names, noRecord, normalizeDate,
  normalizeDoi, optionalText, stripTags, textOf,
} from '../src/sources/common.ts'

describe('normalizeDate', () => {
  it('reads ISO timestamps and partial ISO dates', () => {
    expect(normalizeDate('2017-06-12T17:57:34Z')).toBe('2017-06-12')
    expect(normalizeDate('2017-06')).toBe('2017-06')
    expect(normalizeDate('2017')).toBe('2017')
    expect(normalizeDate(2017)).toBe('2017')
  })

  it('reads written months and ignores unusable text', () => {
    expect(normalizeDate('2019 Aug 28')).toBe('2019-08-28')
    expect(normalizeDate('2019 Aug 3')).toBe('2019-08-03')
    expect(normalizeDate('2019 Aug')).toBe('2019-08')
    expect(normalizeDate('2019 Winter')).toBe('2019')
    expect(normalizeDate('2019 (print)')).toBe('2019')
    expect(normalizeDate('sometime')).toBeUndefined()
    expect(normalizeDate(null)).toBeUndefined()
    expect(normalizeDate(undefined)).toBeUndefined()
  })
})

describe('dates', () => {
  it('builds dates from numeric parts', () => {
    expect(dateFromParts(undefined)).toBeUndefined()
    expect(dateFromParts([])).toBeUndefined()
    expect(dateFromParts([null])).toBeUndefined()
    expect(dateFromParts([2020])).toBe('2020')
    expect(dateFromParts([2020, 3])).toBe('2020-03')
    expect(dateFromParts([2020, 3, 4])).toBe('2020-03-04')
    expect(dateFromParts([2020, null, null])).toBe('2020')
  })

  it('finds the last day a period can mean', () => {
    expect(latestDay('2020')).toBe('2020-12-31')
    expect(latestDay('2020-02')).toBe('2020-02-29')
    expect(latestDay('2021-02')).toBe('2021-02-28')
    expect(latestDay('2020-02-03')).toBe('2020-02-03')
  })
})

describe('text helpers', () => {
  it('collapses, drops blanks, and strips tags', () => {
    expect(collapse('  a \n b\t')).toBe('a b')
    expect(optionalText('  ')).toBeUndefined()
    expect(optionalText(null)).toBeUndefined()
    expect(optionalText(' x ')).toBe('x')
    expect(textOf(undefined)).toBe('')
    expect(textOf(' a  b ')).toBe('a b')
    expect(names(['A  B', null, ' ', undefined, 'C'])).toEqual(['A B', 'C'])
    expect(stripTags('<jats:p>a <i>b</i></jats:p>')).toBe('a b')
    expect(stripTags(undefined)).toBeUndefined()
    expect(absent(null)).toBeUndefined()
    expect(absent(0)).toBe(0)
  })
})

describe('identifiers', () => {
  it('normalizes DOIs and derives arXiv ids from DataCite DOIs', () => {
    expect(normalizeDoi('https://doi.org/10.1038/NATURE14539')).toBe('10.1038/nature14539')
    expect(normalizeDoi('doi:10.1000/x')).toBe('10.1000/x')
    expect(normalizeDoi('W123')).toBeUndefined()
    expect(normalizeDoi(null)).toBeUndefined()
    expect(arxivIdFromDoi('10.48550/arxiv.1706.03762')).toBe('1706.03762')
    expect(arxivIdFromDoi('10.1038/x')).toBeUndefined()
    expect(arxivIdFromDoi(undefined)).toBeUndefined()
  })

  it('encodes path segments but keeps slashes and colons', () => {
    expect(encodePath('doi:10.1000/a b#c')).toBe('doi:10.1000/a%20b%23c')
  })

  it('builds errors that name the source and not the input', () => {
    expect(invalidIdentifier('pubmed', 'a PMID')).toMatchObject({ code: 'SCHOLAR_INPUT_INVALID', source: 'pubmed' })
    expect(noRecord('dblp')).toMatchObject({ code: 'SCHOLAR_NOT_FOUND', source: 'dblp' })
  })
})
