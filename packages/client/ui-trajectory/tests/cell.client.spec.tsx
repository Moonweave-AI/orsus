/** Exact millisecond duration labels. */
import { describe, expect, it } from 'vitest'
import { formatDurationMillis as formatDurationMillisWithLocale } from '../src/client/trajectory-record.ts'
import { t } from './locale.client.ts'

const formatDurationMillis = (value: number | null) => formatDurationMillisWithLocale(value, t)

describe('formatDurationMillis', () => {
  it('formats exact millisecond labels with thousands separators', () => {
    expect(formatDurationMillis(0)).toBe('0 ms')
    expect(formatDurationMillis(29)).toBe('29 ms')
    expect(formatDurationMillis(500)).toBe('500 ms')
    expect(formatDurationMillis(1_500)).toBe('1,500 ms')
    expect(formatDurationMillis(235_200)).toBe('235,200 ms')
    expect(formatDurationMillis(null)).toBe('—')
    expect(formatDurationMillis(Number.NaN)).toBe('—')
  })
})
