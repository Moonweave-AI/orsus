/**
 * Session projection selector and inline prompt resolver shared by `cluster-model.ts`.
 */

import type { SessionId } from '@moonweaveai/orsus-session/types'
import { formatReadableSessionTitle, type SessionListState } from '@moonweaveai/orsus-api-session-controller/client'
import { categoryHueOf, clockTime, localDayOf, type CategoryHue } from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS, TeamKey } from './locales.ts'
import type { HarnessFleetState } from './harness-fleet-store.ts'
import type { OrgInboxQuestion, OrgInboxRecord, OrgRunRecord, OrgSnapshot } from './org-swarm-store.ts'
import type { SwarmAgentNode } from './swarm-data.ts'
import { basenameOf } from './cluster-graph-queue.ts'
import type { ClusterAgentItem, ClusterFinishedItem, ClusterInlinePrompt, ClusterSessionProjectionSlice } from './cluster-types.ts'

export { categoryHueOf, clockTime, type CategoryHue }

/**
 * Shallow-compare two {@link ClusterSessionProjectionSlice} entries.
 * @param a - Left slice.
 * @param b - Right slice.
 * @returns True when scalar fields and nested list lengths match.
 */
export function shallowEqualMaybe(a: ClusterSessionProjectionSlice, b: ClusterSessionProjectionSlice): boolean {
  return a.title === b.title
    && a.cwd === b.cwd
    && a.running === b.running
    && a.model === b.model
    && a.totalTokens === b.totalTokens
    && a.contextFillRatio === b.contextFillRatio
    && a.turns === b.turns
    && a.steps === b.steps
    && a.projectedTokens === b.projectedTokens
    && a.contextWindow === b.contextWindow
    && a.inputTokens === b.inputTokens
    && a.outputTokens === b.outputTokens
    && a.llmMs === b.llmMs
    && a.toolMs === b.toolMs
    && a.todos.length === b.todos.length
    && a.todos.every((todo, index) => {
      const other = b.todos[index]
      return todo.status === other?.status && todo.content === other.content
    })
    && a.activeQuestions.length === b.activeQuestions.length
    && a.activeQuestions.every(({ callId, state }, at) => {
      const other = b.activeQuestions[at]
      return callId === other?.callId && state === other.state
    })
}

interface ClusterProjectionBag {
  readonly modelSelection?: {
    readonly next?: { readonly model: string } | null
    readonly lastUsed?: { readonly model: string } | null
  } | null
  readonly tokenUsage?: {
    readonly uncachedInputTokens?: number
    readonly inputTokens?: number
    readonly outputTokens?: number
    readonly cacheReadTokens?: number
    readonly cacheWriteTokens?: number
  }
  readonly contextPressure?: {
    readonly pressureTokens?: number
    readonly projectedTokens?: number
    readonly contextWindow?: number
  }
  readonly sessionStats?: {
    readonly turns?: number
    readonly steps?: number
    readonly llmMs?: number
    readonly toolMs?: number
  }
  readonly todos?: readonly { readonly content: string; readonly status: 'pending' | 'in_progress' | 'completed' }[] | null
  readonly userQuestions?: {
    readonly active?: readonly { readonly callId: string; readonly state?: 'open' | 'continued'; readonly questions: readonly OrgInboxQuestion[] }[]
  }
}

/**
 * Select per-session projections (`tokenUsage`, `contextPressure`, `todos`, `userQuestions`, `sessionStats`, `modelSelection`).
 * @param state - Client session list snapshot.
 * @param watchedIds - Optional set restricting projection slicing to cluster-bound sessions.
 * @returns Map of session id to normalized projection values.
 */
export function selectClusterSessionProjections(
  state: SessionListState,
  watchedIds?: ReadonlySet<string>,
): Readonly<Record<string, ClusterSessionProjectionSlice>> {
  const out: Record<string, ClusterSessionProjectionSlice> = {}
  const projectionsMap: Readonly<Record<string, { readonly values: ClusterProjectionBag } | undefined>> = state.projectionsBySession
  for (const [rawId, summary] of Object.entries(state.byId)) {
    if (watchedIds !== undefined && !watchedIds.has(rawId)) continue
    const id = rawId as SessionId
    const values = projectionsMap[id]?.values
    const sel = values?.modelSelection
    const chosen = sel === undefined || sel === null ? null : (sel.next ?? sel.lastUsed ?? null)
    const model = chosen === null ? undefined : chosen.model
    const usage = values?.tokenUsage
    const inputTokens = usage === undefined
      ? undefined
      : (usage.uncachedInputTokens ?? usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
    const outputTokens = usage?.outputTokens
    const totalTokens = inputTokens !== undefined || outputTokens !== undefined
      ? (inputTokens ?? 0) + (outputTokens ?? 0)
      : undefined
    const pressure = values?.contextPressure
    const usedCtx = pressure?.projectedTokens ?? pressure?.pressureTokens
    const contextFillRatio = usedCtx !== undefined && pressure?.contextWindow !== undefined && pressure.contextWindow > 0
      ? Math.min(1, Math.max(0, usedCtx / pressure.contextWindow))
      : undefined
    const stats = values?.sessionStats
    const rawTodos = values?.todos
    const uq = values?.userQuestions
    out[id] = {
      sessionId: id,
      title: formatReadableSessionTitle(summary.displayTitle),
      ...(summary.cwd === undefined ? {} : { cwd: summary.cwd }),
      running: summary.running,
      updatedAt: summary.updatedAt,
      ...(model === undefined ? {} : { model }),
      ...(totalTokens === undefined ? {} : { totalTokens }),
      ...(inputTokens === undefined ? {} : { inputTokens }),
      ...(outputTokens === undefined ? {} : { outputTokens }),
      ...(contextFillRatio === undefined ? {} : { contextFillRatio }),
      ...(pressure?.contextWindow === undefined ? {} : { contextWindow: pressure.contextWindow }),
      ...(usedCtx === undefined ? {} : { projectedTokens: usedCtx }),
      ...(stats?.turns === undefined ? {} : { turns: stats.turns }),
      ...(stats?.steps === undefined ? {} : { steps: stats.steps }),
      ...(stats?.llmMs === undefined ? {} : { llmMs: stats.llmMs }),
      ...(stats?.toolMs === undefined ? {} : { toolMs: stats.toolMs }),
      todos: Array.isArray(rawTodos) ? rawTodos : [],
      activeQuestions: uq?.active ?? [],
    }
  }
  return out
}

/**
 * Shallow equality comparator for {@link selectClusterSessionProjections} slices.
 * @param prev - Previous slice map.
 * @param next - Next slice map.
 * @returns True when every session slice has identical scalar fields and array lengths.
 */
export function sameClusterSessionProjections(
  prev: Readonly<Record<string, ClusterSessionProjectionSlice>>,
  next: Readonly<Record<string, ClusterSessionProjectionSlice>>,
): boolean {
  const prevKeys = Object.keys(prev)
  const nextKeys = Object.keys(next)
  if (prevKeys.length !== nextKeys.length) return false
  for (const key of prevKeys) {
    const a = prev[key]
    const b = next[key]
    if (a === undefined || b === undefined) return false
    if (!shallowEqualMaybe(a, b)) return false
  }
  return true
}

/**
 * Format duration in minutes or seconds using `agent-team` locale keys.
 * @param ms - Milliseconds.
 * @param t - Translator.
 * @returns Localized compact duration, or undefined when zero/absent.
 */
export function formatMins(ms: number | undefined, t: TranslateNS<typeof NS>): string | undefined {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return undefined
  if (ms < 60_000) return t('duration.sec', { value: String(Math.max(1, Math.round(ms / 1_000))) })
  return t('duration.min', { min: String(Math.max(1, Math.round(ms / 60_000))) })
}

/**
 * Short local text of a recorded moment: `16:20` for today, `12-22 16:20` for another day.
 * @param ms - moment in milliseconds.
 * @returns text without words, the same in every language.
 */
export function momentText(ms: number): string {
  const moment = new Date(ms)
  const time = clockTime(moment).slice(0, 5)
  if (localDayOf(ms) === localDayOf(Date.now())) return time
  return `${String(moment.getMonth() + 1).padStart(2, '0')}-${String(moment.getDate()).padStart(2, '0')} ${time}`
}

/**
 * Format a USD spend number concisely.
 * @param usd - Dollar amount.
 * @returns Formatted dollar string.
 */
export function formatUsd(usd: number): string {
  return `$${usd < 10 ? usd.toFixed(2) : Math.round(usd).toString()}`
}

/** Several questions, or one that takes several options, need more than one line or one button. */
const asksMore = (questions: readonly OrgInboxQuestion[] | undefined): boolean =>
  questions !== undefined && (questions.length > 1 || questions[0]?.multiSelect === true)

/**
 * Resolve the highest-priority open approval, question, or gate waiting on the person for one agent.
 * @param agent - Swarm agent node.
 * @param openInbox - The agent's open workspace request, when present.
 * @param proj - Active session projection slice, when bound.
 * @param run - Active workspace run, when present.
 * @param fleet - Harness Fleet snapshot.
 * @returns Normalized {@link ClusterInlinePrompt}, or undefined when nothing awaits the person.
 */
export function resolveInlinePrompt(
  agent: SwarmAgentNode,
  openInbox: OrgInboxRecord | undefined,
  proj: ClusterSessionProjectionSlice | undefined,
  run: OrgRunRecord | undefined,
  fleet: HarnessFleetState,
): ClusterInlinePrompt | undefined {
  const files = run?.result?.files ?? []
  const added = files.reduce((sum, f) => sum + (f.added ?? 0), 0)
  const deleted = files.reduce((sum, f) => sum + (f.deleted ?? 0), 0)
  if (openInbox !== undefined) {
    const isQuestion = openInbox.kind === 'question' || (openInbox.questions?.length ?? 0) > 0
    return {
      id: openInbox.id,
      source: isQuestion ? 'inbox-question' : 'inbox-approval',
      title: openInbox.title,
      ...(openInbox.consequence !== undefined
        ? { detail: openInbox.consequence }
        : openInbox.body !== undefined
          ? { detail: openInbox.body }
          : {}),
      ...(openInbox.risk?.level === undefined ? {} : { riskLevel: openInbox.risk.level }),
      ...(added > 0 ? { addedLines: added } : {}),
      ...(deleted > 0 ? { deletedLines: deleted } : {}),
      ...(openInbox.questions === undefined ? {} : { questions: openInbox.questions }),
      ...(isQuestion && asksMore(openInbox.questions) ? { answerElsewhere: true } : {}),
    }
  }
  const activeQ = proj?.activeQuestions[0]
  if (activeQ !== undefined && activeQ.questions[0] !== undefined && proj !== undefined) {
    return {
      id: `${proj.sessionId}:${activeQ.callId}`,
      source: 'session-question',
      title: activeQ.questions[0].question,
      ...(activeQ.questions[0].detail === undefined ? {} : { detail: activeQ.questions[0].detail }),
      sessionId: proj.sessionId,
      callId: activeQ.callId,
      questions: activeQ.questions,
      ...(activeQ.state === 'open' || asksMore(activeQ.questions) ? { answerElsewhere: true } : {}),
    }
  }
  if (agent.waitingHumanGate !== undefined) {
    return {
      id: `${agent.waitingHumanGate.waveId}:${agent.waitingHumanGate.stepId}`,
      source: 'human-gate',
      title: agent.waitingHumanGate.humanPrompt ?? agent.displayName,
      waveId: agent.waitingHumanGate.waveId,
      stepId: agent.waitingHumanGate.stepId,
    }
  }
  const waitingFallback = agent.waitingItems[0]
  if (waitingFallback !== undefined) {
    return {
      id: waitingFallback.id,
      source: 'inbox-approval',
      title: waitingFallback.title,
      ...(added > 0 ? { addedLines: added } : {}),
      ...(deleted > 0 ? { deletedLines: deleted } : {}),
    }
  }
  const fleetApproval = fleet.pendingApprovals.find(a => fleet.runs.some(r => a.runId === r.runId
    && (r.sessionId === undefined ? r.harnessId === agent.id : r.sessionId === agent.sessionId || r.sessionId === proj?.sessionId)))
  if (fleetApproval !== undefined) {
    return {
      id: fleetApproval.approvalId,
      source: 'fleet-approval',
      title: fleetApproval.toolName,
      ...(fleetApproval.reason === '' ? {} : { detail: fleetApproval.reason }),
      ...(fleetApproval.displayReason === undefined ? {} : { localizedDetail: fleetApproval.displayReason }),
      ...(fleetApproval.similar === undefined ? {} : { similar: fleetApproval.similar }),
    }
  }
  return undefined
}

/**
 * Derive `Finished today` cards from the agent runs that ended today.
 * @param org - Live workspace snapshot.
 * @param allAgents - Projected cluster agents.
 * @param nowMs - Current epoch timestamp.
 * @param t - Translator.
 * @returns Cards, latest first.
 */
export function buildFinishedTodayItems(
  org: OrgSnapshot,
  allAgents: readonly ClusterAgentItem[],
  nowMs: number,
  t: TranslateNS<typeof NS>,
): readonly ClusterFinishedItem[] {
  const dayStartMs = new Date(nowMs).setHours(0, 0, 0, 0)
  return (org.runs ?? [])
    .map(run => ({ run, endAt: run.result?.endedAt ?? run.endedAt }))
    .filter(({ run, endAt }) => endAt !== undefined && endAt >= dayStartMs && (run.status === 'done' || run.status === 'succeeded'))
    .toSorted((a, b) => (b.endAt ?? 0) - (a.endAt ?? 0))
    .map(({ run }) => {
      const agent = allAgents.find(a => a.residentId === run.agent || a.id === run.agent)
      const files = run.result?.files ?? []
      const tests = run.result?.tests
      const summary = run.result?.summary?.trim() ?? ''
      const testText = tests === undefined
        ? undefined
        : tests.failed > 0
          ? t('cluster.testsFailed', { passed: String(tests.passed), failed: String(tests.failed) })
          : t('cluster.testsPassed', { passed: String(tests.passed) })
      const parts = [...(files.length > 0 ? [t('cluster.filesChanged', { count: String(files.length) })] : []), ...(testText === undefined ? [] : [testText])]
      return {
        id: `run:${run.id}`,
        title: run.title,
        subtitle: parts.length > 0 ? parts.join(' · ') : t('cluster.completed'),
        agentName: agent?.name ?? t('work.builtinAgent'),
        avatarSeed: agent?.avatarSeed ?? run.agent,
        ...(run.session === undefined ? {} : { sessionId: run.session as SessionId }),
        ...(files.length === 0 ? {} : {
          files: files.slice(0, 3).map(file => ({
            name: basenameOf(file.path) ?? file.path,
            ...(file.added === undefined ? {} : { added: file.added }),
            ...(file.deleted === undefined ? {} : { deleted: file.deleted }),
          })),
        }),
        ...(tests === undefined ? {} : { tests: { passed: tests.passed, failed: tests.failed } }),
        ...(summary === '' ? {} : { excerpt: summary.replace(/^#+\s*/u, '').slice(0, 160) }),
      }
    })
}

const CAPABILITY_KEYS = new Set(['content', 'terminal', 'web', 'browser', 'github', 'calendar', 'agents', 'memory'])

/**
 * The words shown for one capability grant.
 * @param t - this package's translator.
 * @param label - the grant's label.
 * @returns the translated capability name, or the label itself for a plugin without one.
 */
export function grantText(t: TranslateNS<typeof NS>, label: string): string {
  return CAPABILITY_KEYS.has(label) ? t(`capability.${label}` as TeamKey) : label
}
