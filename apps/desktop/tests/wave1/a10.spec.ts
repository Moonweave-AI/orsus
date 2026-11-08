import { expect, it, vi } from 'vitest'
import { feeds } from '../../src/feed-sources/wave1/a10.ts'

function local(sourceName: string, flow: 'F4' | 'F5') {
  const command = feeds.find(source => source.sourceName === sourceName)?.commands[flow]
  if (!command || command.driver !== 'local') throw new Error(`Missing local reader ${sourceName} ${flow}`)
  return command
}

it('reads We Work Remotely listings and the ModelScope default ranking', async () => {
  const jobs = local('We Work Remotely', 'F5')
  const models = local('魔搭ModelScope', 'F4')
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response('down', { status: 503 }))
    .mockResolvedValueOnce(new Response('hello'))
    .mockResolvedValueOnce(new Response('<?xml version="1.0"?><rss></rss>'))
    .mockResolvedValueOnce(new Response([
      '<rss><item><title> </title><link>https://weworkremotely.com/remote-jobs/blank</link></item>',
      '<item><title><![CDATA[ Designer ]]></title><guid>https://weworkremotely.com/remote-jobs/old</guid>',
      '<link>https://weworkremotely.com/remote-jobs/new</link><pubDate>Tue, 03 Nov 2026 17:00:21 +0000</pubDate>',
      '<description>&lt;p&gt;Research &amp;amp; design&lt;/p&gt;</description></item>',
      '<item><title>Plain</title><link>https://evil.example/a</link></item>',
      '<item><title>Other provider page</title><link>https://weworkremotely.com/top-trending-remote-jobs</link></item></rss>',
    ].join('')))
    .mockResolvedValueOnce(new Response('down', { status: 502 }))
    .mockResolvedValueOnce(Response.json({ Code: 500, Data: { Model: { Models: [] } } }))
    .mockResolvedValueOnce(Response.json({ Code: 200, Data: {} }))
    .mockResolvedValueOnce(Response.json({ Code: 200, Data: { Model: { Models: [
      { Path: 'org', Name: 'model', ChineseName: '模型' },
      { Path: 'org', Name: 'plain', ChineseName: '' },
      { Path: 'org', Name: 'fallback' },
      { Path: '', Name: 'bad' },
      { Path: 'org', Name: '' },
      { Path: 1, Name: 'nope' },
      { Path: 'org', Name: 2 },
    ] } } }))
  await expect(jobs.read({ page: null, args: {}, fetch })).rejects.toThrow('We Work Remotely returned HTTP 503')
  await expect(jobs.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid We Work Remotely feed')
  await expect(jobs.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid We Work Remotely feed')
  expect(await jobs.read({ page: null, args: {}, fetch })).toEqual([
    { id: 'https://weworkremotely.com/remote-jobs/new', title: 'Designer', url: 'https://weworkremotely.com/remote-jobs/new', publishedAt: 'Tue, 03 Nov 2026 17:00:21 +0000', content: '<p>Research &amp; design</p>' },
  ])
  expect(fetch.mock.calls[3]?.[0]).toBe('https://weworkremotely.com/remote-jobs.rss')
  await expect(models.read({ page: null, args: {}, fetch })).rejects.toThrow('ModelScope returned HTTP 502')
  await expect(models.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid ModelScope models response')
  await expect(models.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid ModelScope models response')
  expect(await models.read({ page: null, args: {}, fetch })).toEqual([
    { url: 'https://modelscope.cn/models/org/model', title: '模型' },
    { url: 'https://modelscope.cn/models/org/plain', title: 'plain' },
    { url: 'https://modelscope.cn/models/org/fallback', title: 'fallback' },
  ])
  const body = fetch.mock.calls[7]?.[1]?.body
  if (typeof body !== 'string') throw new Error('Expected the ModelScope JSON request body')
  const request: unknown = JSON.parse(body)
  expect(request).toMatchObject({ SortBy: 'Default' })
  expect(fetch.mock.calls[7]?.[1]?.method).toBe('PUT')
  expect(feeds.map(source => [source.sourceName, source.origin, Object.keys(source.commands)])).toEqual([
    ['We Work Remotely', 'https://weworkremotely.com', ['F5']],
    ['魔搭ModelScope', 'https://modelscope.cn', ['F4']],
    ['Instagram', 'https://www.instagram.com', ['F1', 'F2', 'F5', 'F6']],
    ['Reddit', 'https://www.reddit.com', ['F2', 'F6']],
    ['X Twitter', 'https://x.com', ['F3', 'F5']],
  ])
})
