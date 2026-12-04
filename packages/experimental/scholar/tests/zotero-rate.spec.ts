/** Request spacing, `Backoff` and `Retry-After` handling, retries, and status mapping, on a deterministic clock. */

import { afterEach, describe, expect, it } from 'vitest'
import { SECRET, bootZotero, rejectedWith, reply, scripted, type ZoteroWorld } from './support/zotero-harness.ts'
import { AutoClock } from './support/harness.ts'

let world: ZoteroWorld | undefined

afterEach(async () => {
  await world?.dispose()
  world = undefined
})

const EMPTY = () => reply(200, [], { 'total-results': '0' })

describe('spacing and Backoff', () => {
  it('waits the configured interval between two requests and not before the first', async () => {
    const script = scripted(EMPTY)
    world = await bootZotero({ transport: script.transport, config: { libraryId: 12345, apiKeyRef: 'ZOTERO_API_KEY', minIntervalMs: 250 } })

    await world.zotero.collections()
    await world.zotero.collections()

    expect(world.clock.sleeps).toEqual([250])
  })

  it('holds the next request for the seconds a Backoff header asks, on a successful answer too', async () => {
    const script = scripted((_request, _url, call) => reply(200, [], { 'total-results': '0', ...call === 0 ? { backoff: '5' } : {} }))
    world = await bootZotero({ transport: script.transport })

    await world.zotero.collections()
    await world.zotero.collections()

    expect(world.clock.sleeps).toEqual([5000])
    expect(script.seen).toHaveLength(2)
  })

  it('refuses a request without sending it while the server asks for a wait above maxBackoffMs', async () => {
    const script = scripted((_request, _url, call) => reply(200, [], { 'total-results': '0', ...call === 0 ? { backoff: '120' } : {} }))
    world = await bootZotero({ transport: script.transport })

    await world.zotero.collections()
    const error = await rejectedWith(world.zotero.collections(), 'ZOTERO_RATE_LIMITED')

    expect(error.retryAfterMs).toBe(120_000)
    expect(script.seen).toHaveLength(1)
    world.clock.advance(100_000)
    await world.zotero.collections()
    expect(script.seen).toHaveLength(2)
  })

  it('ignores a Backoff header that is not a whole number of seconds', async () => {
    const script = scripted(() => reply(200, [], { 'total-results': '0', backoff: 'soon' }))
    world = await bootZotero({ transport: script.transport })
    await world.zotero.collections()
    await world.zotero.collections()
    expect(world.clock.sleeps).toEqual([])
  })
})

describe('429 and 503', () => {
  it('waits the Retry-After seconds, then repeats the request', async () => {
    const script = scripted((_request, _url, call) => call === 0 ? reply(429, '', { 'retry-after': '7' }) : EMPTY())
    world = await bootZotero({ transport: script.transport })

    await world.zotero.collections()

    expect(world.clock.sleeps).toEqual([7000])
    expect(script.seen.map(entry => entry.url.href)).toEqual([script.seen[0]?.url.href, script.seen[0]?.url.href])
  })

  it('reads a Retry-After HTTP date against the clock', async () => {
    const clock = new AutoClock()
    const date = new Date(clock.now().getTime() + 3000).toUTCString()
    const script = scripted((_request, _url, call) => call === 0 ? reply(503, '', { 'retry-after': date }) : EMPTY())
    world = await bootZotero({ transport: script.transport, clock })
    await world.zotero.collections()
    expect(clock.sleeps).toEqual([3000])
  })

  it('doubles the configured backoff when no Retry-After arrives', async () => {
    const script = scripted((_request, _url, call) => call < 2 ? reply(503) : EMPTY())
    world = await bootZotero({ transport: script.transport })
    await world.zotero.collections()
    expect(world.clock.sleeps).toEqual([1000, 2000])
  })

  it('fails with the status and wait once the retry budget is spent', async () => {
    const script = scripted(() => reply(429, '', { 'retry-after': '2' }))
    world = await bootZotero({ transport: script.transport, config: { libraryId: 12345, apiKeyRef: 'ZOTERO_API_KEY', minIntervalMs: 0, maxRetries: 1 } })

    const error = await rejectedWith(world.zotero.collections(), 'ZOTERO_RATE_LIMITED')

    expect(error).toMatchObject({ status: 429, retryAfterMs: 2000 })
    expect(script.seen).toHaveLength(2)
  })

  it('fails at once when Retry-After exceeds maxBackoffMs', async () => {
    const script = scripted(() => reply(429, '', { 'retry-after': '120' }))
    world = await bootZotero({ transport: script.transport })
    const error = await rejectedWith(world.zotero.collections(), 'ZOTERO_RATE_LIMITED')
    expect(error.retryAfterMs).toBe(120_000)
    expect(script.seen).toHaveLength(1)
    expect(world.clock.sleeps).toEqual([])
  })

  it('abandons a wait when the caller aborts', async () => {
    const script = scripted((_request, _url, call) => call === 0 ? reply(200, [], { 'total-results': '0', backoff: '5' }) : EMPTY())
    world = await bootZotero({ transport: script.transport })
    await world.zotero.collections()
    world.clock.hold = true
    const controller = new AbortController()

    const pending = rejectedWith(world.zotero.collections({}, controller.signal), 'ZOTERO_ABORTED')
    await Promise.resolve()
    controller.abort()
    await pending

    expect(script.seen).toHaveLength(1)
    await rejectedWith(world.zotero.collections({}, controller.signal), 'ZOTERO_ABORTED')
  })

  it('refuses later calls after the service is disposed', async () => {
    world = await bootZotero({ transport: scripted(EMPTY).transport })
    const { zotero } = world
    await world.dispose()
    await rejectedWith(zotero.collections(), 'ZOTERO_CLOSED')
    world = undefined
  })
})

describe('status mapping', () => {
  it.each([
    [401, 'ZOTERO_FORBIDDEN'],
    [403, 'ZOTERO_FORBIDDEN'],
    [404, 'ZOTERO_NOT_FOUND'],
    [412, 'ZOTERO_CONFLICT'],
    [400, 'ZOTERO_HTTP_ERROR'],
    [500, 'ZOTERO_HTTP_ERROR'],
  ] as const)('maps %i to %s without the key or URL in the message', async (status, code) => {
    world = await bootZotero({ transport: scripted(() => reply(status, `denied for ${SECRET}`)).transport })
    const error = await rejectedWith(world.zotero.collections(), code)
    expect(error.status).toBe(status)
    expect(error.message).not.toContain(SECRET)
    expect(error.message).not.toContain('api.zotero.org')
  })
})
