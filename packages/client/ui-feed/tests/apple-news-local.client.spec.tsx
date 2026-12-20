// @vitest-environment jsdom
/** Local News consent is explicit, platform-aware and limited to saved-story metadata. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { brandString } from '@moonweaveai/orsus-brand'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { AppleNewsNativeConnection, FeedSourceId } from '@moonweaveai/orsus-feed-collector/types'
import { FeedPage, type FeedPageProps } from '../src/client/FeedPage.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
const id = brandString<FeedSourceId>('apple-news-fixture')

function props(status: 'disconnected' | 'connected' | 'unsupported' = 'disconnected') {
  const read = vi.fn<FeedPageProps['read']>().mockResolvedValue({ status: 'ok', items: [{
    id: 'AdFMWrpVxQk2Qp0AP_Is3OA', title: 'Saved publisher headline', url: 'https://apple.news/AdFMWrpVxQk2Qp0AP_Is3OA', summary: 'Available publisher synopsis',
  }], fetchedAt: '2026-11-07' })
  const connect = vi.fn<NonNullable<FeedPageProps['connectAppleNewsLocal']>>().mockResolvedValue({ ok: true, value: 'connected' })
  const disconnect = vi.fn<NonNullable<FeedPageProps['disconnectAppleNewsLocal']>>().mockResolvedValue({ ok: true, value: true })
  const upsertSubscription = vi.fn(async () => {})
  return {
    read, connect, disconnect, upsertSubscription,
    value: {
      t: makeTranslate(en), catalog: async () => [{ id, name: 'Apple News', category: 'News', flows: ['F6'],
        accountFlows: status === 'unsupported' ? [] : ['F6'], nativeAccount: 'apple-news-local', available: [] }],
      read, readInput: async () => ({ status: 'unavailable' }),
      mastodonConnection: async () => null, beginMastodon: async () => null, finishMastodon: async () => null,
      finishMastodonResult: async () => ({ ok: false, code: 'pending' }), disconnectMastodon: async () => true,
      appleNewsLocalConnection: async () => status, connectAppleNewsLocal: connect, disconnectAppleNewsLocal: disconnect,
      upsertSubscription, removeSubscription: async () => true,
    } satisfies FeedPageProps,
  }
}

async function selectSaved() {
  fireEvent.click(await screen.findByRole('button', { name: /Apple News/ }))
  fireEvent.click(screen.getByRole('button', { name: /^Saved & History/ }))
}

it('requires a button action, shows denied OS permission, then enables only saved-story collection after consent', async () => {
  const fixture = props()
  fixture.connect.mockResolvedValueOnce({ ok: true, value: 'permission-required' }).mockResolvedValueOnce({ ok: true, value: 'connected' })
  render(<FeedPage {...fixture.value} />)
  await selectSaved()
  await waitFor(() => { expect(screen.getByRole('button', { name: 'Allow reading saved stories' }).hasAttribute('disabled')).toBe(false) })
  expect(fixture.connect).not.toHaveBeenCalled()
  expect(fixture.read).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  expect(document.querySelector('[data-feed-page]')?.textContent).toMatchSnapshot('explicit local saved-story consent')
  fireEvent.click(screen.getByRole('button', { name: 'Allow reading saved stories' }))
  await screen.findByText(en.appleNewsPermission)
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  expect(document.querySelector('[data-feed-page]')?.textContent).toMatchSnapshot('macOS permission required')
  fireEvent.click(screen.getByRole('button', { name: 'Allow reading saved stories' }))
  await screen.findByText(en.appleNewsConnected)
  expect(document.querySelector('[data-feed-page]')?.textContent).toMatchSnapshot('authorized local saved stories')
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('Saved publisher headline')
  expect(fixture.read).toHaveBeenCalledExactlyOnceWith(id, 'F6')
  fireEvent.click(screen.getByRole('tab', { name: 'Collection schedule' }))
  fireEvent.click(screen.getByRole('button', { name: 'Automatically collect' }))
  await waitFor(() => { expect(fixture.upsertSubscription).toHaveBeenCalledWith({ source: id, flow: 'F6', enabled: true }) })
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  await waitFor(() => { expect(screen.getByRole('button', { name: 'Allow reading saved stories' })).toBeTruthy() })
  expect(fixture.disconnect).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
})

it('restores an already granted local connection without requesting consent again and keeps Windows unsupported', async () => {
  const restored = props('connected')
  const mounted = render(<FeedPage {...restored.value} />)
  await selectSaved()
  await screen.findByText(en.appleNewsConnected)
  expect(screen.getByRole('button', { name: 'Read' })).toBeTruthy()
  expect(restored.connect).not.toHaveBeenCalled()
  mounted.unmount()
  const unsupported = props('unsupported')
  render(<FeedPage {...unsupported.value} />)
  await selectSaved()
  await screen.findByText(en.appleNewsUnsupported)
  expect(screen.queryByRole('button', { name: 'Allow reading saved stories' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  expect(unsupported.connect).not.toHaveBeenCalled()
  expect(document.querySelector('[data-feed-page]')?.textContent).toMatchSnapshot('unsupported operating system')
})

it('restores the saved connection only after an authoritative recheck confirms a failed revocation', async () => {
  const fixture = props('connected')
  fixture.disconnect.mockResolvedValue({ ok: false, code: 'storage' })
  const connection = vi.fn<NonNullable<FeedPageProps['appleNewsLocalConnection']>>().mockResolvedValue('connected')
  render(<FeedPage {...fixture.value} appleNewsLocalConnection={connection} />)
  await selectSaved()
  await screen.findByText(en.appleNewsConnected)
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  await screen.findByText(en.accountStorage)
  await screen.findByText(en.appleNewsConnected)
  expect(connection).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('button', { name: 'Check local connection again' })).toBeTruthy()
})


it.each(['storage', 'unavailable'] as const)('hides saved stories after an uncertain %s outcome until the actual connection is rechecked', async (code) => {
  const fixture = props('connected')
  const checked = Promise.withResolvers<AppleNewsNativeConnection>()
  const connection = vi.fn<NonNullable<FeedPageProps['appleNewsLocalConnection']>>()
    .mockResolvedValueOnce('connected').mockReturnValue(checked.promise)
  fixture.disconnect.mockResolvedValue({ ok: false, code })
  render(<FeedPage {...fixture.value} appleNewsLocalConnection={connection} />)
  await selectSaved()
  await screen.findByText(en.appleNewsConnected)
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('Saved publisher headline')
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  await waitFor(() => { expect(connection).toHaveBeenCalledTimes(2) })
  expect(screen.queryByText('Saved publisher headline')).toBeNull()
  expect(screen.queryByText(en.appleNewsConnected)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  await act(async () => { checked.resolve('disconnected'); await checked.promise })
  await screen.findByRole('button', { name: en.appleNewsConnect })
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  expect(screen.queryByText('Saved publisher headline')).toBeNull()
  expect(document.querySelector('[data-feed-page]')?.textContent).toMatchSnapshot('uncertain revocation rechecked as disconnected')
})
