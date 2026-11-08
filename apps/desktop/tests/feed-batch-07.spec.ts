import { expect, it, vi } from 'vitest'
import { batch07Feeds } from '../src/feed-sources/batch-07.ts'

it('reads updated ModelScope models through the provided transport', async () => {
  const command = batch07Feeds.find(source => source.sourceName === '魔搭ModelScope')!.commands.F5!
  if (command.driver !== 'local') throw new Error('Expected local reader')
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ Code: 200, Data: { Model: { Models: [
    { Path: 'org', Name: 'model', ChineseName: '模型' }, { Path: '', Name: 'bad' },
  ] } } })))
  expect(await command.read({ page: null, args: {}, fetch: fetcher })).toEqual([
    { url: 'https://modelscope.cn/models/org/model', title: '模型' },
  ])
  expect(fetcher.mock.calls[0]?.[1]?.method).toBe('PUT')
})
