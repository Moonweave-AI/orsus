// @vitest-environment jsdom
/** Cached channel selection requires a separate local scope even when Saved Stories is connected. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { brandString } from '@moonweaveai/orsus-brand'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { FeedSourceId } from '@moonweaveai/orsus-feed-collector/types'
import { afterEach, expect, it, vi } from 'vitest'
import { FeedPage, type FeedPageProps } from '../src/client/FeedPage.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

it('keeps cached-channel access separate from saved consent and uses the selected official share URL', async () => {
  const id = brandString<FeedSourceId>('apple-news-cache-fixture')
  const connect = vi.fn<NonNullable<FeedPageProps['connectAppleNewsCache']>>().mockResolvedValue({ ok: true, value: 'connected' })
  const readInput = vi.fn<FeedPageProps['readInput']>().mockResolvedValue({ status: 'ok', items: [
    { id: 'cached', title: 'Cached channel headline', summary: 'Available publisher synopsis' },
  ], fetchedAt: '2026-11-07' })
  const props: FeedPageProps = { t: makeTranslate(en),
    catalog: async () => [{ id, name: 'Apple News', category: 'News', flows: ['F5', 'F6'], accountFlows: ['F5', 'F6'],
      nativeAccount: 'apple-news-local', nativeAppleNewsCacheFlows: ['F5'], inputFlows: ['F5'], inputByFlow: { F5: 'account' }, available: [] }],
    read: async () => ({ status: 'unavailable' }), readInput,
    mastodonConnection: async () => null, beginMastodon: async () => null, finishMastodon: async () => null,
    finishMastodonResult: async () => ({ ok: false, code: 'pending' }), disconnectMastodon: async () => true,
    appleNewsLocalConnection: async () => 'connected', connectAppleNewsLocal: async () => ({ ok: true, value: 'connected' }),
    disconnectAppleNewsLocal: async () => ({ ok: true, value: true }), appleNewsCacheConnection: async () => 'disconnected', connectAppleNewsCache: connect,
    disconnectAppleNewsCache: async () => ({ ok: true, value: true }),
  }
  render(<FeedPage {...props} />)
  fireEvent.click(await screen.findByRole('button', { name: /Apple News/ }))
  fireEvent.click(screen.getByRole('button', { name: /^Creators/ }))
  const consent = await screen.findByRole('button', { name: en.appleNewsCacheConnect })
  await waitFor(() => { expect(consent.hasAttribute('disabled')).toBe(false) })
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  expect(connect).not.toHaveBeenCalled()
  expect(readInput).not.toHaveBeenCalled()
  expect(document.querySelector('[data-feed-page]')?.textContent).toMatchSnapshot('separate cached-channel consent')
  fireEvent.click(consent)
  await screen.findByText(en.appleNewsCacheConnected)
  const input = screen.getByLabelText(en.appleNewsCacheChannel)
  fireEvent.change(input, { target: { value: 'https://apple.news/Tabcdefghijklmnopqrstuv' } })
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('Cached channel headline')
  expect(readInput).toHaveBeenCalledExactlyOnceWith(id, 'F5', 'https://apple.news/Tabcdefghijklmnopqrstuv')
  fireEvent.click(screen.getByRole('button', { name: /^Saved & History/ }))
  await screen.findByText(en.appleNewsConnected)
  expect(screen.queryByText(en.appleNewsCacheConnected)).toBeNull()
})
