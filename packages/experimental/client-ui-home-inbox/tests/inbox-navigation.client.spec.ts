/** Inbox keyboard navigation and long-list threshold validation. */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_LONG_LIST_THRESHOLD, InboxConfigError, resolveLongListThreshold, rovingTarget,
} from '../src/inbox/navigation.ts'

describe('resolveLongListThreshold', () => {
  it('defaults explicitly and accepts positive integers', () => {
    expect(resolveLongListThreshold(undefined)).toBe(DEFAULT_LONG_LIST_THRESHOLD)
    expect(resolveLongListThreshold(1)).toBe(1)
    expect(resolveLongListThreshold(250)).toBe(250)
  })

  it.each([0, -3, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('rejects %s with a typed error', (value) => {
    expect(() => resolveLongListThreshold(value)).toThrow(InboxConfigError)
    expect(() => resolveLongListThreshold(value)).toThrow(/positive integer/)
  })

  it('names the error class', () => {
    expect(new InboxConfigError('x').name).toBe('InboxConfigError')
  })
})

describe('rovingTarget', () => {
  it('moves vertically, clamps at the ends, and jumps with Home and End', () => {
    expect(rovingTarget('ArrowDown', 0, 3, 'vertical')).toBe(1)
    expect(rovingTarget('ArrowDown', 2, 3, 'vertical')).toBe(2)
    expect(rovingTarget('ArrowUp', 2, 3, 'vertical')).toBe(1)
    expect(rovingTarget('ArrowUp', 0, 3, 'vertical')).toBe(0)
    expect(rovingTarget('Home', 2, 3, 'vertical')).toBe(0)
    expect(rovingTarget('End', 0, 3, 'vertical')).toBe(2)
  })

  it('lands on an end when nothing is current', () => {
    expect(rovingTarget('ArrowDown', -1, 3, 'vertical')).toBe(0)
    expect(rovingTarget('ArrowUp', -1, 3, 'vertical')).toBe(2)
  })

  it('uses Left and Right on the horizontal axis and ignores the other axis', () => {
    expect(rovingTarget('ArrowRight', 0, 2, 'horizontal')).toBe(1)
    expect(rovingTarget('ArrowLeft', 1, 2, 'horizontal')).toBe(0)
    expect(rovingTarget('ArrowDown', 0, 2, 'horizontal')).toBeUndefined()
    expect(rovingTarget('ArrowLeft', 0, 2, 'vertical')).toBeUndefined()
  })

  it('returns undefined for an empty list or an unrelated key', () => {
    expect(rovingTarget('ArrowDown', 0, 0, 'vertical')).toBeUndefined()
    expect(rovingTarget('x', 0, 3, 'vertical')).toBeUndefined()
  })
})
