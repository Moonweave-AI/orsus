import { describe, expect, it } from 'vitest'
import { socialInputs } from '../src/routes/social-inputs.ts'

describe('public social resource selectors', () => {
  it('uses a Bluesky handle as a single author query parameter', () => {
    const adapter = socialInputs.get('Bluesky')!
    const endpoint = adapter.resolve('@ATProto.com', 'F5')!
    expect(endpoint.origin).toBe('https://public.api.bsky.app')
    expect(endpoint.searchParams.get('actor')).toBe('atproto.com')
    expect(adapter.resolve('atproto.com&limit=100', 'F5')).toBeUndefined()
  })

  it('reads only public Mastodon link cards from a selected server', async () => {
    const adapter = socialInputs.get('Mastodon')!
    expect(adapter.resolve('https://mastodon.social', 'F4')?.href).toBe('https://mastodon.social/api/v1/trends/links')
    expect(adapter.resolve('https://mastodon.social/some/path', 'F4')).toBeUndefined()
    expect(adapter.resolve('https://mastodon.social/@Gargron', 'F5')?.href).toBe('https://mastodon.social/api/v1/accounts/lookup?acct=Gargron')
    expect(adapter.resolve('https://mastodon.social/@Gargron@example.com', 'F5')?.searchParams.get('acct')).toBe('Gargron@example.com')
    expect(adapter.resolve('https://mastodon.social/@bad.name', 'F5')).toBeUndefined()
    const statuses = await adapter.read!(new URL('https://mastodon.social/api/v1/accounts/lookup?acct=Gargron'), async (target) => {
      if (target.pathname.endsWith('/lookup')) return JSON.stringify({ id: '1' })
      return JSON.stringify([{ id: '9', url: 'https://mastodon.social/@Gargron/1', content: ' Hello ', created_at: '2026-11-05T00:00:00.000Z', visibility: 'public' }])
    })
    expect(statuses).toEqual([{ id: 'https://mastodon.social/@Gargron/1', url: 'https://mastodon.social/@Gargron/1', title: 'Hello',
      publishedAt: '2026-11-05T00:00:00.000Z', content: { format: 'html', text: ' Hello ' } }])
    expect(adapter.parse?.(JSON.stringify([
      { url: 'https://example.com/story', title: ' Story ', description: 'Notes' },
      { url: 'javascript:alert(1)', title: 'Unsafe' },
    ]))).toEqual([{ id: 'https://example.com/story', title: 'Story', url: 'https://example.com/story', summary: 'Notes' }])
    expect(() => adapter.parse?.('{"error":"private"}')).toThrow()
  })
})
