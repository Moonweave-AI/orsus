/**
 * Client plugin for the Session right-sidebar workbench.
 * Registers the Antigravity-style `Start` guide replacement (`sidebar.right.tab.guide`),
 * `Review`, `Open File`, and `Side Question` tab types, and the Document Preview `Edit` action.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/client
 */

import type { Context } from '@moonweaveai/cordis'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { JobsSnapshot } from '@moonweaveai/orsus-api-job-controller/client'
import type {} from '@moonweaveai/orsus-api-job-controller/client'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type {} from '@moonweaveai/orsus-api-session-controller/client'
import type {} from '@moonweaveai/orsus-api-workspace-controller/client'
import type {} from '@moonweaveai/orsus-api-workspace-files/client'
import type {} from '@moonweaveai/orsus-api-workspace-files/remote'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type { ShortcutCommandId } from '@moonweaveai/orsus-client-shortcuts/client'
import type {} from '@moonweaveai/orsus-client-shortcuts/client'
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-session/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-documentpreview/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type {} from '@moonweaveai/orsus-client-ui-workspace/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { en, NS, zh, type WorkbenchLocaleKey } from './locales.ts'
import { EnvironmentContext } from './EnvironmentContext.tsx'
import { OverviewLauncher, type OverviewLauncherInjected } from './OverviewLauncher.tsx'
import { ReviewTab, ReviewTabTitle, type ReviewTabInjected } from './ReviewTab.tsx'
import { SideChatConversationPanel, SideChatTab, SideChatTitle, type SideChatInjected } from './SideChatTab.tsx'
import { StartGuide, type StartGuideInjected } from './StartGuide.tsx'
import {
  EditDocumentAction,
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
export { OverviewLauncher, type OverviewLauncherInjected, type OverviewLauncherProps, type OverviewSubagentEntry } from './OverviewLauncher.tsx'
export { buildSplitRows, ReviewTab, ReviewTabTitle, type ReviewTabInjected, type ReviewTabProps } from './ReviewTab.tsx'
export {
  FixedSideChatView,
  SideChatConversationPanel,
  SideChatTab,
  SideChatTitle,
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
} from './WorkspaceFilesTab.tsx'

/** Tab implementation id for Git Review. */
export const REVIEW_TAB_ID = '@moonweaveai/orsus-experimental-client-ui-session-workbench/review'
/** Tab implementation id for Workspace Files editor. */
export const FILES_TAB_ID = '@moonweaveai/orsus-experimental-client-ui-session-workbench/files'
/** Tab implementation id for parallel Side Question chat. */
export const SIDE_CHAT_TAB_ID = '@moonweaveai/orsus-experimental-client-ui-session-workbench/side-chat'

/** Tab kind of the Terminal tab that the environment line is drawn above. */
const TERMINAL_TAB_KIND = 'terminal'
const CUSTOMIZE_PANEL = 'customize' as MainPanelId
const EMPTY_JOBS: ObservableSnapshot<JobsSnapshot> = createSnapshotStore<JobsSnapshot>({ rows: {}, observed: {} })

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Session right-sidebar workbench copy. */
    sessionWorkbench: WorkbenchLocaleKey
  }

  interface SlotMap {
    /** Embedded Conversation hosted inside a Side Question tab. */
    'workbench.sidechat.conversation': { kind: 'single'; scope: 'session' }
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
    priority: 'extension',
    title: () => t('tab.review'),
    guide: [{
      id: 'review',
      order: 5,
      title: () => t('guide.review.title'),
      description: () => t('guide.review.description'),
    }],
  }), 'session-workbench: review tab type')

  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: FILES_TAB_ID,
    kind: 'files',
    priority: 'extension',
    title: () => t('tab.files'),
    guide: [{
      id: 'files',
      order: 10,
      title: () => t('guide.files.title'),
      description: () => t('guide.files.description'),
    }],
  }), 'session-workbench: files tab type')

  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: SIDE_CHAT_TAB_ID,
    kind: 'side-chat',
    multiple: true,
    keepMounted: true,
    priority: 'extension',
    title: () => t('tab.sideChat'),
    guide: [{
      id: 'side-chat',
      order: 40,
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
      openPlugins: () => { ctx.layout.selectPanel(CUSTOMIZE_PANEL) },
      focusTab: (sessionId, tabId) => { ctx.sidebarRight.focusIn(sessionId, tabId) },
      openSubagent: (address) => { ctx.uiWorkspace.openSession(address) },
      hooks: {
        openTabs: ctx.sidebarRight.openTabs,
        jobs: ctx.get('jobs')?.state ?? EMPTY_JOBS,
      },
    }),
  }, StartGuide)), 'session-workbench: start guide')

  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: REVIEW_TAB_ID,
    locale: NS,
    inject: (): ReviewTabInjected => ({
      sendToChat: async (sessionId, text) => {
        const binding = ctx.sessions.binding(sessionId)
        if (binding !== undefined) {
          await binding.ctx.conversation.send(text)
        } else {
          await ctx.conversation.send(text)
        }
      },
      insertIntoDraft: (sessionId, text) => {
        const binding = ctx.sessions.binding(sessionId)
        if (binding === undefined) return
        const input = ctx.conversation.input.for(binding.ctx)
        input.setDraft(text)
        input.focus()
      },
    }),
  }, ReviewTab)), 'session-workbench: review body')

  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title',
    key: REVIEW_TAB_ID,
    locale: NS,
  }, ReviewTabTitle)), 'session-workbench: review title')

  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: FILES_TAB_ID,
    locale: NS,
    inject: (): WorkspaceFilesInjected => ({
      listDirectory: async (sessionId, path, signal) => {
        const res = await workspaceFiles.list(sessionId, path, signal)
        if (!res.ok) throw new Error(res.error.message)
        return res.value
      },
      readFileText: async (sessionId, path, signal) => {
        const res = await workspaceFiles.read(sessionId, path, {}, signal)
        if (!res.ok) throw new Error(res.error.message)
        return res.value
      },
      writeFile: async (sessionId, path, content, options, signal) => {
        const res = await workspaceFiles.writeFile(sessionId, path, content, { ...options, sessionId }, signal)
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
        if (!res.ok) throw new Error(res.error.message)
        return res.value
      },
      deleteEntry: async (sessionId, path, recursive, signal) => {
        const res = await workspaceFiles.deleteEntry(sessionId, path, { recursive, sessionId }, signal)
        if (!res.ok) throw new Error(res.error.message)
        return res.value
      },
      uploadBytes: async (sessionId, path, base64, signal) => {
        const res = await workspaceFiles.uploadBytes(sessionId, path, { base64, sessionId }, signal)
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
    children: { 'workbench.sidechat.conversation': { kind: 'single', scope: 'session' } },
    inject: (): SideChatInjected => ({
      openParallelSession: async (parentSessionId, signal) => {
        const allWorkspaces = ctx.workspaces.list.getSnapshot().items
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
        const childId = await ctx.sessions.create(workspaceId === undefined ? {} : { workspaceId })
        return ctx.sessions.retain(childId, { source: 'workbenchSideChat', signal })
      },
      openInMainView: (childSessionId) => {
        ctx.layout.selectPanel(null)
        ctx.uiWorkspace.openSession(childSessionId)
      },
    }),
  }, SideChatTab)), 'session-workbench: side-chat body')

  ctx.effect(() => ctx.slots.inject('workbench.sidechat.conversation', () => ctx.slots.register({
    name: 'workbench.sidechat.conversation',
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

  const overviewOpen = createSnapshotStore<boolean>(false)

  ctx.effect(() => ctx.shortcuts.register({
    id: 'sidebar.overview.toggle' as ShortcutCommandId,
    label: () => t('overview.toggle'),
    aliases: ['overview', 'overview panel', 'workbench'],
    defaults: {
      'desktop:macos': { code: 'KeyO', modifiers: ['primary', 'shift'] },
      'desktop:windows': { code: 'KeyO', modifiers: ['primary', 'shift'] },
      'desktop:linux': { code: 'KeyO', modifiers: ['primary', 'shift'] },
      'web:macos': { code: 'KeyO', modifiers: ['primary', 'alt', 'shift'] },
      'web:windows': { code: 'KeyO', modifiers: ['primary', 'alt', 'shift'] },
    },
    regions: ['page', 'editable', 'terminal'],
    modals: [],
    resolve: () => ({
      status: 'handled',
      run: () => { overviewOpen.set(!overviewOpen.getSnapshot()) },
    }),
  }), 'session-workbench: overview shortcut')

  ctx.effect(() => ctx.slots.inject('sidebar.right.chrome.leading', () => ctx.slots.register({
    name: 'sidebar.right.chrome.leading',
    id: 'workbench.overview',
    locale: NS,
    inject: (): OverviewLauncherInjected => ({
      setOpen: (next) => { overviewOpen.set(next) },
      openWorkbenchTab: async (kind) => {
        if (ctx.sidebarRight.mounted.getSnapshot() !== undefined) {
          ctx.sidebarRight.openTab(kind)
          return
        }
        const sessionId = await ctx.sidebarRight.resolveOrCreateSession()
        ctx.uiWorkspace.openSession(sessionId)
        await new Promise<void>((resolve) => {
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { resolve() })
          else setTimeout(resolve, 0)
        })
        ctx.sidebarRight.openTabIn(sessionId, kind)
      },
      openPlugins: () => { ctx.layout.selectPanel(CUSTOMIZE_PANEL) },
      focusTab: (sessionId, tabId) => { ctx.sidebarRight.focusIn(sessionId, tabId) },
      openSubagent: (address) => { ctx.uiWorkspace.openSession(address) },
      hooks: {
        open: overviewOpen,
        activeSessionId: ctx.sidebarRight.mounted,
        openTabs: ctx.sidebarRight.openTabs,
        jobs: ctx.get('jobs')?.state ?? EMPTY_JOBS,
        shortcuts: ctx.shortcuts.catalog,
      },
    }),
  }, OverviewLauncher)), 'session-workbench: overview chrome launcher')
}
