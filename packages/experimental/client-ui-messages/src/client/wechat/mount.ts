/** Registers the WeChat main panel, its address, its sidebar row and the opener other pages use. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type { Crumb, MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-experimental-api-messages/remote'
import type {} from '@moonweaveai/orsus-experimental-client-ui-comms/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { WechatController, type WechatAddress, type WechatLimits } from './controller.ts'
import type { WechatRemote } from './remote.ts'
import { parseWechatRoute } from './model.ts'
import { WeChatPage } from './WeChatPage.tsx'
import { SidebarRow } from './SidebarRow.tsx'
import { en, NS, zh, type WechatKey } from './locales.ts'

// The Messages sidebar footer slot is owned by client-ui-comms; its declaration is elided from that
// package's built client types, so this injector restates the identical entry to keep it visible.
declare module '@moonweaveai/orsus-client-ui-slots' {
  interface SlotMap {
    'messages.sidebar.footer': { kind: 'list'; scope: 'root'; owner: { readonly dismissDrawer?: (() => void) | undefined } }
  }
}

/** Main panel id of the page. */
export const WECHAT_PANEL = 'wechat' as MainPanelId

/** Opens the WeChat page from elsewhere in the app. */
export interface WechatPageFace {
  open(): void
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Present while the WeChat page is mounted. */
    uiWechat?: WechatPageFace
  }
}

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap { wechat: WechatKey }
}

/** Services the page needs. */
export const wechatInject = ['remote.messages', 'slots', 'locale', 'layout', 'breadcrumbs']

/** Settings bundle that configures message sources. */
const MESSAGES_BUNDLE = '@moonweaveai/orsus-experimental-messages-profile'

interface PluginNavigationFace { openBundle(packageName: string): void }

function value<T>(result: { ok: true; value: T } | { ok: false; error: Error }): T {
  if (!result.ok) throw result.error
  return result.value
}

/**
 * Turn the generated Remote namespace into the page's rejecting operations.
 * @param ctx - context carrying `remote.messages`.
 * @returns the operations.
 */
export function wechatRemote(ctx: Context): WechatRemote {
  const remote = ctx.remote.messages
  return {
    accounts: async () => value(await remote.wechatAccounts()),
    conversations: async (account, options) => value(await remote.wechatConversations(account, options)),
    messages: async (account, conversation, options) => value(await remote.wechatMessages(account, conversation, options)),
    contacts: async (account, options) => value(await remote.wechatContacts(account, options)),
    group: async (account, conversation, options) => value(await remote.wechatGroup(account, conversation, options)),
    image: async (account, mediaId) => value(await remote.wechatImage(account, mediaId)),
    follow: (account, signal) => remote.wechatFollow(account, signal),
    discover: async signal => value(await remote.wechatDiscover(signal)),
    connect: async (candidate, signal) => value(await remote.wechatConnect(candidate, signal)),
  }
}

const browserAddress: WechatAddress = {
  read: () => window.location.hash,
  write: (hash) => { if (window.location.hash !== hash) window.location.hash = hash },
  subscribe: (listener) => {
    window.addEventListener('hashchange', listener)
    return () => { window.removeEventListener('hashchange', listener) }
  },
}

/**
 * Register the page. `#/wechat` addresses select it, and leaving it removes its address.
 * @param ctx - context carrying the services of {@link wechatInject}.
 * @param remote - read operations.
 * @param limits - validated page sizes and timing.
 */
export function registerWechat(ctx: Context, remote: WechatRemote, limits: WechatLimits): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-messages: WeChat dictionaries')
  const t = ctx.locale.bind(NS)
  const controller = new WechatController(remote, browserAddress, limits)
  ctx.effect(() => () => { controller.stop() }, 'client-ui-messages: WeChat observation')
  const open = (): void => { ctx.layout.selectPanel(WECHAT_PANEL) }
  ctx.effect(() => ctx.provide('uiWechat', { open }), 'client-ui-messages: WeChat opener')
  const openSettings = (): void => {
    const navigation = ctx.get('pluginNavigation') as PluginNavigationFace | undefined
    if (navigation) navigation.openBundle(MESSAGES_BUNDLE)
    else ctx.layout.selectPanel('customize' as MainPanelId)
  }
  const followAddress = (): void => { if (parseWechatRoute(window.location.hash)) open() }
  ctx.slots.inject('main', () => {
    const dispose = ctx.slots.register({
      name: 'main', key: WECHAT_PANEL, locale: NS,
      inject: () => ({ hooks: { wechat: controller.store }, commands: controller, openSettings }),
    }, WeChatPage)
    followAddress()
    return dispose
  })
  ctx.effect(() => {
    let active = ctx.layout.panelInfo.getSnapshot().activePanelId
    const rewrite = (hash: string, mode: 'pushState' | 'replaceState'): void => {
      window.history[mode](null, '', `${window.location.pathname}${window.location.search}${hash}`)
    }
    const stop = ctx.layout.panelInfo.subscribe(() => {
      const next = ctx.layout.panelInfo.getSnapshot().activePanelId
      if (next === active) return
      const left = active === WECHAT_PANEL
      active = next
      const addressed = parseWechatRoute(window.location.hash) !== undefined
      if (next === WECHAT_PANEL && !addressed) rewrite('#/wechat', 'pushState')
      else if (left && addressed) rewrite('', 'replaceState')
    })
    window.addEventListener('hashchange', followAddress)
    window.addEventListener('popstate', followAddress)
    return () => {
      stop()
      window.removeEventListener('hashchange', followAddress)
      window.removeEventListener('popstate', followAddress)
    }
  }, 'client-ui-messages: WeChat address')
  const crumbs = createSnapshotStore<readonly Crumb[]>([{ id: WECHAT_PANEL, label: t('title') }])
  ctx.effect(() => {
    const stop = ctx.locale.subscribe(() => { crumbs.set([{ id: WECHAT_PANEL, label: t('title') }]) })
    const unregister = ctx.breadcrumbs.register(WECHAT_PANEL, crumbs)
    return () => { stop(); unregister() }
  }, 'client-ui-messages: WeChat breadcrumbs')
  ctx.slots.inject('messages.sidebar.footer', () => ctx.slots.register({
    name: 'messages.sidebar.footer', id: 'wechat', locale: NS,
    inject: () => ({ open }),
  }, SidebarRow))
}
