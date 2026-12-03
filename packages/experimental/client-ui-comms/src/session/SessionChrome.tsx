/** Header seat of the Session chrome: Plan/Output floating panels and distinct Grants and Branches popovers. */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconChecklistOutlineRegular, lab, useDismissOnOutsidePointer } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type {
  ConversationNode, ConversationSnapshot, RunningToolCall, ToolResultNode,
} from '@moonweaveai/dsh-client-ui-conversation/client'
import type { SessionSummary } from '@moonweaveai/dsh-api-session-controller/client'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import type { KindView } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import type { AllowanceEntity, CheckpointEntity, PersonEntity, SessionEntity } from '../kinds.ts'
import type { SessionContainer, SessionPluginItem } from './container.ts'
import { CheckpointList } from './CheckpointList.tsx'
import { GrantsPopover, type PluginAccessLevel, type UnifiedPermissionMode } from './GrantsPopover.tsx'
import { BUILTIN_SESSION_AGENT_ID, resolveSessionAgent, type SessionAgentSelectionStore } from './SessionAgentSeat.tsx'
import type { SessionTranslate } from './translate.ts'
import css from './SessionPanel.module.css'

const MAX_OUTPUT_LINES = 200
const SHELL_TOOL_NAMES = new Set(['bash', 'pwsh'])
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

function TerminalGlyph({ size = 16 }: { readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="4 17 10 11 4 5" />
      <line x1="12" x2="20" y1="19" y2="19" />
    </svg>
  )
}

function KeyRound({ size = 15 }: { readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" />
      <circle cx="16.5" cy="7.5" r=".5" fill="currentColor" />
    </svg>
  )
}

function GitBranch({ size = 12 }: { readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="6" x2="6" y1="3" y2="15" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M18 9a9 9 0 0 1-9 9" />
    </svg>
  )
}

function ChevronDown({ size = 12 }: { readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  )
}

function CheckGlyph({ size = 14 }: { readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  )
}

function CopyGlyph({ size = 13 }: { readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </svg>
  )
}

interface PlanStep {
  readonly content: string
  readonly status: 'pending' | 'in_progress' | 'completed'
}

interface ChatLegacySlice {
  readonly nodes: readonly ConversationNode[]
  readonly runningCalls: readonly RunningToolCall[]
}

interface LatestOutput {
  readonly status: 'running' | 'done' | 'failed'
  readonly command: string
  readonly text: string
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

function parsePlanSteps(value: unknown): readonly PlanStep[] {
  if (!Array.isArray(value)) return []
  const steps: PlanStep[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue
    const candidate = item as { readonly content?: unknown; readonly status?: unknown }
    if (typeof candidate.content !== 'string' || candidate.content.trim() === '') continue
    const status = candidate.status === 'completed' || candidate.status === 'in_progress'
      ? candidate.status
      : 'pending'
    steps.push({ content: candidate.content, status })
  }
  return steps
}

function readPermissionPreset(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const current = (value as { readonly currentValue?: unknown }).currentValue
  return typeof current === 'string' && current !== '' ? current : undefined
}

function presetDisplayLabel(preset: string, t: SessionTranslate): string {
  switch (preset) {
    case 'read-only': return t('presetReadOnly')
    case 'workspace-write': return t('presetWorkspaceWrite')
    case 'danger-full-access': return t('presetFullAccess')
    case 'auto-review': return t('presetAutoReview')
    default: return preset
  }
}

function commandOfCall(call: ToolResultNode | RunningToolCall): string {
  const fromArgs = typeof (call.args as typeof call.args | undefined)?.text === 'function' ? call.args.text('command') : undefined
  if (fromArgs !== undefined && fromArgs.trim() !== '') return fromArgs.trim()
  if ('call' in call && call.call !== null) {
    try {
      const parsed = JSON.parse(call.call.argsRaw) as { readonly command?: unknown }
      if (typeof parsed.command === 'string' && parsed.command.trim() !== '') return parsed.command.trim()
    } catch {
      // Malformed or partial JSON falls back to the tool name.
    }
  }
  return call.name || 'tool'
}

function textOfToolResult(node: ToolResultNode): string {
  const parts: string[] = []
  for (const block of node.content) {
    if (block.type === 'text' && block.text !== '') parts.push(block.text)
  }
  return parts.join('\n')
}

function tailLines(text: string): string {
  const lines = text.split(/\r?\n/u)
  return lines.length > MAX_OUTPUT_LINES ? lines.slice(-MAX_OUTPUT_LINES).join('\n') : text
}

function deriveLatestOutput(slice: ChatLegacySlice | undefined): LatestOutput | null {
  if (slice === undefined) return null
  for (let i = slice.runningCalls.length - 1; i >= 0; i -= 1) {
    const running = slice.runningCalls[i]
    if (running !== undefined && SHELL_TOOL_NAMES.has(running.name)) {
      return { status: 'running', command: commandOfCall(running), text: '' }
    }
  }
  let fallbackResult: LatestOutput | null = null
  for (let i = slice.nodes.length - 1; i >= 0; i -= 1) {
    const node = slice.nodes[i]
    if (node === undefined || node.kind !== 'tool-result') continue
    const text = tailLines(textOfToolResult(node))
    const entry: LatestOutput = {
      status: node.isError ? 'failed' : 'done',
      command: commandOfCall(node),
      text,
    }
    if (SHELL_TOOL_NAMES.has(node.name)) return entry
    if (fallbackResult === null && text !== '') fallbackResult = entry
  }
  if (fallbackResult !== null) return fallbackResult
  const lastRunning = slice.runningCalls.at(-1)
  if (lastRunning !== undefined) {
    return { status: 'running', command: commandOfCall(lastRunning), text: '' }
  }
  return null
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
  if (!matches.some(item => item.id === sessionId)) {
    return [{
      id: sessionId,
      title: fallbackTitle,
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
    title: item.displayTitle || item.id,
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
  & Pick<PropsRuntime<'conversation.session.header.utilities'>, 'sessionId' | 'useSession' | 'useSessions' | 'useProjection' | 'useConversation'>
  & Pick<SessionContainer, 'act'>
  & {
    readonly useSessionStatus?: PropsRuntime<'conversation.session.header.utilities'>['useSessionStatus'] | undefined
    readonly useWorkSessions: <T>(select: (view: KindView<SessionEntity>) => T) => T
    readonly useCheckpoints: <T>(select: (items: readonly CheckpointEntity[]) => T) => T
    readonly useAllowances: <T>(select: (items: readonly AllowanceEntity[]) => T) => T
    readonly usePeople: <T>(select: (items: readonly PersonEntity[]) => T) => T
    readonly usePlugins?: (<T>(select: (items: readonly SessionPluginItem[]) => T) => T) | undefined
    readonly setSessionPermissionPreset?: ((sessionId: SessionId, preset: string) => Promise<void> | void) | undefined
    readonly openAgentPermissions?: ((agentId: string) => void) | undefined
    readonly openSession?: (sessionId: SessionId) => void
    readonly forkSession?: (sessionId: SessionId) => Promise<void> | void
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

function PlanFloatBody({ steps, t }: { readonly steps: readonly PlanStep[]; readonly t: SessionTranslate }): ReactNode {
  if (steps.length === 0) return <div className={css.floatEmpty}>{t('noPlanYet')}</div>
  const doneCount = steps.filter(step => step.status === 'completed').length
  const percent = Math.round((doneCount / steps.length) * 100)
  return (
    <div className={css.planBody}>
      <div
        className={css.planBar}
        role="progressbar"
        aria-label={t('planProgress', { done: doneCount, total: steps.length })}
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <i className={css.planBarFill} style={{ width: `${percent}%` }} />
      </div>
      {steps.map((step, index) => (
        <div className={css.planStep} data-s={step.status} key={`${step.content}-${index}`}>
          <span className={css.planStepIcon}>
            {step.status === 'completed'
              ? <span className={css.planCheck}><CheckGlyph size={14} /></span>
              : step.status === 'in_progress'
                ? <span className={css.planDot} />
                : <span className={css.planCirc} />}
          </span>
          <span className={css.planStepTitle}>{step.content}</span>
        </div>
      ))}
    </div>
  )
}

function OutputFloatBody({ output, t }: { readonly output: LatestOutput | null; readonly t: SessionTranslate }): ReactNode {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => { setCopied(false) }, 1500)
    return () => { window.clearTimeout(timer) }
  }, [copied])
  if (output === null) return <div className={css.floatEmpty}>{t('noOutputYet')}</div>
  const badgeTone = output.status === 'failed' ? 'danger' : output.status === 'running' ? 'info' : 'success'
  const badgeLabel = output.status === 'failed' ? t('failed') : output.status === 'running' ? t('running') : t('done')
  const copy = (): void => {
    const payload = output.text !== '' ? output.text : output.command
    const clipboard = typeof navigator === 'undefined' ? undefined : (navigator as { readonly clipboard?: Clipboard }).clipboard
    if (clipboard !== undefined) {
      void clipboard.writeText(payload).catch(() => undefined)
    }
    setCopied(true)
  }
  return (
    <div className={css.outBody}>
      <div className={css.outBar}>
        <lab.Button size="xs" v="ghost" icon={CopyGlyph} onClick={copy}>
          {copied ? t('copied') : t('copy')}
        </lab.Button>
        <span className={css.grow} />
        <span className={css.caption}>{t('last200Lines')}</span>
      </div>
      <div className={css.outMeta}>
        <lab.Badge v={badgeTone}>{badgeLabel}</lab.Badge>
        <span className={css.outCmd} title={output.command}>{output.command}</span>
      </div>
      <pre className={css.outPre}>{output.text !== '' ? output.text : output.command}</pre>
    </div>
  )
}

const EMPTY_SELECTION: ReadonlyMap<string, string> = new Map()
const NOOP_SUBSCRIBE = () => () => {}

/**
 * Render the header controls of the Session chrome: Plan/Output floating toggles on non-blank sessions,
 * plus distinct Grants and Branches popovers available on both empty and active sessions.
 * @param props - the open Session id, runtime hooks, workspace-store hooks, actions, and translator.
 * @returns the header controls and their popovers/floating panels.
 */
export function SessionChrome(props: SessionChromeProps): ReactNode {
  const { sessionId, act, openSession, forkSession, setSessionPermissionPreset, openAgentPermissions, selection, t } = props
  const isBlank = props.useSession(s => s.blank)
  const sessionsById = props.useSessions(s => s.byId)
  const liveStatus = props.useSessionStatus?.(s => s.get(sessionId))
  const todosRaw = props.useProjection('todos')
  const permissionsRaw = props.useProjection('permissions')
  const chatLegacy = props.useConversation(readChatLegacy)
  const view = props.useWorkSessions(value => value)
  const checkpoints = props.useCheckpoints(value => value)
  const allowances = props.useAllowances(value => value)
  const people = props.usePeople(value => value as readonly EnrichedPerson[])
  const plugins = props.usePlugins === undefined ? [] : props.usePlugins(value => value)
  const selectedOverrides = useSyncExternalStore(
    selection?.subscribe ?? NOOP_SUBSCRIBE,
    selection?.getSnapshot ?? (() => EMPTY_SELECTION),
    selection?.getSnapshot ?? (() => EMPTY_SELECTION),
  )
  const [openPopover, setOpenPopover] = useState<'grants' | 'branch' | null>(null)
  const [floats, setFloats] = useState<readonly ('plan' | 'output')[]>([])
  const root = useRef<HTMLDivElement>(null)
  useDismissOnOutsidePointer(root, openPopover !== null, (next) => { if (!next) setOpenPopover(null) })

  const workSession = workSessionOf(view.items, sessionId)
  const planSteps = useMemo(() => parsePlanSteps(todosRaw), [todosRaw])
  const latestOutput = useMemo(() => deriveLatestOutput(chatLegacy), [chatLegacy])
  const permissionPreset = readPermissionPreset(permissionsRaw)
  const branches = useMemo(
    () => deriveLineageBranches(sessionsById, sessionId, workSession?.title ?? t('current')),
    [sessionsById, sessionId, workSession?.title, t],
  )
  const branchCount = Math.max(1, branches.length)

  const push = lab.useLabToast()
  const nameOf = (id: string): string => people.find(person => person.id === id)?.name ?? id
  const resolvedAgent = resolveSessionAgent(selectedOverrides, sessionId, view.items, people)
  const agentId = resolvedAgent?.builtin === true ? workSession?.agent : (resolvedAgent?.id ?? workSession?.agent)
  const boundPerson = agentId === undefined ? undefined : people.find(person => person.id === agentId)
  const unifiedMode: UnifiedPermissionMode = presetToMode(permissionPreset)
    ?? (boundPerson?.autonomy === 'ask' || boundPerson?.autonomy === 'auto' || boundPerson?.autonomy === 'full'
      ? boundPerson.autonomy
      : 'auto')
  const agentPerms = boundPerson?.perms
  const motionAgentId = resolvedAgent?.id ?? workSession?.agent ?? BUILTIN_SESSION_AGENT_ID
  const agentName = resolvedAgent?.name ?? (agentId === undefined ? t('agent') : nameOf(agentId))
  const activeAllowances = agentId === undefined ? [] : allowances.filter(allowance => allowance.agent === agentId && allowance.status === 'active')
  const workCheckpoints = workSession === undefined
    ? []
    : checkpoints.filter(checkpoint => checkpoint.session === workSession.id)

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
        && resolvedAgent !== undefined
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
      lab.emitAgentEvent(motionAgentId, 'approval-asked')
    } else if (!hasPendingApproval && prevApproval && isRunning) {
      lab.emitAgentEvent(motionAgentId, 'approval-answered')
    } else if (activeTool !== undefined && activeToolKey !== prevToolKey) {
      lab.emitAgentEvent(motionAgentId, 'tool-start', { kind: toolMotionKind(activeTool.name) })
    } else if (activeTool === undefined && prevToolKey !== '' && isRunning) {
      lab.emitAgentEvent(motionAgentId, 'tool-end')
    } else if (isRunning && activeTool === undefined && tailTextLen > prevTailLen) {
      lab.emitAgentEvent(motionAgentId, 'token')
    } else if (isRunning && !prevRunning && activeTool === undefined && !hasPendingApproval) {
      lab.setAgentActivity(motionAgentId, 'thinking')
    } else if (!isRunning && prevRunning) {
      if (lastNodeKind === 'turn-error') lab.emitAgentEvent(motionAgentId, 'error')
      else lab.emitAgentEvent(motionAgentId, 'done')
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
      lab.emitAgentEvent(motionAgentId, 'typed-to')
    }
    document.addEventListener('input', onType, true)
    return () => { document.removeEventListener('input', onType, true) }
  }, [isRunning, motionAgentId, sessionId])

  const run = (name: string, input: Parameters<SessionContainer['act']>[1]): void => {
    void Promise.resolve(act(name, input)).then((result) => {
      if (!result.ok) {
        const msg = 'reason' in result && typeof result.reason.params?.['message'] === 'string' && result.reason.params['message'].trim() !== ''
          ? result.reason.params['message']
          : t('actionFailed')
        push({ v: 'error', title: msg })
      }
    }).catch(() => {
      push({ v: 'error', title: t('actionFailed') })
    })
  }
  const toggleFloat = (kind: 'plan' | 'output'): void => {
    setFloats(current => current.includes(kind) ? current.filter(item => item !== kind) : [...current, kind])
  }
  const togglePopover = (kind: 'grants' | 'branch'): void => {
    setOpenPopover(current => current === kind ? null : kind)
  }

  const contentHost = typeof document === 'undefined'
    ? null
    : document.querySelector(`[data-conversation-content][data-conversation-session="${escapeAttrValue(sessionId)}"]`)
      ?? document.querySelector('[data-conversation-content]')

  const floatLayer = floats.length > 0 ? (
    <div className={contentHost !== null ? css.floatHost : css.floatHostFallback}>
      <lab.FloatLayer>
        {floats.includes('plan') && (
          <lab.FloatingPanel
            id="ss-plan"
            title={t('plan')}
            icon={IconChecklistOutlineRegular}
            defaultCorner="br"
            defaultCollapsed={false}
            height={330}
            onClose={() => { toggleFloat('plan') }}
          >
            <PlanFloatBody steps={planSteps} t={t} />
          </lab.FloatingPanel>
        )}
        {floats.includes('output') && (
          <lab.FloatingPanel
            id="ss-output"
            title={t('output')}
            icon={TerminalGlyph}
            defaultCorner="bl"
            defaultCollapsed={false}
            width={380}
            height={300}
            onClose={() => { toggleFloat('output') }}
          >
            <OutputFloatBody output={latestOutput} t={t} />
          </lab.FloatingPanel>
        )}
      </lab.FloatLayer>
    </div>
  ) : null

  return (
    <div className={css.chrome} ref={root}>
      {!isBlank && (
        <>
          <lab.IconButton
            icon={IconChecklistOutlineRegular}
            label={t('planFloating')}
            pressed={floats.includes('plan')}
            onClick={() => { toggleFloat('plan') }}
          />
          <lab.IconButton
            icon={TerminalGlyph}
            label={t('outputFloating')}
            pressed={floats.includes('output')}
            onClick={() => { toggleFloat('output') }}
          />
        </>
      )}
      <button
        type="button"
        className={css.permChip}
        aria-label={t('grantsAndAccess')}
        aria-expanded={openPopover === 'grants'}
        onClick={() => { togglePopover('grants') }}
      >
        <KeyRound size={14} />
        <span className={css.permModeBadge} data-mode={unifiedMode}>{modeBadgeText(unifiedMode, t)}</span>
        {activeAllowances.length > 0 && <span className={css.branchCount}>{activeAllowances.length}</span>}
      </button>
      <button
        type="button"
        className={css.branchChip}
        aria-label={t('branches')}
        aria-expanded={openPopover === 'branch'}
        onClick={() => { togglePopover('branch') }}
      >
        <GitBranch size={13} />
        <span>{t('branch')}</span>
        <span className={css.branchCount}>{branchCount}</span>
        <ChevronDown size={12} />
      </button>

      {openPopover === 'grants' && (
        <div className={css.chromePop}>
          {permissionPreset !== undefined && (
            <>
              <div className={css.presetRow}>
                <span className={css.presetLabel}>{t('sessionPermission')}</span>
                <span className={css.presetValue}>{presetDisplayLabel(permissionPreset, t)}</span>
              </div>
              <div className={css.sep} />
            </>
          )}
          <GrantsPopover
            agentName={agentName}
            allowances={activeAllowances}
            now={Date.now()}
            viewer={false}
            t={t}
            permissionMode={unifiedMode}
            onSelectMode={(mode) => {
              const targetPreset = modeToPreset(mode)
              if (setSessionPermissionPreset !== undefined) {
                void Promise.resolve(setSessionPermissionPreset(sessionId, targetPreset)).catch(() => {
                  push({ v: 'error', title: t('actionFailed') })
                })
              }
              if (agentId !== undefined) {
                run('setAutonomy', { agent: agentId, autonomy: mode })
              }
            }}
            agentPerms={agentPerms}
            plugins={plugins}
            onSetAccess={agentId === undefined ? undefined : (plugin, level) => { run('setAccess', { agent: agentId, plugin, level }) }}
            onOpenAgentProfile={
              agentId === undefined || openAgentPermissions === undefined
                ? undefined
                : () => { openAgentPermissions(agentId) }
            }
            onRevoke={(id) => { run('revokeAllowance', { id }) }}
            onGrant={(choice) => { if (agentId !== undefined) run('grantAllowance', { agent: agentId, session: workSession?.id ?? sessionId, ...choice }) }}
            onClose={() => { setOpenPopover(null) }}
          />
        </div>
      )}

      {openPopover === 'branch' && (
        <div
          className={`${css.chromePop} ${css.branchPop}`}
          role="dialog"
          aria-label={t('branches')}
          onKeyDown={(event) => { if (event.key === 'Escape') setOpenPopover(null) }}
        >
          <div className={css.menuLabel}>{t('branchesOfSession')}</div>
          {branches.map(branch => (
            <div className={css.row} key={branch.id} data-lineage-branch={branch.id}>
              {branch.isCurrent ? <CheckGlyph size={14} /> : <GitBranch size={14} />}
              <span className={css.grow}>
                <span className={css.rowTitle}>{branch.title}</span>
                <span className={css.caption}>
                  {branch.isCurrent
                    ? (branch.isMain ? t('currentMainLine') : t('current'))
                    : (branch.updatedAt > 0 ? clock(branch.updatedAt) : '')}
                </span>
              </span>
              {!branch.isCurrent && openSession !== undefined && (
                <lab.Button
                  size="xs"
                  v="ghost"
                  onClick={() => {
                    openSession(branch.id)
                    setOpenPopover(null)
                  }}
                >
                  {t('switchBranch')}
                </lab.Button>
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
                setOpenPopover(null)
              }}
            >
              <GitBranch size={14} />
              <span>{t('branchFromLatest')}</span>
            </button>
          </div>
          {workSession !== undefined && (
            <>
              <div className={css.sep} />
              <CheckpointList
                checkpoints={workCheckpoints}
                nameOf={nameOf}
                viewer={false}
                t={t}
                onCheckpoint={(request) => { run('createCheckpoint', { session: workSession.id, ...request }) }}
                onRevert={(id) => { run('requestRevert', { checkpoint: id }) }}
              />
            </>
          )}
          <div className={css.note}>{t('deletingMainKeepsBranches')}</div>
        </div>
      )}

      {floatLayer !== null && (contentHost !== null ? createPortal(floatLayer, contentHost) : floatLayer)}
    </div>
  )
}
