/** Folder names and read times are shown the same way in every folder list. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { folderNameOfTrimmed, formatReadTime } from '../src/index.ts'

describe('folderNameOfTrimmed', () => {
  it.each([
    ['/home/maya/project', 'project'],
    ['/home/maya/project/', 'project'],
    ['/', '/'],
    ['///', '/'],
    ['c:\\', 'C:\\'],
    ['D:', 'D:\\'],
    ['C:\\Users\\Maya\\', 'Maya'],
    ['\\\\server\\share\\', '\\\\server\\share'],
    ['\\\\server\\share\\team', 'team'],
  ])('names %s', (path, name) => {
    expect(folderNameOfTrimmed(path)).toBe(name)
  })
})

describe('formatReadTime', () => {
  afterEach(() => { vi.useRealTimers() })

  it('shows the time for today and adds the day for an earlier read', () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 30, 18, 0) })
    const time = { hour: '2-digit', minute: '2-digit' } as const
    const today = new Date(2026, 11, 30, 9, 5)
    const earlier = new Date(2026, 11, 28, 9, 5)
    expect(formatReadTime(today.getTime())).toBe(new Intl.DateTimeFormat(undefined, time).format(today))
    expect(formatReadTime(earlier.getTime()))
      .toBe(new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', ...time }).format(earlier))
  })
})
