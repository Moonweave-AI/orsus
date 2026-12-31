/** Heartbeats of a helper connection, on a computer that may sleep. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startHelperHeartbeat } from '../src/lease.ts'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** A heartbeat that is never answered and fails with its signal. */
const unanswered = (signal: AbortSignal): Promise<never> => new Promise((_resolve, reject) => {
  signal.addEventListener('abort', () => { reject(new Error('no answer')) }, { once: true })
})

describe('startHelperHeartbeat', () => {
  it('reports a heartbeat that fails while the computer is awake', async () => {
    const lost = vi.fn()
    const stop = startHelperHeartbeat(3000, () => Promise.reject(new Error('closed')), lost)
    await vi.advanceTimersByTimeAsync(1000)
    expect(lost).toHaveBeenCalledWith(expect.objectContaining({ message: 'closed' }))
    stop()
  })

  it('leaves a heartbeat the computer slept through to the next one', async () => {
    let clock = 0
    const lost = vi.fn()
    const deadline = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
    const send = vi.fn((signal: AbortSignal) => signal === deadline.signal ? unanswered(signal) : Promise.resolve())
    const stop = startHelperHeartbeat(3000, send, lost, () => clock)
    await vi.advanceTimersByTimeAsync(1000)
    clock = 3_600_000
    deadline.abort()
    await vi.advanceTimersByTimeAsync(1000)
    expect(lost).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledTimes(2)
    stop()
  })
})
