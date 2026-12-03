/** Exact AV/BV native detail identity and description-only output. */
import { expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedUnavailableError } from '../../src/feed-descriptor.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const selected = openCliFeedDescriptors.find(item => item.sourceName === 'Bilibili')
if (!selected?.detail || selected.detail.command.driver !== 'local') throw new Error('Missing native Bilibili detail reader')
const source = selected
const detail = selected.detail
const command = detail.command
if (command.driver !== 'local') throw new Error('Missing native reader')
const native = { aid: 117454235829798, bvid: 'BV1jvJa6MEUW', title: 'Native video', desc: 'Public video description', pubdate: 1700000000 }

it('uses one native view GET for large AV and equivalent BV URLs through the merged descriptor', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ code: 0, data: native }))
  for (const id of [`av${native.aid}`, native.bvid]) {
    const url = `https://www.bilibili.com/video/${id}`
    const page = feedPageFixture({ goto: async () => {}, evaluate: async (_script: unknown, args: { url: string }) => {
      const response = await fetcher(args.url)
      return { status: response.status, headers: [], bytes: [...new Uint8Array(await response.arrayBuffer())] }
    } })
    expect(await runFeedCommand(source, detail.command, page, 1, 10000, url, {
      signal: new AbortController().signal, timeoutMs: 2000,
    })).toEqual([{
      id, title: native.title, url, summary: native.desc, publishedAt: '2023-11-14T22:13:20.000Z',
      mediaType: 'video', videoUrl: url,
    }])
  }
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    `https://api.bilibili.com/x/web-interface/view?aid=${native.aid}`,
    `https://api.bilibili.com/x/web-interface/view?bvid=${native.bvid}`,
  ])
  expect(detail.legacyId?.({ id: 'https://www.bilibili.com/video/av45', url: 'https://www.bilibili.com/video/av45' })).toBe('av45')
})

it('rejects foreign aid, inconsistent BV aliases, denied data and unsafe numeric identities', async () => {
  for (const data of [{ ...native, aid: 45 }, { ...native, bvid: 'BV1xx411c7Un' }, { ...native, aid: Number.MAX_SAFE_INTEGER + 1 }]) {
    await expect(command.read({ page: null, args: { url: `https://www.bilibili.com/video/av${native.aid}` },
      fetch: async () => Response.json({ code: 0, data }) })).rejects.toThrow('identity or metadata mismatch')
  }
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ code: -403, data: null }))
  await expect(command.read({ page: null, args: { url: `https://www.bilibili.com/video/${native.bvid}` }, fetch: fetcher }))
    .rejects.toThrow('identity or metadata mismatch')
  await expect(command.read({ page: null, args: { url: 'https://www.bilibili.com/video/av2251799813685248' }, fetch: fetcher }))
    .rejects.toThrow('Invalid Bilibili AV identity')
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('releases an unread HTTP failure body and reports unavailable', async () => {
  const response = new Response('Unavailable', { status: 503 })
  const body = response.body
  if (!body) throw new Error('Missing response stream')
  const cancel = vi.spyOn(body, 'cancel')
  await expect(command.read({ page: null, args: { url: `https://www.bilibili.com/video/${native.bvid}` },
    fetch: async () => response })).rejects.toBeInstanceOf(FeedUnavailableError)
  expect(cancel).toHaveBeenCalledOnce()
})
