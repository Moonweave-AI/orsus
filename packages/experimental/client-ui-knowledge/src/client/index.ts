/** Browser entry for the knowledge question mode and layered Memory Explorer. */

import type { Context } from '@moonweaveai/cordis'
import { useCallback, createElement, useSyncExternalStore } from 'react'
import type { ComponentType, ReactElement } from 'react'
import type {} from '@moonweaveai/orsus-client-ui-space/client'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import remote from '@moonweaveai/orsus-experimental-client-ui-knowledge/remote'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import { IconDatabaseOutlineRegular, lab } from '@moonweaveai/orsus-client-ui-primitives'
import type { PaletteModeView } from '@moonweaveai/orsus-experimental-client-ui-command-palette/client'
import { SessionId, SessionSeq } from '@moonweaveai/orsus-session/types'
import { registerKnowledgeEntityAdapters, type KnowledgeEntityDestination } from './entity-adapters.tsx'
import { MemoryExplorer } from './MemoryExplorer.tsx'
import type { KnowledgePort } from './port.ts'
import { QuestionMode, type KnowledgeTranslate } from './QuestionMode.tsx'
import { en, NS, zh } from './locales.ts'
import { QuestionThread } from './question-thread.ts'

export { MemoryExplorer } from './MemoryExplorer.tsx'
export type { MemoryExplorerProps, MemoryExplorerView, MemoryScopeFilter } from './MemoryExplorer.tsx'
export { MemoryGraphView } from './MemoryGraphView.tsx'
export type { MemoryGraphViewProps } from './MemoryGraphView.tsx'

/** Main workspace panel identifier registered when the shell slot registry is present. */
export const MEMORY_EXPLORER_PANEL_ID = 'memory-explorer' as const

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

interface OptionalSettingsNavigation {
  readonly openSection?: ((id: string) => void) | undefined
}

function isOptionalMainSlots(value: unknown): value is OptionalMainSlots {
  if (typeof value !== 'object' || value === null) return false
  return 'inject' in value && typeof value.inject === 'function'
    && 'register' in value && typeof value.register === 'function'
}

function readOptionalSettingsNavigation(scope: Context): OptionalSettingsNavigation | undefined {
  const candidate = lab.optionalService(scope, 'settingsNavigation')
  if (typeof candidate !== 'object' || candidate === null) return undefined
  if (!('openSection' in candidate)) return undefined
  const openSection = candidate.openSection
  if (typeof openSection !== 'function') return undefined
  return { openSection: (id: string) => { openSection.call(candidate, id) } }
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
  ctx.inject(['remote.knowledgePage'], (scope) => {
    const knowledgePage = scope.remote.knowledgePage
    let active = true
    let current: { signal: AbortSignal; thread: QuestionThread } | undefined
    const access = ctx.uiSpaceMemberAccess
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
        render: view => createElement(AuthorizedMemoryExplorer, {
          access,
          port: knowledgePage,
          t,
          initialSearch: view.text,
          onOpenSession: openEpisodeSession,
          onOpenOrsusModelSettings: () => {
            view.close()
            readOptionalSettingsNavigation(ctx)?.openSection?.('models')
          },
          onClose: view.close,
        }),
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
    const rawSlots: unknown = lab.optionalService(panelScope, 'slots')
    if (!isOptionalMainSlots(rawSlots)) return
    const slots = rawSlots
    if (typeof slots.inject !== 'function' || typeof slots.register !== 'function') return
    const registerSlot = slots.register.bind(slots)
    const access = ctx.uiSpaceMemberAccess
    const openEpisodeSession = async (sessionId: string, seq: number, navigation: AbortSignal): Promise<void> => {
      const { signal: memberSignal } = access.getSnapshot()
      if (memberSignal === undefined || memberSignal.aborted) throw new Error(t('error.unauthenticated'))
      const signal = AbortSignal.any([memberSignal, navigation])
      signal.throwIfAborted()
      await ctx.uiSpaceOpenSession(SessionId(sessionId), SessionSeq(seq), signal)
    }
    const PanelView = (): ReactElement => createElement(AuthorizedMemoryExplorer, {
      access,
      port: knowledgePage,
      t,
      onOpenSession: openEpisodeSession,
      onOpenOrsusModelSettings: () => {
        readOptionalSettingsNavigation(panelScope)?.openSection?.('models')
      },
    })
    slots.inject('main', () => registerSlot({
      name: 'main',
      key: MEMORY_EXPLORER_PANEL_ID,
      locale: NS,
      inject: () => ({}),
    }, PanelView))
    slots.inject('sidebar.panellist', () => registerSlot({
      name: 'sidebar.panellist',
      id: MEMORY_EXPLORER_PANEL_ID,
      order: 28,
      locale: NS,
      label: () => t('entity.memory'),
    }, ({ size }) => createElement(IconDatabaseOutlineRegular, { size: size ?? 16 })))
  })
}

function AuthorizedMemoryExplorer({ access, port, t, initialSearch, onOpenSession, onOpenOrsusModelSettings, onClose }: {
  readonly access: Context['uiSpaceMemberAccess']
  readonly port: KnowledgePort
  readonly t: KnowledgeTranslate
  readonly initialSearch?: string | undefined
  readonly onOpenSession?: ((sessionId: string, seq: number, signal: AbortSignal) => Promise<void>) | undefined
  readonly onOpenOrsusModelSettings?: (() => void) | undefined
  readonly onClose?: (() => void) | undefined
}): ReactElement {
  const subscribe = useCallback((listener: () => void) => access.subscribe(listener), [access])
  const membership = useSyncExternalStore(subscribe, () => access.getSnapshot())
  const signal = membership.signal
  if (signal === undefined || signal.aborted) {
    return createElement('p', { role: 'status' }, t('error.unauthenticated'))
  }
  return createElement(MemoryExplorer, {
    key: membership.revision,
    port,
    lease: signal,
    t,
    ...(initialSearch === undefined ? {} : { initialSearch }),
    ...(onOpenSession === undefined ? {} : { onOpenSession }),
    ...(onOpenOrsusModelSettings === undefined ? {} : { onOpenOrsusModelSettings }),
    ...(onClose === undefined ? {} : { onClose }),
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
  if (thread === undefined || membership.signal?.aborted !== false) {
    return createElement('p', { role: 'status' }, t('error.unauthenticated'))
  }
  return createElement(QuestionMode, { key: membership.revision, ...view, thread, t, open })
}
