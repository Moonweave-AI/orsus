import { feedPageFixture } from '../feed-page-fixture.ts'
import { describe, expect, it, vi } from 'vitest'
import type { IPage } from '@jackwener/opencli/types'
import type { FeedFlow } from '@moonweaveai/cantilune-feed-collector/types'
import { feeds } from '../../src/feed-sources/wave2/b20.ts'

function local(sourceName: string, flow: FeedFlow) {
  const command = feeds.find(source => source.sourceName === sourceName)?.commands[flow]
  if (!command || command.driver !== 'local') throw new Error(`Missing local reader ${sourceName}/${flow}`)
  return command
}

function page(evaluate: (_script: string) => Promise<unknown>): IPage {
  return feedPageFixture({ goto: async () => {}, evaluate, fetchJson: async () => ({}) })
}

const fetch = vi.fn<typeof globalThis.fetch>()

describe('b20 desktop feeds', () => {
  it('reads the signed-in Pixelfed home timeline', async () => {
    const home = local('Pixelfed', 'F2')
    await expect(home.read({ page: null, args: {}, fetch })).rejects.toThrow('Pixelfed following timeline requires a signed-in page')
    const evaluate = vi.fn(async (_input: string) => [
      { id: '10', content_text: ' Home ', url: 'https://pixelfed.social/p/ada/10', created_at: '2026-11-05T00:00:00.000Z' },
      { id: '11', sensitive: true, content_text: 'hidden' },
      { id: 'nope', content_text: 'bad' },
    ])
    expect(await home.read({ page: page(evaluate), args: {}, fetch })).toEqual([{
      id: '10', title: 'Home', url: 'https://pixelfed.social/p/ada/10', publishedAt: '2026-11-05T00:00:00.000Z',
    }])
    expect(String(evaluate.mock.calls[0]?.[0])).toContain('/api/v1/timelines/home')
    await expect(home.read({ page: page(vi.fn(async () => ({ error: 'session', status: 401 }))), args: {}, fetch })).rejects.toThrow('Pixelfed session is missing')
    await expect(home.read({ page: page(vi.fn(async () => ({ error: 'http', status: 500 }))), args: {}, fetch })).rejects.toThrow('Pixelfed returned HTTP 500')
    await expect(home.read({ page: page(vi.fn(async () => ({ error: 'malformed' }))), args: {}, fetch })).rejects.toThrow('Invalid Pixelfed home')
    await expect(home.read({ page: page(vi.fn(async () => ({}))), args: {}, fetch })).rejects.toThrow('Invalid Pixelfed home')
  })
})
