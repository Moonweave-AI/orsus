// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { afterEach, expect, it, vi } from 'vitest'
import type { DesktopFeedBridge, DesktopFeedConnection } from '@moonweaveai/orsus-feed-collector/desktop-types'
import type { FeedItemRef, FeedItemResult, FeedSearchHit, FeedSearchRequest, FeedSearchResult, FeedSourceId } from '@moonweaveai/orsus-feed-collector/types'
import { FeedItem } from '../src/client/FeedItems.tsx'
import { FeedPage, type FeedPageProps } from '../src/client/FeedPage.tsx'
import { feedRoute } from '../src/client/feed-route.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const auth = {
  mastodonConnection: async () => null, beginMastodon: async () => null,
  finishMastodon: async () => null, disconnectMastodon: async () => true,
  finishMastodonResult: async () => ({ ok: false as const, code: 'pending' as const }),
}

it('defaults to WhatsApp channel updates and can collect the explicit roster', async () => {
  const id = 'whatsapp' as FeedSourceId
  const read = vi.fn<DesktopFeedBridge['read']>().mockResolvedValue({ status: 'ok', items: [], fetchedAt: '2026-11-06T00:00:00Z' })
  const upsertSubscription = vi.fn(async () => {})
  const desktop = {
    catalog: async () => [{ id, flows: ['F2'], inputChoices: { F2: ['followedUpdates', 'followedChannels'] },
      autoFlows: ['F2'], loginFlows: ['F2'], canConnect: true }],
    connection: async () => 'saved-session', open: async () => {}, disconnect: async () => {}, read,
  } satisfies DesktopFeedBridge
  render(<FeedPage {...auth} t={makeTranslate(en)} desktop={desktop}
    catalog={async () => [{ id, name: 'WhatsApp Channels', category: 'Messaging', flows: ['F2'], available: [] }]}
    read={async () => ({ status: 'unavailable' })} readInput={async () => ({ status: 'unavailable' })}
    upsertSubscription={upsertSubscription} removeSubscription={async () => true} />)
  fireEvent.click(await screen.findByRole('button', { name: /WhatsApp Channels/ }))
  fireEvent.click(await screen.findByRole('button', { name: /^Following/ }))
  await screen.findByRole('button', { name: /Following.* · Available/ })
  expect(screen.getByRole('button', { name: 'Channel updates' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('No items found')
  expect(read).toHaveBeenCalledWith(id, 'F2', undefined)
  fireEvent.click(screen.getByRole('button', { name: 'Followed channels' }))
  fireEvent.click(screen.getByRole('tab', { name: en.sourceCollectSection }))
  fireEvent.click(screen.getByRole('button', { name: 'Automatically collect' }))
  expect(upsertSubscription).toHaveBeenCalledWith({ source: id, flow: 'F2', resource: 'followedChannels', enabled: true })
})

it('scans a local Kugou QR and uses native history after consent', async () => {
  const id = 'kugou' as FeedSourceId
  const state = 'kugou.' + 'A'.repeat(43)
  const qrImage = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
  const attempt = { provider: 'kugou' as const, state, qrImage,
    url: 'https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=1005&qrcode=synthetic_qr_only_12345',
    expiresAt: new Date(Date.now() + 60_000).toISOString() }
  const beginIssuer = vi.fn<NonNullable<FeedPageProps['beginIssuer']>>().mockResolvedValue({ ok: true, value: attempt })
  const finishIssuer = vi.fn<NonNullable<FeedPageProps['finishIssuer']>>()
    .mockResolvedValueOnce({ ok: false, code: 'pending' })
    .mockResolvedValueOnce({ ok: true, value: { provider: 'kugou', account: 'Kugou owner' } })
  const hostRead = vi.fn<FeedPageProps['read']>().mockResolvedValue({ status: 'ok', items: [], fetchedAt: '2026-11-06' })
  const hostReadInput = vi.fn<FeedPageProps['readInput']>().mockResolvedValue({ status: 'ok', items: [], fetchedAt: '2026-11-06' })
  const browserRead = vi.fn<DesktopFeedBridge['read']>().mockResolvedValue({ status: 'ok', items: [], fetchedAt: '2026-11-06' })
  const desktop = { catalog: async () => [{ id, flows: ['F6'], loginFlows: ['F6'], canConnect: true }],
    connection: async () => 'saved-session', open: async () => {}, disconnect: async () => {}, read: browserRead } satisfies DesktopFeedBridge
  const props = { ...auth, t: makeTranslate(en), desktop, read: hostRead, readInput: hostReadInput,
    catalog: async () => [{ id, name: '酷狗音乐', category: 'Music', flows: ['F2', 'F6'], available: [], issuer: 'kugou', accountFlows: ['F2', 'F6'],
      inputFlows: ['F6'], input: 'channel' }],
    issuerConnections: async () => [], beginIssuer, finishIssuer, disconnectIssuer: async () => true,
  } satisfies FeedPageProps
  render(<FeedPage {...props} />)
  fireEvent.click(await screen.findByRole('button', { name: /酷狗音乐/ }))
  fireEvent.click(screen.getByRole('button', { name: /Saved & History/ }))
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(await screen.findByRole('button', { name: 'Read' }))
  expect(browserRead).toHaveBeenCalledWith(id, 'F6', undefined)
  await screen.findByText('No items found')
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'History' }))
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  const qr = await screen.findByRole('img', { name: 'Scan this code in the Kugou Music app.' })
  expect(qr.getAttribute('src')).toBe(qrImage)
  expect(screen.queryByRole('link', { name: 'Open authorization page' })).toBeNull()
  vi.useFakeTimers()
  try {
    fireEvent.load(qr)
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(finishIssuer).toHaveBeenCalledTimes(2)
    expect(finishIssuer).toHaveBeenCalledWith(state)
    expect(screen.getByText('Saved account Kugou owner')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Read' })) })
    expect(hostReadInput).toHaveBeenCalledWith(id, 'F6', 'history')
    expect(hostRead).not.toHaveBeenCalled()
    expect(browserRead).toHaveBeenCalledTimes(1)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Favorites' })) })
    fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Read' })) })
    expect(browserRead).toHaveBeenCalledTimes(2)
  } finally { vi.useRealTimers() }
})

it('defaults to favorites and reads or subscribes to history when selected', async () => {
  const id = 'bilibili' as FeedSourceId
  const read = vi.fn<DesktopFeedBridge['read']>().mockResolvedValue({ status: 'ok', items: [], fetchedAt: '2026-11-06T00:00:00Z' })
  const upsertSubscription = vi.fn(async () => {})
  const desktop = {
    catalog: async () => [{ id, flows: ['F6'], inputChoices: { F6: ['favorites', 'history'] },
      autoFlows: ['F6'], loginFlows: ['F6'], canConnect: true }],
    connection: async () => 'saved-session', open: async () => {}, disconnect: async () => {}, read,
  } satisfies DesktopFeedBridge
  render(<FeedPage {...auth} t={makeTranslate(en)} desktop={desktop}
    catalog={async () => [{ id, name: 'Bilibili', category: 'Video', flows: ['F6'], available: [] }]}
    read={async () => ({ status: 'unavailable' })} readInput={async () => ({ status: 'unavailable' })}
    upsertSubscription={upsertSubscription} removeSubscription={async () => true} />)
  fireEvent.click(await screen.findByRole('button', { name: /Bilibili/ }))
  fireEvent.click(await screen.findByRole('button', { name: /^Saved & History/ }))
  await screen.findByRole('button', { name: /Saved & History.* · Available/ })
  expect(screen.getByRole('button', { name: 'Favorites' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('No items found')
  expect(read).toHaveBeenLastCalledWith(id, 'F6', undefined)
  fireEvent.click(screen.getByRole('tab', { name: en.sourceCollectSection }))
  fireEvent.click(screen.getByRole('button', { name: 'Automatically collect' }))
  expect(upsertSubscription).toHaveBeenLastCalledWith({ source: id, flow: 'F6', enabled: true })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'History' }))
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('No items found')
  expect(read).toHaveBeenLastCalledWith(id, 'F6', 'history')
  fireEvent.click(screen.getByRole('tab', { name: en.sourceCollectSection }))
  await waitFor(() => { expect(screen.getByRole('button', { name: 'Automatically collect' })).toHaveProperty('disabled', false) })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceCollectSection }))
  fireEvent.click(screen.getByRole('button', { name: 'Automatically collect' }))
  expect(upsertSubscription).toHaveBeenLastCalledWith({ source: id, flow: 'F6', resource: 'history', enabled: true })
})

it('offers public browser verification without presenting it as account sign-in', async () => {
  const id = 'roboflow' as FeedSourceId
  const open = vi.fn(async () => {})
  const read = vi.fn<DesktopFeedBridge['read']>().mockResolvedValueOnce({ status: 'failed' })
    .mockResolvedValueOnce({ status: 'verification-required' })
  const hostRead = vi.fn<FeedPageProps['read']>().mockResolvedValue({ status: 'unavailable' })
  const connection = vi.fn<NonNullable<DesktopFeedBridge['connection']>>()
  const desktop = { catalog: async () => [{
    id, flows: ['F1'], publicFlows: ['F1'], canConnect: false, canVerifyPublic: true,
  }], open, read, connection, disconnect: vi.fn(async () => {}) } satisfies DesktopFeedBridge
  const props = { ...auth, t: makeTranslate(en), desktop, read: hostRead, readInput: hostRead,
    catalog: async () => [{ id, name: 'Roboflow Universe', category: 'Tools', flows: ['F1', 'F5'], available: ['F1'] }],
  } satisfies FeedPageProps
  render(<FeedPage {...props} />)
  fireEvent.click(await screen.findByRole('button', { name: /Roboflow Universe/ }))
  fireEvent.click(screen.getByRole('button', { name: /For You/ }))
  expect(screen.queryByRole('button', { name: 'Verify in browser' })).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByRole('alert')
  expect(screen.queryByRole('button', { name: 'Verify in browser' })).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Verify in browser' }))
  expect(open).toHaveBeenCalledExactlyOnceWith(id, undefined, 'public-verification')
  expect(hostRead).not.toHaveBeenCalled()
  expect(connection).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Sign in with browser' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /Creators/ }))
  expect(screen.queryByRole('button', { name: 'Verify in browser' })).toBeNull()
})

it('opens account sign-in and a challenged public flow as distinct desktop actions', async () => {
  const id = 'fishbowl' as FeedSourceId
  const open = vi.fn<DesktopFeedBridge['open']>().mockResolvedValue(undefined)
  const read = vi.fn<DesktopFeedBridge['read']>().mockResolvedValue({ status: 'verification-required' })
  const hostRead = vi.fn<FeedPageProps['read']>().mockResolvedValue({ status: 'unavailable' })
  const desktop = { catalog: async () => [{
    id, flows: ['F1', 'F4'], publicFlows: ['F4'], loginFlows: ['F1'], canConnect: true, canVerifyPublic: true,
  }], open, read, connection: async () => 'signed-out', disconnect: vi.fn(async () => {}) } satisfies DesktopFeedBridge
  const props = { ...auth, t: makeTranslate(en), desktop, read: hostRead, readInput: hostRead,
    catalog: async () => [{ id, name: 'Fishbowl', category: 'Communities', flows: ['F1', 'F4'], available: [] }],
  } satisfies FeedPageProps
  render(<FeedPage {...props} />)
  fireEvent.click(await screen.findByRole('button', { name: /Fishbowl/ }))
  fireEvent.click(screen.getByRole('button', { name: /Trending/ }))
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Verify in browser' }))
  await waitFor(() => { expect(open).toHaveBeenCalledExactlyOnceWith(id, undefined, 'public-verification') })
  fireEvent.click(screen.getByRole('button', { name: /For You/ }))
  const login = await screen.findByRole('button', { name: 'Sign in with browser' })
  await waitFor(() => { expect(login).toHaveProperty('disabled', false) })
  fireEvent.click(login)
  await waitFor(() => { expect(open).toHaveBeenLastCalledWith(id, undefined, undefined, 'F1') })
  expect(open).toHaveBeenCalledTimes(2)
})

it('uses the selected Discord account path when both Desktop and bot connections exist', () => {
  const id = 'discord' as FeedSourceId
  const route = {
    source: { id, name: 'Discord公开公告频道', category: 'Work', flows: ['F2', 'F3', 'F5'], available: [],
      issuer: 'discord', accountFlows: ['F2', 'F3', 'F5'], inputFlows: ['F2', 'F3', 'F5'], input: 'channel' },
    desktop: { id, flows: ['F3', 'F5'], inputFlows: { F3: 'channel', F5: 'channel' }, loginFlows: ['F3', 'F5'] },
    flow: 'F3', input: '', hostConnected: true, desktopConnection: 'saved-session',
  } satisfies Parameters<typeof feedRoute>[0]
  const selector = '110000000000000001/120000000000000001'
  expect(feedRoute({ ...route, input: `web/${selector}` })).toMatchObject({ route: 'desktop', input: 'channel' })
  expect(feedRoute({ ...route, input: selector })).toMatchObject({ route: 'host', input: 'channel' })
  expect(feedRoute({ ...route, input: selector, hostConnected: false })).toEqual({ route: 'unavailable', reason: 'connectHost' })
  expect(feedRoute({ ...route, input: `web/${selector}`, desktopConnection: 'signed-out' })).toEqual({ route: 'unavailable', reason: 'connectDesktop' })
})

it('opens a Roboflow workspace in Desktop and uses the connected issuer for a selected project', () => {
  const id = 'roboflow' as FeedSourceId
  const route = {
    source: { id, name: 'Roboflow Universe', category: 'Tools', flows: ['F2', 'F5'], available: [],
      issuer: 'roboflow', accountFlows: ['F2', 'F5'], inputFlows: ['F2', 'F5'], input: 'channel' },
    desktop: { id, flows: ['F2'], publicFlows: ['F2'], inputFlows: { F2: 'account' } },
    flow: 'F2', input: '', hostConnected: true, desktopConnection: undefined,
  } satisfies Parameters<typeof feedRoute>[0]
  expect(feedRoute({ ...route, input: 'https://universe.roboflow.com/workspace/' }))
    .toMatchObject({ route: 'desktop', input: 'account' })
  expect(feedRoute({ ...route, input: 'workspace/project' })).toMatchObject({ route: 'host', input: 'channel' })
  expect(feedRoute({ ...route, input: 'workspace/project', hostConnected: false }))
    .toEqual({ route: 'unavailable', reason: 'connectHost' })
  expect(feedRoute({ ...route, input: 'https://universe.roboflow.com/workspace/project/', hostConnected: false }))
    .toMatchObject({ route: 'desktop', input: 'account' })
})

it('keeps the fixed Expedia release subscription separate from its licensed newsroom view', () => {
  const id = 'expedia' as FeedSourceId
  const route = {
    source: { id, name: 'Expedia', category: 'Travel', flows: ['F5'], available: ['F5'], fixedFlows: ['F5'],
      inputFlows: ['F5'], inputByFlow: { F5: 'account' }, ephemeralFlows: ['F5'] },
    desktop: undefined, flow: 'F5', input: '', hostConnected: false, desktopConnection: undefined,
  } satisfies Parameters<typeof feedRoute>[0]
  expect(feedRoute(route)).toEqual({ route: 'host', input: 'account', needsInput: false })
  expect(feedRoute({ ...route, input: 'newsroom' })).toEqual({ route: 'host', input: 'account', needsInput: true })
  expect(feedRoute({ ...route, input: 'unrelated' })).toEqual({ route: 'unavailable', reason: 'unavailable' })
})

it('keeps Patreon public handles and signed-in creator URLs on separate read paths', () => {
  const id = 'patreon' as FeedSourceId
  const route = {
    source: { id, name: 'Patreon', category: 'Culture', flows: ['F5'], available: ['F5'],
      inputFlows: ['F5'], input: 'account' },
    desktop: { id, flows: ['F5'], loginFlows: ['F5'], inputFlows: { F5: 'account' } },
    flow: 'F5', input: '', hostConnected: false, desktopConnection: 'saved-session',
  } satisfies Parameters<typeof feedRoute>[0]
  expect(feedRoute({ ...route, input: 'creator' })).toMatchObject({ route: 'host', input: 'account' })
  const creatorUrl = 'https://www.patreon.com/c/creator/posts'
  expect(feedRoute({ ...route, input: creatorUrl })).toMatchObject({ route: 'desktop', input: 'account' })
  expect(feedRoute({ ...route, input: creatorUrl, desktopConnection: 'signed-out' }))
    .toEqual({ route: 'unavailable', reason: 'connectDesktop' })
})

it('selects Ko-fi member posts without exposing the internal resource prefix', async () => {
  const id = 'kofi' as FeedSourceId
  const hostRead = vi.fn<FeedPageProps['readInput']>().mockResolvedValue({ status: 'ok', items: [], fetchedAt: '2026-11-06' })
  const desktopRead = vi.fn<DesktopFeedBridge['read']>().mockResolvedValue({ status: 'ok', items: [], fetchedAt: '2026-11-06' })
  const desktop = {
    catalog: async () => [{ id, flows: ['F5'], inputFlows: { F5: 'account' }, loginFlows: ['F5'], canConnect: true }],
    connection: async () => 'saved-session', open: async () => {}, disconnect: async () => {}, read: desktopRead,
  } satisfies DesktopFeedBridge
  const fixedRead = vi.fn<FeedPageProps['read']>().mockResolvedValue({ status: 'unavailable' })
  render(<FeedPage {...auth} t={makeTranslate(en)} desktop={desktop} read={fixedRead} readInput={hostRead}
    catalog={async () => [{ id, name: 'Ko-fi', category: 'Culture', flows: ['F5'], available: ['F5'], inputFlows: ['F5'], input: 'account' }]} />)
  fireEvent.click(await screen.findByRole('button', { name: /Ko-fi/ }))
  fireEvent.click(screen.getByRole('button', { name: /Creators/ }))
  const creator = 'https://ko-fi.com/example/posts'
  fireEvent.change(screen.getByLabelText('Ko-fi creator handle or page URL'), { target: { value: creator } })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await waitFor(() => { expect(hostRead).toHaveBeenCalledWith(id, 'F5', creator) })
  await screen.findByText('No items found')
  fireEvent.click(screen.getByRole('button', { name: 'Member posts' }))
  expect(screen.getByLabelText('Ko-fi creator page URL')).toHaveProperty('value', creator)
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await waitFor(() => { expect(desktopRead).toHaveBeenCalledWith(id, 'F5', `member:${creator}`) })
})

it('routes only explicit Nextdoor neighbor profiles to the Desktop account', () => {
  const id = 'nextdoor' as FeedSourceId
  const route = {
    source: { id, name: 'Nextdoor', category: 'Social', flows: ['F5'], available: ['F5'], inputFlows: ['F5'], input: 'account',
      accountFlows: ['F5'], issuer: 'nextdoor', ephemeralFlows: ['F5'] },
    desktop: { id, flows: ['F5'], loginFlows: ['F5'], inputFlows: { F5: 'account' } },
    flow: 'F5', input: '', hostConnected: true, desktopConnection: 'saved-session',
  } satisfies Parameters<typeof feedRoute>[0]
  expect(feedRoute({ ...route, input: 'https://nextdoor.com/profile/exact_user/' })).toMatchObject({ route: 'desktop' })
  expect(feedRoute({ ...route, input: 'https://nextdoor.com/pages/business-slug/' })).toMatchObject({ route: 'host' })
  expect(feedRoute({ ...route, input: 'self' })).toMatchObject({ route: 'host' })
  expect(feedRoute({ ...route, input: 'self', hostConnected: false })).toMatchObject({ route: 'desktop' })
  expect(feedRoute({ ...route, input: 'neighbor:example', hostConnected: false })).toMatchObject({ route: 'unavailable', reason: 'connectHost' })
})

it('keeps the AP reporter URL independent from a licensed byline', () => {
  const id = 'ap' as FeedSourceId
  const route = {
    source: { id, name: 'Associated Press AP', category: 'News', flows: ['F5'], available: ['F5'],
      inputFlows: ['F5'], input: 'account', ephemeralFlows: ['F5'] },
    desktop: { id, flows: ['F5'], publicFlows: ['F5'], inputFlows: { F5: 'account' } },
    flow: 'F5', input: '', hostConnected: false, desktopConnection: undefined,
  } satisfies Parameters<typeof feedRoute>[0]
  expect(feedRoute({ ...route, input: 'Josh Boak' })).toMatchObject({ route: 'host' })
  expect(feedRoute({ ...route, input: 'https://apnews.com/author/josh-boak' })).toMatchObject({ route: 'desktop' })
})

it('uses the eBay seller browser without an issuer grant and keeps connected category selection', () => {
  const id = 'ebay' as FeedSourceId
  const route = {
    source: { id, name: 'Ebay', category: 'Commerce', flows: ['F5'], available: [],
      issuer: 'ebay', accountFlows: ['F5'], inputFlows: ['F5'], input: 'account' },
    desktop: { id, flows: ['F5'], publicFlows: ['F5'], inputFlows: { F5: 'account' } },
    flow: 'F5', input: '', hostConnected: true, desktopConnection: undefined,
  } satisfies Parameters<typeof feedRoute>[0]
  expect(feedRoute({ ...route, input: 'seller' })).toMatchObject({ route: 'desktop' })
  expect(feedRoute({ ...route, input: 'seller/123' })).toMatchObject({ route: 'host' })
  expect(feedRoute({ ...route, input: 'seller/123', hostConnected: false })).toMatchObject({ route: 'desktop' })
})

it('reads an available flow and describes an unavailable flow without querying it', async () => {
  const id = 'source' as FeedSourceId
  const read = vi.fn(async () => ({ status: 'ok' as const, fetchedAt: '2026-01-01', items: [{ id: 'one', title: 'Example', url: 'https://example.com' }] }))
  const props = { ...auth, t: makeTranslate(en), catalog: async () => [{ id, name: 'Source', category: 'News', flows: ['F1', 'F2'], available: ['F1'] }], read, readInput: read } satisfies FeedPageProps
  render(<FeedPage {...props} />)
  fireEvent.click(await screen.findByRole('button', { name: /Source/ }))
  fireEvent.click(screen.getByRole('button', { name: /Following/ }))
  expect(screen.getByText('This flow is unavailable.')).toBeTruthy()
  expect(read).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /For You/ }))
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  expect(await screen.findByRole('link', { name: 'Example' })).toBeTruthy()
  expect(read).toHaveBeenCalledWith(id, 'F1')
})

it('keeps a Nextdoor agency view separate from the connected neighbor collection', async () => {
  const id = 'nextdoor' as FeedSourceId
  const read = vi.fn(async () => ({ status: 'ok' as const, items: [], fetchedAt: '2026-11-06' }))
  const upsertSubscription = vi.fn<NonNullable<FeedPageProps['upsertSubscription']>>().mockResolvedValue(undefined)
  const props = {
    ...auth, t: makeTranslate(en), catalog: async () => [{
      id, name: 'Nextdoor', category: 'Social', flows: ['F5'], available: ['F5'], inputFlows: ['F5'], input: 'account',
      accountFlows: ['F5'], issuer: 'nextdoor', ephemeralFlows: ['F5'],
    }], read, readInput: read, issuerConnections: async () => [{ provider: 'nextdoor', account: 'neighbor-id' }],
    listSubscriptions: async () => ({ items: [], refreshIntervalMs: 60_000 }), upsertSubscription, removeSubscription: async () => false,
  } satisfies FeedPageProps
  render(<FeedPage {...props} />)
  fireEvent.click(await screen.findByRole('button', { name: /Nextdoor/ }))
  fireEvent.click(screen.getByRole('button', { name: /Creators/ }))
  const resource = screen.getByLabelText(/Nextdoor profile, business, or agency URL/)
  fireEvent.change(resource, { target: { value: 'agency:652558' } })
  expect(screen.queryByRole('button', { name: 'Automatically collect' })).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  expect(read).toHaveBeenCalledWith(id, 'F5', 'agency:652558')
  fireEvent.change(resource, { target: { value: 'self' } })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceCollectSection }))
  const automatic = await screen.findByRole('button', { name: 'Automatically collect' })
  await act(async () => { fireEvent.click(automatic) })
  expect(upsertSubscription).toHaveBeenCalledWith({ source: id, flow: 'F5', resource: 'self', enabled: true })
  const publicAgency = 'https://nextdoor.com/agency-detail/ca/whittier/whittier-police-department/'
  fireEvent.change(resource, { target: { value: publicAgency } })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  expect(read).toHaveBeenCalledWith(id, 'F5', publicAgency)
  fireEvent.click(screen.getByRole('tab', { name: en.sourceCollectSection }))
  expect(screen.getByRole('button', { name: 'Automatically collect' })).toBeTruthy()
})

it.each([
  ['Etsy', 'https://www.etsy.com/shop/Craftspring', '1234567', /Public Etsy shop URL/],
  ['Trustpilot', 'https://www.trustpilot.com/review/wise.com', '5b5ed5afabdcf80001caaee7', /Trustpilot business review page URL/],
])('routes public %s pages to Desktop and licensed IDs to Host', async (name, url, unit, label) => {
  const id = name as FeedSourceId
  const browserRead = vi.fn<DesktopFeedBridge['read']>().mockResolvedValue({ status: 'ok', items: [], fetchedAt: '2026-11-06' })
  const hostReadInput = vi.fn<FeedPageProps['readInput']>().mockResolvedValue({ status: 'ok', items: [], fetchedAt: '2026-11-06' })
  const desktop = {
    catalog: async () => [{ id, flows: ['F5'], inputFlows: { F5: 'url' }, publicFlows: ['F5'], autoFlows: ['F5'] }],
    open: async () => {}, disconnect: async () => {}, read: browserRead,
  } satisfies DesktopFeedBridge
  const props = {
    ...auth, t: makeTranslate(en), desktop, read: async () => ({ status: 'ok', items: [], fetchedAt: '2026-11-06' }), readInput: hostReadInput,
    catalog: async () => [{ id, name, category: 'Commerce', flows: ['F5'], available: ['F5'], inputFlows: ['F5'],
      input: 'account', ephemeralFlows: ['F5'] }],
    listSubscriptions: async () => ({ items: [], refreshIntervalMs: 60_000 }),
    upsertSubscription: vi.fn(), removeSubscription: async () => false,
  } satisfies FeedPageProps
  render(<FeedPage {...props} />)
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(name) }))
  fireEvent.click(screen.getByRole('button', { name: /Creators/ }))
  const input = await screen.findByLabelText(label)
  fireEvent.change(input, { target: { value: url } })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  expect(browserRead).toHaveBeenCalledExactlyOnceWith(id, 'F5', url)
  expect(hostReadInput).not.toHaveBeenCalled()
  await screen.findByText('No items found')
  fireEvent.change(input, { target: { value: unit } })
  expect(screen.queryByRole('button', { name: 'Automatically collect' })).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  expect(hostReadInput).toHaveBeenCalledExactlyOnceWith(id, 'F5', unit)
  expect(browserRead).toHaveBeenCalledTimes(1)
  await screen.findByText('No items found')
})

it('opens a Nextdoor city trending preview without a publisher seat', async () => {
  const id = 'nextdoor' as FeedSourceId
  const read = vi.fn(async () => ({ status: 'ok' as const, items: [], fetchedAt: '2026-11-06' }))
  const props = {
    ...auth, t: makeTranslate(en), catalog: async () => [{
      id, name: 'Nextdoor', category: 'Social', flows: ['F4', 'F5'], available: ['F4'], inputFlows: ['F4'], input: 'url',
      issuer: 'nextdoor', accountFlows: ['F5'],
    }], read, readInput: read, issuerConnections: async () => [],
    beginIssuer: async () => ({ ok: false, code: 'unavailable' }), finishIssuer: async () => ({ ok: false, code: 'pending' }),
    disconnectIssuer: async () => true,
  } satisfies FeedPageProps
  render(<FeedPage {...props} />)
  fireEvent.click(await screen.findByRole('button', { name: /Nextdoor/ }))
  fireEvent.click(screen.getByRole('button', { name: /Trending/ }))
  expect(screen.queryByRole('button', { name: 'Start authorization' })).toBeNull()
  const city = 'https://nextdoor.com/city/whittier--ca/'
  fireEvent.change(screen.getByLabelText('Nextdoor city page URL'), { target: { value: city } })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  expect(read).toHaveBeenCalledWith(id, 'F4', city)
})

it('keeps the public WordPress site form available when the Reader account is disconnected', async () => {
  const id = 'wordpress' as FeedSourceId
  const readInput = vi.fn(async () => ({ status: 'ok' as const, items: [], fetchedAt: '2026-11-06' }))
  const props = {
    ...auth, t: makeTranslate(en), catalog: async () => [{
      id, name: 'WordPress.com', category: 'Blogs', flows: ['F2'], available: ['F2'], inputFlows: ['F2'], input: 'site',
      accountFlows: ['F2'], issuer: 'wordpress',
    }], read: readInput, readInput, issuerConnections: async () => [],
  } satisfies FeedPageProps
  render(<FeedPage {...props} />)
  fireEvent.click(await screen.findByRole('button', { name: /WordPress/ }))
  fireEvent.click(screen.getByRole('button', { name: /Following/ }))
  const resource = screen.getByLabelText(/Public WordPress site URL/)
  fireEvent.change(resource, { target: { value: 'reader' } })
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  expect(readInput).not.toHaveBeenCalled()
  fireEvent.change(resource, { target: { value: 'https://example.wordpress.com' } })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  expect(readInput).toHaveBeenCalledWith(id, 'F2', 'https://example.wordpress.com')
})

it('shows catalog loading and a retryable collection failure', async () => {
  let resolveCatalog!: (value: Awaited<ReturnType<FeedPageProps['catalog']>>) => void
  const catalog = () => new Promise<Awaited<ReturnType<FeedPageProps['catalog']>>>((resolve) => { resolveCatalog = resolve })
  const id = 'source' as FeedSourceId
  const read = vi.fn(async () => ({ status: 'failed' as const }))
  const props = { ...auth, t: makeTranslate(en), catalog, read, readInput: read } satisfies FeedPageProps
  render(<FeedPage {...props} />)
  expect(screen.getByRole('status').getAttribute('aria-label')).toBe('Loading sources…')
  resolveCatalog([{ id, name: 'Source', category: 'News', flows: ['F1'], available: ['F1'] }])
  fireEvent.click(await screen.findByRole('button', { name: /Source/ }))
  fireEvent.click(screen.getByRole('button', { name: /For You/ }))
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Could not load this feed.')
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  expect(read).toHaveBeenCalledTimes(2)
})

it('filters sources and releases loading when switching flows', async () => {
  const id = 'source' as FeedSourceId
  const props = { ...auth, t: makeTranslate(en), catalog: async () => [
    { id, name: 'Source', category: 'News', flows: ['F1', 'F2'], available: ['F1', 'F2'] },
    { id: 'other' as FeedSourceId, name: 'Other', category: 'News', flows: ['F1'], available: ['F1'] },
  ], read: () => new Promise(() => {}), readInput: () => new Promise(() => {}) } satisfies FeedPageProps
  render(<FeedPage {...props} />)
  await screen.findByRole('button', { name: /Source/ })
  fireEvent.change(screen.getByRole('searchbox', { name: en.crossSearchLabel }), { target: { value: 'source' } })
  expect(screen.queryByRole('button', { name: 'Other' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /Source/ }))
  fireEvent.click(screen.getByRole('button', { name: /For You/ }))
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  expect(screen.getByRole('button', { name: 'Loading…' })).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByRole('button', { name: /Following/ }))
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  expect(screen.getByRole('button', { name: 'Read' })).toHaveProperty('disabled', false)
})

it('submits the feed URL for an input source', async () => {
  const id = 'generic' as FeedSourceId
  const readInput = vi.fn(async () => ({ status: 'failed' as const }))
  const props = { ...auth, t: makeTranslate(en), catalog: async () => [{ id, name: 'Generic', category: 'News', flows: ['F2'], available: ['F2'], input: 'url', inputFlows: ['F2'] }], read: readInput, readInput } satisfies FeedPageProps
  render(<FeedPage {...props} />)
  fireEvent.click(await screen.findByRole('button', { name: /Generic/ }))
  fireEvent.click(screen.getByRole('button', { name: /Following/ }))
  fireEvent.change(screen.getByLabelText('HTTPS feed URL'), { target: { value: 'https://example.com/feed' } })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  expect(readInput).toHaveBeenCalledWith(id, 'F2', 'https://example.com/feed')
})

it.each([
  ['Snapchat', 'Spotlight hashtag, such as #SportsTrivia', '#SportsTrivia'],
  ['Lemon8', 'US Lemon8 topic URL or numeric topic ID', '7218029637003558917'],
])('submits the named %s ranking selection', async (name, label, selection) => {
  const id = 'topic-ranking' as FeedSourceId
  const readInput = vi.fn<FeedPageProps['readInput']>().mockResolvedValue({
    status: 'ok', items: [{ id: 'first', title: 'First ranked post' }], fetchedAt: '2026-11-06T00:00:00Z',
  })
  const props = {
    ...auth, t: makeTranslate(en), read: async () => ({ status: 'unavailable' }), readInput,
    catalog: async () => [{
      id, name, category: 'Social', flows: ['F4', 'F5'], available: ['F4', 'F5'],
      input: 'account', inputFlows: ['F4', 'F5'], inputByFlow: { F4: 'channel', F5: 'account' },
    }],
  } satisfies FeedPageProps
  render(<FeedPage {...props} />)
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(name) }))
  fireEvent.click(screen.getByRole('button', { name: /Trending/ }))
  fireEvent.change(screen.getByRole('textbox', { name: label }), { target: { value: selection } })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  expect(await screen.findByText('First ranked post')).toBeTruthy()
  expect(readInput).toHaveBeenCalledExactlyOnceWith(id, 'F4', selection)
})


it('reads a fixed default or an entered repository for a mixed flow', async () => {
  const id = 'mixed' as FeedSourceId
  const read = vi.fn(async () => ({ status: 'failed' as const }))
  const readInput = vi.fn(async () => ({ status: 'failed' as const }))
  const props = { ...auth, t: makeTranslate(en), catalog: async () => [{ id, name: 'Mixed', category: 'News', flows: ['F1'], available: ['F1'], input: 'repository', inputFlows: ['F1'], fixedFlows: ['F1'] }], read, readInput } satisfies FeedPageProps
  render(<FeedPage {...props} />)
  fireEvent.click(await screen.findByText('Mixed'))
  fireEvent.click(screen.getByRole('button', { name: 'For You · Available' }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await waitFor(() =>{  expect(read).toHaveBeenCalledWith(id, 'F1') })
  fireEvent.change(screen.getByLabelText('Repository'), { target: { value: 'owner/repo' } })
  await waitFor(() =>{  expect(screen.getByRole('button', { name: 'Read' }).hasAttribute('disabled')).toBe(false) })
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await waitFor(() =>{  expect(readInput).toHaveBeenCalledWith(id, 'F1', 'owner/repo') })
})

it('accepts a code for a legacy Mastodon attempt and disconnects the saved account', async () => {
  const id = 'mastodon' as FeedSourceId
  const attempt = 'attempt' as import('@moonweaveai/orsus-feed-collector/types').MastodonAttemptId
  const beginMastodon = vi.fn(async () => ({ id: attempt, url: 'https://social.example/authorize', expiresAt: '2026-12-01' }))
  const finishMastodon = vi.fn(async () => ({ origin: 'https://social.example', accountId: 'alice' }))
  const disconnectMastodon = vi.fn(async () => true)
  const read = vi.fn(async () => ({ status: 'ok' as const, fetchedAt: '2026-01-01', items: [] }))
  render(<FeedPage {...auth} t={makeTranslate(en)} catalog={async () => [{ id, name: 'Mastodon', category: 'Social', flows: ['F2'], available: [], accountFlows: ['F2'], mastodon: true }]} read={read} readInput={read} beginMastodon={beginMastodon} finishMastodon={finishMastodon} disconnectMastodon={disconnectMastodon} />)
  fireEvent.click(await screen.findByRole('button', { name: /Mastodon/ }))
  fireEvent.click(screen.getByRole('button', { name: /Following/ }))
  expect(screen.getByText('Connect a Mastodon account to read this flow.')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Mastodon server URL'), { target: { value: 'https://social.example' } })
  await waitFor(() =>{  expect(screen.getByRole('button', { name: 'Connect' })).toHaveProperty('disabled', false) })
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  expect((await screen.findByRole('link', { name: 'Open authorization page' })).getAttribute('href')).toBe('https://social.example/authorize')
  fireEvent.change(screen.getByLabelText('Authorization code'), { target: { value: 'secret-code' } })
  fireEvent.click(screen.getByRole('button', { name: 'Finish connecting' }))
  await screen.findByText(/Saved account/)
  expect(finishMastodon).toHaveBeenCalledWith(attempt, 'secret-code')
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await waitFor(() =>{  expect(read).toHaveBeenCalledWith(id, 'F2') })
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  await screen.findByText('Connect a Mastodon account to read this flow.')
  expect(disconnectMastodon).toHaveBeenCalled()
})

it('merges desktop flows and reads them while exposing login and logout', async () => {
  const id = 'source' as FeedSourceId
  const read = vi.fn(async () => ({ status: 'ok' as const, fetchedAt: '2026-01-01', items: [{ id: 'desktop', title: 'Desktop item' }] }))
  const hostRead = vi.fn(async () => ({ status: 'failed' as const }))
  const open = vi.fn(async () => {})
  const disconnect = vi.fn(async () => {})
  render(<FeedPage {...auth} t={makeTranslate(en)} catalog={async () => [{ id, name: 'Source', category: 'News', flows: ['F1'], available: ['F1'] }]} read={hostRead} readInput={hostRead} desktop={{ catalog: async () => [{ id, flows: ['F1', 'F2'] }], read, open, disconnect }} />)
  fireEvent.click(await screen.findByRole('button', { name: /Source/ }))
  fireEvent.click(await screen.findByRole('button', { name: /^Following/ }))
  await screen.findByRole('button', { name: /Following.* · Available/ })
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with browser' }))
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  await waitFor(() => { expect(screen.getByRole('button', { name: 'Read' })).toHaveProperty('disabled', false) })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('Desktop item')
  fireEvent.click(screen.getByRole('button', { name: 'Log out' }))
  expect(open).toHaveBeenCalledWith(id, undefined, undefined, 'F2')
  expect(disconnect).toHaveBeenCalledWith(id)
  expect(read).toHaveBeenCalledWith(id, 'F2', undefined)
  expect(hostRead).not.toHaveBeenCalled()
})

it('reports desktop failures and ignores a pending action after unmount', async () => {
  const id = 'source' as FeedSourceId
  let rejectOpen!: (reason: Error) => void
  const open = vi.fn(() => new Promise<void>((_, reject) => { rejectOpen = reject }))
  const read = vi.fn(async () => ({ status: 'failed' as const }))
  const props = { ...auth, t: makeTranslate(en), catalog: async () => [{ id, name: 'Source', category: 'News', flows: ['F1'], available: [] }], read, readInput: read, desktop: { catalog: async () => [{ id, flows: ['F1'] }], read, open, disconnect: async () => { throw new Error('failure') } } } satisfies FeedPageProps
  const view = render(<FeedPage {...props} />)
  fireEvent.click(await screen.findByRole('button', { name: /Source/ }))
  fireEvent.click(await screen.findByRole('button', { name: 'Log out' }))
  await screen.findByText('Could not update the desktop connection.')
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with browser' }))
  view.unmount()
  rejectOpen(new Error('failure'))
  await Promise.resolve()
})

it('requires and forwards a desktop resource while retaining fixed host defaults', async () => {
  const id = 'resource' as FeedSourceId
  const hostRead = vi.fn(async () => ({ status: 'failed' as const }))
  const desktopRead = vi.fn(async () => ({ status: 'failed' as const }))
  const desktop = { catalog: async () => [{ id, flows: ['F1', 'F2'] as const, inputFlows: { F1: 'repository' as const, F2: 'repository' as const } }],
    read: desktopRead, open: async () => {}, disconnect: async () => {} }
  render(<FeedPage {...auth} t={makeTranslate(en)} catalog={async () => [{ id, name: 'Resource', category: 'News', flows: ['F1', 'F2'], available: ['F1'], fixedFlows: ['F1'] }]} read={hostRead} readInput={hostRead} desktop={desktop} />)
  fireEvent.click(await screen.findByText('Resource'))
  await waitFor(() => { expect(screen.getByRole('button', { name: /Following/ }).textContent).toContain('Resource required') })
  fireEvent.click(screen.getByRole('button', { name: /Following/ }))
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  expect(screen.getByRole('button', { name: 'Read' })).toHaveProperty('disabled', true)
  fireEvent.change(screen.getByLabelText('Repository'), { target: { value: 'owner/repo' } })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await waitFor(() => { expect(desktopRead).toHaveBeenCalledWith(id, 'F2', 'owner/repo') })
  fireEvent.click(screen.getByRole('button', { name: /For You/ }))
  fireEvent.change(screen.getByLabelText('Repository'), { target: { value: '' } })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await waitFor(() => { expect(hostRead).toHaveBeenCalledWith(id, 'F1') })
})

it('restores a saved subscription and stops collecting', async () => {
  const id = 'source' as FeedSourceId
  const saved = { source: id, flow: 'F1' as const, enabled: true, lastStatus: 'failed' as const,
    lastAttempt: '2026-01-02', snapshot: { fetchedAt: '2026-01-01', items: [{ id: 'old', title: 'Saved item' }] } }
  const listSubscriptions = vi.fn(async () => ({ items: [saved], refreshIntervalMs: 60000 }))
  const removeSubscription = vi.fn(async () => true)
  const read = vi.fn(async () => ({ status: 'failed' as const }))
  const view = render(<FeedPage {...auth} t={makeTranslate(en)} catalog={async () => [
    { id, name: 'Source', category: 'News', flows: ['F1'], available: ['F1'] },
  ]} read={read} readInput={read} listSubscriptions={listSubscriptions}
  upsertSubscription={async () => {}} removeSubscription={removeSubscription} />)
  fireEvent.click(await screen.findByRole('button', { name: /Source · For You/ }))
  expect(screen.getByText(/Last attempt.*Failed/)).toBeTruthy()
  expect(screen.getByText('Saved item')).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: en.sourceCollectSection }))
  fireEvent.click(screen.getByRole('button', { name: 'Stop collecting' }))
  await waitFor(() => { expect(removeSubscription).toHaveBeenCalledWith({ source: id, flow: 'F1', enabled: true }) })
  view.unmount()
})


it('saves a selected resource and refreshes subscriptions until unmount', async () => {
  const id = 'resource' as FeedSourceId
  const read = vi.fn(async () => ({ status: 'failed' as const }))
  const upsertSubscription = vi.fn(async () => {})
  const listSubscriptions = vi.fn(async () => ({ items: [], refreshIntervalMs: 1000 }))
  const view = render(<FeedPage {...auth} t={makeTranslate(en)} catalog={async () => [
    { id, name: 'Resource', category: 'News', flows: ['F1'], available: ['F1'], input: 'repository', inputFlows: ['F1'] },
  ]} read={read} readInput={read} listSubscriptions={listSubscriptions}
  upsertSubscription={upsertSubscription} removeSubscription={async () => true} />)
  fireEvent.click(await screen.findByText('Resource'))
  fireEvent.click(screen.getByRole('button', { name: /For You/ }))
  fireEvent.change(screen.getByLabelText('Repository'), { target: { value: 'owner/repo' } })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceCollectSection }))
  fireEvent.click(screen.getByRole('button', { name: 'Automatically collect' }))
  await waitFor(() => { expect(upsertSubscription).toHaveBeenCalledWith({ source: id, flow: 'F1', resource: 'owner/repo', enabled: true }) })
  await waitFor(() => { expect(listSubscriptions).toHaveBeenCalledTimes(2) })
  view.unmount()
})

it('polls at the supplied interval and ignores a late response after unmount', async () => {
  vi.useFakeTimers()
  try {
    const id = 'source' as FeedSourceId
    const read = vi.fn(async () => ({ status: 'failed' as const }))
    let resolveLate!: (value: { items: []; refreshIntervalMs: number }) => void
    const listSubscriptions = vi.fn().mockResolvedValueOnce({ items: [], refreshIntervalMs: 1000 })
      .mockResolvedValueOnce({ items: [{ source: id, flow: 'F1', enabled: true,
        snapshot: { fetchedAt: 'now', items: [{ id: 'new', title: 'Updated item' }] } }], refreshIntervalMs: 1000 })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveLate = resolve }))
    const view = render(<FeedPage {...auth} t={makeTranslate(en)} catalog={async () => [
      { id, name: 'Source', category: 'News', flows: ['F1'], available: ['F1'] },
    ]} read={read} readInput={read} listSubscriptions={listSubscriptions} />)
    await act(async () => { await Promise.resolve() })
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(listSubscriptions).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: /Source · For You/ }))
    expect(screen.getByText('Updated item')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(listSubscriptions).toHaveBeenCalledTimes(3)
    view.unmount()
    await act(async () => { resolveLate({ items: [], refreshIntervalMs: 1000 }); await Promise.resolve() })
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(listSubscriptions).toHaveBeenCalledTimes(3)
  } finally { vi.useRealTimers() }
})

it('stops a saved account subscription after the account is disconnected', async () => {
  const id = 'mastodon' as FeedSourceId
  const removeSubscription = vi.fn(async () => true)
  const read = vi.fn(async () => ({ status: 'failed' as const }))
  render(<FeedPage {...auth} t={makeTranslate(en)} catalog={async () => [
    { id, name: 'Mastodon', category: 'Social', flows: ['F2'], available: [], accountFlows: ['F2'], mastodon: true },
  ]} read={read} readInput={read} listSubscriptions={async () => ({
    items: [{ source: id, flow: 'F2', enabled: true }], refreshIntervalMs: 60000,
  })} upsertSubscription={async () => {}} removeSubscription={removeSubscription} />)
  fireEvent.click(await screen.findByRole('button', { name: /Mastodon · Following/ }))
  expect(screen.getByText('Connect a Mastodon account to read this flow.')).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: en.sourceCollectSection }))
  fireEvent.click(screen.getByRole('button', { name: 'Stop collecting' }))
  await waitFor(() => { expect(removeSubscription).toHaveBeenCalledWith({ source: id, flow: 'F2', enabled: true }) })
})

it('searches saved and live content in one unified search box and opens Host and Desktop details', async () => {
  const id = 'source' as FeedSourceId
  const ref = 'host-hit' as FeedItemRef
  const desktopRef = 'desktop-hit' as FeedItemRef
  const hit: FeedSearchHit = {
    ref, source: id, flow: 'F2', fetchedAt: '2026-01-02',
    item: { id: 'one', title: 'Account post', url: 'https://example.com/post', summary: 'Short extract' },
  }
  const desktopHit: FeedSearchHit = {
    ...hit, ref: desktopRef, fetchedAt: '2026-01-01', item: { id: 'two', title: 'Desktop post' },
  }
  const searchItems = vi.fn(async (request: FeedSearchRequest): Promise<FeedSearchResult> => ({
    status: 'ok', mode: request.mode, items: request.query === 'post' ? [hit] : [], truncated: false,
  }))
  const searchDesktop = vi.fn(async (request: FeedSearchRequest): Promise<FeedSearchResult> => ({
    status: 'ok', mode: request.mode, items: request.query === 'post' ? [desktopHit] : [], truncated: false,
  }))
  const readItem = vi.fn(async (): Promise<FeedItemResult> => ({
    status: 'ok', hit, content: { kind: 'full', format: 'html', text: 'First paragraph.<script>hidden</script><p>Second paragraph.' },
  }))
  const readDesktopItem = vi.fn(async (): Promise<FeedItemResult> => ({
    status: 'ok', hit: desktopHit, content: { kind: 'summary', format: 'text', text: 'Desktop extract.' },
  }))
  const read = async () => ({ status: 'failed' as const })
  const desktop: DesktopFeedBridge = {
    catalog: async () => [], open: async () => {}, disconnect: async () => {}, read,
    search: searchDesktop, readItem: readDesktopItem,
  }
  render(<FeedPage {...auth} t={makeTranslate(en)} catalog={async () => [{
    id, name: 'Source', category: 'Social', flows: ['F2'], available: ['F2'],
    capabilities: { collectedSearch: true, collectedRead: true, nativeSearch: true },
  }]} read={read} readInput={read} searchItems={searchItems} readItem={readItem} desktop={desktop} />)
  fireEvent.click(await screen.findByRole('button', { name: /Source/ }))
  fireEvent.click(screen.getByRole('button', { name: /Following/ }))
  fireEvent.click(screen.getByRole('tab', { name: en.sourceSearchTab }))
  expect(screen.queryByRole('region', { name: 'Search saved items' })).toBeNull()
  expect(screen.queryByRole('region', { name: 'Search this platform' })).toBeNull()
  const unified = within(screen.getByRole('region', { name: en.freeSourceSearch }))
  fireEvent.change(unified.getByRole('searchbox'), { target: { value: 'post' } })
  fireEvent.click(unified.getByRole('button', { name: 'Search' }))
  const accountArticle = (await unified.findByRole('heading', { name: 'Account post' })).closest('article')!
  const desktopArticle = (await unified.findByRole('heading', { name: 'Desktop post' })).closest('article')!
  fireEvent.click(within(accountArticle).getByRole('button', { name: 'Read item' }))
  fireEvent.click(within(desktopArticle).getByRole('button', { name: 'Read item' }))
  await unified.findByText('Desktop extract.')
  await unified.findByText('First paragraph. Second paragraph.')
  expect(readItem).toHaveBeenCalledWith(ref)
  expect(readDesktopItem).toHaveBeenCalledWith(desktopRef)
  expect(searchItems).toHaveBeenCalledWith({ query: 'post', mode: 'all', live: true, source: id, flow: 'F2', limit: 50 })
  expect(searchDesktop).toHaveBeenCalledWith({ query: 'post', mode: 'all', live: true, source: id, flow: 'F2', limit: 50 })

  fireEvent.change(unified.getByRole('searchbox'), { target: { value: 'live' } })
  fireEvent.click(unified.getByRole('button', { name: 'Search' }))
  await unified.findByText('No matching items.')
  expect(searchItems).toHaveBeenLastCalledWith({ query: 'live', mode: 'all', live: true, source: id, flow: 'F2', limit: 50 })
})

it('reads with a saved Desktop session and shows a sign-in requirement after it expires', async () => {
  const id = 'source' as FeedSourceId
  let status: DesktopFeedConnection = 'saved-session'
  const desktop: DesktopFeedBridge = {
    catalog: async () => [{ id, flows: ['F2'], loginFlows: ['F2'], canConnect: true }],
    connection: async () => status,
    open: async () => { status = 'saved-session' },
    disconnect: async () => { status = 'signed-out' },
    read: async () => status === 'saved-session' ? { status: 'ok', items: [{ id: 'one', title: 'Private item' }], fetchedAt: '2026-01-02' }
      : { status: 'auth-required' },
  }
  const read = vi.fn(async () => ({ status: 'failed' as const }))
  render(<FeedPage {...auth} t={makeTranslate(en)} catalog={async () => [{
    id, name: 'Source', category: 'Social', flows: ['F2'], available: [],
  }]} read={read} readInput={read} desktop={desktop} />)
  fireEvent.click(await screen.findByRole('button', { name: /Source/ }))
  await waitFor(() =>{  expect(screen.getByRole('status', { name: '' }).textContent).toBe('Browser session saved') })
  fireEvent.click(screen.getByRole('button', { name: /^Following/ }))
  await screen.findByRole('button', { name: 'Following · Available' })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('Private item')
  status = 'signed-out'
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('Sign in with the built-in browser to read this flow.')
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  expect(screen.queryByText('Private item')).toBeNull()
  expect(read).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with browser' }))
  await waitFor(() =>{  expect(screen.getByRole('status', { name: '' }).textContent).toBe('Browser session saved') })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  expect(screen.getByRole('button', { name: 'Read' })).toBeTruthy()
})

it('shows only the account form supported by the selected source and clears the app password on submit', async () => {
  const id = 'gmx' as FeedSourceId
  const read = async () => ({ status: 'failed' as const })
  const connectMailbox = vi.fn(async () => ({ ok: true as const, value: { account: 'alice@gmx.com' } }))
  render(<FeedPage {...auth} t={makeTranslate(en)} catalog={async () => [
    { id, name: 'GMX', category: 'Mail', flows: ['F2'], available: [], mailbox: true, accountFlows: ['F2'] },
  ]} read={read} readInput={read} connectMailbox={connectMailbox} disconnectMailbox={async () => true} />)
  fireEvent.click(await screen.findByRole('button', { name: /GMX/ }))
  expect(screen.queryByLabelText('Mastodon server URL')).toBeNull()
  fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'alice@gmx.com' } })
  const password = screen.getByLabelText('App password')
  fireEvent.change(password, { target: { value: 'example-app-secret' } })
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  expect(password).toHaveProperty('value', '')
  await screen.findByText('Saved account alice@gmx.com')
  expect(connectMailbox).toHaveBeenCalledWith('alice@gmx.com', 'example-app-secret')
})

it('keeps a saved Stocktwits account while authorizing its replacement in the provider browser', async () => {
  const id = 'stocktwits' as FeedSourceId
  const read = async () => ({ status: 'failed' as const })
  const beginIssuer = vi.fn(async () => ({
    ok: true as const, value: { provider: 'stocktwits' as const, state: 'pending-id', url: 'https://stocktwits.example/consent', expiresAt: new Date(Date.now() + 60_000).toISOString() },
  }))
  const finishIssuer = vi.fn<NonNullable<FeedPageProps['finishIssuer']>>()
    .mockResolvedValueOnce({ ok: false, code: 'pending' })
    .mockResolvedValueOnce({ ok: true, value: { provider: 'stocktwits', account: 'new-user' } })
  render(<FeedPage {...auth} t={makeTranslate(en)} catalog={async () => [
    { id, name: 'Stocktwits', category: 'Code', flows: ['F2'], available: [], issuer: 'stocktwits', accountFlows: ['F2'] },
    { id: 'other' as FeedSourceId, name: 'Other stock source', category: 'Code', flows: ['F2'], available: [], issuer: 'stocktwits', accountFlows: ['F2'] },
  ]} read={read} readInput={read} issuerConnections={async () => [{ provider: 'stocktwits', account: 'old-user' }]}
  beginIssuer={beginIssuer} finishIssuer={finishIssuer} disconnectIssuer={async () => true} />)
  fireEvent.click(await screen.findByRole('button', { name: /Stocktwits/ }))
  await screen.findByText('Saved account old-user')
  fireEvent.click(screen.getByRole('button', { name: 'Reconnect account' }))
  fireEvent.click(screen.getByRole('button', { name: 'Start authorization' }))
  expect((await screen.findByRole('link', { name: 'Open authorization page' })).getAttribute('href')).toBe('https://stocktwits.example/consent')
  expect(beginIssuer).toHaveBeenCalledWith('stocktwits', undefined, true)
  expect(screen.queryByLabelText(/password/i)).toBeNull()
  expect(screen.queryByLabelText('Account handle')).toBeNull()
  expect(finishIssuer).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Back to sources' }))
  fireEvent.click(screen.getByRole('button', { name: /Other stock source/ }))
  expect(screen.queryByRole('link', { name: 'Open authorization page' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Back to sources' }))
  fireEvent.click(screen.getByRole('button', { name: /Stocktwits/ }))
  vi.useFakeTimers()
  try {
    fireEvent.click(screen.getByRole('link', { name: 'Open authorization page' }))
    expect(screen.getByRole('status').textContent).toContain('The connection will update automatically.')
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(finishIssuer).toHaveBeenCalledWith('pending-id')
    expect(screen.getByText('Saved account old-user')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(screen.getByText('Saved account new-user')).toBeTruthy()
    expect(screen.queryByText('Saved account old-user')).toBeNull()
  } finally { vi.useRealTimers() }
})

it('reports the catalog reason for a restricted flow without querying the provider', async () => {
  const id = 'source' as FeedSourceId
  const read = vi.fn(async () => ({ status: 'failed' as const }))
  render(<FeedPage {...auth} t={makeTranslate(en)} catalog={async () => [{
    id, name: 'Source', category: 'News', flows: ['F2', 'F4'], available: [],
    unavailableReasons: { F2: 'paid-access', F4: 'scope-mismatch' },
  }]} read={read} readInput={read} />)
  fireEvent.click(await screen.findByRole('button', { name: /Source/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Following · Unavailable' }))
  expect(screen.getByText('This flow requires a paid plan or a platform access agreement.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Trending · Unavailable' }))
  expect(screen.getByText('The available platform data does not match this flow.')).toBeTruthy()
  expect(read).not.toHaveBeenCalled()
})

it('saves a Desktop background subscription through the Host', async () => {
  const id = 'desktop' as FeedSourceId
  const read = async () => ({ status: 'failed' as const })
  const upsertSubscription = vi.fn(async () => {})
  const desktop: DesktopFeedBridge = {
    catalog: async () => [{ id, flows: ['F2'], loginFlows: ['F2'], autoFlows: ['F2'], canConnect: true, inputFlows: { F2: 'channel' } }],
    connection: async () => 'saved-session',
    open: async () => {}, disconnect: async () => {}, read,
  }
  render(<FeedPage {...auth} t={makeTranslate(en)} catalog={async () => [
    { id, name: 'Desktop source', category: 'Video', flows: ['F2'], available: [] },
  ]} read={read} readInput={read} desktop={desktop} listSubscriptions={async () => ({ items: [], refreshIntervalMs: 60_000 })}
  upsertSubscription={upsertSubscription} removeSubscription={async () => true} />)
  fireEvent.click(await screen.findByRole('button', { name: /Desktop source/ }))
  await waitFor(() =>{  expect(screen.getByRole('status', { name: '' }).textContent).toBe('Browser session saved') })
  fireEvent.click(screen.getByRole('button', { name: /Following/ }))
  expect(screen.queryByRole('button', { name: 'Automatically collect' })).toBeNull()
  fireEvent.change(screen.getByLabelText('Channel'), { target: { value: 'video-channel' } })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceCollectSection }))
  fireEvent.click(await screen.findByRole('button', { name: 'Automatically collect' }))
  await waitFor(() => { expect(upsertSubscription).toHaveBeenCalledWith({ source: id, flow: 'F2', resource: 'video-channel', enabled: true }) })
})

it('completes Mastodon authorization automatically after the official page opens', async () => {
  const id = 'mastodon' as FeedSourceId
  const attempt = 'auto-attempt' as import('@moonweaveai/orsus-feed-collector/types').MastodonAttemptId
  const read = vi.fn(async () => ({ status: 'ok' as const, items: [], fetchedAt: '2026-01-01' }))
  const beginMastodon = vi.fn(async () => ({
    id: attempt, url: 'https://social.example/oauth/authorize',
    expiresAt: new Date(Date.now() + 60_000).toISOString(), completion: 'automatic' as const,
  }))
  const finishMastodon = vi.fn(async () => null)
  const finishMastodonResult = vi.fn<FeedPageProps['finishMastodonResult']>()
    .mockResolvedValueOnce({ ok: false, code: 'pending' })
    .mockResolvedValueOnce({ ok: true, value: { origin: 'https://social.example', accountId: 'alice' } })
  render(<FeedPage {...auth} t={makeTranslate(en)} catalog={async () => [{
    id, name: 'Mastodon', category: 'Social', flows: ['F2'], available: [], accountFlows: ['F2'], mastodon: true,
  }]} read={read} readInput={read} beginMastodon={beginMastodon}
  finishMastodon={finishMastodon} finishMastodonResult={finishMastodonResult} />)
  fireEvent.click(await screen.findByRole('button', { name: /Mastodon/ }))
  fireEvent.click(screen.getByRole('button', { name: /Following/ }))
  fireEvent.change(screen.getByLabelText('Mastodon server URL'), { target: { value: 'https://social.example' } })
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  const link = await screen.findByRole('link', { name: 'Open authorization page' })
  expect(link.getAttribute('href')).toBe('https://social.example/oauth/authorize')
  expect(screen.queryByLabelText('Authorization code')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Finish connecting' })).toBeNull()
  expect(finishMastodonResult).not.toHaveBeenCalled()
  vi.useFakeTimers()
  try {
    fireEvent.click(link)
    const waiting = [
      link.textContent,
      screen.getByRole('status').textContent,
      screen.getByRole('button', { name: 'Close authorization' }).textContent,
    ].join('\n')
    await expect(waiting + '\n').toMatchFileSnapshot('./expected/mastodon-authorization.en.txt')
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(finishMastodonResult).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(finishMastodonResult).toHaveBeenLastCalledWith(attempt)
    expect(screen.getByText(/Saved account.*alice/)).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
    expect(screen.getByRole('button', { name: 'Read' })).toBeTruthy()
    expect(finishMastodon).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(8000) })
    expect(finishMastodonResult).toHaveBeenCalledTimes(2)
  } finally { vi.useRealTimers() }
})

it('forwards the selected dynamic instance into the single unified source search', async () => {
  const id = 'forum' as FeedSourceId
  const read = vi.fn(async () => ({ status: 'failed' as const }))
  const searchItems = vi.fn(async (request: FeedSearchRequest): Promise<FeedSearchResult> => ({
    status: 'ok', mode: request.mode, items: [], truncated: false,
  }))
  render(<FeedPage {...auth} t={makeTranslate(en)} catalog={async () => [{
    id, name: 'Forum', category: 'Community', flows: ['F3', 'F5'], available: ['F3', 'F5'],
    input: 'site', inputFlows: ['F3'], nativeSearchFlows: ['F3'], nativeSearchInputByFlow: { F3: 'site' },
    capabilities: { collectedSearch: true, collectedRead: true, nativeSearch: true },
  }]} read={read} readInput={read} searchItems={searchItems} />)
  fireEvent.click(await screen.findByRole('button', { name: /Forum/ }))
  fireEvent.click(screen.getByRole('button', { name: /Topics/ }))
  fireEvent.change(screen.getByLabelText('HTTPS site URL'), { target: { value: 'https://forum.example' } })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceSearchTab }))
  expect(screen.queryByRole('region', { name: 'Search this platform' })).toBeNull()
  const search = within(screen.getByRole('region', { name: en.freeSourceSearch }))
  fireEvent.change(search.getByRole('searchbox'), { target: { value: 'release notes' } })
  fireEvent.click(search.getByRole('button', { name: 'Search' }))
  await search.findByText('No matching items.')
  expect(searchItems).toHaveBeenCalledWith({
    query: 'release notes', mode: 'all', live: true, source: id, flow: 'F3', resource: 'https://forum.example', limit: 50,
  })
  expect(read).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('HTTPS site URL'), { target: { value: 'https://other.example' } })
  expect(search.queryByText('No matching items.')).toBeNull()
  expect(search.getByRole('searchbox')).toHaveProperty('value', 'release notes')
})

it('forwards mailbox sender and flow scope into the single unified source search', async () => {
  const id = 'mailbox' as FeedSourceId
  const read = vi.fn(async () => ({ status: 'failed' as const }))
  const searchItems = vi.fn(async (request: FeedSearchRequest): Promise<FeedSearchResult> => ({
    status: 'ok', mode: request.mode, items: [], truncated: false,
  }))
  render(<FeedPage {...auth} t={makeTranslate(en)} catalog={async () => [{
    id, name: 'Gmail', category: 'Mail', flows: ['F2', 'F6'], available: [], mailbox: true, mailboxProvider: 'gmail',
    accountFlows: ['F2', 'F6'], input: 'account', inputFlows: ['F2'], nativeSearchFlows: ['F2', 'F6'],
    nativeSearchInputByFlow: { F2: 'account' }, capabilities: { collectedSearch: true, collectedRead: true, nativeSearch: true },
  }]} mailboxConnection={async () => ({ account: 'owner@gmail.com' })} read={read} readInput={read} searchItems={searchItems} />)
  fireEvent.click(await screen.findByRole('button', { name: /Gmail/ }))
  fireEvent.click(screen.getByRole('button', { name: /Following/ }))
  fireEvent.change(screen.getByLabelText('Sender email address'), { target: { value: 'newsletter@example.test' } })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceSearchTab }))
  const senderSearch = within(screen.getByRole('region', { name: en.freeSourceSearch }))
  fireEvent.change(senderSearch.getByRole('searchbox'), { target: { value: 'invoice' } })
  fireEvent.click(senderSearch.getByRole('button', { name: 'Search' }))
  await senderSearch.findByText('No matching items.')
  expect(searchItems).toHaveBeenLastCalledWith({
    query: 'invoice', mode: 'all', live: true, source: id, flow: 'F2', resource: 'newsletter@example.test', limit: 50,
  })
  fireEvent.click(screen.getByRole('button', { name: /Saved & History/ }))
  fireEvent.click(screen.getByRole('tab', { name: en.sourceSearchTab }))
  const flaggedSearch = within(screen.getByRole('region', { name: en.freeSourceSearch }))
  expect(screen.queryByLabelText('Sender email address')).toBeNull()
  fireEvent.change(flaggedSearch.getByRole('searchbox'), { target: { value: 'invoice' } })
  fireEvent.click(flaggedSearch.getByRole('button', { name: 'Search' }))
  await flaggedSearch.findByText('No matching items.')
  expect(searchItems).toHaveBeenLastCalledWith({ query: 'invoice', mode: 'all', live: true, source: id, flow: 'F6', limit: 50 })
})

it('scopes Desktop login, status, and reads to the selected HTTPS instance', async () => {
  const id = 'forum' as FeedSourceId
  const signedIn = new Set<string>()
  const open = vi.fn(async (_source: FeedSourceId, instance?: string) => { if (instance) signedIn.add(instance) })
  const connection = vi.fn(async (_source: FeedSourceId, instance?: string): Promise<DesktopFeedConnection> =>
    instance && signedIn.has(instance) ? 'saved-session' : 'signed-out')
  const desktopRead = vi.fn(async () => ({ status: 'ok' as const, items: [{ id: 'item', title: 'Instance item' }], fetchedAt: '2026-01-01' }))
  const read = vi.fn(async () => ({ status: 'failed' as const }))
  const desktop: DesktopFeedBridge = {
    catalog: async () => [{ id, flows: ['F2', 'F6'], instanceFlows: ['F2', 'F6'], inputFlows: { F2: 'site', F6: 'site' }, loginFlows: ['F2', 'F6'], canConnect: true }],
    open, connection, read: desktopRead, disconnect: async () => {},
  }
  render(<FeedPage {...auth} t={makeTranslate(en)} catalog={async () => [{
    id, name: 'Forum', category: 'Community', flows: ['F2', 'F6'], available: [],
  }]} read={read} readInput={read} desktop={desktop} />)
  fireEvent.click(await screen.findByRole('button', { name: /Forum/ }))
  fireEvent.click(await screen.findByRole('button', { name: /Following.*Resource required/ }))
  const signIn = screen.getByRole('button', { name: 'Sign in with browser' })
  const resource = screen.getByLabelText('HTTPS site URL')
  expect(signIn).toHaveProperty('disabled', true)
  fireEvent.change(resource, { target: { value: 'https://forum.example/path' } })
  expect(signIn).toHaveProperty('disabled', true)
  expect(connection).not.toHaveBeenCalled()
  fireEvent.change(resource, { target: { value: 'https://Forum.example/' } })
  await screen.findByText('Signed out')
  expect(connection).toHaveBeenLastCalledWith(id, 'https://forum.example', 'F2')
  fireEvent.click(signIn)
  await waitFor(() =>{  expect(screen.getByRole('status', { name: '' }).textContent).toBe('Browser session saved') })
  expect(open).toHaveBeenCalledWith(id, 'https://forum.example', undefined, 'F2')
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('Instance item')
  expect(desktopRead).toHaveBeenCalledWith(id, 'F2', 'https://forum.example')
  fireEvent.click(screen.getByRole('button', { name: /Saved & History/ }))
  expect(resource).toHaveProperty('value', 'https://Forum.example/')
  await waitFor(() =>{  expect(screen.getByRole('status', { name: '' }).textContent).toBe('Browser session saved') })
  fireEvent.change(resource, { target: { value: 'https://other.example/' } })
  expect(screen.queryByText('Browser session saved')).toBeNull()
  await screen.findByText('Signed out')
  expect(connection).toHaveBeenLastCalledWith(id, 'https://other.example', 'F6')
})

it('labels an extracted public article excerpt without promising full text', async () => {
  const ref = 'article-ref' as FeedItemRef
  const item = { id: 'article', title: 'News article', ref }
  const readItem = vi.fn(async (): Promise<FeedItemResult> => ({
    status: 'ok',
    hit: { ref, source: 'news' as FeedSourceId, flow: 'F5', item, fetchedAt: '2026-01-01' },
    content: { kind: 'summary', origin: 'public-article', format: 'text', text: 'An excerpt from the public page.' },
  }))
  render(<FeedItem item={item} readItem={readItem} t={makeTranslate(en)} />)
  fireEvent.click(screen.getByRole('button', { name: 'Read item' }))
  expect(await screen.findByRole('heading', { name: 'Public article excerpt' })).toBeTruthy()
  expect(screen.getByText('An excerpt from the public page.')).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Full text' })).toBeNull()
})

it('keeps the publisher link visible when the connected account cannot open the report', async () => {
  const ref = 'report-ref' as FeedItemRef
  const item = { id: 'report', title: 'Research report', ref, url: 'https://app.blockworks.com/report/example' }
  const readItem = async (): Promise<FeedItemResult> => ({
    status: 'ok',
    hit: { ref, source: 'messari' as FeedSourceId, flow: 'F5', item, fetchedAt: '2026-11-06' },
    content: { kind: 'unavailable', reason: 'account-access' },
  })
  render(<FeedItem item={item} readItem={readItem} t={makeTranslate(en)} />)
  fireEvent.click(screen.getByRole('button', { name: 'Read item' }))
  expect(await screen.findByText(en.detailAccountAccess)).toBeTruthy()
  expect(screen.getByRole('link', { name: item.title }).getAttribute('href')).toBe(item.url)
})

it('opens authorization on the selected Pleroma or Akkoma server', async () => {
  const id = 'pleroma' as FeedSourceId
  const read = async () => ({ status: 'failed' as const })
  const beginIssuer = vi.fn<NonNullable<FeedPageProps['beginIssuer']>>(async () => ({
    ok: true, value: { provider: 'pleroma', state: 'pending-id', url: 'https://akko.wtf/oauth/authorize', expiresAt: new Date(Date.now() + 60_000).toISOString() },
  }))
  render(<FeedPage {...auth} t={makeTranslate(en)} catalog={async () => [
    { id, name: 'Pleroma Akkoma', category: 'Social', flows: ['F2'], available: [], issuer: 'pleroma', accountFlows: ['F2'],
      issuerSites: ['https://pleroma.soykaf.com', 'https://akko.wtf'] },
  ]} read={read} readInput={read} issuerConnections={async () => []} beginIssuer={beginIssuer}
  finishIssuer={async () => ({ ok: false, code: 'pending' })} disconnectIssuer={async () => true} />)
  fireEvent.click(await screen.findByRole('button', { name: /Pleroma Akkoma/ }))
  expect(screen.getByRole('button', { name: 'pleroma.soykaf.com' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'akko.wtf' }))
  expect(beginIssuer).toHaveBeenCalledWith('pleroma', 'https://akko.wtf', false)
  expect((await screen.findByRole('link', { name: 'Open authorization page' })).getAttribute('href')).toBe('https://akko.wtf/oauth/authorize')
})

it('advances both Feishu workspace consent pages in one source and preserves the existing document account', async () => {
  const id = 'feishu-source' as FeedSourceId
  const resource = 'https://tenant.feishu.cn/base/BaseData001?table=tblScope123'
  const state = 'feishu.local-' + 'A'.repeat(43)
  const first = { provider: 'feishu' as const, mode: 'workspace' as const, stage: 'registration' as const,
    state, expiresAt: new Date(Date.now() + 60_000).toISOString(), url: 'https://open.feishu.cn/page/launcher?user_code=fixture' }
  const second = { ...first, stage: 'consent' as const, url: 'https://accounts.feishu.cn/oauth/v1/device/verify?user_code=fixture' }
  const beginIssuer = vi.fn<NonNullable<FeedPageProps['beginIssuer']>>().mockResolvedValue({ ok: true, value: first })
  const finishIssuer = vi.fn<NonNullable<FeedPageProps['finishIssuer']>>()
    .mockResolvedValueOnce({ ok: false, code: 'pending', authorization: second })
    .mockResolvedValueOnce({ ok: true, value: { provider: 'feishu', mode: 'workspace', account: 'Base Owner', workspaceAccess: ['records'] } })
  const read = vi.fn(async () => ({ status: 'ok' as const, items: [], fetchedAt: '2026-11-06' }))
  const disconnectIssuer = vi.fn<NonNullable<FeedPageProps['disconnectIssuer']>>().mockResolvedValue(true)
  const props = { ...auth, t: makeTranslate(en), catalog: async () => [{
    id, name: '飞书文档与多维表格更新', category: 'Work', flows: ['F2', 'F5'], available: [], inputFlows: ['F2', 'F5'], input: 'channel',
    accountFlows: ['F2', 'F5'], issuer: 'feishu',
  }], read, readInput: read, beginIssuer, finishIssuer, disconnectIssuer,
  issuerConnections: async () => [{ provider: 'feishu', account: 'Document Owner' }],
  } satisfies FeedPageProps
  render(<FeedPage {...props} />)
  fireEvent.click(await screen.findByRole('button', { name: /飞书文档/ }))
  fireEvent.click(screen.getByRole('button', { name: /Following/ }))
  expect(await screen.findByText('Saved account Document Owner')).toBeTruthy()
  const input = screen.getByLabelText(en.feishuDocumentSelection)
  fireEvent.change(input, { target: { value: resource } })
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  const link = await screen.findByRole('link', { name: 'Open authorization page' })
  expect(link.getAttribute('href')).toBe(first.url)
  expect(beginIssuer).toHaveBeenCalledWith('feishu', 'workspace', false)
  vi.useFakeTimers()
  try {
    fireEvent.click(link)
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    const consent = screen.getByRole('link', { name: 'Open authorization page' })
    expect(consent.getAttribute('href')).toBe(second.url)
    fireEvent.click(consent)
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(screen.getByText('Saved account Base Owner')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
    fireEvent.click(screen.getByRole('button', { name: 'Read' }))
    expect(read).toHaveBeenCalledWith(id, 'F2', resource)
    fireEvent.change(input, { target: { value: resource + '|history/recVisible01' } })
    expect(screen.getByText(en.feishuWorkspaceScopeMissing)).toBeTruthy()
    fireEvent.change(input, { target: { value: 'https://tenant.feishu.cn/docx/DocumentToken1|history' } })
    expect(screen.getByText('Saved account Base Owner')).toBeTruthy()
    expect(screen.getByText(en.feishuWorkspaceScopeMissing)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Creators/ }))
    const authorResource = resource + '|author/ou_selectededitor'
    fireEvent.change(screen.getByLabelText(/Base URL\|author/), { target: { value: authorResource } })
    expect(screen.getByText('Saved account Base Owner')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
    fireEvent.click(screen.getByRole('button', { name: 'Read' }))
    expect(read).toHaveBeenCalledWith(id, 'F5', authorResource)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Disconnect' })) })
    expect(disconnectIssuer).toHaveBeenCalledWith('feishu', 'workspace')
    fireEvent.click(screen.getByRole('button', { name: /Following/ }))
    fireEvent.change(screen.getByLabelText(en.feishuDocumentSelection), {
      target: { value: 'https://tenant.feishu.cn/docx/DocumentToken1' },
    })
    expect(screen.getByText('Saved account Document Owner')).toBeTruthy()
  } finally {
    vi.useRealTimers()
  }
})

it('searches a selected public website inside the single unified search form and labels the index snippet', async () => {
  const id = 'public-site' as FeedSourceId
  const ref = 'public-hit' as FeedItemRef
  const hit: FeedSearchHit = { ref, source: id, origin: 'web', fetchedAt: '2026-01-02',
    item: { id: 'article', title: 'Public article', url: 'https://example.org/article', summary: 'Indexed excerpt.' } }
  const searchItems = vi.fn(async (): Promise<FeedSearchResult> => ({
    status: 'ok', mode: 'all', items: [hit], truncated: false, partial: true,
  }))
  searchItems.mockResolvedValueOnce({ status: 'failed', reason: 'web-upstream' })
  const readItem = vi.fn(async (): Promise<FeedItemResult> => ({
    status: 'ok', hit, content: { kind: 'summary', origin: 'web-index', format: 'text', text: 'Indexed excerpt.' },
  }))
  const read = async () => ({ status: 'failed' as const })
  render(<FeedPage {...auth} t={makeTranslate(en)} catalog={async () => [{
    id, name: 'Public site', category: 'Feeds', flows: ['F5'], available: ['F5'], webSearch: 'site',
  }]} read={read} readInput={read} searchItems={searchItems} readItem={readItem} />)
  fireEvent.click(await screen.findByRole('button', { name: /Public site/ }))
  fireEvent.click(screen.getByRole('tab', { name: en.sourceSearchTab }))
  expect(screen.queryByRole('region', { name: 'Search public web pages' })).toBeNull()
  const search = within(screen.getByRole('region', { name: en.freeSourceSearch }))
  fireEvent.change(search.getByRole('searchbox'), { target: { value: 'research' } })
  const submit = search.getByRole('button', { name: 'Search' })
  fireEvent.change(search.getByLabelText('Public HTTPS site'), { target: { value: 'https://example.org' } })
  fireEvent.click(submit)
  expect((await search.findByRole('alert')).textContent).toBe('The web index could not complete the search. Try again later.')
  fireEvent.click(submit)
  const article = await search.findByRole('heading', { name: 'Public article' })
  // The row rules (full width while a drawer is open, article padding) select the named row.
  expect(article.closest('li')?.className).toContain('itemRow')
  fireEvent.click(search.getByRole('button', { name: 'Read item' }))
  await search.findByRole('heading', { name: 'Web index snippet' })
  expect(searchItems).toHaveBeenLastCalledWith({ mode: 'all', live: true, source: id, query: 'research', resource: 'https://example.org', limit: 50 })
  expect(readItem).toHaveBeenCalledWith(ref)
})

it('searches SSRN deposits through the single unified search and labels the Crossref result and abstract', async () => {
  const id = 'ssrn' as FeedSourceId
  const ref = 'deposit' as FeedItemRef
  const hit: FeedSearchHit = { ref, source: id, origin: 'crossref', fetchedAt: '2026-01-02',
    item: { id: '42133701', title: 'Fixture observatory', url: 'https://papers.ssrn.com/sol3/papers.cfm?abstract_id=42133701' } }
  const searchItems = vi.fn(async (): Promise<FeedSearchResult> => ({
    status: 'ok', mode: 'all', items: [hit], truncated: false,
  }))
  const readItem = vi.fn(async (): Promise<FeedItemResult> => ({
    status: 'ok', hit, content: { kind: 'summary', origin: 'crossref', format: 'text', text: 'Deposited abstract.' },
  }))
  const read = async () => ({ status: 'unavailable' as const })
  render(<FeedPage {...auth} t={makeTranslate(en)} catalog={async () => [{
    id, name: 'SSRN', category: 'Research', flows: ['F5'], available: ['F5'], indexSearch: 'crossref', indexRead: 'crossref',
  }]} read={read} readInput={read} searchItems={searchItems} readItem={readItem} />)
  fireEvent.click(await screen.findByRole('button', { name: /SSRN/ }))
  fireEvent.click(screen.getByRole('tab', { name: en.sourceSearchTab }))
  expect(screen.queryByRole('region', { name: 'Search the Crossref index' })).toBeNull()
  expect(screen.queryByRole('region', { name: 'Search public web pages' })).toBeNull()
  expect(screen.queryByRole('region', { name: en.nativeSearch })).toBeNull()
  const search = within(screen.getByRole('region', { name: en.freeSourceSearch }))
  fireEvent.change(search.getByRole('searchbox'), { target: { value: 'fixture observatory' } })
  fireEvent.click(search.getByRole('button', { name: 'Search' }))
  await search.findByText('SSRN · Crossref index')
  fireEvent.click(search.getByRole('button', { name: 'Read item' }))
  await search.findByRole('heading', { name: 'Abstract deposited in Crossref' })
  expect(searchItems).toHaveBeenLastCalledWith({ mode: 'all', live: true, source: id, query: 'fixture observatory', limit: 50 })
  expect(readItem).toHaveBeenCalledWith(ref)
})

it('reads Aliyun followed authors by default and keeps an optional group selection independent', async () => {
  const id = 'aliyun' as FeedSourceId
  const result = { status: 'ok' as const, items: [], fetchedAt: '2026-11-06T00:00:00Z' }
  const read = vi.fn<FeedPageProps['read']>().mockResolvedValue(result)
  const readDesktop = vi.fn<DesktopFeedBridge['read']>().mockResolvedValue(result)
  const upsertSubscription = vi.fn<NonNullable<FeedPageProps['upsertSubscription']>>().mockResolvedValue(undefined)
  const removeSubscription = vi.fn<NonNullable<FeedPageProps['removeSubscription']>>().mockResolvedValue(true)
  const desktop = {
    catalog: async () => [{ id, flows: ['F2'], inputFlows: { F2: 'community' }, optionalInputFlows: ['F2'],
      loginFlows: ['F2'], autoFlows: ['F2'], canConnect: true }],
    read: readDesktop, open: async () => {}, disconnect: async () => {}, connection: async () => 'saved-session',
  } satisfies DesktopFeedBridge
  render(<FeedPage {...auth} t={makeTranslate(en)} desktop={desktop}
    catalog={async () => [{ id, name: '阿里云开发者社区', category: 'Developers', flows: ['F2'], available: [] }]}
    listSubscriptions={async () => ({ items: [{ source: id, flow: 'F2', enabled: true }], refreshIntervalMs: 60_000 })}
    read={read} readInput={read} upsertSubscription={upsertSubscription} removeSubscription={removeSubscription} />)
  fireEvent.click(await within(await screen.findByRole('region', { name: 'All sources' })).findByRole('button', { name: /阿里云开发者社区/ }))
  fireEvent.click(await screen.findByRole('button', { name: /^Following/ }))
  const groupInput = await screen.findByRole('textbox', { name: 'Followed group URL or ID (leave blank for followed authors)' })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('No items found')
  expect(readDesktop).toHaveBeenCalledWith(id, 'F2', undefined)
  fireEvent.click(screen.getByRole('tab', { name: en.sourceCollectSection }))
  fireEvent.click(screen.getByRole('button', { name: 'Stop collecting' }))
  expect(removeSubscription).toHaveBeenCalledWith({ source: id, flow: 'F2', enabled: true })
  const resource = 'https://developer.aliyun.com/group/aios/'
  fireEvent.change(groupInput, { target: { value: resource } })
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('No items found')
  expect(readDesktop).toHaveBeenCalledWith(id, 'F2', resource)
  fireEvent.click(screen.getByRole('tab', { name: en.sourceCollectSection }))
  fireEvent.click(await screen.findByRole('button', { name: 'Automatically collect' }))
  expect(upsertSubscription).toHaveBeenCalledWith({ source: id, flow: 'F2', resource, enabled: true })
  expect(read).not.toHaveBeenCalled()
})

it.each(['Web', 'Desktop', 'pending catalogs'] as const)('removes only the selected saved Aliyun group on %s', async (surface) => {
  const id = 'aliyun' as FeedSourceId
  const resource = ' https://developer.aliyun.com/group/aios/ '
  const read = vi.fn<FeedPageProps['read']>().mockResolvedValue({ status: 'unavailable' })
  const author = { source: id, flow: 'F2' as const, enabled: true,
    snapshot: { fetchedAt: '2026-11-06T00:00:00Z', items: [{ id: 'author', title: 'Saved author article' }] } }
  const group = { ...author, resource, snapshot: { ...author.snapshot, items: [{ id: 'group', title: 'Saved group article' }] } }
  let items = [author, group]
  const sources: Awaited<ReturnType<FeedPageProps['catalog']>> = [
    { id, name: '阿里云开发者社区', category: 'Developers', flows: ['F2'], available: [] },
  ]
  const desktopSources: Awaited<ReturnType<DesktopFeedBridge['catalog']>> = [
    { id, flows: ['F2'], autoFlows: ['F2'], loginFlows: ['F2'], inputFlows: { F2: 'community' }, optionalInputFlows: ['F2'] },
  ]
  const catalog = Promise.withResolvers<typeof sources>()
  const desktopCatalog = Promise.withResolvers<typeof desktopSources>()
  const desktop: DesktopFeedBridge | undefined = surface === 'Web' ? undefined : {
    catalog: async () => surface === 'pending catalogs' ? desktopCatalog.promise : desktopSources,
    connection: async () => 'saved-session', open: async () => {}, disconnect: async () => {}, read,
  }
  const removeSubscription = vi.fn<NonNullable<FeedPageProps['removeSubscription']>>(async (request) => {
    items = items.filter(item => !('resource' in item) || item.resource !== request.resource)
    return true
  })
  render(<FeedPage {...auth} t={makeTranslate(en)}
    catalog={async () => surface === 'pending catalogs' ? catalog.promise : sources}
    {...(desktop && { desktop })}
    listSubscriptions={async () => ({ items, refreshIntervalMs: 60_000 })}
    read={read} readInput={read} upsertSubscription={async () => {}} removeSubscription={removeSubscription} />)
  fireEvent.click(await screen.findByRole('button', { name: /(?:aliyun|阿里云开发者社区) .*developer\.aliyun\.com\/group\/aios/ }))
  expect(screen.getByText('Saved group article')).toBeTruthy()
  expect(screen.queryByText('Saved author article')).toBeNull()
  if (surface === 'Desktop') {
    fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Read' })) })
    expect(read).toHaveBeenCalledWith(id, 'F2', resource)
  }
  if (surface !== 'pending catalogs') fireEvent.click(screen.getByRole('tab', { name: en.sourceCollectSection }))
  fireEvent.click(screen.getByRole('button', { name: 'Stop collecting' }))
  expect(removeSubscription).toHaveBeenCalledWith({ source: id, flow: 'F2', resource, enabled: true })
  await waitFor(() => { expect(screen.queryByRole('button', { name: /developer\.aliyun\.com\/group\/aios/ })).toBeNull() })
  expect(screen.queryByText('Saved author article')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Stop collecting' })).toBeNull()
  await act(async () => {
    catalog.resolve(sources)
    desktopCatalog.resolve(desktopSources)
  })
  expect(screen.queryByText('Saved author article')).toBeNull()
  fireEvent.click(await screen.findByRole('button', { name: /阿里云开发者社区 · Following/ }))
  expect(screen.getByText('Saved author article')).toBeTruthy()
  if (surface !== 'Desktop') expect(read).not.toHaveBeenCalled()
})

it('uses the Gmail browser for Scholar alerts and keeps the existing GMX collection separate', async () => {
  const id = 'google-scholar' as FeedSourceId
  const result = { status: 'ok' as const, items: [], fetchedAt: '2026-11-06T00:00:00Z' }
  const read = vi.fn<FeedPageProps['read']>().mockResolvedValue(result)
  const readInput = vi.fn<FeedPageProps['readInput']>().mockResolvedValue(result)
  const readDesktop = vi.fn<DesktopFeedBridge['read']>().mockResolvedValue(result)
  const open = vi.fn<DesktopFeedBridge['open']>().mockResolvedValue()
  const upsertSubscription = vi.fn(async () => {})
  const desktop = {
    catalog: async () => [{ id, flows: ['F2', 'F6'], loginFlows: ['F2', 'F6'], autoFlows: ['F2', 'F6'],
      inputFlows: { F2: 'account' }, canConnect: true }],
    read: readDesktop, open, disconnect: async () => {}, connection: async () => 'saved-session',
  } satisfies DesktopFeedBridge
  render(<FeedPage {...auth} t={makeTranslate(en)} desktop={desktop}
    catalog={async () => [{ id, name: 'Google Scholar', category: 'Research', flows: ['F2', 'F6'], available: [],
      mailbox: true, mailboxProvider: 'gmx', accountFlows: ['F2'] }]}
    mailboxConnection={async () => ({ account: 'old@gmx.com' })}
    listSubscriptions={async () => ({ items: [{ source: id, flow: 'F2', enabled: true }], refreshIntervalMs: 60_000 })}
    read={read} readInput={readInput} upsertSubscription={upsertSubscription} removeSubscription={async () => true} />)
  fireEvent.click(await within(await screen.findByRole('region', { name: 'All sources' })).findByRole('button', { name: /Google Scholar/ }))
  fireEvent.click(await screen.findByRole('button', { name: /^Following/ }))
  expect(screen.getByRole('button', { name: 'Gmail alerts' }).getAttribute('aria-pressed')).toBe('true')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open Gmail sign-in' })) })
  expect(open).toHaveBeenCalledWith(id, 'gmail', undefined, 'F2')
  expect(screen.getByText(/reads recent authenticated Scholar alerts/)).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(await screen.findByRole('button', { name: 'Read' }))
  await screen.findByText('No items found')
  expect(readDesktop).toHaveBeenCalledWith(id, 'F2', 'gmail')
  expect(readInput).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('tab', { name: en.sourceCollectSection }))
  fireEvent.click(screen.getByRole('button', { name: 'Automatically collect' }))
  expect(upsertSubscription).toHaveBeenCalledWith({ source: id, flow: 'F2', resource: 'gmail', enabled: true })

  fireEvent.click(screen.getByRole('button', { name: /Google Scholar .* GMX alerts/ }))
  expect(screen.getByRole('button', { name: 'GMX alerts' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(await screen.findByRole('button', { name: 'Read' }))
  await screen.findByText('No items found')
  expect(read).toHaveBeenCalledWith(id, 'F2')
})

it('keeps the two saved Scholar mailbox selections separate without Desktop', async () => {
  const id = 'google-scholar' as FeedSourceId
  const read = vi.fn<FeedPageProps['read']>().mockResolvedValue({ status: 'ok', items: [], fetchedAt: '2026-11-06T00:00:00Z' })
  const gmx = { source: id, flow: 'F2' as const, enabled: true }
  let items: Awaited<ReturnType<NonNullable<FeedPageProps['listSubscriptions']>>>['items'] = [gmx, { ...gmx, resource: 'gmail' }]
  const removeSubscription = vi.fn<NonNullable<FeedPageProps['removeSubscription']>>(async (request) => {
    items = items.filter(item => item.resource !== request.resource)
    return true
  })
  render(<FeedPage {...auth} t={makeTranslate(en)}
    catalog={async () => [{ id, name: 'Google Scholar', category: 'Research', flows: ['F2'], available: [],
      mailbox: true, mailboxProvider: 'gmx', accountFlows: ['F2'] }]}
    mailboxConnection={async () => ({ account: 'old@gmx.com' })}
    listSubscriptions={async () => ({ items, refreshIntervalMs: 60_000 })}
    read={read} readInput={read} upsertSubscription={async () => {}} removeSubscription={removeSubscription} />)
  fireEvent.click(await screen.findByRole('button', { name: /Google Scholar .* Gmail alerts/ }))
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: en.sourceCollectSection }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.stopCollecting })) })
  expect(removeSubscription).toHaveBeenLastCalledWith({ ...gmx, resource: 'gmail' })
  await waitFor(() => { expect(screen.queryByRole('button', { name: /Google Scholar .* Gmail alerts/ })).toBeNull() })
  expect(screen.queryByRole('button', { name: en.stopCollecting })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: /Google Scholar .* GMX alerts/ }))
  fireEvent.click(screen.getByRole('tab', { name: en.sourceReadTab }))
  fireEvent.click(await screen.findByRole('button', { name: 'Read' }))
  await screen.findByText('No items found')
  expect(read).toHaveBeenCalledWith(id, 'F2')
  fireEvent.click(screen.getByRole('tab', { name: en.sourceCollectSection }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.stopCollecting })) })
  expect(removeSubscription).toHaveBeenLastCalledWith(gmx)
})

it('keeps legacy saved credentials signed out and opens the normal platform sign-in', async () => {
  const id = 'feed-d26c6a08a591011a' as FeedSourceId
  const disconnectPlatformAccount = vi.fn(async () => true).mockResolvedValueOnce(false)
  const open = vi.fn(async () => {})
  const read = vi.fn<FeedPageProps['read']>().mockResolvedValue({ status: 'unavailable' })
  const desktop = {
    catalog: async () => [{ id, flows: ['F2'], loginFlows: ['F2'], autoFlows: ['F2'], canConnect: true }],
    read, open, disconnect: async () => {}, connection: async () => 'signed-out' as const,
  } satisfies DesktopFeedBridge
  render(<FeedPage {...auth} t={makeTranslate(en)} desktop={desktop}
    catalog={async () => [{ id, name: '小红书', category: 'Social', flows: ['F2'], available: [], accountFlows: ['F2'] }]}
    platformConnections={async () => [{ source: id, account: 'legacy-owner' }]}
    disconnectPlatformAccount={disconnectPlatformAccount} read={read} readInput={read} />)

  fireEvent.click(await screen.findByRole('button', { name: /小红书/ }))
  await screen.findByText(/Unverified saved credentials.*legacy-owner/)
  await screen.findByText('Signed out')
  expect(screen.queryByText('Browser session saved')).toBeNull()
  expect(screen.queryByLabelText('Account or username')).toBeNull()
  expect(screen.queryByLabelText('Password')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with browser' }))
  await waitFor(() => { expect(open).toHaveBeenCalledWith(id) })
  expect(read).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Remove saved credentials' }))
  await screen.findByText('Could not remove saved credentials. Try again.')
  expect(screen.getByText(/Unverified saved credentials.*legacy-owner/)).toBeTruthy()
  expect(screen.getByText('Signed out')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Remove saved credentials' }))
  await waitFor(() => { expect(disconnectPlatformAccount).toHaveBeenCalledWith(id) })
  await waitFor(() => { expect(screen.queryByText(/Unverified saved credentials/)).toBeNull() })
  expect(screen.getByText('Signed out')).toBeTruthy()
})

it('checks and opens the selected flow sign-in without reusing a different flow session', async () => {
  const id = 'tencent' as FeedSourceId
  const open = vi.fn<DesktopFeedBridge['open']>().mockResolvedValue(undefined)
  const connection = vi.fn<NonNullable<DesktopFeedBridge['connection']>>(async (_id, _resource, flow) =>
    flow === 'F1' ? 'signed-out' : 'saved-session')
  const desktop = { catalog: async () => [{ id, flows: ['F1', 'F2', 'F4'], publicFlows: ['F4'],
    loginFlows: ['F1', 'F2'], canConnect: true }], open, connection,
  read: async () => ({ status: 'unavailable' as const }), disconnect: async () => {} } satisfies DesktopFeedBridge
  render(<FeedPage {...auth} t={makeTranslate(en)} desktop={desktop}
    catalog={async () => [{ id, name: 'Tencent', category: 'Finance', flows: ['F1', 'F2', 'F4'], available: [] }]}
    read={async () => ({ status: 'unavailable' })} readInput={async () => ({ status: 'unavailable' })} />)
  fireEvent.click(await screen.findByRole('button', { name: /Tencent/ }))
  fireEvent.click(await screen.findByRole('button', { name: /^Following/ }))
  await waitFor(() =>{  expect(screen.getByRole('status', { name: '' }).textContent).toBe('Browser session saved') })
  fireEvent.click(screen.getByRole('button', { name: /^For You/ }))
  await screen.findByText('Signed out')
  expect(screen.queryByText('Browser session saved')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with browser' }))
  await waitFor(() => { expect(open).toHaveBeenCalledWith(id, undefined, undefined, 'F1') })
  expect(connection).toHaveBeenLastCalledWith(id, undefined, 'F1')
  fireEvent.click(screen.getByRole('button', { name: /^Trending/ }))
  expect(screen.queryByRole('button', { name: 'Sign in with browser' })).toBeNull()
})

it('reads the source catalog again after a failed load and says when it has no sources', async () => {
  const catalog = vi.fn<FeedPageProps['catalog']>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue([])
  render(<FeedPage {...auth} t={makeTranslate(en)} catalog={catalog}
    read={async () => ({ status: 'unavailable' })} readInput={async () => ({ status: 'unavailable' })} />)
  fireEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: en.retry }))
  expect(await screen.findByRole('heading', { name: en.empty })).toBeTruthy()
  expect(catalog).toHaveBeenCalledTimes(2)
})
