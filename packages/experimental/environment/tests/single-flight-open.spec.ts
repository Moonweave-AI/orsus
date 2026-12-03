import { describe, expect, it } from 'vitest'
import { openSingleFlight, waitUnlessAborted, type OpenSlot } from '../src/index.ts'

function slot(): OpenSlot<string> {
  return { opening: undefined, openAbort: undefined }
}

describe('openSingleFlight', () => {
  it('shares one open among concurrent callers and clears the slot after it settles', async () => {
    const s = slot()
    const gate = Promise.withResolvers<string>()
    let calls = 0
    const open = (): Promise<string> => { calls += 1; return gate.promise }
    const first = openSingleFlight(s, open, undefined)
    const second = openSingleFlight(s, open, new AbortController().signal)
    expect(s.opening).toBeDefined()
    expect(s.openAbort).toBeDefined()
    gate.resolve('link')
    await expect(Promise.all([first, second])).resolves.toEqual(['link', 'link'])
    expect(calls).toBe(1)
    expect(s.opening).toBeUndefined()
    expect(s.openAbort).toBeUndefined()
  })

  it('stops only the aborting caller from waiting', async () => {
    const s = slot()
    const gate = Promise.withResolvers<string>()
    const open = (): Promise<string> => gate.promise
    const caller = new AbortController()
    const aborted = openSingleFlight(s, open, caller.signal)
    const other = openSingleFlight(s, open, undefined)
    caller.abort(new Error('caller gone'))
    await expect(aborted).rejects.toThrow('caller gone')
    expect(s.openAbort?.signal.aborted).toBe(false)
    gate.resolve('link')
    await expect(other).resolves.toBe('link')
  })

  it('cancels the shared open through the slot controller and allows a fresh open after failure', async () => {
    const s = slot()
    const open = (signal: AbortSignal): Promise<string> =>
      new Promise((_resolve, reject) => { signal.addEventListener('abort', () => { reject(new Error('cancelled')) }) })
    const pending = openSingleFlight(s, open, undefined)
    s.openAbort?.abort()
    await expect(pending).rejects.toThrow('cancelled')
    expect(s.opening).toBeUndefined()
    await expect(openSingleFlight(s, () => Promise.resolve('again'), undefined)).resolves.toBe('again')
  })
})

describe('waitUnlessAborted', () => {
  it('rejects at once for an already aborted signal', async () => {
    const signal = AbortSignal.abort(new Error('early'))
    await expect(waitUnlessAborted(Promise.resolve('x'), signal)).rejects.toThrow('early')
  })

  it('passes through the result and the failure of the awaited promise', async () => {
    const signal = new AbortController().signal
    await expect(waitUnlessAborted(Promise.resolve('x'), signal)).resolves.toBe('x')
    await expect(waitUnlessAborted(Promise.reject(new Error('boom')), signal)).rejects.toThrow('boom')
  })
})
