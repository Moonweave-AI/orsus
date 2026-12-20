// @vitest-environment jsdom
/** Selected native-followed channels require their own permission independently of Saved Stories and direct channel-cache access. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { brandString } from '@moonweaveai/orsus-brand'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { FeedSourceId } from '@moonweaveai/orsus-feed-collector/types'
import { afterEach, expect, it, vi } from 'vitest'
import { FeedPage, type FeedPageProps } from '../src/client/FeedPage.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

it('requires independent followed-channel consent and provides an actionable failed-membership recovery', async () => {
  const id = brandString<FeedSourceId>('apple-news-following-cache-fixture')
  let connected = false
  const connect = vi.fn<NonNullable<FeedPageProps['connectAppleNewsFollowingCache']>>().mockImplementation(async () => {
    connected = true; return { ok: true, value: 'connected' }
  })
  const readInput = vi.fn<FeedPageProps['readInput']>().mockResolvedValue({ status: 'ok', items: [
    { id: 'cached', title: 'Cached channel headline', summary: 'Available publisher synopsis' },
  ], fetchedAt: '2026-11-07' })
  const props: FeedPageProps = { t: makeTranslate(en),
    catalog: async () => [{ id, name: 'Apple News', category: 'News', flows: ['F2', 'F5', 'F6'], accountFlows: ['F2', 'F5', 'F6'],
      nativeAccount: 'apple-news-local', nativeAppleNewsCacheFlows: ['F5'], nativeAppleNewsFollowingCacheFlows: ['F2'],
      inputFlows: ['F2', 'F5'], inputByFlow: { F2: 'account', F5: 'account' }, available: [] }],
    read: async () => ({ status: 'unavailable' }), readInput,
    mastodonConnection: async () => null, beginMastodon: async () => null, finishMastodon: async () => null,
    finishMastodonResult: async () => ({ ok: false, code: 'pending' }), disconnectMastodon: async () => true,
    appleNewsLocalConnection: async () => 'connected', connectAppleNewsLocal: async () => ({ ok: true, value: 'connected' }),
    disconnectAppleNewsLocal: async () => ({ ok: true, value: true }), appleNewsCacheConnection: async () => 'connected',
    connectAppleNewsCache: async () => ({ ok: true, value: 'connected' }),
    appleNewsFollowingCacheConnection: async () => connected ? 'connected' : 'disconnected', connectAppleNewsFollowingCache: connect,
    disconnectAppleNewsFollowingCache: async () => ({ ok: true, value: true }),
    disconnectAppleNewsCache: async () => ({ ok: true, value: true }),
  }
  render(<FeedPage {...props} />)
  fireEvent.click(await screen.findByRole('button', { name: /Apple News/ }))
  fireEvent.click(screen.getByRole('button', { name: /^Following/ }))
  const consent = await screen.findByRole('button', { name: en.appleNewsFollowingCacheConnect })
  await waitFor(() => { expect(consent.hasAttribute('disabled')).toBe(false) })
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  expect(connect).not.toHaveBeenCalled()
  expect(readInput).not.toHaveBeenCalled()
  expect(document.querySelector('[data-feed-page]')?.textContent).toMatchSnapshot('separate followed-channel consent')
  fireEvent.click(consent)
  await screen.findByText(en.appleNewsFollowingCacheConnected)
  const input = screen.getByLabelText(en.appleNewsFollowingCacheChannel)
  fireEvent.change(input, { target: { value: 'https://apple.news/Tabcdefghijklmnopqrstuv' } })
  readInput.mockResolvedValueOnce({ status: 'failed' })
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText(en.appleNewsFollowingCacheReadFailed)
  await waitFor(() => { expect(screen.getByRole('button', { name: 'Read' }).hasAttribute('disabled')).toBe(false) })
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('Cached channel headline')
  expect(readInput).toHaveBeenLastCalledWith(id, 'F2', 'https://apple.news/Tabcdefghijklmnopqrstuv')
  fireEvent.click(screen.getByRole('button', { name: /^Creators/ }))
  await screen.findByText(en.appleNewsCacheConnected)
  fireEvent.click(screen.getByRole('button', { name: /^Saved & History/ }))
  await screen.findByText(en.appleNewsConnected)
  expect(screen.queryByText(en.appleNewsFollowingCacheConnected)).toBeNull()
})
