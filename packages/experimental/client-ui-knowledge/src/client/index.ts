/** Browser entry for the knowledge question mode and layered Memory Explorer. */

import { createMemoryRailHost, MemoryRailView, type MemoryRailHost } from './MemoryRail.tsx'
import type { Context } from '@moonweaveai/cordis'
import { useCallback, createElement, useSyncExternalStore } from 'react'
import type { ComponentType, ReactElement } from 'react'
import type {} from '@moonweaveai/orsus-client-ui-space/client'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import remote from '@moonweaveai/orsus-experimental-client-ui-knowledge/remote'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import { conceptIcons, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { PaletteModeView } from '@moonweaveai/orsus-experimental-client-ui-command-palette/client'
import { SessionId, SessionSeq } from '@moonweaveai/orsus-session/types'
import { registerKnowledgeEntityAdapters, type KnowledgeEntityDestination } from './entity-adapters.tsx'
import {
  MEMORY_FOCUS_EVENT,
  MEMORY_FOCUS_FACT_EVENT,
  MemoryExplorer,
  type MemoryFocusPayload,
} from './MemoryExplorer.tsx'
import { MemorySettingsSection } from './memory/components/MemorySettingsSection.tsx'
import { parseMemoryRoute, type MemoryRoute } from './memory/page/data.ts'
import { createEngineReads, EngineReadsContext } from './memory/state/engine-reads.ts'
import { createMemoryPageKeep, type MemoryPageKeep } from './memory/state/page-keep.ts'
import type { KnowledgePort } from './port.ts'
import { QuestionMode, type KnowledgeTranslate } from './QuestionMode.tsx'
import { en, NS, zh } from './locales.ts'
import { QuestionThread } from './question-thread.ts'

export {
  MEMORY_FOCUS_EVENT,
  MEMORY_FOCUS_FACT_EVENT,
  MemoryExplorer,
  parseMemoryFocusFromLocation,
} from './MemoryExplorer.tsx'
export type {
  MemoryExplorerProps,
  MemoryFocusPayload,
  MemoryScopeFilter,
} from './MemoryExplorer.tsx'
export { MemorySettingsSection } from './memory/components/MemorySettingsSection.tsx'
export type { MemorySettingsSectionProps } from './memory/components/MemorySettingsSection.tsx'

/** Main workspace panel identifier registered when the shell slot registry is present. */
export const MEMORY_EXPLORER_PANEL_ID = 'memory-explorer' as const

/** Settings section identifier registered via `settings.section` (`order: 26`). */
export const MEMORY_SETTINGS_SECTION_ID = 'memory' as const

/**
 * Dispatch a browser-side deep-link focus event so Memory Explorer opens and focuses `factId`
 * (and optionally highlights `recalledFactIds`).
 * @param payload - target fact id and optional recalled fact ids.
 * @returns `true` when dispatched in a browser environment, `false` otherwise.
 */
export function dispatchMemoryFocus(payload: MemoryFocusPayload): boolean {
  if (typeof window === 'undefined' || typeof CustomEvent === 'undefined') return false
  window.dispatchEvent(new CustomEvent<MemoryFocusPayload>(MEMORY_FOCUS_EVENT, { detail: payload }))
  return true
}

interface OptionalMainSlots {
  readonly inject?: (name: string, register: () => () => void) => void
  readonly register?: (
    descriptor: {
      readonly name: string
      readonly key?: string | undefined
      readonly id?: string | undefined
      readonly order?: number | undefined
      readonly locale: string
      readonly label?: (() => string) | undefined
      readonly inject?: (() => Record<string, never>) | undefined
    },
    component: ComponentType<{ readonly size?: number | undefined }>,
  ) => () => void
}

interface OptionalBreadcrumbs {
  readonly register: (
    panelId: string,
    source: {
      getSnapshot: () => readonly { readonly id: string; readonly label: string }[]
      subscribe: (listener: () => void) => () => void
    },
  ) => () => void
}

function isBreadcrumbs(value: unknown): value is OptionalBreadcrumbs {
  return typeof value === 'object' && value !== null && 'register' in value && typeof value.register === 'function'
}

interface OptionalSettingsNavigation {
  readonly openSection?: ((id: string) => void) | undefined
}

interface OptionalLayoutNavigation {
  readonly selectPanel?: ((id: string) => void) | undefined
}

function isPanelInfo(value: unknown): value is {
  getSnapshot(): { readonly activePanelId: string | null }
  subscribe(listener: () => void): () => void
} {
  return typeof value === 'object' && value !== null
    && 'getSnapshot' in value && typeof value.getSnapshot === 'function'
    && 'subscribe' in value && typeof value.subscribe === 'function'
}

function isOptionalMainSlots(value: unknown): value is OptionalMainSlots {
  if (typeof value !== 'object' || value === null) return false
  return 'inject' in value && typeof value.inject === 'function'
    && 'register' in value && typeof value.register === 'function'
}

function readOptionalSettingsNavigation(scope: Context): OptionalSettingsNavigation | undefined {
  const candidate = kit.optionalService(scope, 'settingsNavigation')
  if (typeof candidate !== 'object' || candidate === null) return undefined
  if (!('openSection' in candidate)) return undefined
  const openSection = candidate.openSection
  if (typeof openSection !== 'function') return undefined
  return { openSection: (id: string) => { openSection.call(candidate, id) } }
}

function readOptionalLayoutNavigation(scope: Context): OptionalLayoutNavigation | undefined {
  const candidate = kit.optionalService(scope, 'layout')
  if (typeof candidate !== 'object' || candidate === null) return undefined
  if (!('selectPanel' in candidate)) return undefined
  const selectPanel = candidate.selectPanel
  if (typeof selectPanel !== 'function') return undefined
  return { selectPanel: (id: string) => { selectPanel.call(candidate, id) } }
}

function parseFocusEventDetail(detail: unknown): MemoryFocusPayload | null {
  if (typeof detail !== 'object' || detail === null) return null
  const factId = 'factId' in detail && typeof detail.factId === 'string' && detail.factId.trim().length > 0
    ? detail.factId.trim()
    : undefined
  const rawRecalled = 'recalledFactIds' in detail && Array.isArray(detail.recalledFactIds)
    ? detail.recalledFactIds
    : ('factIds' in detail && Array.isArray(detail.factIds) ? detail.factIds : undefined)
  const recalledFactIds = rawRecalled === undefined
    ? undefined
    : rawRecalled
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .map(item => item.trim())
  if (factId === undefined && (recalledFactIds === undefined || recalledFactIds.length === 0)) return null
  return {
    ...(factId === undefined ? {} : { factId }),
    ...(recalledFactIds === undefined || recalledFactIds.length === 0 ? {} : { recalledFactIds }),
  }
}

/** Locale, the command palette, authorized navigation, and the knowledge Remote. */
export const inject = ['locale', 'commandPalette', 'remote', 'uiSpaceMemberAccess', 'uiSpaceOpenPage', 'uiSpaceOpenSession']

/**
 * Register the knowledge dictionaries and the question tab.
 * @param ctx - browser context with palette, authorized navigation, and `remote.knowledgePage`.
 */
export async function apply(ctx: Context): Promise<void> {
  const unmount = await ctx.remote.$mount(remote)
  ctx.effect(() => unmount, 'client-ui-knowledge: Remote contribution')
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-knowledge: dictionaries')
  const t = ctx.locale.bind(NS)
  const reads = createEngineReads()
  const kept = createMemoryPageKeep()
  const withReads = (child: ReactElement): ReactElement => createElement(EngineReadsContext.Provider, { value: reads }, child)
  ctx.effect(() => () => { reads.reset() }, 'client-ui-knowledge: engine status')
  ctx.inject(['remote.knowledgePage'], (scope) => {
    const knowledgePage = scope.remote.knowledgePage
    let active = true
    let current: { signal: AbortSignal; thread: QuestionThread } | undefined
    const access = ctx.uiSpaceMemberAccess
    const help = kit.memberPageHelp(name => kit.optionalService(ctx, name))
    const threadListeners = new Set<() => void>()
    let unsubThread: (() => void) | undefined
    const notifyThread = (): void => {
      for (const listener of threadListeners) listener()
    }
    const memberChanged = (): void => {
      if (!active) return
      const { signal } = access.getSnapshot()
      const liveSignal = signal === undefined || signal.aborted ? undefined : signal
      if (current?.signal === liveSignal) return
      unsubThread?.()
      unsubThread = undefined
      current?.thread.clear()
      current = liveSignal === undefined ? undefined : {
        signal: liveSignal,
        thread: new QuestionThread(knowledgePage, liveSignal, () => ctx.locale.getLocale().active === 'zh' ? 'zh' : 'en'),
      }
      if (current !== undefined) {
        unsubThread = current.thread.subscribe(notifyThread)
      }
      notifyThread()
    }
    const subscribeThread = (listener: () => void): (() => void) => {
      threadListeners.add(listener)
      return () => { threadListeners.delete(listener) }
    }
    const openDestination = (destination: KnowledgeEntityDestination): void => {
      const member = current
      if (member === undefined || member.signal.aborted) return
      const run = destination.kind === 'page'
        ? ctx.uiSpaceOpenPage(destination.spaceId, destination.pageId, member.signal, destination.revisionId)
        : ctx.uiSpaceOpenSession(SessionId(destination.sessionId), SessionSeq(destination.seq), member.signal)
      void run.catch((_openErr: unknown) => {
        // Navigation failure from a detached entity card does not crash the surface; palette remains accessible.
      })
    }
    scope.inject(['entityRegistry'], (entityScope) => {
      entityScope.effect(
        () => registerKnowledgeEntityAdapters(entityScope.entityRegistry, {
          getThread: () => current?.thread,
          subscribe: subscribeThread,
          t,
          openPalette: (query) => {
            if (typeof ctx.commandPalette.open === 'function') {
              ctx.commandPalette.open({ query: query ?? '@' })
            }
          },
          openDestination,
        }),
        'client-ui-knowledge: entity adapters',
      )
    })
    scope.effect(() => {
      memberChanged()
      const stop = access.subscribe(memberChanged)
      const unregister = ctx.commandPalette.registerMode({
        id: 'knowledge-question',
        prefix: '@',
        render: view => createElement(AuthorizedQuestionMode, { ...view, access, getThread: () => current?.thread, t,
          open: async (spaceId, destination, navigation) => {
            const member = current
            if (member === undefined) throw new Error(t('error.unauthenticated'))
            const signal = AbortSignal.any([member.signal, navigation])
            signal.throwIfAborted()
            if ('pageId' in destination) {
              await ctx.uiSpaceOpenPage(spaceId, destination.pageId, signal, destination.revisionId)
            } else {
              await ctx.uiSpaceOpenSession(SessionId(destination.sessionId), SessionSeq(destination.seq), signal)
            }
          },
        }),
      })
      const openEpisodeSession = async (sessionId: string, seq: number, navigation: AbortSignal): Promise<void> => {
        const member = current
        if (member === undefined) throw new Error(t('error.unauthenticated'))
        const signal = AbortSignal.any([member.signal, navigation])
        signal.throwIfAborted()
        await ctx.uiSpaceOpenSession(SessionId(sessionId), SessionSeq(seq), signal)
      }
      const unregisterExplorer = ctx.commandPalette.registerMode({
        id: 'memory-explorer',
        prefix: '#',
        render: view => withReads(createElement(AuthorizedMemoryExplorer, {
          access,
          help,
          kept,
          port: knowledgePage,
          t,
          initialSearch: view.text,
          onOpenSession: openEpisodeSession,
          onOpenOrsusModelSettings: () => {
            view.close()
            readOptionalSettingsNavigation(ctx)?.openSection?.('models')
          },
          onClose: view.close,
        })),
      })
      return () => {
        active = false
        stop()
        unsubThread?.()
        unsubThread = undefined
        current?.thread.clear()
        current = undefined
        unregister()
        unregisterExplorer()
      }
    }, 'client-ui-knowledge: question tab')
  })

  // Register the optional main panel outside the awaited fiber above: `main` is declared by AppFrame
  // after bootClient's `loader.await()` finishes, so awaiting `slots.inject('main', ...)` would deadlock boot.
  ctx.inject(['remote.knowledgePage'], (panelScope) => {
    const knowledgePage = panelScope.remote.knowledgePage
    const rawSlots: unknown = kit.optionalService(panelScope, 'slots')
    if (!isOptionalMainSlots(rawSlots)) return
    const slots = rawSlots
    if (typeof slots.inject !== 'function' || typeof slots.register !== 'function') return
    const registerSlot = slots.register.bind(slots)
    const access = ctx.uiSpaceMemberAccess
    const help = kit.memberPageHelp(name => kit.optionalService(ctx, name))
    const openEpisodeSession = async (sessionId: string, seq: number, navigation: AbortSignal): Promise<void> => {
      const { signal: memberSignal } = access.getSnapshot()
      if (memberSignal === undefined || memberSignal.aborted) throw new Error(t('error.unauthenticated'))
      const signal = AbortSignal.any([memberSignal, navigation])
      signal.throwIfAborted()
      await ctx.uiSpaceOpenSession(SessionId(sessionId), SessionSeq(seq), signal)
    }
    panelScope.inject(['layout'], (layoutScope) => {
      const layout = kit.optionalService(layoutScope, 'layout')
      if (typeof layout !== 'object' || layout === null || !('panelInfo' in layout)) return
      const info = layout.panelInfo
      if (!isPanelInfo(info)) return
      layoutScope.effect(() => {
        const warm = (): void => {
          if (info.getSnapshot().activePanelId !== 'settings') return
          const { signal } = access.getSnapshot()
          if (signal === undefined || signal.aborted || reads.peek(knowledgePage, signal) !== undefined) return
          void reads.load(knowledgePage, signal).catch((_preloadError: unknown) => {
            // Opening Memory starts a foreground retry and reports persistent failures.
          })
        }
        const stopPanel = info.subscribe(warm)
        const stopAccess = access.subscribe(warm)
        warm()
        return () => {
          stopPanel()
          stopAccess()
        }
      }, 'client-ui-knowledge: preload engine status in Settings')
    })
    let pendingFocus: MemoryFocusPayload | null = null
    const focusListeners = new Set<() => void>()
    const focusStore = {
      getSnapshot: (): MemoryFocusPayload | null => pendingFocus,
      subscribe: (listener: () => void): (() => void) => {
        focusListeners.add(listener)
        return () => { focusListeners.delete(listener) }
      },
    }
    panelScope.effect(() => {
      if (typeof window === 'undefined') return () => {}
      const onFocus = (event: Event): void => {
        if (!(event instanceof CustomEvent)) return
        const payload = parseFocusEventDetail(event.detail)
        if (payload === null) return
        const navigate = readOptionalLayoutNavigation(panelScope)
        if (navigate?.selectPanel !== undefined) event.preventDefault()
        pendingFocus = payload
        for (const listener of focusListeners) listener()
        navigate?.selectPanel?.(MEMORY_EXPLORER_PANEL_ID)
      }
      const unsubscribe = access.subscribe(() => {
        pendingFocus = null
        for (const listener of focusListeners) listener()
      })
      window.addEventListener(MEMORY_FOCUS_EVENT, onFocus)
      window.addEventListener(MEMORY_FOCUS_FACT_EVENT, onFocus)
      window.addEventListener('orsus:memory:navigate', onFocus)
      return () => {
        window.removeEventListener(MEMORY_FOCUS_EVENT, onFocus)
        window.removeEventListener(MEMORY_FOCUS_FACT_EVENT, onFocus)
        window.removeEventListener('orsus:memory:navigate', onFocus)
        unsubscribe()
        focusListeners.clear()
        pendingFocus = null
      }
    }, 'client-ui-knowledge: deep-link focus listener')

    // The shell's top bar names the page from this one-crumb path.
    panelScope.inject(['breadcrumbs', 'locale'], (pathScope) => {
      const breadcrumbs = kit.optionalService(pathScope, 'breadcrumbs')
      if (!isBreadcrumbs(breadcrumbs)) return
      const derive = (): readonly { readonly id: string; readonly label: string }[] =>
        [{ id: MEMORY_EXPLORER_PANEL_ID, label: t('entity.memory') }]
      let current = derive()
      const listeners = new Set<() => void>()
      pathScope.effect(() => {
        const stop = pathScope.locale.subscribe(() => {
          current = derive()
          for (const listener of listeners) listener()
        })
        const withdraw = breadcrumbs.register(MEMORY_EXPLORER_PANEL_ID, {
          getSnapshot: () => current,
          subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
        })
        return () => { stop(); withdraw() }
      }, 'client-ui-knowledge: memory page path')
    })

    const rail = createMemoryRailHost()
    const RailView = (): ReactElement => createElement(MemoryRailView, { title: t('entity.memory'), host: rail })
    const PanelView = (): ReactElement => {
      // `#/memory/<view>` names the tab; `#/memory` is Summary.
      const hash = useSyncExternalStore(subscribeHash, () => window.location.hash)
      return withReads(createElement(AuthorizedMemoryExplorer, {
        access,
        help,
        kept,
        port: knowledgePage,
        t,
        panel: {
          focusStore,
          rail,
          route: parseMemoryRoute(hash),
        },
        onOpenSession: openEpisodeSession,
        onOpenOrsusModelSettings: () => {
          readOptionalSettingsNavigation(panelScope)?.openSection?.('models')
        },
      }))
    }
    const SettingsMemoryView = (): ReactElement => withReads(createElement(AuthorizedMemorySettingsSection, {
      access,
      help,
      port: knowledgePage,
      t,
      onOpenOrsusModelSettings: () => {
        readOptionalSettingsNavigation(panelScope)?.openSection?.('models')
      },
      onOpenWorkspace: () => {
        readOptionalLayoutNavigation(panelScope)?.selectPanel?.(MEMORY_EXPLORER_PANEL_ID)
      },
    }))
    slots.inject('main', () => registerSlot({
      name: 'main',
      key: MEMORY_EXPLORER_PANEL_ID,
      locale: NS,
      inject: () => ({}),
    }, PanelView))
    slots.inject('sidebar.panellist', () => registerSlot({
      name: 'sidebar.panellist',
      id: MEMORY_EXPLORER_PANEL_ID,
      order: 50,
      locale: NS,
      label: () => t('entity.memory'),
    }, ({ size }) => createElement(conceptIcons.memory, { size: size ?? 16 })))
    slots.inject('sidebar.panel.view', () => registerSlot({
      name: 'sidebar.panel.view',
      id: MEMORY_EXPLORER_PANEL_ID,
      locale: NS,
    }, RailView))
    slots.inject('settings.section', () => registerSlot({
      name: 'settings.section',
      id: MEMORY_SETTINGS_SECTION_ID,
      order: 26,
      locale: NS,
      label: () => t('memory.settings.nav'),
      inject: () => ({}),
    }, SettingsMemoryView))
  })
}

const subscribeHash = (listener: () => void): (() => void) => {
  window.addEventListener('hashchange', listener)
  return () => { window.removeEventListener('hashchange', listener) }
}

interface FocusPayloadStore {
  readonly getSnapshot: () => MemoryFocusPayload | null
  readonly subscribe: (listener: () => void) => () => void
}

/** What only the main panel supplies: its page route, its deep-link focus, and its navigation. */
interface MemoryPanelNavigation {
  readonly focusStore: FocusPayloadStore
  readonly rail: MemoryRailHost
  readonly route: MemoryRoute | null
}

function AuthorizedMemoryExplorer({ access, help, kept, port, t, initialSearch, panel, onOpenSession, onOpenOrsusModelSettings, onClose }: {
  readonly access: Context['uiSpaceMemberAccess']
  readonly help: kit.MemberPageHelp
  readonly kept: MemoryPageKeep
  readonly port: KnowledgePort
  readonly t: KnowledgeTranslate
  readonly initialSearch?: string | undefined
  readonly panel?: MemoryPanelNavigation | undefined
  readonly onOpenSession: (sessionId: string, seq: number, signal: AbortSignal) => Promise<void>
  readonly onOpenOrsusModelSettings: () => void
  readonly onClose?: (() => void) | undefined
}): ReactElement {
  const subscribe = useCallback((listener: () => void) => access.subscribe(listener), [access])
  const membership = useSyncExternalStore(subscribe, () => access.getSnapshot())
  const focusStore = panel?.focusStore
  const subscribeFocus = useCallback((listener: () => void) => focusStore?.subscribe(listener) ?? (() => {}), [focusStore])
  const deepLinkFocus = useSyncExternalStore(subscribeFocus, () => focusStore?.getSnapshot() ?? null)
  const signal = membership.signal
  if (signal === undefined || signal.aborted) {
    if (membership.pending === true) return createElement(kit.MemberPageWait)
    return createElement(kit.MemberPageNotice, { message: t('error.unauthenticated'), ...help })
  }
  return createElement(MemoryExplorer, {
    key: membership.revision,
    port,
    lease: signal,
    t,
    kept,
    ...(initialSearch === undefined ? {} : { initialSearch }),
    ...(deepLinkFocus?.factId === undefined ? {} : { focusFactId: deepLinkFocus.factId }),
    ...(deepLinkFocus?.recalledFactIds === undefined ? {} : { recalledFactIds: deepLinkFocus.recalledFactIds }),
    onOpenSession,
    onOpenOrsusModelSettings,
    ...(panel === undefined ? {} : { route: panel.route, rail: panel.rail }),
    ...(onClose === undefined ? {} : { onClose }),
  })
}

function AuthorizedMemorySettingsSection({ access, help, port, t, onOpenOrsusModelSettings, onOpenWorkspace }: {
  readonly access: Context['uiSpaceMemberAccess']
  readonly help: kit.MemberPageHelp
  readonly port: KnowledgePort
  readonly t: KnowledgeTranslate
  readonly onOpenOrsusModelSettings: () => void
  readonly onOpenWorkspace: () => void
}): ReactElement {
  const subscribe = useCallback((listener: () => void) => access.subscribe(listener), [access])
  const membership = useSyncExternalStore(subscribe, () => access.getSnapshot())
  const signal = membership.signal
  if (signal === undefined || signal.aborted) {
    if (membership.pending === true) return createElement(kit.MemberPageWait)
    return createElement(kit.MemberPageNotice, { message: t('error.unauthenticated'), ...help })
  }
  return createElement(MemorySettingsSection, {
    key: membership.revision,
    port,
    lease: signal,
    t,
    onOpenOrsusModelSettings,
    onOpenWorkspace,
  })
}

function AuthorizedQuestionMode({ access, getThread, open, t, ...view }: PaletteModeView & {
  readonly access: Context['uiSpaceMemberAccess']
  readonly getThread: () => QuestionThread | undefined
  readonly open: Parameters<typeof QuestionMode>[0]['open']
  readonly t: KnowledgeTranslate
}): ReactElement {
  const subscribe = useCallback((listener: () => void) => access.subscribe(listener), [access])
  const membership = useSyncExternalStore(subscribe, () => access.getSnapshot())
  const thread = getThread()
  if (membership.signal === undefined && membership.pending === true) return createElement(kit.MemberPageWait)
  if (thread === undefined || membership.signal?.aborted !== false) {
    return createElement('p', { role: 'status' }, t('error.unauthenticated'))
  }
  return createElement(QuestionMode, { key: membership.revision, ...view, thread, t, open })
}
