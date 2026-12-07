/** AP's registered worker reads the same native analytics query as the Host. */
import { afterEach, expect, it, vi } from 'vitest'
import { AP_MOST_READ_API } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import { openCliFeedDescriptors, runFeedCommand, loadOpenCliCommand } from '../../src/feed-adapters.ts'
import { createFeedFetch } from '../../src/feed-http.ts'
import { FeedUnavailableError } from '../../src/feed-descriptor.ts'

const id = (rank: number) => String(rank).repeat(32)
afterEach(() => vi.unstubAllGlobals())

it('runs the actual browser-free AP command through the worker network guard', async () => {
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'Associated Press AP')!
  const command = source.commands.F4!
  await expect(loadOpenCliCommand(command)).resolves.toMatchObject({ browser: false, access: 'read' })
  const items = [1, 2].map(rank => ({ __typename: 'PagePromo', type: 'brightspot.story.Story',
    title: `Ranked headline ${rank}`, description: `Native synopsis ${rank}`,
    url: `https://apnews.com/article/selected-${id(rank)}`, graphqlPath: `/article/selected-${id(rank)}` }))
  const response = { data: { Screen: { canonicalLink: 'https://apnews.com/', pageTypeName: 'Home', production: true,
    main: [{ __typename: 'ColumnContainer', columns: [{ __typename: 'PageListModule', title: 'Most Read',
      anchorId: 'most-read', listType: 'ParselyAnalyticsPageItemStream', mobileListModuleStyle: 'PageListRightRailA', items }] }] } } }
  const signal = new AbortController().signal
  const transport = vi.fn<typeof fetch>(async (url) => {
    expect(url).toBe(AP_MOST_READ_API)
    return Response.json(response)
  })
  vi.stubGlobal('fetch', createFeedFetch([source.origin], 1, 2_097_152, signal, transport))
  await expect(runFeedCommand(source, command, null, 20, 2_097_152, undefined, { signal, timeoutMs: 5000 }))
    .resolves.toMatchObject([{ id: id(1), summary: 'AP Most Read · #1\nNative synopsis 1' }, { id: id(2) }])
  expect(transport).toHaveBeenCalledTimes(1)
  expect(source.commands.F5).toBeDefined()
  expect(source.detail).toBeDefined()
})

it('does not retry or convert a provider refusal into a guest ranking', async () => {
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'Associated Press AP')!
  const fetcher = vi.fn<typeof fetch>(async () => new Response('Denied', { status: 403 }))
  vi.stubGlobal('fetch', fetcher)
  await expect(runFeedCommand(source, source.commands.F4!, null, 20, 2_097_152)).rejects.toBeInstanceOf(FeedUnavailableError)
  expect(fetcher).toHaveBeenCalledTimes(1)
})
