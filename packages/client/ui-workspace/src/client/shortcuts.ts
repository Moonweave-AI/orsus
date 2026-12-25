/** Workspace command registration and browser-owned opening requests. */
import type { Context } from '@moonweaveai/cordis'
import type { SessionForkError } from '@moonweaveai/orsus-api-session-controller/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { ShortcutCommand, ShortcutCommandId } from '@moonweaveai/orsus-client-shortcuts/client'
import type { ObservableSnapshot, SnapshotStore } from '@moonweaveai/orsus-client-store'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { UiWorkspace } from './navigation.ts'

/** Accessible name and hover text of the search that the Session search shortcut opens. */
export interface SearchEntry {
  readonly label: () => string
  readonly tooltip: () => string
}

/** Transient requests consumed by the existing workspace browser. */
export interface WorkspaceShortcutState {
  /** A search was asked for and the workspace list has not opened its field yet. */
  readonly searchRequested: boolean
  /** The search shortcut currently opens a palette, so the sidebar omits its key hint. */
  readonly delegatedSearch: boolean
  readonly addRequested: boolean
  readonly directoryBusy: boolean
  readonly renameTarget: { readonly sessionId: SessionId; readonly currentTitle: string } | null
}

interface WorkspaceShortcutControls {
  state: SnapshotStore<WorkspaceShortcutState>
  search: () => void
  /** The workspace list took the request and opens its field. */
  searchOpened: () => void
  searchRequested: ObservableSnapshot<boolean>
  searchLauncher: () => (() => void) | undefined
  registerSearchLauncher: (launch: () => void, entry?: SearchEntry) => () => void
  /** Name the workspace search, which the shortcut opens when no launcher is registered. */
  describeSearch: (entry: SearchEntry) => void
  searchEntry: ObservableSnapshot<SearchEntry | undefined>
  openSearch: () => void
  add: () => void
  closeAdd: () => void
  directoryBusy: (busy: boolean) => void
  rename: (sessionId: SessionId, currentTitle: string) => void
  closeRename: () => void
}

/**
 * Create the private browser request source shared by commands and controls.
 * @returns observable state and its complete mutation callbacks.
 */
export function createWorkspaceShortcutControls(): WorkspaceShortcutControls {
  const state = createSnapshotStore<WorkspaceShortcutState>({
    searchRequested: false, delegatedSearch: false, addRequested: false, directoryBusy: false, renameTarget: null,
  })
  let launcher: { readonly open: () => void; readonly entry: SearchEntry | undefined } | undefined
  let ownEntry: SearchEntry | undefined
  const searchEntry = createSnapshotStore<SearchEntry | undefined>(undefined)
  const publishEntry = (): void => { searchEntry.set(launcher?.entry ?? ownEntry) }
  const search = (): void => { state.set({ ...state.getSnapshot(), searchRequested: true }) }
  return {
    state,
    searchEntry,
    describeSearch: (entry) => {
      ownEntry = entry
      publishEntry()
    },
    openSearch: () => {
      if (launcher === undefined) search()
      else launcher.open()
    },
    searchLauncher: () => launcher?.open,
    registerSearchLauncher: (open, entry) => {
      if (launcher !== undefined) throw new Error('Workspace search shortcut already has a launcher')
      const registration = { open, entry }
      launcher = registration
      publishEntry()
      state.set({ ...state.getSnapshot(), delegatedSearch: true })
      return () => {
        if (launcher !== registration) return
        launcher = undefined
        publishEntry()
        state.set({ ...state.getSnapshot(), delegatedSearch: false })
      }
    },
    search,
    searchOpened: () => { state.set({ ...state.getSnapshot(), searchRequested: false }) },
    searchRequested: { getSnapshot: () => state.getSnapshot().searchRequested, subscribe: onChange => state.subscribe(onChange) },
    add: () => { state.set(state.getSnapshot().directoryBusy ? state.getSnapshot() : { ...state.getSnapshot(), addRequested: true }) },
    closeAdd: () => { state.set({ ...state.getSnapshot(), addRequested: false }) },
    directoryBusy: (busy: boolean) => { state.set({ ...state.getSnapshot(), directoryBusy: busy }) },
    rename: (sessionId: SessionId, currentTitle: string) => {
      state.set({ ...state.getSnapshot(), renameTarget: { sessionId, currentTitle } })
    },
    closeRename: () => { state.set({ ...state.getSnapshot(), renameTarget: null }) },
  }
}

/**
 * Register navigation commands against the existing workspace owner.
 * Rename requires a nonblank main Conversation with no modal obscuring it.
 * @param ctx - plugin context with the shortcut, locale, and model services.
 * @param navigation - session creation and forking from the pointer controls' navigation service.
 * @param controls - browser-owned opening requests.
 * @param archiveSession - shared archive action, including running-work confirmation and notices.
 * @param reportForkFailure - publish a classified failure through the frame-wide notice channel.
 */
export function installWorkspaceShortcuts(
  ctx: Context,
  navigation: Pick<UiWorkspace, 'startSession' | 'forkSession'>,
  controls: ReturnType<typeof createWorkspaceShortcutControls>,
  archiveSession: (sessionId: SessionId) => void,
  reportForkFailure: (reason: 'unavailable' | 'failed') => void,
): void {
  const t = ctx.locale.bind('workspace')
  const current = () => Object.values(ctx.sessions.list.getSnapshot().byId)
    .find(row => (row.retainedBy.mainView ?? 0) > 0)
  const addReason = () => ctx.slots.entries('sidebar.workspaces.directoryFlow').length === 0
    ? t('shortcut.noPicker')
    : controls.state.getSnapshot().directoryBusy ? t('shortcut.directoryBusy') : null
  const command = (id: string, label: () => string, aliases: string[], code: string,
    modifiers: ('primary' | 'alt' | 'shift')[], webModifiers: ('primary' | 'alt' | 'shift')[],
    resolve: ShortcutCommand['resolve'], modals: readonly string[] = []): ShortcutCommand => ({
    id: id as ShortcutCommandId, label, aliases, defaults: {
      'desktop:macos': { code, modifiers }, 'desktop:windows': { code, modifiers }, 'desktop:linux': { code, modifiers },
      'web:macos': { code, modifiers: webModifiers }, 'web:windows': { code, modifiers: webModifiers },
    },
    regions: ['page', 'editable'], modals, resolve,
  })
  const register = (...parts: Parameters<typeof command>): void => {
    ctx.effect(() => ctx.shortcuts.register(command(...parts)), `ui-workspace: ${parts[0]}`)
  }
  register('session.new', () => t('session.new'), ['new session', 'new chat'], 'KeyN', ['primary'], ['primary', 'alt'],
    () => ({ status: 'handled', run: () => { navigation.startSession() } }))
  controls.describeSearch({ label: () => t('search.sessions.aria'), tooltip: () => t('search') })
  const paletteModal = 'command-palette'
  const delegated = (): boolean => controls.state.getSnapshot().delegatedSearch
  const search = command('session.search', () => t(delegated() ? 'shortcut.palette' : 'search.sessions.aria'),
    ['search sessions'], 'KeyK', ['primary'], ['primary'], ({ modal }) => {
      const launch = controls.searchLauncher()
      if (launch === undefined) {
        return modal === paletteModal ? { status: 'pass' } : { status: 'handled', run: controls.search }
      }
      return modal === null || modal === paletteModal ? { status: 'handled', run: launch } : { status: 'pass' }
    }, [paletteModal])
  // The catalog reads a label when its command registers, so the command registers again when its target changes.
  ctx.effect(() => {
    let named = delegated()
    let off = ctx.shortcuts.register(search)
    const stop = controls.state.subscribe(() => {
      if (delegated() === named) return
      named = delegated()
      off()
      off = ctx.shortcuts.register(search)
    })
    return () => {
      stop()
      off()
    }
  }, 'ui-workspace: session.search')
  register('workspace.add', () => t('workspace.add'), ['add workspace', 'open folder'], 'KeyO', ['primary'], ['primary', 'alt'],
    () => {
      const reason = addReason()
      return reason === null ? { status: 'handled', run: controls.add } : { status: 'blocked', reason }
    })
  register('session.rename', () => t('rename.session.title'), ['rename session'], 'KeyG', ['primary', 'alt'], ['primary', 'alt'], (context) => {
    const target = current()
    return target === undefined || target.blank || context.modal !== null || ctx.layout.panelInfo.getSnapshot().activePanelId !== null
      ? { status: 'blocked', reason: t('shortcut.noSession') }
      : { status: 'handled', run: () => { controls.rename(target.id, target.title?.trim() ?? '') } }
  })
  register('session.fork', () => t('menu.fork'), ['fork session'], 'KeyF', ['primary', 'alt'], ['primary', 'shift'], () => {
    const target = current()
    if (target === undefined) return { status: 'blocked', reason: t('shortcut.noSession') }
    if (target.blank) return { status: 'blocked', reason: t('shortcut.noCompletedTurn') }
    return { status: 'handled', run: () => {
      // The main view owns history opening for this target.
      void navigation.forkSession(target.id).catch((error: unknown) => {
        // Client plugin bundles do not share error-class identity.
        const unavailable = error instanceof Error && error.name === 'SessionForkError'
          && (error as SessionForkError).rpcError.code === 'session/fork-unavailable'
        reportForkFailure(unavailable ? 'unavailable' : 'failed')
        if (!unavailable) console.warn('session fork rejected:', error)
      })
    } }
  })
  register('session.archive', () => t('menu.archiveSession'), ['archive session'], 'KeyA', ['primary', 'shift'], ['primary', 'alt'], () => {
    const target = current()
    return target === undefined ? { status: 'blocked', reason: t('shortcut.noSession') }
      : { status: 'handled', run: () => {
        archiveSession(target.id)
      } }
  })
}
