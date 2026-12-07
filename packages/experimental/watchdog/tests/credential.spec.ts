/** Credential admission and revocation through the real Connection resolver without a socket. */
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import { MAX_CLOCK_DELAY_MS } from '@moonweaveai/orsus-util-time'
import { installWatchdogCredential, readWatchdogToken } from '../src/credential.ts'
import { mountWatchdogTransportHost, WATCHDOG_FIXTURE_TOKEN } from './transport-host.ts'
import { START } from './harness.ts'

it('reads only valid dedicated credentials', () => {
  expect(readWatchdogToken({ ORSUS_WATCHDOG_TOKEN: WATCHDOG_FIXTURE_TOKEN }, 'ORSUS_WATCHDOG_TOKEN')).toBe(WATCHDOG_FIXTURE_TOKEN)
  expect(() => readWatchdogToken({}, 'ORSUS_WATCHDOG_TOKEN')).toThrow()
  expect(() => readWatchdogToken({ ORSUS_WATCHDOG_TOKEN: 'invalid' }, 'ORSUS_WATCHDOG_TOKEN')).toThrow()
  expect(() => readWatchdogToken({}, 'API_KEY')).toThrow()
})

describe('credential lifetime', () => {
  it('rejects absent, expired, fractional, and overlong expiries', async () => {
    const { ctx } = await mountWatchdogTransportHost(false)
    onTestFinished(() => ctx.fiber.dispose())
    const clock = createFakeClock(new Date(START))
    for (const expiry of [undefined, 'bad', String(START), String(START + 0.5), String(START + MAX_CLOCK_DELAY_MS + 1)]) {
      expect(() => installWatchdogCredential(ctx, WATCHDOG_FIXTURE_TOKEN, expiry, clock)).toThrow()
    }
  })

  it('requires an exact bearer and private Peer, then revokes on timer expiry', async () => {
    const { ctx } = await mountWatchdogTransportHost(false)
    onTestFinished(() => ctx.fiber.dispose())
    const clock = createFakeClock(new Date(START))
    const rpc = ctx.connection.rpc
    const getter = vi.spyOn(ctx.connection, 'rpc', 'get').mockReturnValue(rpc)
    onTestFinished(() => { getter.mockRestore() })
    const scope = vi.spyOn(rpc, 'scopeStandaloneUnaryPeer')
    const accepts = installWatchdogCredential(ctx, WATCHDOG_FIXTURE_TOKEN, String(START + 1000), clock)
    const resolve = scope.mock.calls[0]![1]
    expect(resolve(undefined)).toBeUndefined()
    expect(resolve('invalid')).toBeUndefined()
    expect(resolve(`Bearer ${'b'.repeat(64)}`)).toBeUndefined()
    const admitted = resolve(`Bearer ${WATCHDOG_FIXTURE_TOKEN}`)!
    expect(accepts(admitted.peer)).toBe(true)
    expect(accepts(ctx.connection.browserPeer)).toBe(false)
    const now = vi.spyOn(clock, 'now').mockReturnValue(new Date(START + 1000))
    expect(admitted.isCurrent()).toBe(false)
    now.mockRestore()
    await clock.advance(1000)
    expect(admitted.peer.signal.aborted).toBe(true)
    expect(resolve(`Bearer ${WATCHDOG_FIXTURE_TOKEN}`)).toBeUndefined()
  })

  it('refuses a disposed Peer even before its expiry time', async () => {
    const { ctx } = await mountWatchdogTransportHost(false)
    onTestFinished(() => ctx.fiber.dispose())
    const rpc = ctx.connection.rpc
    const getter = vi.spyOn(ctx.connection, 'rpc', 'get').mockReturnValue(rpc)
    onTestFinished(() => { getter.mockRestore() })
    const scope = vi.spyOn(rpc, 'scopeStandaloneUnaryPeer')
    const clock = createFakeClock(new Date(START))
    const accepts = installWatchdogCredential(ctx, WATCHDOG_FIXTURE_TOKEN, String(START + 1000), clock)
    const admitted = scope.mock.calls[0]![1](`Bearer ${WATCHDOG_FIXTURE_TOKEN}`)!
    await admitted.peer.dispose()
    expect(accepts(admitted.peer)).toBe(false)
  })
})
