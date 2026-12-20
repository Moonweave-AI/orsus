// @vitest-environment jsdom
/** Cached editorial consent stays distinct from existing local News scopes and exposes ambiguous selection. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { brandString } from '@moonweaveai/orsus-brand'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { AppleNewsEditorialCacheConnection, FeedSourceId } from '@moonweaveai/orsus-feed-collector/types'
import { afterEach, expect, it, vi } from 'vitest'
import { FeedPage, type FeedPageProps } from '../src/client/FeedPage.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

it('requires independent cached-editorial consent, reports ambiguity and reads both timestamped cached views', async () => {
  const id = brandString<FeedSourceId>('apple-news-editorial-fixture')
  let state: AppleNewsEditorialCacheConnection = 'disconnected'
  const connect = vi.fn<NonNullable<FeedPageProps['connectAppleNewsEditorialCache']>>()
    .mockImplementationOnce(async () => { state = 'ambiguous-cache'; return { ok: true, value: state } })
    .mockImplementation(async () => { state = 'connected'; return { ok: true, value: state } })
  const read = vi.fn<FeedPageProps['read']>().mockImplementation(async (_source, flow) => ({ status: 'ok', fetchedAt: '2026-11-07',
    items: [{ id: `cached-${flow}`, title: flow === 'F1' ? 'Cached editorial Top Stories' : 'Cached configured Trending',
      summary: 'Local cache 2026-11-06T05:00:00.000Z · active region unverified' }] }))
  const props: FeedPageProps = { t: makeTranslate(en),
    catalog: async () => [{ id, name: 'Apple News', category: 'News', flows: ['F1', 'F2', 'F4', 'F5', 'F6'], available: [],
      nativeAccount: 'apple-news-local', nativeAppleNewsEditorialCacheFlows: ['F1', 'F4'], nativeAppleNewsCacheFlows: ['F5'],
      nativeAppleNewsFollowingCacheFlows: ['F2'], accountFlows: ['F1', 'F2', 'F4', 'F5', 'F6'] }],
    read, readInput: async () => ({ status: 'unavailable' }),
    mastodonConnection: async () => null, beginMastodon: async () => null, finishMastodon: async () => null,
    finishMastodonResult: async () => ({ ok: false, code: 'pending' }), disconnectMastodon: async () => true,
    appleNewsLocalConnection: async () => 'connected', connectAppleNewsLocal: async () => ({ ok: true, value: 'connected' }),
    disconnectAppleNewsLocal: async () => ({ ok: true, value: true }), appleNewsCacheConnection: async () => 'connected',
    connectAppleNewsCache: async () => ({ ok: true, value: 'connected' }), disconnectAppleNewsCache: async () => ({ ok: true, value: true }),
    appleNewsFollowingCacheConnection: async () => 'connected',
    connectAppleNewsFollowingCache: async () => ({ ok: true, value: 'connected' }),
    disconnectAppleNewsFollowingCache: async () => ({ ok: true, value: true }),
    appleNewsEditorialCacheConnection: async () => state, connectAppleNewsEditorialCache: connect,
    disconnectAppleNewsEditorialCache: async () => ({ ok: true, value: true }),
  }
  render(<FeedPage {...props} />)
  fireEvent.click(await screen.findByRole('button', { name: /Apple News/ }))
  fireEvent.click(screen.getByRole('button', { name: /^For You/ }))
  const consent = await screen.findByRole('button', { name: en.appleNewsEditorialCacheConnect })
  await waitFor(() => { expect(consent.hasAttribute('disabled')).toBe(false) })
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  expect(connect).not.toHaveBeenCalled(); expect(read).not.toHaveBeenCalled()
  expect(document.querySelector('[data-feed-page]')?.textContent).toMatchSnapshot('independent cached-editorial permission')
  fireEvent.click(consent)
  await screen.findByText(en.appleNewsEditorialCacheAmbiguous)
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  expect(document.querySelector('[data-feed-page]')?.textContent).toMatchSnapshot('ambiguous cache remains disconnected')
  fireEvent.click(screen.getByRole('button', { name: en.appleNewsEditorialCacheConnect }))
  await screen.findByText(en.appleNewsEditorialCacheConnected)
  expect(screen.queryByLabelText(en.appleNewsCacheChannel)).toBeNull()
  expect(screen.queryByLabelText(en.appleNewsFollowingCacheChannel)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('Cached editorial Top Stories')
  expect(read).toHaveBeenLastCalledWith(id, 'F1')
  expect(document.querySelector('[data-feed-page]')?.textContent).toMatchSnapshot('timestamped cached Top Stories')
  fireEvent.click(screen.getByRole('button', { name: /^Trending/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('Cached configured Trending')
  expect(read).toHaveBeenLastCalledWith(id, 'F4')
  expect(connect).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByRole('button', { name: /^Following/ }))
  await screen.findByText(en.appleNewsFollowingCacheConnected)
  fireEvent.click(screen.getByRole('button', { name: /^Creators/ }))
  await screen.findByText(en.appleNewsCacheConnected)
  fireEvent.click(screen.getByRole('button', { name: /^Saved & History/ }))
  await screen.findByText(en.appleNewsConnected)
  expect(screen.queryByText(en.appleNewsEditorialCacheConnected)).toBeNull()
})
