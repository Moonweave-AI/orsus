// @vitest-environment jsdom
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/cantilune-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/cantilune-client-test-runtime'
import type { DesktopFeedBridge } from '@moonweaveai/cantilune-feed-collector/desktop-types'
import type {
  FeedAccountResult, FeedItemRef, FeedItemResult, FeedSearchHit, FeedSearchRequest, FeedSearchResult,
  FeedReadResult, FeedSource, FeedSourceId, FeedSubscriptionRequest, MailboxConnection, MailboxProviderId,
} from '@moonweaveai/cantilune-feed-collector/types'
import { expect, it, onTestFinished, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'

it('keeps mailbox accounts separate through the Feed panel when another provider finishes connecting', async () => {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(async () => { await runtime.dispose() })
  const locale = new LocaleRuntime(runtime.ctx, undefined, { languages: ['en'], preference: null })
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  await runtime.declare({ main: { kind: 'keyed', scope: 'root' }, 'sidebar.panellist': { kind: 'list', scope: 'root' } })

  const gmail = 'gmail' as FeedSourceId
  const fastmail = 'fastmail' as FeedSourceId
  const wechat = 'feed-7facd02b80bdc15e' as FeedSourceId
  const desktop = {
    catalog: async () => [
      { id: gmail, flows: ['F6'], loginFlows: ['F6'], canConnect: true },
      { id: wechat, flows: ['F5'], loginFlows: ['F5'], canConnect: true },
    ],
    connection: vi.fn(async () => 'saved-session' as const),
    open: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
    read: vi.fn(async () => ({
      status: 'ok' as const, items: [{ id: 'browser-message', title: 'Browser starred message' }], fetchedAt: '2026-01-01',
    })),
  } satisfies DesktopFeedBridge
  vi.stubGlobal('dshDesktop', { protocolVersion: 1, feeds: desktop })
  onTestFinished(() => { vi.unstubAllGlobals() })
  const mailboxes: FeedSource[] = [
    { id: gmail, name: 'Gmail', category: 'Mail', mailbox: true, mailboxProvider: 'gmail', flows: ['F6'], accountFlows: ['F6'], available: [] },
    {
      id: fastmail, name: 'Fastmail', category: 'Mail', mailbox: true, mailboxProvider: 'fastmail',
      flows: ['F2'], accountFlows: ['F2'], available: [], input: 'account', inputFlows: ['F2'],
    },
  ]
  const fastmailAddress = 'owner@fastmail.com'
  const gmailAddress = 'owner@gmail.com'
  const accounts = new Map<MailboxProviderId, string>([['fastmail', fastmailAddress]])
  const mailboxConnection = vi.fn(async (provider: MailboxProviderId) => {
    const account = accounts.get(provider)
    return { ok: true as const, value: account ? { account } : null }
  })
  const approval = Promise.withResolvers<FeedAccountResult<MailboxConnection>>()
  const connectMailboxResult = vi.fn(async (_address: string, _password: string, _provider: MailboxProviderId) => ({
    ok: true as const, value: await approval.promise,
  }))
  const disconnection = Promise.withResolvers<undefined>()
  const disconnectMailbox = vi.fn(async (provider: MailboxProviderId) => {
    await disconnection.promise
    return { ok: true as const, value: accounts.delete(provider) }
  })
  const ref = 'a'.repeat(64) as FeedItemRef
  const item = { id: 'invoice', title: 'Invoice ready', ref }
  const hit: FeedSearchHit = { ref, source: fastmail, flow: 'F2', item, fetchedAt: '2026-01-01' }
  const articleRef = 'b'.repeat(64) as FeedItemRef
  const article = { id: 'garden', title: 'Garden report', url: 'https://mp.weixin.qq.com/s/Article_123', ref: articleRef }
  const articleHit: FeedSearchHit = { ref: articleRef, source: wechat, flow: 'F2', item: article, fetchedAt: '2026-01-01' }
  let nativeReaderReady = false
  let wechatSubscribed = false
  const wechatSource = (): FeedSource => ({
    id: wechat, name: '微信公众号订阅', category: 'News', flows: ['F2', 'F5'],
    available: nativeReaderReady ? ['F2'] : [],
    ...(!nativeReaderReady && { unavailableReasons: { F2: 'local-source-unavailable' } }),
  })
  const read = vi.fn(async (_source: FeedSourceId, _flow: string): Promise<{ ok: true; value: FeedReadResult }> => ({
    ok: true, value: { status: 'ok', fetchedAt: hit.fetchedAt, items: [] },
  }))
  const readInput = vi.fn(async () => ({ ok: true as const, value: { status: 'ok' as const, fetchedAt: hit.fetchedAt, items: [item] } }))
  const search = vi.fn(async (request: FeedSearchRequest) => ({
    ok: true as const,
    value: { status: 'ok', mode: 'collected', items: [request.source === wechat ? articleHit : hit], truncated: false } satisfies FeedSearchResult,
  }))
  const readItem = vi.fn(async (selected: FeedItemRef) => ({
    ok: true as const,
    value: { status: 'ok', hit: selected === articleRef ? articleHit : hit,
      content: { kind: 'full', text: selected === articleRef ? 'WeChat article body' : 'Fastmail message body', format: 'text' },
    } satisfies FeedItemResult,
  }))
  const upsertSubscription = vi.fn(async (_request: FeedSubscriptionRequest) => {
    wechatSubscribed = true
    return { ok: true as const, value: undefined }
  })
  runtime.remote.provideNamespaces({ feeds: {
    catalog: async () => ({ ok: true, value: [...mailboxes, wechatSource()] }),
    mastodonConnection: async () => ({ ok: true, value: null }),
    issuerConnections: async () => ({ ok: true, value: [] }),
    platformConnections: async () => ({ ok: true, value: [] }),
    listSubscriptions: async () => ({
      ok: true, value: { refreshIntervalMs: 60_000, items: wechatSubscribed
        ? [{ source: wechat, flow: 'F2', enabled: true, snapshot: { fetchedAt: articleHit.fetchedAt, items: [article] } }] : [] },
    }),
    upsertSubscription, removeSubscription: async () => ({ ok: true, value: true }),
    mailboxConnection, connectMailboxResult, disconnectMailbox, read, readInput, search, readItem,
  } })
  await runtime.mount({ inject, apply })
  const { view } = runtime.renderSlot('main', {}, { entryKey: 'feed' })
  async function selectSource(name: string) {
    const back = view.queryByRole('button', { name: 'Back to sources' })
    if (back) fireEvent.click(back)
    const catalog = within(await view.findByRole('region', { name: 'All sources' }))
    fireEvent.click(await catalog.findByRole('button', { name }))
  }

  await selectSource('Gmail')
  fireEvent.click(view.getByRole('button', { name: /Saved & History/ }))
  await view.findByText('Browser session saved')
  fireEvent.click(view.getByRole('button', { name: 'Read' }))
  await view.findByText('Browser starred message')
  expect(desktop.read).toHaveBeenCalledExactlyOnceWith(gmail, 'F6', undefined)
  expect(view.queryByRole('button', { name: 'Automatically collect' })).toBeNull()
  expect(view.getByText(/personal Gmail account/)).toBeTruthy()
  fireEvent.change(view.getByLabelText('Email address'), { target: { value: gmailAddress } })
  const password = view.getByLabelText('App password')
  expect(password.getAttribute('type')).toBe('password')
  fireEvent.change(password, { target: { value: 'fixture-password' } })
  await waitFor(() => { expect(view.getByRole('button', { name: 'Connect' })).toHaveProperty('disabled', false) })
  fireEvent.click(view.getByRole('button', { name: 'Connect' }))
  expect(password).toHaveProperty('value', '')
  expect(connectMailboxResult).toHaveBeenCalledWith(gmailAddress, 'fixture-password', 'gmail')

  await selectSource('Fastmail')
  await view.findByText(`Saved account ${fastmailAddress}`)
  expect(view.queryByRole('button', { name: 'Sign in with browser' })).toBeNull()
  expect(desktop.connection).not.toHaveBeenCalledWith(fastmail)
  expect(mailboxConnection.mock.calls).toEqual([['gmail'], ['fastmail']])
  accounts.set('gmail', gmailAddress)
  await act(async () => { approval.resolve({ ok: true, value: { account: gmailAddress } }) })
  expect(view.getByText(`Saved account ${fastmailAddress}`)).toBeTruthy()
  expect(view.queryByText(`Saved account ${gmailAddress}`)).toBeNull()

  fireEvent.click(view.getByRole('button', { name: /Following/ }))
  fireEvent.change(view.getByLabelText('Sender email address'), { target: { value: 'billing@example.com' } })
  fireEvent.click(view.getByRole('button', { name: 'Read' }))
  await view.findByText('Invoice ready')
  expect(readInput).toHaveBeenCalledWith(fastmail, 'F2', 'billing@example.com')
  expect(desktop.read).toHaveBeenCalledTimes(1)

  fireEvent.click(view.getByRole('tab', { name: 'Search' }))
  const fastmailSearch = within(view.getByRole('region', { name: 'Free live search' }))
  fireEvent.change(fastmailSearch.getByRole('searchbox'), { target: { value: 'invoice' } })
  fireEvent.click(fastmailSearch.getByRole('button', { name: 'Search' }))
  fireEvent.click(await fastmailSearch.findByRole('button', { name: 'Read item' }))
  await fastmailSearch.findByText('Fastmail message body')
  expect(search).toHaveBeenCalledWith({ query: 'invoice', mode: 'all', live: true, source: fastmail, flow: 'F2', limit: 50 })
  expect(readItem).toHaveBeenCalledWith(ref)

  await selectSource('微信公众号订阅')
  expect(view.queryByRole('button', { name: 'Sign in with browser' })).toBeNull()
  fireEvent.click(view.getByRole('button', { name: /Creators/ }))
  await view.findByText('Browser session saved')
  fireEvent.click(view.getByRole('button', { name: /Following.*Unavailable/ }))
  expect(view.queryByLabelText('App password')).toBeNull()
  expect(view.queryByRole('button', { name: 'Sign in with browser' })).toBeNull()
  expect(view.queryByRole('button', { name: 'Read' })).toBeNull()
  expect(view.queryByRole('button', { name: 'Automatically collect' })).toBeNull()
  expect(view.queryByText('Fastmail message body')).toBeNull()
  await view.findByText(/Connect a supported local WeChat account/)
  nativeReaderReady = true
  fireEvent.click(view.getByRole('button', { name: 'Retry' }))
  fireEvent.click(await view.findByRole('tab', { name: 'Collection schedule' }))
  const autoCollect = await view.findByRole('button', { name: 'Automatically collect' })
  fireEvent.click(autoCollect)
  await view.findByText(/Saved snapshot/)
  expect(upsertSubscription).toHaveBeenCalledExactlyOnceWith({ source: wechat, flow: 'F2', enabled: true })
  fireEvent.click(view.getByRole('tab', { name: 'Search' }))
  const wechatSearch = within(view.getByRole('region', { name: 'Free live search' }))
  fireEvent.change(wechatSearch.getByRole('searchbox'), { target: { value: 'garden' } })
  fireEvent.click(wechatSearch.getByRole('button', { name: 'Search' }))
  fireEvent.click(await wechatSearch.findByRole('button', { name: 'Read item' }))
  await wechatSearch.findByText('WeChat article body')
  expect(search).toHaveBeenLastCalledWith({ query: 'garden', mode: 'all', live: true, source: wechat, flow: 'F2', limit: 50 })
  expect(readItem).toHaveBeenLastCalledWith(articleRef)

  await selectSource('Fastmail')
  await view.findByText(`Saved account ${fastmailAddress}`)
  expect(view.queryByText('WeChat article body')).toBeNull()
  fireEvent.click(view.getByRole('button', { name: 'Disconnect' }))
  await selectSource('Gmail')
  await view.findByText(`Saved account ${gmailAddress}`)
  fireEvent.click(view.getByRole('button', { name: /Saved & History/ }))
  fireEvent.click(view.getByRole('button', { name: 'Read' }))
  await waitFor(() => { expect(read).toHaveBeenCalledExactlyOnceWith(gmail, 'F6') })
  expect(desktop.read).toHaveBeenCalledTimes(1)
  const staleStatus = Promise.withResolvers<{ ok: true; value: MailboxConnection }>()
  mailboxConnection.mockReturnValueOnce(staleStatus.promise)
  await selectSource('Fastmail')
  await view.findByText('Checking the saved mailbox…')
  fireEvent.click(within(view.getByRole('group', { name: 'Flow' })).getByRole('button', { name: /Following/ }))
  await act(async () => { disconnection.resolve(undefined) })
  await act(async () => { staleStatus.resolve({ ok: true, value: { account: fastmailAddress } }) })

  await view.findByText('Connect the mailbox to read this flow.')
  expect(disconnectMailbox).toHaveBeenCalledExactlyOnceWith('fastmail')
  expect(view.queryByText('Fastmail message body')).toBeNull()
  expect(view.queryByText('Invoice ready')).toBeNull()
  expect(view.getByLabelText('Email address')).toHaveProperty('value', '')
  connectMailboxResult.mockResolvedValueOnce({ ok: true, value: { ok: false, code: 'denied' } })
  fireEvent.change(view.getByLabelText('Email address'), { target: { value: fastmailAddress } })
  fireEvent.change(view.getByLabelText('App password'), { target: { value: 'rejected-fixture-password' } })
  fireEvent.click(view.getByRole('button', { name: 'Connect' }))
  await view.findByRole('alert')
  expect(view.getByRole('alert').textContent).toBe('The mailbox rejected the sign-in. Check the email address, app password, and IMAP settings.')
  expect(view.getByLabelText('App password')).toHaveProperty('value', '')
  expect(view.queryByText(/rejected-fixture-password/)).toBeNull()
  await selectSource('Gmail')
  await view.findByText(`Saved account ${gmailAddress}`)
  fireEvent.click(view.getByRole('button', { name: /Saved & History/ }))
  read.mockResolvedValueOnce({ ok: true, value: { status: 'failed' } })
  accounts.delete('gmail')
  fireEvent.click(view.getByRole('button', { name: 'Read' }))
  await view.findByText('The saved mailbox connection is no longer available. Reconnect the mailbox to read this flow.')
  await view.findByLabelText('App password')
  expect(view.queryByText(`Saved account ${gmailAddress}`)).toBeNull()
}, 15_000)
