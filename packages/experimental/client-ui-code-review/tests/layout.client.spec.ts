/** Links, row layout, and windowing of the Code review page. */
import { describe, expect, it } from 'vitest'
import { changeStarts, diffSignature, fileRows, offsetsOf, windowOfRows } from '../src/client/diff-layout.ts'
import { parseReviewHash, reviewHash } from '../src/client/route.ts'
import { files } from './fixtures.client.ts'

describe('review addresses', () => {
  it('round-trips parts that hold separators', () => {
    const key = { provider: 'local', repository: 'ws/1', number: 'fix/a b' }
    expect(parseReviewHash(reviewHash(key))).toEqual(key)
  })

  it('names no review for the page itself or a broken escape', () => {
    expect(parseReviewHash('#/review')).toBeUndefined()
    expect(parseReviewHash('#/review/a/%/1')).toBeUndefined()
    expect(parseReviewHash('#/plugins/a/b/c')).toBeUndefined()
  })
})

describe('file rows', () => {
  const file = files.files[0]!
  const thread = files.threads[0]!

  it('puts a thread under its line and an outdated one at the end', () => {
    const rows = fileRows(file, [thread, { ...thread, id: 'old', outdated: true }], false, undefined)
    const at = rows.findIndex(row => row.id === 'thread:th')
    expect(rows[at - 1]).toMatchObject({ type: 'line', row: { new: 42 } })
    expect(rows.at(-1)?.id).toBe('thread:old')
  })

  it('counts one change for a run of changed lines, also side by side', () => {
    expect(changeStarts(fileRows(file, [], false, undefined))).toEqual([2])
    expect(changeStarts(fileRows(file, [], true, undefined))).toEqual([2])
  })

  it('ends a viewed mark when the difference changes', () => {
    const changed = { ...file, diff: { ...file.diff, kind: 'text' as const, hunks: [] } }
    expect(diffSignature(changed as typeof file)).not.toBe(diffSignature(file))
  })

  it('selects the rows of a visible range and reserves the rest', () => {
    const offsets = offsetsOf(Array.from({ length: 100 }, () => 10))
    expect(windowOfRows(offsets, 500, 600)).toEqual({ start: 50, end: 60, before: 500, after: 400 })
    expect(windowOfRows(offsets, -100, 0)).toEqual({ start: 0, end: 0, before: 0, after: 1000 })
  })
})
