/** Register the HTTP(S) Browser tab type in the right Sidebar. */
import type { ShortcutCommandId } from '@moonweaveai/orsus-client-shortcuts/client'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-session/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type {} from '@moonweaveai/orsus-api-workspace-controller/client'
import { BrowserBody, type BrowserBodyProps } from './view/BrowserBody.tsx'
import { BrowserTitle } from './view/BrowserTitle.tsx'
import { createBrowserControllers } from './browser/BrowserController.ts'
import type { BrowserInjected } from './browser/BrowserController.ts'
import { createIframePage } from './pages.ts'
import { createElectronPage } from './electron/pages.ts'
import type { DesktopBrowserBridge } from '../types.ts'
import { browserWorkspace } from './electron/workspace.ts'
import type { BrowserPageFactory } from './browser/BrowserPage.ts'
import { BROWSER_ID, browserDefinition } from './definition.tsx'
import { en, zh } from './locales.ts'
import { createBrowserStore } from './browser/store.ts'
import { createDesktopFeed, runningSessions, watchIdleAgents } from './browser/desktop-feed.ts'
import { checkShareAccess, createShareAccess } from './browser/share-access.ts'
import type {} from '@moonweaveai/orsus-client-ui-settings/client'
import { installLinkOpening } from './browser/links.ts'
import { inspectPage } from './browser/preview.ts'
import { createRecentPages } from './browser/recent.ts'
import type {} from '@moonweaveai/orsus-api-session-controller/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'

export type { BrowserBodyProps } from './view/BrowserBody.tsx'
export type { BrowserControllerState, BrowserInjected, BrowserMountRequest } from './browser/BrowserController.ts'
export type { BrowserFinder, BrowserFrame, BrowserFrameState, BrowserLoadError } from './browser/BrowserFrame.ts'
export type { BrowserPreview, BrowserInspect } from './browser/preview.ts'
export type { RecentPage, RecentPages } from './browser/recent.ts'
export type { DesktopFeed, DesktopFeedState } from './browser/desktop-feed.ts'
export type { BrowserPage, BrowserPageFactory, BrowserPageOptions } from './browser/BrowserPage.ts'
export type { BrowserPresentation } from './view/BrowserPresentation.ts'
export type { BrowserFailure, BrowserHistoryEntry, BrowserNavigationStatus, BrowserTabState } from './browser/BrowserPersistence.ts'
export type { SidebarBrowserKey } from './locales.ts'
export type { BrowserState } from './browser/store.ts'
export type { BrowserAddressFailure, BrowserAddressResult, BrowserTarget } from './browser/url.ts'

declare module '@moonweaveai/orsus-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap {
    /** Optional initial Browser URL. */
    browser: { readonly url?: string }
  }
}

/** Required Browser services. */
export const inject = ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs']

/** Register the Browser type, localized guide entry, body, and title. */
export function apply(ctx: Context): void {
  const namespace = 'sidebarBrowser'
  const t = ctx.locale.bind(namespace)
  ctx.inject(['shortcuts'], (ctx) => {
    ctx.effect(() => ctx.shortcuts.register({
      id: 'browser.new' as ShortcutCommandId, label: () => t('guide.title'), aliases: ['browser', 'new browser tab'],
      defaults: {
        'desktop:macos': { code: 'KeyT', modifiers: ['primary'] },
        'desktop:windows': { code: 'KeyT', modifiers: ['primary'] },
        'desktop:linux': { code: 'KeyT', modifiers: ['primary'] },
        'web:macos': { code: 'KeyT', modifiers: ['primary', 'alt'] },
        'web:windows': { code: 'KeyT', modifiers: ['primary', 'alt'] },
      },
      // Each tab plugin owns its command's availability, localized refusal, and tab kind.
      /* jscpd:ignore-start */
      regions: ['page', 'editable', 'terminal'], modals: [],
      resolve: ({ target: element }) => {
        const target = ctx.sidebarRight.commandTarget(element)
        if (target === undefined) return { status: 'blocked', reason: t('shortcut.noSession') }
        return { status: 'handled', run: () => { ctx.sidebarRight.openTabFromTarget('browser', target) } }
      },
      /* jscpd:ignore-end */
    }), 'ui-sidebar-browser: shortcut')
  })
  const store = createBrowserStore()
  const openTabs = ctx.sidebarRight.openTabs
  const carrier = (globalThis as typeof globalThis & {
    orsusDesktop?: { readonly protocolVersion: number; readonly browser?: DesktopBrowserBridge }
  }).orsusDesktop
  const desktop = carrier?.protocolVersion === 1 ? carrier.browser : undefined
  ctx.effect(() => ctx.locale.register(namespace, { zh, en }), 'ui-sidebar-browser.copy')
  const recent = createRecentPages()
  const feed = desktop === undefined ? undefined : createDesktopFeed(desktop, (sessionId) => {
    // Sessions is optional here; without a title the mark names no agent.
    return ctx.get('sessions')?.list.getSnapshot().byId[sessionId as SessionId]?.title
  }, () => {
    const sessions = ctx.get('sessions')
    return sessions === undefined ? [] : runningSessions(sessions.list)
  })
  if (feed !== undefined) {
    ctx.inject(['sessions'], (scope) => {
      scope.effect(() => watchIdleAgents(scope.sessions.list, feed), 'ui-sidebar-browser.idle-agents')
    })
  }
  // The chat setting "open links in" also decides links shown outside the chat.
  let openLinksOutside = (): boolean => false
  ctx.inject(['configForms'], (scope) => {
    const chat = scope.configForms.get<{ readonly linkOpening?: string }>('ui-chat')
    scope.effect(() => {
      openLinksOutside = () => chat.getSnapshot().value?.linkOpening === 'new-tab'
      return () => { openLinksOutside = () => false }
    }, 'ui-sidebar-browser.link-setting')
  })
  if (feed !== undefined) ctx.effect(() => feed.dispose, 'ui-sidebar-browser.desktop-feed')
  ctx.effect(() => installLinkOpening((url, from) => {
    // Pages without a sidebar on screen keep the system browser, so a link always does something.
    if (openLinksOutside() || ctx.sidebarRight.commandTarget(from) === undefined) return false
    try {
      ctx.sidebarRight.openTab('browser', { params: { url } })
      return true
    } catch (_unavailable) {
      // No Session is shown to hold the tab.
      return false
    }
  }), 'ui-sidebar-browser.links')
  ctx.effect(() => ctx.sidebarRightTabs.register({
    ...browserDefinition(t), keepMounted: desktop !== undefined, separateWindow: desktop === undefined,
  }), 'ui-sidebar-browser.type')
  const installFrames = (scope: Context, factory: (sessionId: BrowserBodyProps['sessionId']) => BrowserPageFactory): void => {
    const controllers = new Map<BrowserBodyProps['sessionId'], BrowserInjected>()
    scope.effect(() => async () => {
      const pending = [...controllers.values()].map(controller => controller.dispose())
      controllers.clear()
      await Promise.all(pending)
    }, 'ui-sidebar-browser.frames')
    const controllerFor = (sessionId: BrowserBodyProps['sessionId'], actions: BrowserBodyProps['actions']): BrowserInjected => {
      const existing = controllers.get(sessionId)
      if (existing !== undefined) {
        existing.rebind(actions)
        return existing
      }
      const shareAccess = feed === undefined ? undefined : createShareAccess(() => checkShareAccess(sessionId),
        listener => scope.get('sessions')?.list.subscribe(listener) ?? (() => {}))
      const controller = createBrowserControllers(actions, factory(sessionId), tabId =>
        openTabs.getSnapshot().some(tab => tab.sessionId === sessionId && tab.tabId === tabId), () => t('search.url'),
      { recent, desktop: feed, shareAccess })
      controllers.set(sessionId, controller)
      return controller
    }
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
      name: 'sidebar.right.pane.tab', key: BROWSER_ID, locale: namespace, store, inject: controllerFor,
    }, BrowserBody)), 'ui-sidebar-browser.body')
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({
      name: 'sidebar.right.pane.tab.title', key: BROWSER_ID, locale: namespace, store, inject: controllerFor,
    }, BrowserTitle)), 'ui-sidebar-browser.title')
  }
  if (desktop === undefined) installFrames(ctx, () => options => createIframePage(options, inspectPage))
  else ctx.inject(['workspaces'], (scope) => {
    installFrames(scope, sessionId => options => createElectronPage(options, desktop,
      signal => browserWorkspace(scope.workspaces.list, sessionId, signal)))
  })
}
