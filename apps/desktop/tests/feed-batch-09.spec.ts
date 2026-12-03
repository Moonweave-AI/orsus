import { feedPageFixture } from './feed-page-fixture.ts'
import { expect, it, vi } from 'vitest'
import { getRegistry } from '@jackwener/opencli/registry'
import { batch09Feeds } from '../src/feed-sources/batch-09.ts'
import { normalizeOpenCliRows } from '../src/feed-adapters.ts'

it('reads selected stock discussions through the installed adapter', async () => {
  const command = batch09Feeds[0]!.commands.F3!
  const registry = import.meta.resolve('@jackwener/opencli/registry')
  await import(new URL('../../clis/xueqiu/comments.js', registry).href)
  const evaluate = vi.fn().mockResolvedValue({
    status: 200, contentType: 'application/json', textSnippet: '',
    json: { list: [{ id: 123, user: { id: 42, screen_name: 'A' }, description: 'Discussion', created_at: 1700000000000 }] },
  })
  const page = feedPageFixture({ goto: vi.fn(), evaluate })
  const installed = getRegistry().get('xueqiu/comments')
  if (!installed?.func || installed.browser === false) throw new Error('Missing browser comments command')
  const result = await installed.func(page, { symbol: 'SH600519', limit: 1 })
  expect(evaluate.mock.calls[0]?.[0]).toContain('symbol=SH600519')
  expect(normalizeOpenCliRows(result, 10, 4096, command.fields)).toEqual([{
    id: 'https://xueqiu.com/42/123', title: 'Discussion', url: 'https://xueqiu.com/42/123',
    publishedAt: '2023-11-14T22:13:20.000Z', author: 'A', mediaType: 'article',
  }])
})
