/** Window-wide view of the Desktop browser's downloads, permission questions, page keys and agent use. */
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type {
  DesktopBrowserSharedTab, DesktopBrowserBridge, DesktopBrowserCommand, DesktopBrowserControl, DesktopBrowserDownload,
  DesktopBrowserEvent, DesktopBrowserLeaseId,
} from '../../types.ts'

/** A permission question waiting for the person. */
export type DesktopPermissionQuestion = Extract<DesktopBrowserEvent, { type: 'permission' }>

/** What the browser chrome shows from the main process. */
export interface DesktopFeedState {
  /** Newest first. */
  readonly downloads: readonly DesktopBrowserDownload[]
  readonly questions: readonly DesktopPermissionQuestion[]
  /** Tabs agents may use. */
  readonly tabs: readonly DesktopBrowserSharedTab[]
  /** Last page key; `sequence` separates repeats of one key. */
  readonly command: {
    readonly lease: DesktopBrowserLeaseId
    readonly command: DesktopBrowserCommand
    readonly sequence: number
  } | undefined
}

/** Observable state plus the person's choices. */
export interface DesktopFeed {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => DesktopFeedState
  /** @param request - choice sent to the main process. */
  readonly control: (request: DesktopBrowserControl) => void
  /** @param sessionId - agent Session. @returns its title, when known. */
  readonly agentName: (sessionId: string) => string | undefined
  /** End the subscription. */
  readonly dispose: () => void
}

/**
 * Apply one notification.
 * @param state - current view.
 * @param event - notification from the main process.
 * @returns the next view.
 */
export function reduceDesktopFeed(state: DesktopFeedState, event: DesktopBrowserEvent): DesktopFeedState {
  switch (event.type) {
    case 'download': {
      const known = state.downloads.some(row => row.id === event.download.id)
      return { ...state, downloads: known
        ? state.downloads.map(row => row.id === event.download.id ? event.download : row)
        : [event.download, ...state.downloads] }
    }
    case 'permission': return { ...state, questions: [...state.questions, event] }
    case 'permission-closed': return { ...state, questions: state.questions.filter(question => question.id !== event.id) }
    case 'command':
      return { ...state, command: { lease: event.lease, command: event.command, sequence: (state.command?.sequence ?? 0) + 1 } }
    case 'agents': return { ...state, tabs: event.tabs }
  }
}

/**
 * Numbers a download row shows.
 * @param download - latest progress.
 * @returns percentage when the size is known, and which actions apply.
 */
export function downloadRow(download: DesktopBrowserDownload): {
  readonly percent: number | undefined
  readonly cancellable: boolean
  readonly revealable: boolean
} {
  return {
    percent: download.total > 0 ? Math.min(100, Math.floor(download.received / download.total * 100)) : undefined,
    cancellable: download.state === 'progressing',
    revealable: download.state === 'completed',
  }
}

/**
 * Follow the Desktop bridge.
 * @param bridge - desktop transport.
 * @param agentName - resolves an agent Session to its title.
 * @param busy - Sessions running a turn, sent with a sharing choice so their private tabs stay open.
 * @returns the shared view.
 */
export function createDesktopFeed(bridge: DesktopBrowserBridge, agentName: (sessionId: string) => string | undefined,
  busy: () => readonly string[] = () => []): DesktopFeed {
  const store = createSnapshotStore<DesktopFeedState>({ downloads: [], questions: [], tabs: [], command: undefined })
  const stop = bridge.subscribe((event) => { store.set(reduceDesktopFeed(store.getSnapshot(), event)) })
  return {
    subscribe: listener => store.subscribe(listener),
    getSnapshot: () => store.getSnapshot(),
    control: (request) => {
      void bridge.control(request.type === 'share' ? { ...request, busy: busy() } : request).catch((error: unknown) => { console.error('Desktop browser control failed', error) })
    },
    agentName,
    dispose: stop,
  }
}

/**
 * Tell the main process when a Session finishes its turn, so a private tab kept for it can close.
 * @param list - Session list with each Session's running state.
 * @param feed - Desktop feed that carries the notice.
 * @returns ends the watch.
 */
export function watchIdleAgents(list: SessionRunning, feed: Pick<DesktopFeed, 'control'>): () => void {
  let before = runningSessions(list)
  return list.subscribe(() => {
    const now = runningSessions(list)
    for (const session of before) {
      if (!now.includes(session)) feed.control({ type: 'agent-idle', session })
    }
    before = now
  })
}

/**
 * Sessions running a turn.
 * @param list - Session list.
 * @returns their ids.
 */
export function runningSessions(list: SessionRunning): string[] {
  return Object.entries(list.getSnapshot().byId).flatMap(([id, row]) => row?.running === true ? [id] : [])
}

/** The part of the Session list this package reads. */
export interface SessionRunning {
  getSnapshot(): { readonly byId: Readonly<Record<string, { readonly running: boolean } | undefined>> }
  subscribe(listener: () => void): () => void
}
