/** `defaultDnsResolver` stops waiting for an aborted lookup without leaving its late failure unhandled. */

import { afterEach, describe, expect, it, vi } from 'vitest'

const lookup = vi.hoisted(() => vi.fn())
vi.mock('node:dns/promises', () => ({ lookup }))

const { defaultDnsResolver } = await import('../src/service.ts')

describe('defaultDnsResolver cancellation', () => {
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown): void => { unhandled.push(reason) }
  afterEach(() => {
    process.removeListener('unhandledRejection', onUnhandled)
    lookup.mockReset()
  })

  it('leaves no unhandled rejection when the lookup fails after the caller aborted', async () => {
    process.on('unhandledRejection', onUnhandled)
    let fail!: (error: Error) => void
    lookup.mockReturnValue(new Promise((_resolve, reject) => { fail = reject }))
    const controller = new AbortController()
    const pending = defaultDnsResolver('late.failure.test', controller.signal)
    controller.abort(new Error('caller left'))
    await expect(pending).rejects.toThrow('caller left')

    fail(new Error('ENOTFOUND late.failure.test'))
    await new Promise<void>((resolve) => { setTimeout(resolve, 50) })
    expect(unhandled).toEqual([])
  })

  it('returns the addresses of a lookup that finishes before the abort', async () => {
    lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
    const controller = new AbortController()
    expect(await defaultDnsResolver('ok.test', controller.signal)).toEqual(['93.184.216.34'])
    controller.abort()
  })
})
