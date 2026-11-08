import { expect, it, vi } from 'vitest'
import { getRegistry } from '@jackwener/opencli/registry'
import type { IPage } from '@jackwener/opencli/types'
import { batch05Feeds } from '../src/feed-sources/batch-05.ts'
import { normalizeOpenCliRows } from '../src/feed-adapters.ts'

it('reads recent Mubu documents and rejects an unauthenticated session', async () => {
  const registryUrl = import.meta.resolve('@jackwener/opencli/registry')
  await import(new URL('../../clis/mubu/recent.js', registryUrl).href)
  const command = getRegistry().get('mubu/recent')
  if (!command?.func || command.browser === false) throw new Error('Missing Mubu command')
  const evaluate = vi.fn().mockResolvedValue({ ok: true, data: { code: 0, data: { documents: [{ id: 'doc1', name: 'Notes', updateTime: 0 }] } } })
  const page = new Proxy({} as IPage, { get(_target, property) {
    if (property === 'goto') return vi.fn()
    if (property === 'evaluate') return evaluate
    throw new Error(`Unexpected page method: ${String(property)}`)
  } })
  const rows = await command.func(page, { limit: 10 })
  expect(normalizeOpenCliRows(rows, 10, 4096, batch05Feeds[0]!.commands.F6!.fields)).toEqual([{ id: 'doc1', title: 'Notes' }])
  expect(evaluate).toHaveBeenCalledWith(expect.stringContaining('recent'))
  evaluate.mockResolvedValue({ error: 'no token' })
  await expect(command.func(page, { limit: 10 })).rejects.toThrow('logged-in')
})

it('reads signed-in Flomo memos and rejects a missing token', async () => {
  const registryUrl = import.meta.resolve('@jackwener/opencli/registry')
  await import(new URL('../../clis/flomo/memos.js', registryUrl).href)
  const command = getRegistry().get('flomo/memos')
  if (!command?.func || command.browser === false) throw new Error('Missing Flomo command')
  const evaluate = vi.fn().mockResolvedValue('test-token')
  const page = new Proxy({} as IPage, { get(_target, property) {
    if (property === 'wait') return vi.fn().mockResolvedValue(undefined)
    if (property === 'evaluate') return evaluate
    throw new Error(`Unexpected page method: ${String(property)}`)
  } })
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 0, data: [{ slug: 'memo1', content: 'A memo', created_at: '2026-01-01' }] })))
  vi.stubGlobal('fetch', fetch)
  try {
    const rows = await command.func(page, { limit: 10 })
    expect(normalizeOpenCliRows(rows, 10, 4096, batch05Feeds[1]!.commands.F6!.fields)).toEqual([
      { id: 'memo1', title: 'A memo', url: 'https://v.flomoapp.com/mine/?memo_id=memo1', publishedAt: '2026-01-01',
        content: { format: 'text', text: 'A memo' } },
    ])
    const requestUrl: unknown = fetch.mock.calls[0]?.[0]
    const requestOptions: unknown = fetch.mock.calls[0]?.[1]
    expect(requestUrl).toMatch(/^https:\/\/flomoapp\.com\/api\/v1\/memo\/updated\//)
    expect(requestOptions).toMatchObject({ headers: { Authorization: 'Bearer test-token' } })
    evaluate.mockResolvedValue(null)
    await expect(command.func(page, { limit: 10 })).rejects.toThrow('signed-in')
  } finally {
    vi.unstubAllGlobals()
  }
})
