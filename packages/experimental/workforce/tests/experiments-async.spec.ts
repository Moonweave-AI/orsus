import { describe, expect, it } from 'vitest'
import { errorText, raceClosed } from '../src/experiments-async.ts'

describe('trial abort races', () => {
  it('describes an Error by its message and anything else by String', () => {
    expect(errorText(new Error('boom'))).toBe('boom')
    expect(errorText('boom')).toBe('boom')
    expect(errorText(4)).toBe('4')
  })

  it('rejects when the signal is already aborted', async () => {
    let calls = 0
    await expect(raceClosed(AbortSignal.abort(), () => {
      calls += 1
      return new Error('closed')
    }, Promise.resolve(1))).rejects.toThrow('closed')
    expect(calls).toBe(1)
  })

  it('rejects when the signal aborts while work is pending, then ignores a late result', async () => {
    const controller = new AbortController()
    let resolve: ((value: number) => void) | undefined
    const work = new Promise<number>((done) => { resolve = done })
    let calls = 0
    const pending = raceClosed(controller.signal, () => {
      calls += 1
      return new Error('closed')
    }, work)
    controller.abort()
    await expect(pending).rejects.toThrow('closed')
    expect(calls).toBe(1)
    resolve?.(1)
  })

  it('returns the work result and propagates its rejection', async () => {
    const controller = new AbortController()
    await expect(raceClosed(controller.signal, () => new Error('closed'), Promise.resolve(7))).resolves.toBe(7)
    const other = new AbortController()
    await expect(raceClosed(other.signal, () => new Error('closed'), Promise.reject(new Error('nope')))).rejects.toThrow('nope')
  })

  it('does not reject after success when the signal aborts', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (error: unknown): void => { unhandled.push(error) }
    process.on('unhandledRejection', onUnhandled)
    try {
      const controller = new AbortController()
      await expect(raceClosed(controller.signal, () => new Error('closed'), Promise.resolve(1))).resolves.toBe(1)
      controller.abort()
      await new Promise((resolve) => { setTimeout(resolve, 0) })
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})
