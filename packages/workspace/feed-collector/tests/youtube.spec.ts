import { Context } from '@moonweaveai/cordis'
import { Innertube, YTNodes } from 'youtubei.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import FeedController from '../src/index.ts'
import { boundedFetch } from '../src/bounded-fetch.ts'

const controller = (timeoutMs = 1000) => new FeedController(new Context(), {
  timeoutMs, maxBytes: 1024, maxItems: 30, refreshIntervalMs: 1000,
  maxInputReads: 4, maxInputRedirects: 3, mastodonAuthorizationTimeoutMs: 300000,
  authorizationBroker: 'https://auth.moonweaveai.org',
})

const id = 'UCBR8-60-B28hp2BmDPdntcQ'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('YouTube transport', () => {
  it('maps channel videos without inventing publication dates', async () => {
    const client = Object.create(Innertube.prototype) as Innertube
    const video = new YTNodes.LockupView({
      contentId: 'abc123xyz00', contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
      metadata: { lockupMetadataViewModel: { title: { content: 'A video' } } },
    })
    Object.defineProperty(client, 'getChannel', { value: async () => ({ getVideos: async () => ({ videos: [video] }) }) })
    vi.spyOn(Innertube, 'create').mockResolvedValue(client)
    const service = controller()
    const source = service.catalog().find(row => row.name === 'YouTube')!
    expect(await service.readInput(source.id, 'F5', id)).toMatchObject({
      status: 'ok', items: [{ id: 'abc123xyz00', title: 'A video', url: 'https://www.youtube.com/watch?v=abc123xyz00' }],
    })
    const result = await service.readInput(source.id, 'F5', id)
    if (result.status !== 'ok') throw new Error('Expected a snapshot')
    expect(result.items[0]).not.toHaveProperty('publishedAt')
  })

  it('cancels a pending request when the read is stopped', async () => {
    let aborted = false
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')) }, { once: true })
    }))
    const cancellation = new AbortController()
    const pending = boundedFetch('https://www.youtube.com/', undefined, cancellation.signal, 1024)
    cancellation.abort()
    await expect(pending).rejects.toThrow('aborted')
    expect(aborted).toBe(true)
  })

  it('rejects cross-origin requests and limits requests and response size', async () => {
    const networkFetch = vi.fn(async () => new Response('ok'))
    vi.stubGlobal('fetch', networkFetch)
    const service = controller()
    const source = service.catalog().find(row => row.name === 'YouTube')!
    const create = vi.spyOn(Innertube, 'create')
    create.mockImplementationOnce(async (config) => {
      await config?.fetch?.('https://evil.example/', { method: 'POST' })
      throw new Error('unexpected success')
    })
    expect(await service.readInput(source.id, 'F5', id)).toEqual({ status: 'failed' })
    expect(networkFetch).not.toHaveBeenCalled()
    create.mockImplementationOnce(async (config) => {
      for (let i = 0; i < 3; i++) await config?.fetch?.('https://www.youtube.com/youtubei/v1/browse', { method: 'POST', body: '{}' })
      throw new Error('unexpected success')
    })
    expect(await service.readInput(source.id, 'F5', id)).toEqual({ status: 'failed' })
    expect(networkFetch).toHaveBeenCalledTimes(2)
    expect(networkFetch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ method: 'POST', redirect: 'error', body: '{}' }))
    let captured: typeof fetch | undefined
    create.mockImplementationOnce(async (config) => {
      captured = config?.fetch
      throw new Error('stop after capturing transport')
    })
    expect(await service.readInput(source.id, 'F5', id)).toEqual({ status: 'failed' })
    if (!captured) throw new Error('Missing transport')
    networkFetch.mockResolvedValueOnce(new Response('x'.repeat(1025)))
    await expect(captured('https://www.youtube.com/youtubei/v1/browse', { method: 'POST', body: '{}' }))
      .rejects.toThrow('Feed response too large')
  })
})
