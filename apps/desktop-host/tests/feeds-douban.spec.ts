/** The native callback travels only through the spawning shell's correlated private channel. */
import { EventEmitter } from 'node:events'
import { Context } from '@moonweaveai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { apply } from '../src/feeds.ts'

const AUTHORIZE = 'https://www.douban.com/service/auth2/auth?client_id=045c09b3d67e222f0d141d1b837a668d&redirect_uri=https://test.douban.com/oauth-callback&response_type=code'
const CALLBACK = 'https://test.douban.com/oauth-callback?code=observed-native-code'
afterEach(() => { vi.unstubAllGlobals() })

it('validates the private shell callback, respects the Host deadline, and rejects unsolicited or malformed answers', async () => {
  const events = new EventEmitter()
  const requests: { type: string; requestId: number; operation?: string; url?: string }[] = []
  const send = vi.fn((message: { type: string; requestId: number; operation?: string; url?: string },
    answer: (error: Error | null) => void) => {
    requests.push(message)
    if (message.operation === 'catalog') events.emit('message', { type: 'desktop-feed-reply', requestId: message.requestId, result: [] })
    answer(null)
    return true
  })
  vi.stubGlobal('process', { ...process, connected: true, send,
    on: events.on.bind(events), once: events.once.bind(events), off: events.off.bind(events) })
  const ctx = new Context()
  try {
    await apply(ctx)
    const provider = ctx.get('desktopFeedProvider')
    if (!provider || !provider.authorizeDouban) throw new Error('Missing native callback carrier')
    const controller = new AbortController()
    const result = provider.authorizeDouban(AUTHORIZE, controller.signal)
    const request = requests.at(-1)
    expect(request).toMatchObject({ type: 'desktop-feed-request', operation: 'douban-authorize', url: AUTHORIZE })
    events.emit('message', { type: 'desktop-feed-reply', requestId: 999, result: CALLBACK })
    if (!request) throw new Error('Missing native authorization request')
    events.emit('message', { type: 'desktop-feed-reply', requestId: request.requestId, result: CALLBACK })
    await expect(result).resolves.toBe(CALLBACK)

    const invalid = provider.authorizeDouban(AUTHORIZE, controller.signal)
    events.emit('message', { type: 'desktop-feed-reply', requestId: requests.at(-1)?.requestId,
      result: 'https://attacker.example/oauth-callback?code=not-observed' })
    await expect(invalid).rejects.toThrow('invalid native Douban callback')
    const cancelled = provider.authorizeDouban(AUTHORIZE, controller.signal)
    const rejection = expect(cancelled).rejects.toThrow()
    controller.abort()
    await rejection
    expect(requests.at(-1)?.type).toBe('desktop-feed-cancel')
    await expect(provider.authorizeDouban('https://attacker.example/', new AbortController().signal)).rejects.toThrow('Invalid native')
    expect(requests.filter(request => request.operation === 'douban-authorize')).toHaveLength(3)
  } finally {
    await ctx.fiber.dispose()
    expect(events.listenerCount('message')).toBe(0)
    expect(events.listenerCount('disconnect')).toBe(0)
  }
})
