import { describe, expect, it } from 'vitest'
import {
  formatPublishedDate, formatTransferSpeed, isUpdateBusy, isWebUrl, parseHostUpdateStatus, updateProgressPercent,
} from '../src/release-update.ts'

describe('release update helpers', () => {
  it('marks working phases busy and derives their progress', () => {
    expect(['checking', 'downloading', 'verifying', 'installing'].every(isUpdateBusy)).toBe(true)
    expect(isUpdateBusy('ready')).toBe(false)
    expect(updateProgressPercent(undefined)).toBeUndefined()
    expect(updateProgressPercent({ phase: 'checking' })).toBeUndefined()
    expect(updateProgressPercent({ phase: 'downloading' })).toBe(0)
    expect(updateProgressPercent({ phase: 'downloading', percent: 140.4 })).toBe(100)
    expect(updateProgressPercent({ phase: 'installing' })).toBe(100)
    expect(updateProgressPercent({ phase: 'verifying' })).toBe(100)
  })

  it('accepts only web release URLs and readable dates and rates', () => {
    expect(isWebUrl('https://example.test/r')).toBe(true)
    expect(isWebUrl('http://example.test/r')).toBe(true)
    for (const url of [undefined, '', 'javascript:alert(1)', 'not a url']) expect(isWebUrl(url)).toBe(false)
    expect(formatPublishedDate('2026-05-04T12:00:00Z')).toBe('2026-05-04')
    for (const raw of [undefined, '', 'soon']) expect(formatPublishedDate(raw)).toBeUndefined()
    expect(formatTransferSpeed(512)).toBe('512 B/s')
    expect(formatTransferSpeed(2048)).toBe('2 KB/s')
    expect(formatTransferSpeed(3 * 1024 * 1024)).toBe('3.0 MB/s')
    expect(formatTransferSpeed(2 * 1024 ** 3)).toBe('2.0 GB/s')
    for (const rate of [undefined, 0, Number.NaN]) expect(formatTransferSpeed(rate)).toBeUndefined()
  })

  it('validates a Host status body and drops fields of the wrong type', () => {
    for (const raw of [null, 'x', { phase: 'downloading' }]) expect(parseHostUpdateStatus(raw)).toBeUndefined()
    expect(parseHostUpdateStatus({ phase: 'idle', version: 1, notes: 'n', releaseUrl: '' })).toEqual({ presentation: { phase: 'idle' } })
    expect(parseHostUpdateStatus({
      phase: 'error', version: '2.0', notes: ['a', '', 3], publishedAt: 'p', releaseUrl: 'u', currentVersion: '1.0',
    })).toEqual({
      presentation: { phase: 'error', version: '2.0', notes: ['a'], publishedAt: 'p', releaseUrl: 'u', failure: 'check' },
      currentVersion: '1.0',
    })
  })
})
