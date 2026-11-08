import { describe, expect, it, vi } from 'vitest'
import { feeds } from '../../src/feed-sources/wave2/b10.ts'

function localRead(sourceName: string, flow: 'F1' | 'F3' | 'F4') {
  const command = feeds.find(source => source.sourceName === sourceName)?.commands[flow]
  if (!command || command.driver !== 'local') throw new Error(`Missing ${sourceName} ${flow}`)
  return command
}

describe('SMZDM community posts', () => {
  it('reads the recommend, section, and hot documents and drops mismatched urls', async () => {
    const recommend = localRead('什么值得买社区', 'F1')
    const section = localRead('什么值得买社区', 'F3')
    const hot = localRead('什么值得买社区', 'F4')
    const payload = {
      error_code: 0,
      data: [
        { article_hash_id: 'aggw668d', title: ' 糯玉米 ', article_url: 'https://post.smzdm.com/p/aggw668d/', publish_time: '2026-11-05 12:54:14' },
        { article_hash_id: 'talkpost', title: 'Talk', article_url: 'https://post.smzdm.com/talk/p/talkpost/', publish_time: '2026-11-05 12:00:00' },
        { article_hash_id: 'badurl00', title: 'Moved', article_url: 'https://evil.test/p/badurl00/' },
        { article_hash_id: 'short', title: 'Short', article_url: 'https://post.smzdm.com/p/short/' },
      ],
    }
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json(payload))
    expect(await recommend.read({ page: null, args: {}, fetch })).toEqual([
      { id: 'aggw668d', title: '糯玉米', url: 'https://post.smzdm.com/p/aggw668d/', publishedAt: '2026-11-05 12:54:14' },
      { id: 'talkpost', title: 'Talk', url: 'https://post.smzdm.com/talk/p/talkpost/', publishedAt: '2026-11-05 12:00:00' },
    ])
    const calls = fetch.mock.calls.map(call => requestUrl(call[0]))
    expect(calls[0]).toBe('https://post.smzdm.com/json_more/?tab_id=tuijian&p=1')
    await section.read({ page: null, args: {}, fetch })
    await hot.read({ page: null, args: {}, fetch })
    expect(fetch.mock.calls.map(call => requestUrl(call[0]))).toEqual([
      'https://post.smzdm.com/json_more/?tab_id=tuijian&p=1',
      'https://post.smzdm.com/json_more/?tab_id=196&p=1',
      'https://post.smzdm.com/hot_json_more/?unit=day',
    ])
    fetch.mockResolvedValueOnce(Response.json({ error_code: 1, data: [] }))
    await expect(recommend.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid SMZDM posts')
    fetch.mockResolvedValueOnce(new Response('no', { status: 202 }))
    await expect(recommend.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid SMZDM posts')
    expect(recommend.networkOrigins).toEqual(['https://post.smzdm.com'])
  })
})

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Expected a fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}
