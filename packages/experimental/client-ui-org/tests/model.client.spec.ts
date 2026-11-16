/** Pure organization-chart model. */
import { describe, expect, it, vi } from 'vitest'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { failureMessage, formatTime, transportFailureMessage } from '../src/chart/model.ts'
import { peakAutonomy, worseHeartbeat } from '../src/chart/status.ts'

describe('formatting', () => {
  it('shows the clock on the same local day and adds the date on another day, never the seconds', () => {
    const day = new Date(2026, 10, 12, 18, 0, 45).getTime()
    const same = new Date(2026, 10, 12, 9, 5, 30).getTime()
    const other = new Date(2026, 10, 11, 9, 5, 30).getTime()
    expect(formatTime(same, day)).toBe(new Date(same).toLocaleString(undefined, { hour: 'numeric', minute: '2-digit' }))
    expect(formatTime(other, day)).toBe(new Date(other).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }))
    expect(formatTime(same, day)).not.toBe(new Date(same).toLocaleString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' }))
  })
})

describe('heartbeat and autonomy', () => {
  it('ranks warning above running above idle', () => {
    expect(worseHeartbeat('idle', 'running')).toBe('running')
    expect(worseHeartbeat('running', 'idle')).toBe('running')
    expect(worseHeartbeat('running', 'warning')).toBe('warning')
    expect(worseHeartbeat('warning', 'running')).toBe('warning')
  })

  it('takes the highest autonomy level and omits an empty matrix', () => {
    expect(peakAutonomy({ read: 1, spend: 3, workforce: 0 })).toBe(3)
    expect(peakAutonomy({})).toBeUndefined()
    expect(peakAutonomy(undefined)).toBeUndefined()
  })
})

describe('failure messages', () => {
  it('asks an unauthenticated caller to sign in and words every other failure generically', () => {
    expect(failureMessage(new RemoteError('org-chart/unauthenticated', 'x', { reason: 'r' }))).toEqual({ key: 'error.unauthenticated' })
    expect(failureMessage(new RemoteError('org-chart/forbidden', 'x', {}))).toEqual({ key: 'error.forbidden' })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(failureMessage(new RemoteError('gateway/internal', 'x', {}))).toEqual({ key: 'error.generic' })
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('gateway/internal'), expect.anything())
    logged.mockRestore()
  })

  it('words a call that produced no Remote result as an unreachable local service and logs it', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const down = new Error('HTTP 401')
    expect(transportFailureMessage(down)).toEqual({ key: 'error.transport' })
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('before a Remote result'), down)
    logged.mockRestore()
  })
})
