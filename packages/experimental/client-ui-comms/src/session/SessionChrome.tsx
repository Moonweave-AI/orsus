/** Session controls for the header and composer footer. */
import { isSpaceViewer } from './SessionApprovalBar.tsx'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { KeyRound } from 'lucide-react'
import {
  Button, IconBranchOutlineMedium, IconCheckOutlineMedium, IconHistoryOutlineRegular, kit, useAnchoredPosition, useDismissOnOutsidePointer,
  IconCopyOutlineRegular, IconGitCompareOutlineRegular, writeClipboard,
  isComposingKey, Skeleton,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {
  ConversationNode, ConversationSnapshot, RunningToolCall,
} from '@moonweaveai/orsus-client-ui-conversation/client'
import { formatReadableSessionTitle, type SessionSummary } from '@moonweaveai/orsus-api-session-controller/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { KindView } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { AllowanceEntity, PersonEntity, SessionEntity } from '../kinds.ts'
import type { SessionContainer, SessionPluginItem } from './container.ts'
import { checkpointFailure } from './checkpoint-failure.ts'
import { FullAccessConfirmation } from './FullAccessConfirmation.tsx'
import { GrantsPopover, type PluginAccessLevel, type UnifiedPermissionMode } from './GrantsPopover.tsx'
import {
  resolveSessionAgent, runWithActionErrorToast, type SessionAgentSelectionStore, type WorkspaceAgentOption,
} from './SessionAgentSeat.tsx'
import type { SessionTranslate } from './translate.ts'
import { WorktreeDialogs, WorktreeRows, worktreeFailure, type WorktreeDialog } from './WorktreeSection.tsx'
import type { WorktreeAction, WorktreeClient, WorktreeResult, WorktreeState } from './worktrees.ts'
import css from './SessionPanel.module.css'

const READ_TOOL_NAMES = new Set([
  'read', 'read_file', 'glob', 'grep', 'workspace_list', 'workspace_get', 'workspace_activity',
  'web_fetch', 'feed_list', 'feed_read', 'mcp_read_resource',
])
const SEARCH_TOOL_NAMES = new Set(['web_search', 'feed_search', 'search'])
const WRITE_TOOL_NAMES = new Set([
  'write', 'write_file', 'edit', 'edit_file', 'workspace_act', 'todo_write', 'present',
])

function toolMotionKind(name: string): 'read' | 'search' | 'write' | 'run' {
  const lower = name.toLowerCase()
  if (READ_TOOL_NAMES.has(lower)) return 'read'
  if (SEARCH_TOOL_NAMES.has(lower)) return 'search'
  if (WRITE_TOOL_NAMES.has(lower)) return 'write'
  return 'run'
}

function assistantTextLength(nodes: readonly ConversationNode[] | undefined): number {
  if (nodes === undefined || nodes.length === 0) return 0
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const node = nodes[i] as { readonly kind?: string; readonly text?: unknown; readonly content?: unknown } | undefined
    if (node === undefined) continue
    if (node.kind === 'assistant' || node.kind === 'assistant-message' || node.kind === 'assistant-text') {
      if (typeof node.text === 'string') return node.text.length
      if (Array.isArray(node.content)) {
        let len = 0
        for (const part of node.content) {
          if (typeof part === 'object' && part !== null && typeof (part as { readonly text?: unknown }).text === 'string') {
            len += (part as { readonly text: string }).text.length
          }
        }
        return len
      }
      return 0
    }
  }
  return 0
}


interface ChatLegacySlice {
  readonly nodes: readonly ConversationNode[]
  readonly runningCalls: readonly RunningToolCall[]
}

interface LineageBranch {
  readonly id: SessionId
  readonly title: string
  readonly isCurrent: boolean
  readonly isMain: boolean
  readonly updatedAt: number
}

function readChatLegacy(snapshot: ConversationSnapshot): ChatLegacySlice | undefined {
  return (snapshot.views.get('chat') as { readonly legacy?: ChatLegacySlice } | undefined)?.legacy
}


function readPermissionPreset(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const current = (value as { readonly currentValue?: unknown }).currentValue
  return typeof current === 'string' && current !== '' ? current : undefined
}


function lineageRootOf(
  byId: Readonly<Record<SessionId, SessionSummary>>,
  start: SessionId,
): SessionId {
  const seen = new Set<SessionId>()
  let cursor = start
  while (!seen.has(cursor)) {
    seen.add(cursor)
    const entry = byId[cursor]
    if (entry === undefined || entry.origin === 'subagent') break
    if (entry.parentId === undefined || byId[entry.parentId] === undefined) break
    cursor = entry.parentId
  }
  return cursor
}

function deriveLineageBranches(
  byId: Readonly<Record<SessionId, SessionSummary>>,
  sessionId: SessionId,
  fallbackTitle: string,
): readonly LineageBranch[] {
  const rootId = lineageRootOf(byId, sessionId)
  const matches: SessionSummary[] = []
  for (const summary of Object.values(byId)) {
    if (summary.origin === 'subagent') continue
    if (summary.id === rootId || lineageRootOf(byId, summary.id) === rootId) {
      matches.push(summary)
    }
  }
  const safeFallback = formatReadableSessionTitle(fallbackTitle, fallbackTitle)
  if (!matches.some(item => item.id === sessionId)) {
    return [{
      id: sessionId,
      title: safeFallback,
      isCurrent: true,
      isMain: true,
      updatedAt: 0,
    }]
  }
  matches.sort((a, b) => {
    if (a.id === rootId) return -1
    if (b.id === rootId) return 1
    return a.updatedAt - b.updatedAt
  })
  return matches.map(item => ({
    id: item.id,
    title: formatReadableSessionTitle(item.displayTitle, safeFallback),
    isCurrent: item.id === sessionId,
    isMain: item.id === rootId,
    updatedAt: item.updatedAt,
  }))
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
}

function escapeAttrValue(value: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/["\\]/gu, '\\$&')
}

function presetToMode(preset: string | undefined): UnifiedPermissionMode | undefined {
  switch (preset) {
    case 'read-only': return 'ask'
    case 'workspace-write':
    case 'auto-review':
    case 'auto': return 'auto'
    case 'danger-full-access': return 'full'
    default: return undefined
  }
}

function modeToPreset(mode: UnifiedPermissionMode): string {
  switch (mode) {
    case 'ask': return 'read-only'
    case 'auto': return 'workspace-write'
    case 'full': return 'danger-full-access'
  }
}

function modeBadgeText(mode: UnifiedPermissionMode, t: SessionTranslate): string {
  switch (mode) {
    case 'ask': return t('modeAsk')
    case 'auto': return t('modeAuto')
    case 'full': return t('modeFull')
  }
}

type EnrichedPerson = PersonEntity & {
  readonly autonomy?: UnifiedPermissionMode | null
  readonly perms?: Readonly<Record<string, PluginAccessLevel>>
}

/** Props of {@link SessionChrome}: the seat's runtime props, container hook selectors, navigation callbacks, and translator. */
export type SessionChromeProps =
  & Pick<PropsRuntime<'conversation.composer.location'>, 'sessionId' | 'useSession' | 'useSessions' | 'useProjection' | 'useConversation'
    | 'projectGit' | 'projectGitUnavailable' | 'refreshProjectGit'>
  & Pick<SessionContainer, 'act'>
  & {
    readonly useSessionStatus?: PropsRuntime<'conversation.composer.location'>['useSessionStatus'] | undefined
    readonly useWorkSessions: <T>(select: (view: KindView<SessionEntity>) => T) => T
    readonly useAllowances: <T>(select: (items: readonly AllowanceEntity[]) => T) => T
    readonly usePeople: <T>(select: (items: readonly PersonEntity[]) => T) => T
    readonly usePlugins?: (<T>(select: (items: readonly SessionPluginItem[]) => T) => T) | undefined
    readonly setSessionPermissionPreset?: ((sessionId: SessionId, preset: string) => Promise<void> | void) | undefined
    readonly openAgentPermissions?: ((agentId: string) => void) | undefined
    readonly openSession?: (sessionId: SessionId) => void
    readonly forkSession?: (sessionId: SessionId) => Promise<void> | void
    /** Show the Session's changes in the right sidebar's Review tab. */
    readonly reviewChanges?: (sessionId: SessionId) => void
    /** Worktree states per Session and the commands that change them; without them the branch menu has no worktree rows. */
    readonly useWorktrees?: (<T>(select: (states: ReadonlyMap<string, WorktreeState>) => T) => T) | undefined
    readonly refreshWorktree?: ((sessionId: string) => void) | undefined
    readonly runWorktree?: WorktreeClient['run'] | undefined
    readonly selection?: SessionAgentSelectionStore
    readonly t: SessionTranslate
  }

/**
 * Find the work session that follows a product Session.
 * @param items - work sessions of the signed-in member.
 * @param sessionId - id of the open product Session.
 * @returns the work session, or undefined when none follows it.
 */
export function workSessionOf(items: readonly SessionEntity[], sessionId: string): SessionEntity | undefined {
  return items.find(item => item.sessionId === sessionId)
}



const EMPTY_SELECTION: ReadonlyMap<string, string> = new Map()
const NOOP_SUBSCRIBE = () => () => {}
const noWorktrees = <T,>(select: (states: ReadonlyMap<string, WorktreeState>) => T): T => select(new Map())

/**
 * Render the conversation-branch and permission controls below the composer.
 * @param props - the open Session id, runtime hooks, workspace-store hooks, actions, and translator.
 * @returns Footer controls and their anchored popovers.
 */
/** Sources that resolve which agent a Session runs as. */
type SessionAgentSources = Pick<SessionChromeProps, 'sessionId' | 'useSession' | 'useWorkSessions' | 'usePeople' | 'selection'>

/**
 * Resolve the work session, its bound agent and the agent's display name for one Session.
 * @param props - Session identity, container selectors and agent selection.
 * @returns the resolved Session agent state shared by the footer seats.
 */
function useSessionAgent(props: SessionAgentSources) {
  const { sessionId, selection } = props
  const isBlank = props.useSession(s => s.blank)
  const view = props.useWorkSessions(value => value)
  const people = props.usePeople(value => value as readonly EnrichedPerson[])
  const selectedOverrides = useSyncExternalStore(
    selection?.subscribe ?? NOOP_SUBSCRIBE,
    selection?.getSnapshot ?? (() => EMPTY_SELECTION),
    selection?.getSnapshot ?? (() => EMPTY_SELECTION),
  )
  const workSession = workSessionOf(view.items, sessionId)
  // With the built-in fallback an agent always resolves.
  const resolvedAgent = resolveSessionAgent(selectedOverrides, sessionId, view.items, people, {
    fallbackToFirst: isBlank || selection === undefined,
    includeBuiltinFallback: true,
  }) as WorkspaceAgentOption
  const agentId = resolvedAgent.builtin === true ? workSession?.agent : resolvedAgent.id
  const { id: motionAgentId, name: agentName } = resolvedAgent
  return { isBlank, workSession, people, selectedOverrides, resolvedAgent, agentId, agentName, motionAgentId }
}

/**
 * Render the composer footer's branch seat and drive the Session's agent binding and avatar activity.
 * @param props - Session sources, container selectors, navigation callbacks and translator.
 * @returns the branch control and its popover.
 */
export function SessionChrome(props: SessionChromeProps): ReactNode {
  const { sessionId, act, openSession, forkSession, reviewChanges, selection, t } = props
  const { isBlank, workSession, selectedOverrides, resolvedAgent, motionAgentId } = useSessionAgent(props)
  const sessionsById = props.useSessions(s => s.byId)
  const liveStatus = props.useSessionStatus?.(s => s.get(sessionId))
  const chatLegacy = props.useConversation(readChatLegacy)
  const [branchOpen, setBranchOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const branchTrigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const position = useAnchoredPosition({
    open: branchOpen, anchorRef: branchTrigger, panelRef: panel,
    side: 'top', align: 'end', gap: 6, margin: 12,
  })
  useDismissOnOutsidePointer(root, branchOpen, () => { setBranchOpen(false) }, panel)
  const positioned = position !== null
  useLayoutEffect(() => {
    if (branchOpen && positioned) panel.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus()
  }, [branchOpen, positioned])
  const closePopover = (): void => {
    setBranchOpen(false)
    branchTrigger.current?.focus()
  }

  const branches = useMemo(
    () => deriveLineageBranches(
      sessionsById,
      sessionId,
      formatReadableSessionTitle(workSession?.title, t('unnamedBranch')),
    ),
    [sessionsById, sessionId, workSession?.title, t],
  )
  const branchCount = Math.max(1, branches.length)
  const worktreeState = (props.useWorktrees ?? noWorktrees)(states => states.get(sessionId))
  const worktreeBranch = worktreeState?.ok === true ? worktreeState.current?.branch : undefined
  const { refreshWorktree, runWorktree } = props
  useEffect(() => { refreshWorktree?.(sessionId) }, [sessionId, refreshWorktree])
  const [worktreeDialog, setWorktreeDialog] = useState<WorktreeDialog>()
  const git = props.projectGit
  // A Session in a worktree works on that checkout's branch, not on the project folder's.
  const projectRef = worktreeBranch
    ?? (git?.repository === true ? (git.detached ? t('detachedHead') : git.branch) : undefined)
  // A detached head has no branch name to copy.
  const copyableBranch = worktreeBranch ?? (git?.repository === true && !git.detached ? git.branch : undefined)
  const projectRefLabel = projectRef === undefined
    ? props.projectGitUnavailable === true ? t('workingBranchUnavailable') : undefined
    : t('workingBranch', { branch: projectRef })

  const push = kit.useLabToast()

  // Eagerly bind the selected/default Resident when a Session opens or is selected so Turn 1
  // already runs with the real Resident binding instead of racing with `isBlank: true -> false`.
  const wasBlankRef = useRef(isBlank)
  const stagedAgentRef = useRef(motionAgentId)
  const eagerBoundRef = useRef<string | null>(null)
  useEffect(() => {
    if (isBlank) {
      stagedAgentRef.current = motionAgentId
      if (
        selection !== undefined
        && workSession === undefined
        && resolvedAgent.builtin !== true
        && selectedOverrides.get(sessionId) === undefined
      ) {
        const key = `${sessionId}:${resolvedAgent.id}`
        if (eagerBoundRef.current !== key) {
          eagerBoundRef.current = key
          void Promise.resolve(selection.stage(sessionId, resolvedAgent.id)).catch(() => undefined)
        }
      }
    } else if (wasBlankRef.current && workSession === undefined && selection !== undefined) {
      const targetId = stagedAgentRef.current
      const key = `${sessionId}:${targetId}`
      if (eagerBoundRef.current !== key) {
        eagerBoundRef.current = key
        void Promise.resolve(selection.stage(sessionId, targetId)).catch(() => undefined)
      }
    }
    wasBlankRef.current = isBlank
  }, [isBlank, motionAgentId, resolvedAgent, selectedOverrides, selection, sessionId, workSession])

  // Drive live open-bot-avatar reactions and rings from real tool calls, token streaming, approvals, and turn completion.
  const isRunning = liveStatus?.running === true || sessionsById[sessionId]?.running === true || workSession?.status === 'running'
  const hasPendingApproval = liveStatus?.pendingInteraction !== undefined || workSession?.status === 'waiting'
  const activeTool = chatLegacy?.runningCalls.at(-1)
  const activeToolKey = activeTool === undefined ? '' : `${activeTool.callId}:${activeTool.name}`
  const tailTextLen = assistantTextLength(chatLegacy?.nodes)
  const lastNodeKind = chatLegacy?.nodes.at(-1)?.kind
  const prevRunningRef = useRef(false)
  const prevApprovalRef = useRef(false)
  const prevToolKeyRef = useRef('')
  const prevTailLenRef = useRef(tailTextLen)

  useEffect(() => {
    const prevRunning = prevRunningRef.current
    const prevApproval = prevApprovalRef.current
    const prevToolKey = prevToolKeyRef.current
    const prevTailLen = prevTailLenRef.current

    if (hasPendingApproval && !prevApproval) {
      kit.emitAgentEvent(motionAgentId, 'approval-asked')
    } else if (!hasPendingApproval && prevApproval && isRunning) {
      kit.emitAgentEvent(motionAgentId, 'approval-answered')
    } else if (activeTool !== undefined && activeToolKey !== prevToolKey) {
      kit.emitAgentEvent(motionAgentId, 'tool-start', { kind: toolMotionKind(activeTool.name) })
    } else if (activeTool === undefined && prevToolKey !== '' && isRunning) {
      kit.emitAgentEvent(motionAgentId, 'tool-end')
    } else if (isRunning && activeTool === undefined && tailTextLen > prevTailLen) {
      kit.emitAgentEvent(motionAgentId, 'token')
    } else if (isRunning && !prevRunning && activeTool === undefined && !hasPendingApproval) {
      kit.setAgentActivity(motionAgentId, 'thinking')
    } else if (!isRunning && prevRunning) {
      if (lastNodeKind === 'turn-error') kit.emitAgentEvent(motionAgentId, 'error')
      else kit.emitAgentEvent(motionAgentId, 'done')
    }

    prevRunningRef.current = isRunning
    prevApprovalRef.current = hasPendingApproval
    prevToolKeyRef.current = activeToolKey
    prevTailLenRef.current = tailTextLen
  }, [activeTool, activeToolKey, hasPendingApproval, isRunning, lastNodeKind, motionAgentId, tailTextLen])

  // Nod attentively toward the composer while the user types into this Session.
  useEffect(() => {
    if (typeof document === 'undefined' || isRunning) return
    let lastPulse = 0
    const selector = `[data-conversation-session="${escapeAttrValue(sessionId)}"] [data-composer-seat]`
    const onType = (event: Event): void => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (target.closest(selector) === null && target.closest('[data-composer-seat]') === null) return
      const now = Date.now()
      if (now - lastPulse < 1400) return
      lastPulse = now
      kit.emitAgentEvent(motionAgentId, 'typed-to')
    }
    document.addEventListener('input', onType, true)
    return () => { document.removeEventListener('input', onType, true) }
  }, [isRunning, motionAgentId, sessionId])

  const createCheckpoint = (session: string): void => {
    act('createCheckpoint', { session }).then((result) => {
      if (result.ok) push({ v: 'success', title: t('checkpointCreated') })
      else push({ v: 'error', title: checkpointFailure('reason' in result ? result.reason : undefined, t) })
    }, () => { push({ v: 'error', title: t('actionFailed') }) })
  }

  const runOrReport = async (action: WorktreeAction): Promise<WorktreeResult> => (
    await runWorktree?.(sessionId, action) ?? { ok: false, code: 'unavailable', detail: '' }
  )
  const removeWorktree = (confirm: boolean): void => {
    void runOrReport({ action: 'remove', confirm }).then((result) => {
      if (result.ok) push({ v: 'success', title: t('worktreeRemoved') })
      else if (result.code === 'needs-confirmation') {
        setWorktreeDialog({ kind: 'confirm', unpushed: result.unpushed ?? 0, ignored: result.ignored ?? [] })
      } else push({ v: 'error', title: worktreeFailure(result, t) })
    })
  }
  const leaveWorktree = (): void => {
    void runOrReport({ action: 'leave' }).then((result) => {
      if (!result.ok) push({ v: 'error', title: worktreeFailure(result, t) })
    })
  }

  // Outside every project there is no Git branch to name, so the seat shows only once the conversation itself has branches.
  if (props.refreshProjectGit === undefined && projectRef === undefined && branches.length < 2) return null

  return (
    <div className={css.chrome} ref={root} data-session-seat="branch">
      <Button size="sm" variant="ghost"
        ref={branchTrigger}
        className={css.branchChip}
        aria-label={projectRef === undefined ? t('branches') : t('branchSeat', { branch: projectRef })}
        aria-description={projectRefLabel}
        title={projectRefLabel}
        aria-haspopup="dialog"
        aria-expanded={branchOpen}
        onClick={() => {
          if (!branchOpen) {
            props.refreshProjectGit?.()
            refreshWorktree?.(sessionId)
          }
          setBranchOpen(open => !open)
        }}
      >
        <IconBranchOutlineMedium size={14} />
        <span className={css.branchLabel}>{projectRef ?? t('branch')}</span>
        {projectRef === undefined && <span className={css.branchCount}>{branchCount}</span>}
      </Button>
      {branchOpen && createPortal(
        <div
          ref={panel}
          style={position ?? { visibility: 'hidden' }}
          className={`${css.chromePop} ${css.branchPop}`}
          role="dialog"
          aria-label={t('branches')}
          onKeyDown={(event) => { if (event.key === 'Escape' && !isComposingKey(event)) closePopover() }}
        >
          {projectRefLabel !== undefined && <div className={css.menuLabel}>{projectRefLabel}</div>}
          {(copyableBranch !== undefined || reviewChanges !== undefined) && (
            <>
              {copyableBranch !== undefined && <div className={css.branchAction}>
                <button type="button" className={css.branchActionBtn} onClick={() => {
                  void writeClipboard(copyableBranch).then((copied) => {
                    push(copied ? { v: 'success', title: t('branchNameCopied') } : { v: 'error', title: t('branchNameCopyFailed') })
                  })
                  closePopover()
                }}>
                  <IconCopyOutlineRegular size={14} aria-hidden="true" />
                  <span>{t('copyBranchName')}</span>
                </button>
              </div>}
              {reviewChanges !== undefined && <div className={css.branchAction}>
                <button type="button" className={css.branchActionBtn} onClick={() => {
                  reviewChanges(sessionId)
                  closePopover()
                }}>
                  <IconGitCompareOutlineRegular size={14} aria-hidden="true" />
                  <span>{t('reviewChanges')}</span>
                </button>
              </div>}
              <div className={css.sep} />
            </>
          )}
          <div className={css.menuLabel}>{t('branchesOfSession')}</div>
          {branches.map(branch => (
            <div className={css.row} key={branch.id} data-lineage-branch={branch.id}>
              {branch.isCurrent ? <IconCheckOutlineMedium size={14} /> : <IconBranchOutlineMedium size={14} />}
              <span className={css.grow}>
                <span className={css.rowTitle}>{branch.title}</span>
                <span className={css.caption}>
                  {branch.isCurrent
                    ? (branch.isMain ? t('currentMainLine') : t('current'))
                    : (branch.updatedAt > 0 ? clock(branch.updatedAt) : '')}
                </span>
              </span>
              {!branch.isCurrent && openSession !== undefined && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    openSession(branch.id)
                    closePopover()
                  }}
                >
                  {t('switchBranch')}
                </Button>
              )}
            </div>
          ))}
          <div className={css.sep} />
          <div className={css.branchAction}>
            <button
              type="button"
              className={css.branchActionBtn}
              disabled={forkSession === undefined || isBlank}
              onClick={() => {
                void forkSession?.(sessionId)
                closePopover()
              }}
            >
              <IconBranchOutlineMedium size={14} />
              <span>{t('branchFromLatest')}</span>
            </button>
          </div>
          {workSession !== undefined && (
            <>
              <div className={css.sep} />
              <div className={css.branchAction}>
                <button type="button" className={css.branchActionBtn}
                  onClick={() => {
                    createCheckpoint(workSession.id)
                    closePopover()
                  }}>
                  <IconHistoryOutlineRegular size={14} aria-hidden="true" />
                  <span>{t('createCheckpoint')}</span>
                </button>
              </div>
            </>
          )}
          <WorktreeRows state={worktreeState} busy={isRunning} t={t}
            onOpen={() => { setWorktreeDialog({ kind: 'open' }); closePopover() }}
            onLeave={() => { leaveWorktree(); closePopover() }}
            onRemove={() => { removeWorktree(false); closePopover() }} />
          <div className={css.note}>{t('deletingMainKeepsBranches')}</div>
        </div>,
        document.body,
      )}
      <WorktreeDialogs dialog={worktreeDialog} state={worktreeState} t={t} run={runOrReport} remove={removeWorktree}
        onClose={() => { setWorktreeDialog(undefined) }} />
    </div>
  )
}

/** Props of {@link SessionPermissionSeat}: Session sources, agent selection, permission callbacks and translator. */
export type SessionPermissionSeatProps =
  & Pick<SessionChromeProps, 'sessionId' | 'useSession' | 'useProjection' | 'useWorkSessions' | 'useAllowances' | 'usePeople'
    | 'act' | 'setSessionPermissionPreset' | 'openAgentPermissions' | 'selection' | 't'>
  & { readonly locked?: boolean }

/**
 * Render the Session's single permission mode selector with its grants popover and Full access confirmation.
 * Raising the mode to Full access asks for confirmation first; cancelling keeps the previous mode.
 * @param props - Session sources, agent selection, permission callbacks and translator.
 * @returns the permission chip and any popover or confirmation it opens.
 */
export function SessionPermissionSeat(props: SessionPermissionSeatProps): ReactNode {
  const { sessionId, act, setSessionPermissionPreset, openAgentPermissions, t } = props
  const { people, agentId, agentName } = useSessionAgent(props)
  const permissionsRaw = props.useProjection('permissions')
  const allowances = props.useAllowances(value => value)
  const [open, setOpen] = useState(false)
  const [confirmingFullAccess, setConfirmingFullAccess] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const position = useAnchoredPosition({ open, anchorRef: trigger, panelRef: panel, side: 'top', align: 'end', gap: 4, margin: 8 })
  useDismissOnOutsidePointer(root, open, () => { setOpen(false) }, panel)
  const positioned = position !== null
  useLayoutEffect(() => {
    if (open && positioned) panel.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus()
  }, [open, positioned])
  const closePopover = (): void => {
    setOpen(false)
    trigger.current?.focus()
  }
  const push = kit.useLabToast()
  const run = (name: string, input: Parameters<SessionContainer['act']>[1]): void => {
    runWithActionErrorToast(act(name, input), push, t('actionFailed'))
  }
  const boundPerson = agentId === undefined ? undefined : people.find(person => person.id === agentId)
  const preset = readPermissionPreset(permissionsRaw)
  const agentMode = boundPerson?.autonomy === 'ask' || boundPerson?.autonomy === 'full' ? boundPerson.autonomy : 'auto'
  // A Session that has its own mode names none until that mode has arrived: the agent's could be stricter than the real one.
  const loading = preset === undefined && setSessionPermissionPreset !== undefined
  // Sandbox and approval settings that match no mode are named as such, never as one of the three modes.
  const mode: UnifiedPermissionMode | undefined = loading ? undefined : preset === undefined ? agentMode : presetToMode(preset)
  const modeName = mode !== undefined ? modeBadgeText(mode, t) : t(loading ? 'modeLoading' : 'modeCustom')
  const activeAllowances = agentId === undefined ? [] : allowances.filter(allowance => allowance.agent === agentId && allowance.status === 'active')
  const applyMode = (next: UnifiedPermissionMode): void => {
    if (setSessionPermissionPreset !== undefined) {
      void Promise.resolve(setSessionPermissionPreset(sessionId, modeToPreset(next))).catch(() => {
        push({ v: 'error', title: t('actionFailed') })
      })
    }
    if (agentId !== undefined) {
      run('setAutonomy', { agent: agentId, autonomy: next })
    }
  }
  const selectMode = (next: UnifiedPermissionMode): void => {
    closePopover()
    // The shown mode can be one update behind the Session, so a safer choice is applied even when it is already shown.
    if (next !== 'full') applyMode(next)
    else if (mode !== 'full') setConfirmingFullAccess(true)
  }

  return (
    <div className={css.chrome} ref={root} data-session-seat="permission">
      <Button size="sm" variant="ghost"
        ref={trigger}
        className={css.permChip}
        aria-label={t('accessModeCurrent', { name: modeName })}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={props.locked === true}
        onClick={() => { setOpen(current => !current) }}
      >
        <KeyRound size={14} aria-hidden="true" />
        {loading
          ? <><Skeleton width={72} height={12} /><span className={css.srOnly}>{modeName}</span></>
          : <span className={css.permModeBadge} data-mode={mode}>{modeName}</span>}
      </Button>
      {open && createPortal(
        <div ref={panel} className={`${css.chromePop} ${css.permPop}`} style={position ?? { visibility: 'hidden' }}>
          <GrantsPopover
            agentName={agentName}
            allowances={activeAllowances}
            now={Date.now()}
            viewer={isSpaceViewer(people)}
            t={t}
            permissionMode={mode}
            onSelectMode={selectMode}
            onOpenAgentProfile={
              agentId === undefined || openAgentPermissions === undefined
                ? undefined
                : () => { openAgentPermissions(agentId) }
            }
            // The mode view lists no allowance, so nothing in it revokes or grants one.
            onRevoke={closePopover}
            onGrant={closePopover}
            onClose={closePopover}
          />
        </div>,
        document.body,
      )}
      {confirmingFullAccess && (
        <FullAccessConfirmation
          scope={agentId === undefined ? { kind: 'session' } : { kind: 'agent', agentName, session: setSessionPermissionPreset !== undefined }}
          t={t}
          onCancel={() => { setConfirmingFullAccess(false) }}
          onConfirm={() => {
            setConfirmingFullAccess(false)
            applyMode('full')
          }}
        />
      )}
    </div>
  )
}
