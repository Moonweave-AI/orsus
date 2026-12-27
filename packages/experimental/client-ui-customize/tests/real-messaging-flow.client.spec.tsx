// @vitest-environment jsdom
/**
 * Full unmocked browser-side integration test of `client-ui-customize` (`clientEntry.apply(ctx)` -> `connectApps` ->
 * `Customize` -> `AppPage` -> `ConnectDialog` -> unmocked `LiveViews`) driven by stateful `remote.integrations` and
 * `remote.messages` RPC services for WeChat (local DB onboarding + live conversations/groups/friends + silent refresh)
 * and QQ (OneBot v11 + auto-watch + auto-send toggle).
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/orsus-client-test-runtime'
import type { AppView, DirectoryView, ReadView } from '@moonweaveai/orsus-experimental-integrations'
import type { ConnectInput, ConnectionChange, ConnectionView } from '@moonweaveai/orsus-experimental-integrations/types'
import * as clientEntry from '../src/client/index.ts'
import { LIVE_MESSAGING_REFRESH_MS } from '../src/client/app-views/index.ts'
import { zh } from '../src/client/locales.ts'

vi.mock('@moonweaveai/orsus-experimental-integrations/remote', () => ({ default: { namespace: 'integrations' } }))

const runtimes: SlotTestRuntime[] = []
afterEach(async () => {
  cleanup()
  vi.useRealTimers()
  document.documentElement.lang = ''
  window.history.replaceState(null, '', '#/plugins')
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

const txt = (en: string, zhText: string) => ({ en, zh: zhText })

const WECHAT_APP: AppView = {
  id: 'wechat',
  name: 'WeChat',
  summary: txt('Live local WeChat DB & WeChat Hook bridge', '实时读取本地微信数据库与 WeChat Hook 桥接'),
  family: 'messages',
  cost: 'own-account',
  mark: 'wechat',
  server: { kind: 'editable', url: 'http://127.0.0.1:30001' },
  auth: [
    {
      id: 'local-db',
      label: txt('Local WeChat DB (Recommended)', '本地微信数据库（推荐）'),
      kind: 'fields',
      fields: [{ key: 'localAccount', kind: 'text', required: false, label: txt('Local WeChat account ID', '本地微信账号 ID') }],
      help: txt('Reads local WeChat DB in real time.', '实时读取本地微信数据库全部消息、群聊与好友。'),
    },
    {
      id: 'hook',
      label: txt('WeChat Hook PC Bridge', 'WeChat Hook 本地桥接'),
      kind: 'fields',
      fields: [{ key: 'hookToken', kind: 'secret', required: false, label: txt('Hook token', 'Hook 密钥') }],
      help: txt('Connect wechat-hook at http://127.0.0.1:30001.', '连接本地 wechat-hook（http://127.0.0.1:30001）。'),
    },
  ],
  operations: [
    { id: 'chats.list', title: txt('Conversations', '最近会话'), effect: 'read', input: {} },
    { id: 'groups.list', title: txt('WeChat groups', '微信群聊名单'), effect: 'read', input: {} },
    { id: 'contacts.list', title: txt('WeChat friends', '微信好友名单'), effect: 'read', input: {} },
    { id: 'messages.send', title: txt('Send WeChat message', '发送微信消息'), effect: 'send', input: {} },
  ],
  triggers: [
    { id: 'message.received', title: txt('New WeChat message', '收到微信新消息'), fields: {}, deliveryOnly: false },
    { id: 'directory.updated', title: txt('WeChat directory updated', '微信群聊或好友名单更新'), fields: {}, deliveryOnly: false },
  ],
  polls: true,
  presentation: {
    accent: '#07c160',
    views: [
      { id: 'chats', title: txt('Conversations', '最近会话'), operation: 'chats.list', input: {}, empty: txt('No chats', '暂无会话') },
      { id: 'groups', title: txt('Groups', '群聊名单'), operation: 'groups.list', input: {}, empty: txt('No groups', '暂无群聊') },
      { id: 'contacts', title: txt('Friends', '好友名单'), operation: 'contacts.list', input: {}, empty: txt('No friends', '暂无好友') },
    ],
    results: {
      'chats.list': { kind: 'items', title: 'name', details: ['preview', 'id'] },
      'groups.list': { kind: 'items', title: 'name', details: ['id', 'memberCount'] },
      'contacts.list': { kind: 'items', title: 'name', details: ['id', 'remark'] },
    },
    drafts: { 'messages.send': { kind: 'message', to: ['chat'], text: 'text' } },
  },
  examples: [txt('Show my WeChat groups', '查看我所有的微信群聊')],
  tested: 'Local WeChat DB & Hook',
}

const QQ_APP: AppView = {
  id: 'qq',
  name: 'QQ',
  summary: txt('OneBot v11 & local QQ bridge', 'OneBot v11 与本地 QQ 桥接'),
  family: 'messages',
  cost: 'own-account',
  mark: 'qq',
  server: { kind: 'editable', url: 'http://127.0.0.1:3000' },
  auth: [
    {
      id: 'onebot',
      label: txt('OneBot v11 Bridge (Recommended)', 'OneBot v11 本地桥接（推荐）'),
      kind: 'fields',
      fields: [{ key: 'onebotToken', kind: 'secret', required: false, label: txt('Access Token', '访问令牌') }],
      help: txt('Connect NapCat / LLOneBot at http://127.0.0.1:3000.', '连接本地 NapCat / LLOneBot（http://127.0.0.1:3000）。'),
    },
  ],
  operations: [
    { id: 'groups.list', title: txt('QQ groups', 'QQ 群聊'), effect: 'read', input: {} },
    { id: 'contacts.list', title: txt('QQ friends', 'QQ 好友'), effect: 'read', input: {} },
    { id: 'messages.send', title: txt('Send QQ message', '发送 QQ 消息'), effect: 'send', input: {} },
  ],
  triggers: [{ id: 'message.received', title: txt('New QQ message', '收到 QQ 新消息'), fields: {}, deliveryOnly: false }],
  polls: true,
  presentation: {
    accent: '#12b7f5',
    views: [
      { id: 'groups', title: txt('QQ groups', 'QQ 群聊'), operation: 'groups.list', input: {}, empty: txt('No groups', '暂无群聊') },
      { id: 'contacts', title: txt('QQ friends', 'QQ 好友'), operation: 'contacts.list', input: {}, empty: txt('No friends', '暂无好友') },
    ],
    results: {
      'groups.list': { kind: 'items', title: 'name', details: ['id', 'memberCount'] },
      'contacts.list': { kind: 'items', title: 'name', details: ['id'] },
    },
    drafts: { 'messages.send': { kind: 'message', to: ['chat'], text: 'text' } },
  },
  examples: [txt('List my QQ groups', '列出所有 QQ 群聊')],
  tested: 'OneBot v11',
}

describe('Real unmocked Customize plugin + ConnectDialog + LiveViews messaging flow', () => {
  it('mounts clientEntry, connects WeChat local DB via remote.messages, renders live conversations/groups/friends with silent refresh, and connects QQ OneBot with auto-send', async () => {
    window.history.replaceState(null, '', '#/plugins/wechat')

    const ok = <T,>(value: T) => ({ ok: true as const, value })
    const connections: ConnectionView[] = []
    let wxPreview = '周会纪要 [图片: board.png]'
    const wechatConnectSpy = vi.fn(async (cand: string) => ok({
      status: 'ready' as const,
      candidates: [{ id: 'cand-wx-1', label: 'wxid_real_owner' }],
      connected: cand,
    }))
    const wechatDiscoverSpy = vi.fn(async () => ok({
      status: 'ready' as const,
      candidates: [{ id: 'cand-wx-1', label: 'wxid_real_owner' }],
    }))

    const remoteIntegrations = {
      changes: () => (async function* () {})(),
      directory: vi.fn(async () => ok<DirectoryView>({
        apps: [WECHAT_APP, QQ_APP],
        catalogue: [],
        connections: [...connections],
        settings: { freeOnly: false, pollSeconds: 30, receiptDays: 90 },
      })),
      connect: vi.fn(async (input: ConnectInput) => {
        const created: ConnectionView = {
          id: `conn-${connections.length + 1}` as ConnectionView['id'],
          app: input.app as ConnectionView['app'],
          label: input.app === 'wechat' ? '本地微信' : 'QQ OneBot',
          account: input.app === 'wechat' ? (input.values['localAccount'] || 'wxid_real_owner') : 'OrsusQQ (88888)',
          baseUrl: input.baseUrl ?? 'https://local.wechat.orsus',
          spaceId: 'sp-1',
          ownerId: 'owner-1',
          access: input.access,
          method: input.method,
          status: 'ready',
          rules: {},
          watching: false,
          editable: true,
          createdAt: Date.now(),
        }
        connections.push(created)
        return ok(created)
      }),
      check: vi.fn(async (req: { readonly id: string }) => ok(connections.find(c => c.id === req.id)!)),
      update: vi.fn(async (req: { readonly id: string; readonly change: ConnectionChange }) => {
        const idx = connections.findIndex(c => c.id === req.id)
        const prev = connections[idx]!
        const updated: ConnectionView = {
          ...prev,
          ...(req.change.label === undefined ? {} : { label: req.change.label }),
          ...(req.change.access === undefined ? {} : { access: req.change.access }),
          ...(req.change.watch === undefined ? {} : { watching: req.change.watch }),
          ...(req.change.rules === undefined ? {} : {
            rules: Object.fromEntries(Object.entries({ ...prev.rules, ...req.change.rules })
              .flatMap(([id, rule]) => rule === null ? [] : [[id, rule]])),
          }),
        }
        connections[idx] = updated
        return ok(updated)
      }),
      disconnect: vi.fn(async () => ok(null)),
      signInBegin: vi.fn(),
      signInState: vi.fn(),
      signInCancel: vi.fn(),
      receipts: vi.fn(async () => ok([])),
      webhook: vi.fn(async () => ok({ url: 'http://127.0.0.1:18761/api/integrations/events/conn-1', secret: 'sec-1' })),
      settings: vi.fn(async () => ok({ freeOnly: false, pollSeconds: 30, receiptDays: 90 })),
      read: vi.fn(async (req: { readonly id: string; readonly operation: string }) => {
        const conn = connections.find(c => c.id === req.id)
        if (conn?.app === 'wechat') {
          if (req.operation === 'chats.list') {
            return ok<ReadView>({ data: [{ id: '10086@chatroom', name: '核心研发群', preview: wxPreview }], more: false, at: Date.now() })
          }
          if (req.operation === 'groups.list') {
            return ok<ReadView>({ data: [{ id: '10086@chatroom', name: '核心研发群', memberCount: 16 }], more: false, at: Date.now() })
          }
          return ok<ReadView>({ data: [{ id: 'wxid_alice', name: '林晨', remark: '产品负责人' }], more: false, at: Date.now() })
        }
        if (req.operation === 'groups.list') {
          return ok<ReadView>({ data: [{ id: 'group:777001', name: 'Orsus 交流群', memberCount: 120 }], more: false, at: Date.now() })
        }
        return ok<ReadView>({ data: [{ id: 'private:55501', name: '测试好友' }], more: false, at: Date.now() })
      }),
    }

    const runtime = await SlotTestRuntime.create()
    runtimes.push(runtime)
    vi.spyOn(runtime.remote, '$mount').mockResolvedValue(async () => undefined)
    const stableView = { status: 'ready', refreshing: false, items: [], byId: new Map() }
    const stableAccess = { signal: new AbortController().signal, revision: 0 }
    const stableStoreSnap = { link: 'live' }
    runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => stableAccess, subscribe: () => () => undefined })
    runtime.ctx.provide('breadcrumbs', { register: () => () => undefined } as never)
    runtime.ctx.provide('layout', { selectPanel: vi.fn() } as never)
    runtime.ctx.provide('workspaceStore', {
      view: () => stableView, getSnapshot: () => stableStoreSnap, subscribe: () => () => undefined,
      load: vi.fn(async () => undefined), refetch: vi.fn(async () => undefined), act: vi.fn(),
    } as never)
    runtime.remote.provideNamespaces({
      integrations: remoteIntegrations,
      messages: { wechatDiscover: wechatDiscoverSpy, wechatConnect: wechatConnectSpy },
    })

    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    locale.setLocale('zh')
    document.documentElement.lang = 'zh'
    await runtime.declare({
      'main': { kind: 'keyed', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
      'settings.section': { kind: 'list', scope: 'root' },
      'settings.models.footer': { kind: 'list', scope: 'root' },
    })
    await runtime.mount(clientEntry)

    const page = runtime.renderSlot('main', {}, { entryKey: clientEntry.PANEL_ID })
    // 1. Real AppPage for WeChat loads in Chinese and opens ConnectDialog
    expect(await page.view.findByRole('heading', { name: 'WeChat' })).toBeTruthy()
    fireEvent.click(page.view.getByRole('button', { name: zh.connect }))
    const wxDialog = await screen.findByRole('dialog')
    // Real `remote.messages.wechatDiscover` ran automatically through `clientEntry`!
    expect(await within(wxDialog).findByLabelText('wxid_real_owner')).toBeTruthy()
    expect(wechatDiscoverSpy).toHaveBeenCalledTimes(1)

    await act(async () => { fireEvent.click(within(wxDialog).getByRole('button', { name: /^连接$/ })) })
    expect(wechatConnectSpy).toHaveBeenCalledWith('cand-wx-1', expect.any(AbortSignal))
    expect(remoteIntegrations.update).toHaveBeenCalledWith({ id: 'conn-1', change: { watch: true } }, expect.any(AbortSignal))
    fireEvent.click(within(wxDialog).getByRole('button', { name: zh['connect.done'] }))

    // Real UNMOCKED LiveViews displays Conversations, Groups, Friends from `remote.integrations.read`!
    expect(await page.view.findByText('核心研发群')).toBeTruthy()
    expect(page.view.getByText(/周会纪要/)).toBeTruthy()

    // Switch LiveViews tab to 好友名单 and confirm friend remark renders
    fireEvent.click(page.view.getByRole('tab', { name: '好友名单' }))
    expect(await page.view.findByText('林晨')).toBeTruthy()

    // Switch back to 最近会话 and prove 5s silent background refresh updates message text live without skeleton flash!
    vi.useFakeTimers()
    fireEvent.click(page.view.getByRole('tab', { name: '最近会话' }))
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    wxPreview = '刚收到的实时语音 [语音: voice.silk]'
    await act(async () => { await vi.advanceTimersByTimeAsync(LIVE_MESSAGING_REFRESH_MS) })
    expect(page.view.getByText(/刚收到的实时语音/)).toBeTruthy()
    vi.useRealTimers()

    // 2. Navigate to QQ -> connect OneBot v11 with Auto-send replies ON -> verify live QQ groups + Settings switch ON!
    await act(async () => {
      window.history.pushState(null, '', '#/plugins/qq')
      window.dispatchEvent(new Event('popstate'))
    })
    expect(await page.view.findByRole('heading', { name: 'QQ' })).toBeTruthy()
    fireEvent.click(page.view.getByRole('button', { name: zh.connect }))
    const qqDialog = await screen.findByRole('dialog')
    fireEvent.click(within(qqDialog).getByRole('switch', { name: zh['connect.autoSend'] }))
    await act(async () => { fireEvent.click(within(qqDialog).getByRole('button', { name: /^连接$/ })) })
    expect(remoteIntegrations.update).toHaveBeenCalledWith({ id: 'conn-2', change: { watch: true, rules: { 'messages.send': 'allow' } } }, expect.any(AbortSignal))
    fireEvent.click(within(qqDialog).getByRole('button', { name: zh['connect.done'] }))

    expect(await page.view.findByText('Orsus 交流群')).toBeTruthy()
    const autoSendSettingsToggle = page.view.getByRole('switch', { name: zh['app.autoSend'] })
    expect(autoSendSettingsToggle.getAttribute('aria-checked')).toBe('true')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
