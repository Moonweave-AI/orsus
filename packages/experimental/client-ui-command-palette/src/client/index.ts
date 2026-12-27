/** Browser entry point for the command palette plugin. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { resolveSlotLabel } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-api-session-controller/client'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'
import type {} from '@moonweaveai/orsus-client-ui-workspace/client'
import type {} from '@moonweaveai/orsus-client-ui-commands/client'
import type {} from '@moonweaveai/orsus-client-ui-space/client'
import type {} from '@moonweaveai/orsus-client-ui-theme/client'
import { SidebarCommand } from './SidebarCommand.tsx'
import { CommandPalette } from './CommandPalette.tsx'
import { en, NS, zh, type CommandPaletteKey } from './locales.ts'
import { CommandPaletteService, paletteOverlay } from './service.ts'
import type { PaletteHost, PaletteItem } from './types.ts'

export type { CommandPaletteService } from './service.ts'
export type {
  OpenPaletteOptions,
  PaletteFilter,
  PaletteItem,
  PaletteItemProvider,
  PaletteMode,
  PaletteModeView,
  PaletteSearchSource,
  PaletteSection,
} from './types.ts'

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Command palette dialog copy. */
    'command-palette': CommandPaletteKey
  }
}

/** Injected browser services. */
export const inject = ['locale', 'slots', 'shortcuts', 'layout', 'sessions', 'uiWorkspace']

/** Sidebar panel list slot owned by `ui-sidebar`; copied because client packages cannot import another plugin's values. */
const PANEL_LIST_SLOT = 'sidebar.panellist'
/** Session search request limit in UTF-16 code units. */
const SESSION_SEARCH_QUERY_LIMIT = 500
const SESSION_CONTENT_RESULT_LIMIT = 8

/** Whether a query fits the Host content-search limits shared by Session and Space body search. */
const searchable = (query: string): boolean => query.length <= SESSION_SEARCH_QUERY_LIMIT && !query.includes('\0')

/** DOM event dispatched when "Use my screen" is invoked from the command palette. */
export const PALETTE_SCREEN_OPEN_EVENT = 'orsus:screen-session:open' as const

interface OptionalPaletteScreenService {
  readonly available?: boolean | undefined
  open?: (options?: { readonly source?: string }) => unknown
}

interface OptionalPaletteDesktopCarrier {
  readonly screen?: {
    open?: (detail?: { readonly source?: string }) => unknown
  }
}

function readOptionalScreenService(ctx: ClientContext): OptionalPaletteScreenService | undefined {
  const candidate = (ctx as { get(name: string): unknown }).get('screenSessionEntry')
  return typeof candidate === 'object' && candidate !== null ? candidate : undefined
}

function readDesktopCarrier(): OptionalPaletteDesktopCarrier | undefined {
  return (globalThis as typeof globalThis & { orsusDesktop?: OptionalPaletteDesktopCarrier }).orsusDesktop
}

function dispatchPaletteScreenOpen(): void {
  if (typeof globalThis.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return
  globalThis.dispatchEvent(new CustomEvent(PALETTE_SCREEN_OPEN_EVENT, { detail: { source: 'palette' } }))
}

type CreationCapability = 'uiSpaceNewTask' | 'uiSpaceNewProject' | 'uiNewAutomation' | 'uiHireAgent' | 'uiNewMessage'
type OpenCreation = () => boolean | Promise<boolean>

/**
 * Register dictionaries, the palette service, the open shortcut, the shell overlay and the `/palette` command.
 * @param ctx - plugin-owned client context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'command-palette: dictionaries')
  const t = ctx.locale.bind(NS)
  const list = ctx.sessions.list
  const hierarchy = ctx.uiWorkspace.sessionHierarchy
  type SessionList = ReturnType<typeof list.getSnapshot>
  type SessionId = SessionList['ids'][number]
  const visibleSession = (id: SessionId, rows: SessionList['byId'], hidden: ReadonlySet<SessionId>) => {
    const row = rows[id]
    return row !== undefined && !hidden.has(id) && row.origin !== 'subagent' && !row.blank ? row : undefined
  }
  const currentSession = (id: SessionId) => {
    const { byId, ids } = list.getSnapshot()
    const row = visibleSession(id, byId, hierarchy.getSnapshot().hidden)
    return ids.includes(id) ? row : undefined
  }
  const host: PaletteHost = {
    panels: () => {
      const sidebar = ctx.get('sidebarNavigation')
      if (sidebar !== undefined) return sidebar.panels.getSnapshot().map(panel => ({
        ...panel, renderIcon: (size, active) => sidebar.renderIcon(panel.id, size, active),
      }))
      return ctx.slots.entriesOfSlot(PANEL_LIST_SLOT).map(({ options }) => ({
        id: String(options.id),
        label: resolveSlotLabel(options.label) ?? String(options.id),
        order: options.order ?? 0,
      })).sort((a, b) => a.order - b.order)
    },
    selectPanel: (id) => {
      const panelId = id as Parameters<typeof ctx.layout.selectPanel>[0]
      const sidebar = ctx.get('sidebarNavigation')
      if (panelId === null || sidebar === undefined) ctx.layout.selectPanel(panelId)
      else sidebar.selectPanel(panelId)
    },
    startSession: () => { ctx.uiWorkspace.startSession() },
    get captureTask() { return ctx.get('uiHomeCaptureTask') },
    toggleSidebar: () => { ctx.layout.toggleSidebar() },
    get useScreen() {
      const screenService = readOptionalScreenService(ctx)
      const desktop = readDesktopCarrier()
      const openScreen = screenService?.available === true && typeof screenService.open === 'function'
        ? screenService.open.bind(screenService)
        : typeof desktop?.screen?.open === 'function'
          ? desktop.screen.open.bind(desktop.screen)
          : undefined
      if (openScreen === undefined) return undefined
      return async () => {
        const outcome: unknown = await openScreen({ source: 'palette' })
        if (typeof outcome === 'object' && outcome !== null && 'opened' in outcome
          && (outcome as { readonly opened?: unknown }).opened === false) {
          throw new Error('Full-screen computer use could not open')
        }
        dispatchPaletteScreenOpen()
      }
    },
    sessions: () => {
      const { byId, ids } = list.getSnapshot()
      const { hidden } = hierarchy.getSnapshot()
      return ids.flatMap((id) => {
        const title = visibleSession(id, byId, hidden)?.title?.trim()
        return title === undefined || title === '' ? [] : [{ id, title }]
      })
    },
    openSession: (id) => { ctx.uiWorkspace.openSession(id as Parameters<typeof ctx.uiWorkspace.openSession>[0]) },
    shortcutKeys: id => ctx.shortcuts.catalog.getSnapshot().find(row => row.id === id)?.keys
      ?? ctx.shortcuts.fixedCatalog.getSnapshot().find(row => row.id === id)?.keys ?? [],
  }
  const service = new CommandPaletteService(ctx, host)
  const overlay = paletteOverlay(service)
  const refresh = (): void => { service.refreshRows() }
  ctx.effect(() => ctx.locale.subscribe(refresh), 'command-palette: locale')
  ctx.effect(() => ctx.slots.subscribe(PANEL_LIST_SLOT, refresh), 'command-palette: sidebar panels')
  ctx.effect(() => list.subscribe(refresh), 'command-palette: Session list')
  ctx.effect(() => hierarchy.subscribe(refresh), 'command-palette: Session access')
  ctx.effect(() => ctx.shortcuts.catalog.subscribe(refresh), 'command-palette: shortcut catalog')
  ctx.effect(() => ctx.shortcuts.fixedCatalog.subscribe(refresh), 'command-palette: fixed shortcut catalog')
  ctx.inject(['sidebarNavigation'], (scope) => {
    scope.effect(() => {
      refresh()
      return scope.sidebarNavigation.panels.subscribe(refresh)
    }, 'command-palette: sidebar order')
  })
  ctx.inject(['uiHomeCaptureTask'], (scope) => {
    scope.effect(() => {
      refresh()
      return () => { refresh() }
    }, 'command-palette: Inbox task capture')
  })
  ;(ctx as {
    inject(deps: readonly string[], callback: (scope: ClientContext) => void): unknown
  }).inject(['screenSessionEntry'], (scope) => {
    scope.effect(() => {
      refresh()
      return () => { refresh() }
    }, 'command-palette: use my screen')
  })
  ctx.on('connection/reset', () => { service.close() })

  ctx.effect(() => service.registerSearchSource({
    search: async (query, signal) => {
      if (!searchable(query)) return []
      const result = await ctx.sessions.search(query, signal)
      if (!result.ok) {
        // Without an index of message text there is nothing to find here; titles are matched as ordinary items.
        if (result.error.code === 'session/search-disabled') return []
        throw result.error
      }
      const matches: PaletteItem[] = []
      for (const { sessionId, snippet } of result.value.items) {
        const session = currentSession(sessionId)
        if (session === undefined) continue
        const title = session.title?.trim()
        matches.push({
          id: `search:session:${sessionId}`,
          title: title ? title : t('item.search.session.desc'),
          description: snippet,
          section: 'search',
          available: () => currentSession(sessionId) !== undefined,
          onSelect: () => { ctx.uiWorkspace.openSession(sessionId) },
        })
        if (matches.length === SESSION_CONTENT_RESULT_LIMIT) break
      }
      return matches
    },
  }), 'command-palette: Session content search')

  const paletteName = (): string => t('sidebar.search')
  ctx.effect(() => ctx.uiWorkspace.registerSearchLauncher(() => {
    if (service.isOpen()) service.close()
    else service.open()
  }, { label: paletteName, tooltip: paletteName }), 'command-palette: shortcut launcher')

  ctx.slots.inject('sidebar.command', () => ctx.slots.register({
    name: 'sidebar.command', locale: NS,
    inject: () => ({ open: () => { service.open() }, hooks: { shortcuts: ctx.shortcuts.catalog } }),
  }, SidebarCommand))

  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'command-palette', locale: NS, inject: () => overlay,
  }, CommandPalette))

  const registerCreation = (
    capability: CreationCapability, id: string, title: CommandPaletteKey, preferred?: 'uiWorkNewTask' | 'uiWorkNewProject',
  ): void => {
    ctx.inject([capability], (scope) => {
      const openCreation = scope.get(capability) as OpenCreation
      scope.effect(() => service.registerProvider(() => [{
        id, title: t(title), section: 'create',
        onSelect: async () => {
          const override = preferred === undefined ? undefined : scope.get(preferred) as OpenCreation | undefined
          if (!await (override ?? openCreation)()) throw new Error('Creation form is unavailable')
        },
      }]), `command-palette: ${id}`)
    })
  }
  registerCreation('uiSpaceNewTask', 'create:task', 'item.create.task', 'uiWorkNewTask')
  registerCreation('uiSpaceNewProject', 'create:project', 'item.create.project', 'uiWorkNewProject')
  registerCreation('uiNewAutomation', 'create:automation', 'item.create.automation')
  registerCreation('uiHireAgent', 'create:agent', 'item.create.agent')
  registerCreation('uiNewMessage', 'create:message', 'item.create.message')

  ctx.inject(['theme'], (scope) => {
    scope.effect(() => service.registerProvider(() => [{
      id: 'command:theme', title: t('item.command.theme'), section: 'commands',
      keywords: ['theme', 'dark', 'light'],
      onSelect: () => {
        const theme = scope.theme
        theme.setTheme(theme.getTheme().active.colorScheme === 'dark' ? 'light' : 'dark')
      },
    }]), 'command-palette: appearance action')
  })

  ctx.inject(['uiSpaceSearch'], (scope: ClientContext) => {
    const spaceSearch = scope.uiSpaceSearch
    scope.effect(() => spaceSearch.subscribe(() => { service.refreshSearch() }), 'command-palette: Space access')
    const item = (page: ReturnType<typeof spaceSearch.pages>[number]): PaletteItem => ({
      id: `search:${page.key}`,
      title: page.title,
      section: 'search',
      available: () => spaceSearch.pages().includes(page),
      onSelect: () => {
        if (!page.open()) throw new Error('Space page is unavailable')
      },
    })
    scope.effect(() => service.registerProvider(() => spaceSearch.pages().map(item)), 'command-palette: Space titles')
    scope.effect(() => service.registerSearchSource({
      search: async (query, signal) => searchable(query) ? (await spaceSearch.search(query, signal)).map(item) : [],
    }), 'command-palette: Space body matches')
  })

  ctx.inject(['commandUi'], (scope: ClientContext) => {
    const commandUi = scope.commandUi
    scope.effect(() => commandUi.subscribeContributions(refresh), 'command-palette: client command changes')
    scope.effect(() => service.registerProvider(() => commandUi.paletteCommands().flatMap((command) => {
      if (command.name === 'palette' || hierarchy.getSnapshot().hidden.has(command.sessionId)) return []
      return [{
        id: `command:client:${command.sessionId}:${command.name}`,
        title: command.label,
        ...(command.description === undefined ? {} : { description: command.description }),
        keywords: [`/${command.name}`],
        section: 'commands',
        onSelect: () => {
          if (!commandUi.runPaletteCommand(command.name, command.sessionId)) throw new Error('Client command is unavailable')
          if (command.kind === 'popupSelect') ctx.layout.selectPanel(null)
        },
      }]
    })), 'command-palette: client commands')
    scope.effect(() => scope.commandUi.register({
      name: 'palette',
      label: () => t('command.palette.label'),
      description: () => t('command.palette.description'),
      available: () => true,
      ui: { kind: 'action', run: () => { service.open() } },
    }), 'command-palette: /palette command')
  })
}
