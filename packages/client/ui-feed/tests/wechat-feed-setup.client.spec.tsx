// @vitest-environment jsdom
/** The normal Feed entry enables only its bundled provider, selects an OS candidate and waits for real authorization. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { brandString } from '@moonweaveai/orsus-brand'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { makeTranslate, SlotTestRuntime } from '@moonweaveai/orsus-client-test-runtime'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type { FeedSource, FeedSourceId, WechatSetupCandidateId, WechatSetupState } from '@moonweaveai/orsus-feed-collector/types'
import { apply, inject } from '../src/client/index.ts'
import { WechatFeedConnect } from '../src/client/WechatFeedConnect.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
const first = brandString<WechatSetupCandidateId>('fixture-account-a')
const second = brandString<WechatSetupCandidateId>('fixture-account-b')
const candidates = [{ id: first, label: 'Local account A' }, { id: second, label: 'Local account B' }]

it('uses Plugins enablement without installing packages and reads only after the selected local account is verified', async () => {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(async () => { await runtime.dispose() })
  const locale = new LocaleRuntime(runtime.ctx, undefined, { languages: ['en'], preference: null })
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  await runtime.declare({ main: { kind: 'keyed', scope: 'root' }, 'sidebar.panellist': { kind: 'list', scope: 'root' } })
  const id = brandString<FeedSourceId>('fixture-wechat-source')
  let provider = false
  let connected: WechatSetupCandidateId | undefined
  const source = (): FeedSource => ({ id, name: '微信公众号订阅', category: 'News', localWechatSetup: true,
    flows: ['F2'], available: connected ? ['F2'] : [], ...(!connected && { unavailableReasons: { F2: 'local-source-unavailable' } }) })
  const discover = vi.fn(async (): Promise<{ ok: true; value: WechatSetupState }> => ({ ok: true, value: provider
    ? { status: 'ready', candidates, ...(connected && { connected }) } : { status: 'unavailable', reason: 'provider-disabled' } }))
  const connect = vi.fn(async (candidate: WechatSetupCandidateId) => {
    connected = candidate
    return { ok: true, value: { status: 'ready', candidates, connected: candidate } } as const
  })
  const setBundleEnabled = vi.fn(async (_name: string, enabled: boolean) => {
    provider = enabled
    return { ok: true, value: { application: 'applied', changed: true, stage: 'enable', target: 'messages', enabled } } as const
  })
  const installBundle = vi.fn()
  const read = vi.fn(async () => ({ ok: true, value: { status: 'ok', fetchedAt: '2026-11-07',
    items: [{ id: 'native-article', title: 'Authorized local subscription article' }] } } as const))
  runtime.remote.provideNamespaces({ feeds: {
    catalog: async () => ({ ok: true, value: [source()] }), mastodonConnection: async () => ({ ok: true, value: null }),
    issuerConnections: async () => ({ ok: true, value: [] }),
    platformConnections: async () => ({ ok: true, value: [] }),
    listSubscriptions: async () => ({ ok: true, value: { items: [], refreshIntervalMs: 60000 } }),
    discoverWechatFeedAccounts: discover, connectWechatFeedAccount: connect, read,
  }, pluginManager: {
    listBundles: async () => ({ ok: true, value: [{ name: '@moonweaveai/orsus-experimental-messages-profile',
      enabled: false, availability: 'installation' }] }), setBundleEnabled, installBundle,
  } })
  await runtime.mount({ inject, apply })
  const { view } = runtime.renderSlot('main', {}, { entryKey: brandString<MainPanelId>('feed') })
  fireEvent.click(await view.findByRole('button', { name: /微信公众号订阅/ }))
  fireEvent.click(view.getByRole('button', { name: /^Following/ }))
  expect(discover).not.toHaveBeenCalled()
  expect(connect).not.toHaveBeenCalled()
  fireEvent.click(view.getByRole('button', { name: 'Find WeChat accounts' }))
  await view.findByText('Enable the bundled WeChat provider to discover and authorize local accounts.')
  expect(view.queryByRole('button', { name: 'Read' })).toBeNull()
  expect(document.querySelector('[data-feed-page]')?.textContent).toMatchSnapshot('bundled provider disabled')
  fireEvent.click(view.getByRole('button', { name: 'Enable bundled WeChat collection' }))
  const account = await view.findByRole('button', { name: 'Local WeChat account' })
  expect(setBundleEnabled).toHaveBeenCalledExactlyOnceWith('@moonweaveai/orsus-experimental-messages-profile', true)
  expect(installBundle).not.toHaveBeenCalled()
  expect(view.queryByLabelText(/path|key|hash|executable/i)).toBeNull()
  expect(view.queryByRole('button', { name: 'Read' })).toBeNull()
  fireEvent.click(account)
  fireEvent.click(screen.getByRole('option', { name: 'Local account B' }))
  fireEvent.click(view.getByRole('button', { name: 'Authorize this WeChat account' }))
  await view.findByText('Connected local account: Local account B')
  expect(connect).toHaveBeenCalledWith(second, expect.any(AbortSignal))
  fireEvent.click(await view.findByRole('button', { name: 'Read' }))
  await view.findByText('Authorized local subscription article')
  expect(read).toHaveBeenCalledExactlyOnceWith(id, 'F2')
})

it('does not claim a fresh-key authorization that the supported provider cannot produce', async () => {
  const discover = vi.fn(async (): Promise<WechatSetupState> => ({ status: 'ready', candidates }))
  const connect = vi.fn(async (): Promise<WechatSetupState> => ({ status: 'unavailable', reason: 'needs-supported-authorization' }))
  const onChanged = vi.fn()
  render(<WechatFeedConnect t={makeTranslate(en)} discover={discover} enable={discover} connect={connect} onChanged={onChanged} />)
  fireEvent.click(screen.getByRole('button', { name: 'Find WeChat accounts' }))
  await screen.findByRole('button', { name: 'Local WeChat account' })
  fireEvent.click(screen.getByRole('button', { name: 'Authorize this WeChat account' }))
  await screen.findByText('This account needs a supported WeChat authorization before Feed can read it. Existing sign-in alone does not provide that authorization.')
  expect(screen.queryByText(/Connected local account:/)).toBeNull()
  expect(onChanged).not.toHaveBeenCalled()
})

it('cancels pending setup on close and ignores a late connected result until discovery verifies current state', async () => {
  const pending = Promise.withResolvers<WechatSetupState>()
  let signal: AbortSignal | undefined
  const discover = vi.fn(async (): Promise<WechatSetupState> => ({ status: 'ready', candidates }))
  const connect = vi.fn((_candidate: WechatSetupCandidateId, active: AbortSignal) => { signal = active; return pending.promise })
  const onChanged = vi.fn()
  render(<WechatFeedConnect t={makeTranslate(en)} discover={discover} enable={discover} connect={connect} onChanged={onChanged} />)
  fireEvent.click(screen.getByRole('button', { name: 'Find WeChat accounts' }))
  await screen.findByRole('button', { name: 'Local WeChat account' })
  fireEvent.click(screen.getByRole('button', { name: 'Authorize this WeChat account' }))
  await screen.findByRole('button', { name: 'Close authorization' })
  fireEvent.click(screen.getByRole('button', { name: 'Close authorization' }))
  expect(signal?.aborted).toBe(true)
  await act(async () => { pending.resolve({ status: 'ready', candidates, connected: first }); await pending.promise })
  expect(onChanged).toHaveBeenCalledTimes(1)
  expect(screen.queryByText(/Connected local account:/)).toBeNull()
  expect(screen.getByRole('button', { name: 'Authorize this WeChat account' })).toHaveProperty('disabled', true)
  await screen.findByText('Setup stopped. Find accounts to check the active connection before retrying.')
})


it('reports a saved selection without claiming connection and invalidates the previously displayed account', async () => {
  const discover = vi.fn(async (): Promise<WechatSetupState> => ({ status: 'ready', candidates, connected: first }))
  const connect = vi.fn(async (): Promise<WechatSetupState> => ({ status: 'unavailable', reason: 'configured-not-connected' }))
  const onChanged = vi.fn()
  render(<WechatFeedConnect t={makeTranslate(en)} discover={discover} enable={discover} connect={connect} onChanged={onChanged} />)
  fireEvent.click(screen.getByRole('button', { name: 'Find WeChat accounts' }))
  const account = await screen.findByRole('button', { name: 'Local WeChat account' })
  await screen.findByText('Connected local account: Local account A')
  fireEvent.click(account)
  fireEvent.click(screen.getByRole('option', { name: 'Local account B' }))
  fireEvent.click(screen.getByRole('button', { name: 'Authorize this WeChat account' }))
  await screen.findByText(en.wechatSetupConfiguredNotConnected)
  expect(screen.queryByText(/Connected local account:|Previous connected account:/)).toBeNull()
  expect(onChanged).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('alert').textContent).toMatchSnapshot('configured source awaiting reader connection')
})
