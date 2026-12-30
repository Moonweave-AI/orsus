/**
 * Client plugin for the Session right-sidebar workbench.
 * Registers the new-tab page replacement (`sidebar.right.tab.guide`),
 * `Review`, `Files`, and `Side chat` tab types, and the Document Preview `Edit` action.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/client
 */

import type { Context } from '@moonweaveai/cordis'
import {
  IconCompareSplitOutlineRegular, IconFolderCloseRegular, IconNewChatOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { JobsSnapshot } from '@moonweaveai/orsus-api-job-controller/client'
import type {} from '@moonweaveai/orsus-api-job-controller/client'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type { SessionListState, SessionReference } from '@moonweaveai/orsus-api-session-controller/client'
import type { ModelSelectionProjection } from '@moonweaveai/orsus-api-session-controller/types'
import type {} from '@moonweaveai/orsus-api-workspace-controller/client'
import type { WorkspaceView } from '@moonweaveai/orsus-api-workspace-controller/types'
import type {} from '@moonweaveai/orsus-api-workspace-files/client'
import type {} from '@moonweaveai/orsus-api-workspace-files/remote'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type { ShortcutCommandId } from '@moonweaveai/orsus-client-shortcuts/client'
import type {} from '@moonweaveai/orsus-client-shortcuts/client'
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-session/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-documentpreview/client'
import type { CliWorkersSnapshot } from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type {} from '@moonweaveai/orsus-client-ui-workspace/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { TodoItem } from '@moonweaveai/orsus-tool-todo/client'
import { sessionFileAddress } from '@moonweaveai/orsus-util-workspace-path'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import { en, NS, zh, type WorkbenchLocaleKey } from './locales.ts'
import { ArtifactsGlyph, ArtifactsTab, ArtifactsTitle, type ArtifactsInjected } from './ArtifactsTab.tsx'
import { fetchDraftLimits } from './api.ts'
import { createSideChatStore } from './side-chat-store.ts'
import { createDraftStore } from './drafts.ts'
import { decodeFileText } from './editor-text.ts'
import { EnvironmentContext } from './EnvironmentContext.tsx'
import { OverviewLauncher, type OverviewLauncherInjected, type SummaryChangesOwnerProps } from './OverviewLauncher.tsx'
import { followSession } from './follow-session.ts'
import { EMPTY_FACTS, latestExchangeSource, summaryFactsSource, type SummaryFacts } from './summary-facts.ts'
import type { SummaryLocation } from './SummaryPages.tsx'
import { ReviewTab, ReviewTabTitle, type ReviewTabInjected } from './ReviewTab.tsx'
import {
  SideChatConversationPanel, SideChatTab, SideChatTitle,
  type SideChatConversationInjected, type SideChatConversationOwnerProps, type SideChatInjected,
} from './SideChatTab.tsx'
import {
  ProjectSeat,
  type ProjectSeatCurrentTarget,
  type ProjectSeatEnvironmentBinding,
  type ProjectSeatInjected,
} from './ProjectSeat.tsx'
import { StartGuide, type StartGuideInjected } from './StartGuide.tsx'
import {
  EditDocumentAction,
  FileExistsError,
  StaleFileError,
  type FilesView,
  WorkspaceFilesTab,
  WorkspaceFilesTitle,
  type EditDocumentActionInjected,
  type WorkspaceFilesInjected,
} from './WorkspaceFilesTab.tsx'

export {
  fetchEnvironment,
  fetchEnvironmentList,
  fetchEnvironmentRead,
  fetchGitDiff,
  fetchGitStatus,
  postGitAction,
  postWorkbenchFile,
  type WorkbenchFetch,
} from './api.ts'
export { EnvironmentContext, type EnvironmentContextInjected, type EnvironmentContextProps } from './EnvironmentContext.tsx'
export { useSessionEnvironment, type SessionEnvironmentState } from './environment.ts'
export { en, NS, zh, type WorkbenchLocaleKey } from './locales.ts'
export {
  OverviewLauncher, type OverviewLauncherInjected, type OverviewLauncherProps, type SummaryChangesOwnerProps,
} from './OverviewLauncher.tsx'
export type { SummaryAgentItem } from './SummaryPages.tsx'
export { buildSplitRows, ReviewTab, ReviewTabTitle, type ReviewTabInjected, type ReviewTabProps } from './ReviewTab.tsx'
export {
  FixedSideChatView,
  SideChatConversationPanel,
  SideChatTab,
  SideChatTitle,
  type SideChatConversationInjected,
  type SideChatConversationOwnerProps,
  type SideChatConversationPanelProps,
  type SideChatInjected,
  type SideChatTabProps,
} from './SideChatTab.tsx'
export { classifyStartQuery, StartGuide, type StartGuideInjected, type StartGuideProps, type StartQueryTarget } from './StartGuide.tsx'
export {
  EditDocumentAction,
  WorkspaceFilesTab,
  WorkspaceFilesTitle,
  type EditDocumentActionInjected,
  type EditDocumentActionProps,
  type WorkspaceFilesInjected,
  type WorkspaceFilesTabProps,
  StaleFileError,
  FileExistsError,
  type FilesView,
  type WorkspaceFileContent,
} from './WorkspaceFilesTab.tsx'

/** Tab implementation id for Git Review. */
export const REVIEW_TAB_ID = '@moonweaveai/orsus-experimental-client-ui-session-workbench/review'
/** Tab implementation id for Workspace Files editor. */
export const FILES_TAB_ID = '@moonweaveai/orsus-experimental-client-ui-session-workbench/files'
/** Tab implementation id for the Session's artifacts. */
export const ARTIFACTS_TAB_ID = '@moonweaveai/orsus-experimental-client-ui-session-workbench/artifacts'
/** Tab implementation id for parallel Side Question chat. */
export const SIDE_CHAT_TAB_ID = '@moonweaveai/orsus-experimental-client-ui-session-workbench/side-chat'

/** Tab kind of the Terminal tab that the environment line is drawn above. */
const TERMINAL_TAB_KIND = 'terminal'
function NoPlanDock(): null {
  return null
}

const EMPTY_PLAN: readonly TodoItem[] = []
const EMPTY_JOBS: ObservableSnapshot<JobsSnapshot> = createSnapshotStore<JobsSnapshot>({ rows: {}, observed: {} })
const EMPTY_WORKERS: CliWorkersSnapshot = {
  agents: [], runs: [], approvals: [], kept: [], cleared: [], checking: false,
}

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Session right-sidebar workbench copy. */
    sessionWorkbench: WorkbenchLocaleKey
  }

  interface SlotMap {
    /** Embedded Conversation hosted inside a Side Question tab. */
    'workbench.sidechat.conversation': { kind: 'single'; scope: 'session'; owner: SideChatConversationOwnerProps }
    /**
     * Changes page of the Session summary. The component receives the changed files and a renderer of their
     * differences, and may add checkpoints and restore commands. Without a registration the differences show alone.
     */
    'workbench.summary.changes': { kind: 'single'; scope: 'root'; owner: SummaryChangesOwnerProps }
  }
}

declare module '@moonweaveai/orsus-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap {
    /** Optional initial filter query or file path when opening the Workspace Files tab. */
    files: { readonly query?: string; readonly path?: string }
    /** Optional initial file focus when opening the Review tab. */
    review: { readonly path?: string }
    /** Optional initial prompt seed when opening a Side Question tab. */
    'side-chat': { readonly prompt?: string }
  }
}

declare module '@moonweaveai/orsus-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    workbenchSideChat: unknown
  }
}

/** The part of the optional workspace store that knows which agent a Session belongs to. */
interface SessionAgentStore {
  load(kind: 'session'): Promise<void>
  all(kind: 'session'): readonly { readonly id: string; readonly sessionId?: string; readonly agent?: string }[]
  act(action: 'bindSessionAgent', input: { readonly sessionId: SessionId; readonly agent: string }): Promise<{ readonly ok: boolean }>
}

/** Required Client services for the Session workbench. */
export const inject = [
  'slots',
  'locale',
  'shortcuts',
  'layout',
  'sessions',
  'workspaces',
  'uiSession',
  'sidebarRight',
  'sidebarRightTabs',
  'conversation',
  'uiWorkspace',
  'remote',
  'remote.workspaceFiles',
  'remote.fileReferences',
  'remote.session',
]

function relativeToSessionCwd(cwd: string | undefined, absolutePath: string): string {
  if (cwd === undefined || cwd.length === 0) return absolutePath
  const normalizedCwd = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
  const normalizedTarget = absolutePath.replace(/\\/g, '/')
  if (normalizedTarget.startsWith(`${normalizedCwd}/`)) {
    return normalizedTarget.slice(normalizedCwd.length + 1)
  }
  return absolutePath
}

/**
 * Mount the Session right-sidebar workbench Client plugin.
 * @param ctx - Client root Cordis context.
 */
export function apply(ctx: Context): void {
  const { workspaceFiles } = ctx.remote
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'session-workbench: locales')
  const t = ctx.locale.bind(NS)

  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: REVIEW_TAB_ID,
    kind: 'review',
    separateWindow: true,
    priority: 'extension',
    title: () => t('tab.review'),
    guide: [{
      id: 'review',
      order: 5,
      icon: IconCompareSplitOutlineRegular,
      title: () => t('guide.review.title'),
      description: () => t('guide.review.description'),
    }],
  }), 'session-workbench: review tab type')

  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: FILES_TAB_ID,
    kind: 'files',
    separateWindow: true,
    priority: 'extension',
    title: () => t('tab.files'),
    guide: [{
      id: 'files',
      order: 10,
      icon: IconFolderCloseRegular,
      title: () => t('guide.files.title'),
      description: () => t('guide.files.description'),
    }],
  }), 'session-workbench: files tab type')

  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: ARTIFACTS_TAB_ID,
    kind: 'artifacts',
    separateWindow: true,
    priority: 'extension',
    title: () => t('tab.artifacts'),
    guide: [{ id: 'artifacts', order: 50, icon: ArtifactsGlyph, title: () => t('tab.artifacts') }],
  }), 'session-workbench: artifacts tab type')

  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: SIDE_CHAT_TAB_ID,
    kind: 'side-chat',
    separateWindow: true,
    multiple: true,
    keepMounted: true,
    priority: 'extension',
    title: () => t('tab.sideChat'),
    guide: [{
      id: 'side-chat',
      order: 40,
      icon: IconNewChatOutlineRegular,
      title: () => t('guide.sideChat.title'),
      description: () => t('guide.sideChat.description'),
    }],
  }), 'session-workbench: side-chat tab type')

  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.guide', () => ctx.slots.register({
    name: 'sidebar.right.tab.guide',
    priority: 10,
    locale: NS,
    select: () => ({}),
    inject: (): StartGuideInjected => ({
      watchJobs: sessionId => ctx.get('jobs')?.watchRows(sessionId) ?? (() => undefined),
      observeJob: (sessionId, job) => ctx.get('jobs')?.observe(sessionId, job) ?? (() => undefined),
      hasTool: kind => ctx.sidebarRightTabs.get(kind) !== undefined,
      hooks: {
        jobs: ctx.get('jobs')?.state ?? EMPTY_JOBS,
        tabTypes: {
          subscribe: listener => ctx.sidebarRightTabs.subscribe(listener),
          getSnapshot: () => ctx.sidebarRightTabs.guide(),
        },
      },
      searchFiles: async (sessionId, query, signal) => {
        const result = await ctx.remote.fileReferences.list(sessionId, query, signal)
        return result.ok ? result.value.filter(candidate => candidate.kind === 'file').map(candidate => candidate.path) : []
      },
    }),
  }, StartGuide)), 'session-workbench: start guide')

  const environmentBindingOf = (sessionId: SessionId): ObservableSnapshot<ProjectSeatEnvironmentBinding | undefined> | undefined => {
    const face = (ctx.sessions.binding(sessionId)?.session.projections as {
      faceOf?(key: string): ObservableSnapshot<ProjectSeatEnvironmentBinding | undefined> | undefined
    } | undefined)?.faceOf?.('environmentBinding')
    return face
  }

  const sessionStartedOf = (sessionId: SessionId): ObservableSnapshot<boolean> | undefined => {
    const binding = ctx.sessions.binding(sessionId)
    if (binding === undefined) return undefined
    const { session, eventSource } = binding
    const read = (): boolean => {
      if (typeof session.getSnapshot === 'function' && session.getSnapshot().running === true) return true
      if (eventSource !== undefined && typeof eventSource.getSnapshot === 'function') {
        return eventSource.getSnapshot().entries.some(({ event }) => event.type === 'user/message')
      }
      return false
    }
    return {
      getSnapshot: read,
      subscribe: (listener) => {
        const offSession = typeof session.subscribe === 'function' ? session.subscribe(listener) : undefined
        const offEvents = eventSource !== undefined && typeof eventSource.subscribe === 'function'
          ? eventSource.subscribe(listener)
          : undefined
        return () => {
          offEvents?.()
          offSession?.()
        }
      },
    }
  }

  const openWorkspacePreservingAgent = async (
    sessionId: SessionId,
    workspaceId: WorkspaceView['workspaceId'],
  ): Promise<SessionId | undefined> => {
    const store = ctx.get('workspaceStore') as SessionAgentStore | undefined
    await store?.load('session').catch(() => undefined)
    const agent = store?.all('session').find(row => row.sessionId === sessionId || row.id === sessionId)?.agent
    let openedSessionId: SessionId | undefined
    await ctx.uiWorkspace.openWorkspace(workspaceId, (nextSessionId) => {
      openedSessionId = nextSessionId
    })
    if (store !== undefined && agent !== undefined && openedSessionId !== undefined && openedSessionId !== sessionId) {
      await store.act('bindSessionAgent', { sessionId: openedSessionId, agent }).catch(() => undefined)
    }
    return openedSessionId
  }

  const bindRemoteDirectory = async (sessionId: SessionId, targetId: string, path: string): Promise<void> => {
    const envView = (ctx as {
      get?(name: string): {
        readonly selectTargetDirectory?: (id: SessionId, target: string, workspacePath: string) => Promise<unknown>
        readonly switchTarget?: (id: SessionId, target: string) => Promise<unknown>
      } | undefined
    }).get?.('remote.environmentView')
    if (envView?.selectTargetDirectory !== undefined) {
      await envView.selectTargetDirectory(sessionId, targetId, path)
    } else if (envView?.switchTarget !== undefined) {
      await envView.switchTarget(sessionId, targetId)
    }
  }

  const linkWorkspaceToSpaceFiles = async (
    workspaceId: WorkspaceView['workspaceId'],
    label: string | null,
    attachIfMissing: boolean,
  ): Promise<void> => {
    try {
      const members = ctx.get('uiSpaceMembers' as string) as {
        readonly getSnapshot?: () => {
          readonly spaceId?: string
          readonly members?: readonly { readonly principalId: string; readonly self?: boolean; readonly role?: string }[]
        } | undefined
        readonly mountWorkspace?: (directoryWorkspaceId: string, label: string | null, makePrimary?: boolean) => Promise<boolean>
        readonly refresh?: () => Promise<void>
      } | undefined
      if (attachIfMissing && typeof members?.mountWorkspace === 'function') {
        const mounted = await members.mountWorkspace(workspaceId, label, true)
        if (mounted) {
          const store = ctx.get('workspaceStore' as string) as {
            readonly act?: (action: 'syncFiles', input: Record<string, never>) => Promise<unknown>
            readonly refetch?: (kind: 'file') => Promise<unknown>
            readonly load?: (kind: 'file') => Promise<unknown>
          } | undefined
          await store?.act?.('syncFiles', {}).catch(() => undefined)
          if (typeof store?.refetch === 'function') await store.refetch('file').catch(() => undefined)
          else await store?.load?.('file').catch(() => undefined)
          return
        }
      }
      const directory = members?.getSnapshot?.()
      const spaceId = directory?.spaceId
      const self = directory?.members?.find(entry => entry.self)
      const actorId = self?.principalId
      if (!spaceId || !actorId || (self?.role !== 'owner' && self?.role !== 'admin')) return
      const spaceApi = ctx.get('remote.space' as string) as {
        readonly snapshot?: (req: { readonly spaceId: string; readonly actorId: string }) => Promise<
          | {
            readonly ok: true
            readonly value: {
              readonly mounts: readonly { readonly id: string; readonly status?: string; readonly directoryWorkspaceId: string }[]
            }
          }
          | { readonly ok: false }
        >
        readonly attachMount?: (req: {
          readonly spaceId: string
          readonly directoryWorkspaceId: string
          readonly label: string | null
        }) => Promise<
          | { readonly ok: true; readonly value: { readonly mount: { readonly id: string } } }
          | { readonly ok: false }
        >
        readonly setPrimaryMount?: (req: {
          readonly spaceId: string
          readonly mountId: string
          readonly actorId: string
        }) => Promise<{ readonly ok: boolean }>
        readonly setMount?: (req: { readonly spaceId: string; readonly mountWorkspaceId: string }) => Promise<{ readonly ok: boolean }>
      } | undefined
      if (spaceApi?.snapshot === undefined) return
      const snap = await spaceApi.snapshot({ spaceId, actorId })
      if (!snap.ok) return
      let mountId = snap.value.mounts.find(item => item.status === 'active' && item.directoryWorkspaceId === workspaceId)?.id
      if (mountId === undefined) {
        if (!attachIfMissing || spaceApi.attachMount === undefined) return
        const attached = await spaceApi.attachMount({ spaceId, directoryWorkspaceId: workspaceId, label })
        if (!attached.ok) return
        mountId = attached.value.mount.id
      }
      if (spaceApi.setPrimaryMount !== undefined) {
        await spaceApi.setPrimaryMount({ spaceId, mountId, actorId })
      } else if (spaceApi.setMount !== undefined) {
        await spaceApi.setMount({ spaceId, mountWorkspaceId: workspaceId })
      }
      await members?.refresh?.().catch(() => undefined)
      const store = ctx.get('workspaceStore' as string) as {
        readonly act?: (action: 'syncFiles', input: Record<string, never>) => Promise<unknown>
        readonly refetch?: (kind: 'file') => Promise<unknown>
        readonly load?: (kind: 'file') => Promise<unknown>
      } | undefined
      await store?.act?.('syncFiles', {}).catch(() => undefined)
      if (typeof store?.refetch === 'function') await store.refetch('file').catch(() => undefined)
      else await store?.load?.('file').catch(() => undefined)
    } catch (_error: unknown) {
      // Space Files association is best-effort and must not block workspace switching.
    }
  }

  const selectWorkspace = async (
    sessionId: SessionId,
    workspace: WorkspaceView,
    target: ProjectSeatCurrentTarget,
  ): Promise<void> => {
    const location = target.location ?? workspace.location ?? { kind: 'host' as const }
    const openedSessionId = await openWorkspacePreservingAgent(sessionId, workspace.workspaceId)
    if (location.kind !== 'host') {
      const folderTail = workspace.path.split('/').filter(Boolean).at(-1) ?? workspace.path
      const mountLabel = location.kind === 'ssh'
        ? `${location.hostLabel ?? location.profileId}:${folderTail}`
        : `${location.label ?? folderTail}`
      await linkWorkspaceToSpaceFiles(workspace.workspaceId, mountLabel, true)
      if (openedSessionId === sessionId) {
        const targetId = target.targetId ?? (location.kind === 'ssh'
          ? `ssh:${location.hostLabel ?? location.profileId}`
          : location.environmentId)
        await bindRemoteDirectory(openedSessionId, targetId, workspace.path)
      }
    } else {
      await linkWorkspaceToSpaceFiles(workspace.workspaceId, null, false)
    }
  }

  const changeWorkingDirectory = async (sessionId: SessionId, current: ProjectSeatCurrentTarget): Promise<void> => {
    const picker = (ctx as {
      get?(name: string): {
        readonly pick: (options?: {
          readonly initialLocation?: ProjectSeatCurrentTarget['location']
          readonly initialPath?: string
        }) => Promise<string | { readonly path: string; readonly location?: ProjectSeatCurrentTarget['location'] } | null>
      } | undefined
    }).get?.('directoryBrowserPicker')
    if (picker === undefined) return
    const activeLocation = current.location ?? { kind: 'host' as const }
    const picked = await picker.pick({
      initialLocation: activeLocation,
      ...(current.workspacePath === undefined ? {} : { initialPath: current.workspacePath }),
    })
    if (picked === null) return
    const path = typeof picked === 'string' ? picked : picked.path
    const location = typeof picked === 'string' ? activeLocation : (picked.location ?? activeLocation)
    const created = await ctx.workspaces.create(location.kind === 'host' ? { path } : { path, location })
    if (location.kind !== 'host') {
      const folderTail = path.split('/').filter(Boolean).at(-1) ?? path
      const mountLabel = location.kind === 'ssh'
        ? `${location.hostLabel ?? location.profileId}:${folderTail}`
        : `${location.label ?? folderTail}`
      await linkWorkspaceToSpaceFiles(created.workspaceId, mountLabel, true)
    }
    const openedSessionId = await openWorkspacePreservingAgent(sessionId, created.workspaceId)
    if (location.kind !== 'host' && openedSessionId === sessionId) {
      const targetId = current.targetId ?? (location.kind === 'ssh'
        ? `ssh:${location.hostLabel ?? location.profileId}`
        : location.environmentId)
      await bindRemoteDirectory(openedSessionId, targetId, path)
    }
  }

  ctx.effect(() => ctx.slots.inject('conversation.composer.project', () => ctx.slots.register({
    name: 'conversation.composer.project',
    locale: NS,
    inject: (): ProjectSeatInjected => ({
      openFiles: () => { ctx.sidebarRight.openTab('files') },
      selectWorkspace,
      changeWorkingDirectory,
      hooks: {
        workspaces: ctx.workspaces.list,
        environmentBinding: followSession(ctx.sidebarRight.mounted, environmentBindingOf, undefined, ctx.sessions.list),
        sessionStarted: followSession(ctx.sidebarRight.mounted, sessionStartedOf, false, ctx.sessions.list),
      },
    }),
  }, ProjectSeat)), 'session-workbench: project files button')

  const sendToSession = async (sessionId: SessionId, text: string): Promise<void> => {
    const binding = ctx.sessions.binding(sessionId)
    await (binding === undefined ? ctx.conversation : binding.ctx.conversation).send(text)
  }
  const discardSideChat = (childId: SessionId): Promise<void> => ctx.uiWorkspace.deleteSession(childId).catch((error: unknown) => {
    console.error('Unused side chat Session could not be deleted', error)
  })
  /** A side chat answers as the agent of its parent Session, under that agent's limits and with the parent's model. */
  const followParentAgent = async (parentSessionId: SessionId, childId: SessionId): Promise<void> => {
    const store = ctx.get('workspaceStore') as SessionAgentStore | undefined
    // A tab restored with the page runs before the agents and the parent Session have arrived.
    await store?.load('session')
    const agent = store?.all('session').find(row => row.sessionId === parentSessionId || row.id === parentSessionId)?.agent
    if (store === undefined || agent === undefined) return
    const bound = await store.act('bindSessionAgent', { sessionId: childId, agent })
    if (!bound.ok) throw new Error(`the side chat could not take over the agent ${agent}`)
    const model = await ctx.sessions.using(parentSessionId, { source: 'workbenchSideChat' }, async parent =>
      (await parent.ready).session.projections.faceOf('modelSelection').getSnapshot() as ModelSelectionProjection | undefined)
    const selection = model?.next ?? model?.lastUsed
    if (selection == null) return
    // The Host saves a choice as the general default only for a Session without an agent, so this one stays local.
    const selected = await ctx.remote.session.selectModel({ sessionId: childId, ...selection })
    if (!selected.ok) throw selected.error
  }
  /** Parallel Sessions by tab lifetime; a body that mounts again, such as in its own window, keeps its Session. */
  const sideChats = new WeakMap<AbortSignal, { opening: Promise<SessionReference>; controller: AbortController }>()
  const openSideChat = async (parentSessionId: SessionId, tabSignal: AbortSignal, saved?: SessionId): Promise<SessionReference> => {
    const list = ctx.workspaces.list
    tabSignal.throwIfAborted()
    const initial = list.getSnapshot()
    if (initial.phase === 'pending' && initial.state !== 'error') {
      await new Promise<void>((resolve) => {
        const abort = (): void => { stop(); resolve() }
        const stop = list.subscribe(() => {
          const snapshot = list.getSnapshot()
          if (snapshot.phase === 'pending' && snapshot.state !== 'error') return
          stop()
          tabSignal.removeEventListener('abort', abort)
          resolve()
        })
        tabSignal.addEventListener('abort', abort, { once: true })
        const settled = list.getSnapshot()
        if (tabSignal.aborted || settled.phase !== 'pending' || settled.state === 'error') {
          stop()
          tabSignal.removeEventListener('abort', abort)
          resolve()
        }
      })
    }
    tabSignal.throwIfAborted()
    const { items: allWorkspaces, deletedSessionIds, archivedSessionIds, state } = list.getSnapshot()
    if (state === 'error') throw new Error('Workspace list unavailable')
    const scope = ctx.uiWorkspace.spaceScope.getSnapshot()
    const parentWorkspaceId = allWorkspaces
      .find(workspace => workspace.sessionIds.includes(parentSessionId))?.workspaceId
    const parentAdmitted = parentWorkspaceId !== undefined && (
      scope.activeSpaceId === null
      || (scope.allowedWorkspaceIds.has(parentWorkspaceId) && !scope.foreignWorkspaceIds.has(parentWorkspaceId))
    )
    const scopedFallback = scope.activeSpaceId !== null
      ? (scope.defaultWorkspaceId ?? ctx.uiWorkspace.spaceScope.filterWorkspaces(allWorkspaces)[0]?.workspaceId)
      : undefined
    const workspaceId = parentAdmitted ? parentWorkspaceId : scopedFallback
    if (saved !== undefined) {
      const childWorkspaceId = allWorkspaces.find(workspace => workspace.sessionIds.includes(saved))?.workspaceId
      // A Session the Host records as this parent's side chat belongs here even when the Host filed it in another Workspace,
      // as it does for a parent outside every Workspace.
      const values: Readonly<Record<string, unknown>> | undefined =
        (ctx.sessions.list.getSnapshot() as Partial<SessionListState>).projectionsBySession?.[saved]?.values
      const work = values?.['sessionWork'] as { readonly ref?: string } | null | undefined
      const ownSideChat = work?.ref?.startsWith(`${parentSessionId}#`) === true
      if (typeof saved !== 'string' || !saved || saved === parentSessionId || (!ownSideChat && childWorkspaceId !== workspaceId)
        || deletedSessionIds?.includes(saved) || archivedSessionIds.includes(saved)
        || (scope.activeSpaceId !== null && (workspaceId === undefined || !scope.allowedWorkspaceIds.has(workspaceId)
          || scope.foreignWorkspaceIds.has(workspaceId)))) throw new Error('Side chat outside the active workspace')
      const reference = ctx.sessions.retain(saved, { source: 'workbenchSideChat', signal: tabSignal })
      try {
        await reference.ready
        tabSignal.throwIfAborted()
      } catch (error) {
        reference.release()
        throw error
      }
      tabSignal.addEventListener('abort', () => { reference.release() }, { once: true })
      return reference
    }
    // The parent is part of the side chat's identity, so the Host can list a Session's side chats after a restart.
    const { sessionId: childId } = await ctx.sessions.forWork({
      kind: 'side-chat', ref: `${parentSessionId}#${randomUUID()}`, ...(workspaceId === undefined ? {} : { workspaceId }),
    })
    // A Session that its tab cannot show, or that would answer as another agent, is not left behind empty.
    try {
      await followParentAgent(parentSessionId, childId)
      tabSignal.throwIfAborted()
    } catch (error) {
      await discardSideChat(childId)
      throw error
    }
    const reference = ctx.sessions.retain(childId, { source: 'workbenchSideChat', signal: tabSignal })
    tabSignal.addEventListener('abort', () => { reference.release() }, { once: true })
    return reference
  }
  const draftInSession = (sessionId: SessionId, text: string): void => {
    const binding = ctx.sessions.binding(sessionId)
    if (binding === undefined) return
    const input = ctx.conversation.input.for(binding.ctx)
    // The facade also holds the draft with its reference chips, which `SessionInput` does not declare.
    const composer = input as typeof input & {
      readonly draftSnapshot?: { readonly text: string; readonly references: readonly unknown[] }
      setDraft(draft: { readonly text: string; readonly references: readonly unknown[] } | string): void
    }
    const draft = composer.draftSnapshot
    // Appending keeps what the member has typed, chips included; only an empty draft is replaced.
    composer.setDraft(draft === undefined || (draft.text.trim() === '' && draft.references.length === 0)
      ? text : { ...draft, text: `${draft.text}\n\n${text}` })
    input.focus()
  }

  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: REVIEW_TAB_ID,
    locale: NS,
    inject: (): ReviewTabInjected => ({
      sendToChat: sendToSession,
      insertIntoDraft: draftInSession,
    }),
  }, ReviewTab)), 'session-workbench: review body')

  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title',
    key: REVIEW_TAB_ID,
    locale: NS,
  }, ReviewTabTitle)), 'session-workbench: review title')

  const drafts = createDraftStore()
  ctx.effect(() => drafts.dispose, 'session-workbench: unsaved file edits')
  ctx.effect(() => {
    let handled: ReadonlySet<SessionId> = new Set()
    const discard = (): void => {
      const deleted = new Set(ctx.workspaces.list.getSnapshot().deletedSessionIds)
      for (const sessionId of deleted) if (!handled.has(sessionId)) drafts.deleteSession(sessionId)
      handled = deleted
    }
    discard()
    return ctx.workspaces.list.subscribe(discard)
  }, 'session-workbench: drafts of deleted Sessions')
  const views = new WeakMap<AbortSignal, FilesView>()
  // Without the bounds, drafts are limited only by the storage quota.
  void fetchDraftLimits().then((limits) => { if (limits !== undefined) drafts.setLimits(limits) }, (error: unknown) => {
    console.warn('session-workbench: draft limits unavailable', error)
  })

  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: FILES_TAB_ID,
    locale: NS,
    inject: (): WorkspaceFilesInjected => ({
      drafts,
      views,
      listDirectory: async (sessionId, path, signal) => {
        const res = await workspaceFiles.list(sessionId, path, signal)
        if (!res.ok) throw new Error(res.error.message)
        return res.value
      },
      readFileText: async (sessionId, path, signal) => {
        // The paged `read` drops the final newline and stops at its line cap, so editing needs every byte.
        const whole = await workspaceFiles.readBytes(sessionId, path, {}, signal)
        if (whole.ok) {
          const text = decodeFileText(whole.value.data)
          return text === undefined ? undefined : { complete: true, text, version: whole.value.version }
        }
        if (whole.error.code !== 'workspace-file/too-large') throw new Error(whole.error.message)
        const page = await workspaceFiles.read(sessionId, path, {}, signal)
        if (page.ok) return { complete: false, text: page.value.text, lines: page.value.lines }
        if (page.error.code === 'workspace-file/not-text') return undefined
        if (page.error.code === 'workspace-file/too-large') return { complete: false, text: '', lines: 0 }
        throw new Error(page.error.message)
      },
      openPreview: (sessionId, path) => { ctx.sidebarRight.openResource(sessionFileAddress(sessionId, path)) },
      writeFile: async (sessionId, path, content, options, signal) => {
        const res = await workspaceFiles.writeFile(sessionId, path, content, { ...options, sessionId }, signal)
        if (!res.ok && res.error.code === 'workspace-file/stale-version') throw new StaleFileError(res.error.message)
        if (!res.ok) throw new Error(res.error.message)
        return res.value
      },
      createDirectory: async (sessionId, path, signal) => {
        const res = await workspaceFiles.createDirectory(sessionId, path, { recursive: true, sessionId }, signal)
        if (!res.ok) throw new Error(res.error.message)
        return res.value
      },
      renameEntry: async (sessionId, fromPath, toPath, signal) => {
        const res = await workspaceFiles.renameEntry(sessionId, fromPath, toPath, { sessionId }, signal)
        if (!res.ok && res.error.code === 'workspace-file/already-exists') throw new FileExistsError(res.error.message)
        if (!res.ok) throw new Error(res.error.message)
        return res.value
      },
      deleteEntry: async (sessionId, path, recursive, signal) => {
        const res = await workspaceFiles.deleteEntry(sessionId, path, { recursive, sessionId }, signal)
        if (!res.ok) throw new Error(res.error.message)
        return res.value
      },
      uploadBytes: async (sessionId, path, base64, signal, replace) => {
        const payload = { base64, sessionId, ...replace === true ? { replace } : {} }
        const res = await workspaceFiles.uploadBytes(sessionId, path, payload, signal)
        if (!res.ok && res.error.code === 'workspace-file/already-exists') throw new FileExistsError(res.error.message)
        if (!res.ok) throw new Error(res.error.message)
        return res.value
      },
      downloadBytes: async (sessionId, path, signal) => {
        const res = await workspaceFiles.downloadBytes(sessionId, path, { sessionId }, signal)
        if (!res.ok) throw new Error(res.error.message)
        return res.value
      },
    }),
  }, WorkspaceFilesTab)), 'session-workbench: files body')

  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title',
    key: FILES_TAB_ID,
    locale: NS,
  }, WorkspaceFilesTitle)), 'session-workbench: files title')

  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: SIDE_CHAT_TAB_ID,
    locale: NS,
    store: createSideChatStore(),
    children: { 'workbench.sidechat.conversation': { kind: 'single', scope: 'session' } },
    inject: (): SideChatInjected => ({
      openSideChatPages: parent => ctx.sidebarRight.openTabs.getSnapshot()
        .filter(tab => tab.sessionId === parent && tab.kind === 'side-chat')
        .map(tab => tab.contentId),
      openParallelSession: (parentSessionId, tabSignal, saved) => {
        const opened = sideChats.get(tabSignal)
        if (opened !== undefined) return opened.opening
        const controller = new AbortController()
        const opening = openSideChat(parentSessionId, AbortSignal.any([tabSignal, controller.signal]), saved)
        sideChats.set(tabSignal, { opening, controller })
        opening.catch(() => {
          if (sideChats.get(tabSignal)?.opening === opening) sideChats.delete(tabSignal)
        })
        return opening
      },
      releaseParallelSession: (tabSignal) => {
        sideChats.get(tabSignal)?.controller.abort()
        sideChats.delete(tabSignal)
      },
      latestQuestion: (childSessionId) => {
        const events = ctx.sessions.binding(childSessionId)?.eventSource
        return events === undefined ? undefined : latestExchangeSource(events)
      },
      isRemoved: (childSessionId) => {
        const { archivedSessionIds, deletedSessionIds } = ctx.workspaces.list.getSnapshot()
        return archivedSessionIds.includes(childSessionId) || deletedSessionIds?.includes(childSessionId) === true
      },
      renameSideChat: async (childSessionId, title) => {
        const renamed = await ctx.remote.session.rename({ sessionId: childSessionId, title })
        if (!renamed.ok) throw renamed.error
      },
      moveToMain: draftInSession,
      openInMainView: (childSessionId) => {
        ctx.layout.selectPanel(null)
        ctx.uiWorkspace.openSession(childSessionId)
      },
    }),
  }, SideChatTab)), 'session-workbench: side-chat body')

  ctx.effect(() => ctx.slots.inject('workbench.sidechat.conversation', () => ctx.slots.register({
    name: 'workbench.sidechat.conversation',
    locale: NS,
    children: { 'conversation.side.permission': { kind: 'single', scope: 'session' } },
    inject: (sessionId: SessionId): SideChatConversationInjected => ({
      stop: () => {
        ctx.sessions.binding(sessionId)?.ctx.conversation.cancel().catch((error: unknown) => {
          console.error('Side chat could not be stopped', error)
        })
      },
    }),
  }, SideChatConversationPanel)), 'session-workbench: side-chat conversation')

  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.context', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.context',
    key: TERMINAL_TAB_KIND,
    locale: NS,
  }, EnvironmentContext)), 'session-workbench: terminal environment line')

  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title',
    key: SIDE_CHAT_TAB_ID,
    locale: NS,
  }, SideChatTitle)), 'session-workbench: side-chat title')

  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: ARTIFACTS_TAB_ID,
    locale: NS,
    inject: (): ArtifactsInjected => ({
      listArtifacts: async (sessionId) => {
        const result = await ctx.remote.session.artifacts({ sessionId })
        if (!result.ok) throw new Error(result.error.message)
        return result.value
      },
      readArtifact: async (sessionId, path, signal) => {
        const result = await workspaceFiles.read(sessionId, path, {}, signal)
        if (!result.ok) throw new Error(result.error.message)
        return result.value.text
      },
      openArtifact: (sessionId, path) => { ctx.sidebarRight.openTabIn(sessionId, 'files', { params: { path } }) },
    }),
  }, ArtifactsTab)), 'session-workbench: artifacts body')

  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title',
    key: ARTIFACTS_TAB_ID,
    locale: NS,
  }, ArtifactsTitle)), 'session-workbench: artifacts title')

  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document.actions', () => ctx.slots.register({
    name: 'sidebar.right.tab.document.actions',
    id: 'workbench-edit',
    locale: NS,
    inject: (): EditDocumentActionInjected => ({
      openInFilesEditor: (sessionId: SessionId, absolutePath: string) => {
        const cwd = ctx.sessions.list.getSnapshot().byId[sessionId]?.cwd
        const rel = relativeToSessionCwd(cwd, absolutePath)
        ctx.sidebarRight.openTabIn(sessionId, 'files', { params: { path: rel } })
      },
    }),
  }, EditDocumentAction)), 'session-workbench: document edit action')

  const planOf = (sessionId: SessionId): ObservableSnapshot<readonly TodoItem[]> | undefined => {
    const face = ctx.sessions.binding(sessionId)?.session.projections.faceOf('todos')
    return face === undefined ? undefined : {
      getSnapshot: () => (face.getSnapshot() as readonly TodoItem[] | null | undefined) ?? EMPTY_PLAN,
      subscribe: listener => face.subscribe(listener),
    }
  }
  const factSources = new WeakMap<object, ObservableSnapshot<SummaryFacts>>()
  const factsOf = (sessionId: SessionId): ObservableSnapshot<SummaryFacts> | undefined => {
    const events = ctx.sessions.binding(sessionId)?.eventSource
    if (events === undefined) return undefined
    const known = factSources.get(events) ?? summaryFactsSource(events)
    factSources.set(events, known)
    return known
  }
  const summaryLocation = createSnapshotStore<SummaryLocation>(null)
  // "Review changes" controls and Turn change links in the active Conversation open the summary's changes page;
  // requests for a non-mounted Session (such as a Side Chat) or outside the Conversation decline
  // so the caller opens its own review tab.
  ctx.effect(() => ctx.conversation.changesViews.provide((sessionId, turn) => {
    const mounted = ctx.sidebarRight.mounted.getSnapshot()
    const panelInfo = (ctx.layout as { panelInfo?: { getSnapshot(): { activePanelId: string | null } } }).panelInfo
    const activePanel = panelInfo?.getSnapshot().activePanelId ?? null
    if (mounted === undefined || activePanel !== null || mounted !== sessionId) return false
    summaryLocation.set({ page: 'changes', ...(turn === undefined ? {} : { turn: { sessionId, changes: turn } }) })
    return true
  }), 'session-workbench: changes view')
  const onActiveSession = <T>(select: (sessionId: SessionId) => ObservableSnapshot<T> | undefined, absent: T): ObservableSnapshot<T> =>
    followSession(ctx.sidebarRight.mounted, select, absent, ctx.sessions.list)

  const summaryShortcut = (id: string, label: WorkbenchLocaleKey, code: string, extra: readonly ('alt' | 'shift')[],
    next: () => SummaryLocation): void => {
    const desktop = { code, modifiers: ['primary' as const, ...extra] }
    const web = { code, modifiers: ['primary' as const, 'alt' as const, ...extra.filter(key => key !== 'alt')] }
    ctx.effect(() => ctx.shortcuts.register({
      id: id as ShortcutCommandId,
      label: () => t(label),
      aliases: ['summary', 'overview'],
      defaults: {
        'desktop:macos': desktop, 'desktop:windows': desktop, 'desktop:linux': desktop, 'web:macos': web, 'web:windows': web,
      },
      regions: ['page', 'editable', 'terminal'],
      modals: [],
      resolve: () => ctx.sidebarRight.mounted.getSnapshot() === undefined
        ? { status: 'pass' }
        : { status: 'handled', run: () => { summaryLocation.set(next()) } },
    }), `session-workbench: ${id} shortcut`)
  }
  summaryShortcut('sidebar.overview.toggle', 'summary.title', 'KeyO', ['shift'],
    () => summaryLocation.getSnapshot() === null ? { page: 'summary' } : null)
  summaryShortcut('session.summary.changes', 'summary.changes', 'Digit1', ['alt'], () => ({ page: 'changes' }))
  summaryShortcut('session.summary.tasks', 'summary.tasks', 'Digit7', ['alt'], () => ({ page: 'tasks' }))
  summaryShortcut('session.summary.plan', 'summary.plan', 'Digit9', ['alt'], () => ({ page: 'plan' }))
  summaryShortcut('session.summary.output', 'summary.output', 'Digit0', ['alt'], () => ({ page: 'output' }))

  // The summary shows the plan, so the Conversation does not repeat it above the composer.
  ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'todo', order: 0, priority: -1,
  }, NoPlanDock)), 'session-workbench: plan dock override')

  const cliWorkersState = createSnapshotStore<CliWorkersSnapshot>(
    ctx.get('cliWorkers')?.state.getSnapshot() ?? EMPTY_WORKERS,
  )
  const syncCliWorkers = (source: ObservableSnapshot<CliWorkersSnapshot> | undefined): (() => void) => {
    cliWorkersState.set(source?.getSnapshot() ?? EMPTY_WORKERS)
    if (source === undefined) return () => undefined
    return source.subscribe(() => { cliWorkersState.set(source.getSnapshot()) })
  }
  ctx.effect(() => syncCliWorkers(ctx.get('cliWorkers')?.state), 'session-workbench: cli workers initial sync')
  const dynamicCtx = ctx as Partial<Pick<Context, 'inject'>>
  if (typeof dynamicCtx.inject === 'function') {
    dynamicCtx.inject(['cliWorkers'], (scope) => {
      scope.effect(() => {
        const stop = syncCliWorkers(scope.get('cliWorkers')?.state)
        return () => {
          stop()
          cliWorkersState.set(EMPTY_WORKERS)
        }
      }, 'session-workbench: cli workers live sync')
    })
  }

  ctx.effect(() => ctx.slots.inject('sidebar.right.chrome.leading', () => ctx.slots.register({
    name: 'sidebar.right.chrome.leading',
    id: 'workbench.overview',
    locale: NS,
    children: { 'workbench.summary.changes': { kind: 'single', scope: 'root' } },
    inject: (): OverviewLauncherInjected => ({
      show: (location) => { summaryLocation.set(location) },
      openFile: (sessionId, path) => { ctx.sidebarRight.openTabIn(sessionId, 'files', { params: { path } }) },
      addFiles: (sessionId) => {
        const binding = ctx.sessions.binding(sessionId)
        if (binding !== undefined) ctx.conversation.input.for(binding.ctx).pickFiles()
      },
      send: sendToSession,
      draft: draftInSession,
      watchJobs: sessionId => ctx.get('jobs')?.watchRows(sessionId) ?? (() => undefined),
      observeJob: (sessionId, job) => ctx.get('jobs')?.observe(sessionId, job) ?? (() => undefined),
      killJob: async (sessionId, job) => (await ctx.get('jobs')?.kill(sessionId, job))?.ok === true,
      openWorker: (runId) => { ctx.get('cliWorkers')?.openWorker(runId) },
      stopWorker: async runId => (await ctx.get('cliWorkers')?.stop(runId)) === true,
      keepWorker: (runId, kept) => { ctx.get('cliWorkers')?.keep(runId, kept) },
      clearFinishedWorkers: (runIds) => { ctx.get('cliWorkers')?.clearFinished(runIds) },
      dismissWorkersError: () => { ctx.get('cliWorkers')?.dismissError() },
      openSubagent: (parentSessionId, childSessionId, mode) => {
        if (ctx.sidebarRightTabs.get('subagentchat') !== undefined) {
          const query = new URLSearchParams({ parent: parentSessionId, mode })
          ctx.sidebarRight.openResource(
            `orsus-resource://subagentchat/session/${encodeURIComponent(childSessionId)}?${query}`,
            { kind: 'subagentchat', preferNewPane: true },
          )
          return
        }
        ctx.uiWorkspace.openSession({ parentSessionId, childSessionId, mode })
      },
      stopSubagent: async (parentSessionId, childSessionId, mode) => {
        try {
          const result = await ctx.sessions.using(
            { parentSessionId, childSessionId, mode },
            { source: 'workbenchSideChat' },
            async ref => (await ref.ready).session.cancel(),
          )
          return result.ok
        } catch (_cancelFailed) {
          // A transient connection failure leaves the subagent row active so the user can retry.
          return false
        }
      },
      hooks: {
        location: summaryLocation,
        activeSessionId: ctx.sidebarRight.mounted,
        jobs: ctx.get('jobs')?.state ?? EMPTY_JOBS,
        workers: cliWorkersState,
        plan: onActiveSession(planOf, EMPTY_PLAN),
        facts: onActiveSession(factsOf, EMPTY_FACTS),
        agentName: onActiveSession(sessionId => ctx.conversation.agentNames.observe(sessionId), undefined),
        shortcuts: ctx.shortcuts.catalog,
      },
    }),
  }, OverviewLauncher)), 'session-workbench: summary launcher')
}
