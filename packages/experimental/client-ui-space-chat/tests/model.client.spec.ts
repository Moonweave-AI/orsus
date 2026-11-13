/** Pure chat model: times, failure notices, skip keys, tallies, and mentions. */
import { describe, expect, it } from 'vitest'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { failureNotice, formatTime, insertMention, mentionRuns, skipKey, tally } from '../src/chat/model.ts'
import { ANALYST, ME } from './support.client.ts'

describe('formatting', () => {
  it('shows the clock on the same local day and adds the date on another day', () => {
    const day = new Date(2026, 10, 12, 18, 0, 45).getTime()
    const same = new Date(2026, 10, 12, 9, 5, 30).getTime()
    const other = new Date(2026, 10, 11, 9, 5, 30).getTime()
    expect(formatTime(same, day)).toBe(new Date(same).toLocaleString(undefined, { hour: 'numeric', minute: '2-digit' }))
    expect(formatTime(other, day)).toBe(new Date(other).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }))
  })
})

describe('failure notices', () => {
  it('words each failure kind, keeps a known refusal code, and shows an unknown one', () => {
    expect(failureNotice(new RemoteError('space-chat/unauthenticated', 'x', { reason: 'r' }))).toEqual({ key: 'error.unauthenticated' })
    expect(failureNotice(new RemoteError('space-chat/invalid-request', 'x', { reason: 'r' }))).toEqual({ key: 'error.invalid' })
    expect(failureNotice(new RemoteError('space-chat/rejected', 'x', { source: 'bus', code: 'thread-frozen' }))).toEqual({ key: 'reject.thread-frozen' })
    expect(failureNotice(new RemoteError('space-chat/rejected', 'x', { source: 'chat', code: 'brand-new' }))).toEqual({ key: 'error.rejected', params: { code: 'brand-new' } })
    expect(failureNotice(new RemoteError('gateway/internal', 'x', {}))).toEqual({ key: 'error.generic' })
  })
})

describe('deliveries', () => {
  it('maps a skip reason to its key and an unknown reason to the generic key', () => {
    expect(skipKey('paused')).toBe('skip.paused')
    expect(skipKey('duties-unavailable')).toBe('skip.duties-unavailable')
    expect(skipKey('something-new')).toBe('skip.other')
  })

  it('counts each status', () => {
    expect(tally([
      { status: 'delivered', resident: ANALYST, mode: 'steer' },
      { status: 'skipped', resident: ANALYST, reason: 'paused' },
      { status: 'failed', resident: ANALYST, phase: 'deliver', outcome: 'unknown', message: 'x' },
      { status: 'failed', resident: ANALYST, phase: 'admission', outcome: 'not-delivered', message: 'y' },
    ])).toEqual({ delivered: 1, skipped: 1, failed: 2 })
  })
})

describe('mentions', () => {
  it('replaces a known resident mention with its name and keeps unknown tokens as text', () => {
    expect(mentionRuns('hi @agent:res-analyst and @agent:ghost bye', [ME, ANALYST])).toEqual([
      { text: 'hi ', mention: false },
      { text: '@Analyst', mention: true },
      { text: ' and @agent:ghost bye', mention: false },
    ])
    expect(mentionRuns('@agent:res-analyst', [ANALYST])).toEqual([{ text: '@Analyst', mention: true }])
    expect(mentionRuns('', [ANALYST])).toEqual([])
  })

  it('inserts a token at the caret with spacing only where needed', () => {
    expect(insertMention('', { start: 0, end: 0 }, 'r1')).toEqual({ text: '@agent:r1 ', caret: 10 })
    expect(insertMention('hello', { start: 5, end: 5 }, 'r1')).toEqual({ text: 'hello @agent:r1 ', caret: 16 })
    expect(insertMention('hello ', { start: 6, end: 6 }, 'r1').text).toBe('hello @agent:r1 ')
    expect(insertMention('a b', { start: 2, end: 3 }, 'r1').text).toBe('a @agent:r1 ')
  })
})
