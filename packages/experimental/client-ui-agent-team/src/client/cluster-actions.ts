/**
 * Mutation helpers for the Agent cluster page (`decidePrompt`, messaging, plan steering,
 * stop/pause, and queue task updates), separated from `cluster-store.ts` for modularity.
 */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS } from './locales.ts'
import type { HarnessFleetRemoteClient } from './harness-fleet-store.ts'
import type {
  ClusterAgentItem,
  ClusterInlinePrompt,
  ClusterMissionGroup,
  ResidentProfileRemoteClient,
} from './cluster-types.ts'

/** Minimal workspaceStore action adapter. */
export interface ClusterWorkspaceAct {
  load?(kind: string): Promise<unknown>
  act?(action: string, input: Readonly<Record<string, unknown>>): Promise<unknown>
}

/** Minimal userQuestions remote adapter. */
export interface ClusterUserQuestionsRemote {
  answer?(
    this: void,
    sessionId: SessionId,
    callId: string,
    answer: { readonly answers: readonly { readonly id: string; readonly selected: readonly string[]; readonly custom?: string }[] },
  ): Promise<UnwrapEnvelope<boolean>>
}

/** Dynamic remote lookup bag used by cluster actions. */
export interface ClusterRemoteBag {
  readonly residentProfile: ResidentProfileRemoteClient | undefined
  readonly harnessFleet: HarnessFleetRemoteClient | undefined
  readonly userQuestions: ClusterUserQuestionsRemote | undefined
}

/** Dependencies passed from `cluster-store.ts` to {@link createClusterMutationHandlers}. */
export interface ClusterMutationEnv {
  readonly ctx: {
    readonly sessions: {
      using<T>(
        target: SessionId,
        options: { readonly source: 'controllerOperation'; readonly signal?: AbortSignal },
        op: (ref: { readonly binding: { readonly session: {
          prompt(parts: readonly { readonly type: 'text'; readonly text: string }[], mode: 'queue' | 'steer'): Promise<unknown>
          cancel(): Promise<unknown>
        } } }) => Promise<T>,
      ): Promise<T>
    }
  } & Partial<ClientContext>
  readonly getWs: () => ClusterWorkspaceAct | undefined
  readonly getRemotes: () => ClusterRemoteBag
  /** Text for an action the workspace refused. */
  readonly refusedText: (result: ClusterActFailure) => string
  readonly getSignal: () => AbortSignal | undefined
  readonly createSwarmSession: (options?: { readonly teamId?: string; readonly agentIds?: readonly string[] }) => Promise<SessionId | void>
  readonly openSession: (leadId: SessionId, memberId?: SessionId) => void
  readonly onRefreshVisible: () => void
}

type UnwrapEnvelope<T> =
  | T
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { readonly message?: string | undefined } }

function unwrap<T>(raw: UnwrapEnvelope<T>): T {
  if (typeof raw === 'object' && raw !== null && 'ok' in raw) {
    if (raw.ok) return raw.value
    throw new Error(raw.error.message ?? 'Remote request failed')
  }
  return raw
}

/** A workspace action that was refused or did not reach the Host. */
export interface ClusterActFailure {
  readonly ok: false
  readonly status?: string
  readonly reason?: { readonly key?: string; readonly params?: Readonly<Record<string, unknown>> }
}

/**
 * Tell a refused workspace action from a performed one.
 * @param result - what the action resolved with.
 * @returns whether it was refused or did not reach the Host.
 */
export function isRefused(result: unknown): result is ClusterActFailure {
  return typeof result === 'object' && result !== null && 'ok' in result && result.ok === false
}

async function reloadKind(ws: ClusterWorkspaceAct | undefined, kind: string): Promise<void> {
  if (typeof ws?.load === 'function') await ws.load(kind).catch(() => undefined)
}

/**
 * Create all mutation callbacks for the Agent cluster page.
 * @param env - Live context, workspaceStore/remote getters, and session helpers.
 * @returns Action methods mixed into `ClusterPageActions`.
 */
export function createClusterMutationHandlers(env: ClusterMutationEnv): {
  openAgentSession: (sessionId?: SessionId, leadSessionId?: SessionId, residentId?: string) => Promise<void>
  decidePrompt: (prompt: ClusterInlinePrompt, decision: 'allow' | 'deny', answerText?: string, choice?: string) => Promise<void>
  sendAgentMessage: (agent: ClusterAgentItem, text: string) => Promise<boolean>
  sendPlanWish: (mission: ClusterMissionGroup | undefined, text: string, targetAgentId: string | null) => Promise<boolean>
  stopAgentWork: (agent: ClusterAgentItem) => Promise<void>
  toggleAgentPaused: (agent: ClusterAgentItem) => Promise<void>
  assignQueueTask: (taskId: string, assignee: string | null) => Promise<void>
  setQueueTaskPriority: (taskId: string, prio: number) => Promise<void>
  runQueueTaskNow: (taskId: string, agent?: string) => Promise<void>
  storeQueueOrder: (ids: readonly string[]) => Promise<void>
} {
  /** Perform one workspace action, then read the kinds it changed; a refused action throws its reason. */
  const act = async (name: string, input: Record<string, unknown>, ...changed: readonly string[]): Promise<void> => {
    const ws = env.getWs()
    if (ws?.act === undefined) throw new Error(env.refusedText({ ok: false, status: 'unavailable' }))
    const result = await ws.act(name, input)
    if (isRefused(result)) throw new Error(env.refusedText(result))
    for (const kind of changed) await reloadKind(ws, kind)
  }

  /** Messages still on their way, by Session: a stop waits for them, or a late one starts the agent again. */
  const sending = new Map<SessionId, Promise<unknown>>()

  const promptSession = async (sessionId: SessionId, text: string, running: boolean): Promise<boolean> => {
    const trimmed = text.trim()
    if (trimmed === '') return false
    const sig = env.getSignal()
    try {
      const sent = env.ctx.sessions.using(
        sessionId,
        { source: 'controllerOperation', ...(sig === undefined ? {} : { signal: sig }) },
        async (ref) => { await ref.binding.session.prompt([{ type: 'text', text: trimmed }], running ? 'steer' : 'queue') },
      )
      sending.set(sessionId, Promise.allSettled([sending.get(sessionId), sent]))
      await sent
      return true
    } catch (_err: unknown) {
      env.openSession(sessionId)
      return false
    }
  }

  const openAgentSession = async (sessionId?: SessionId, leadSessionId?: SessionId, residentId?: string): Promise<void> => {
    if (sessionId !== undefined) {
      env.openSession(leadSessionId ?? sessionId, sessionId)
      return
    }
    if (residentId !== undefined) {
      const openThread = env.getRemotes().residentProfile?.openThread
      if (typeof openThread === 'function') {
        try {
          const res = unwrap<{ readonly sessionId: string }>(await openThread({ residentId }, env.getSignal()))
          env.openSession(res.sessionId as SessionId)
          return
        } catch (_err: unknown) {
          // Fall back to creating a fresh Swarm session for this resident.
        }
      }
      await env.createSwarmSession({ agentIds: [residentId] })
    }
  }

  const decidePrompt = async (
    prompt: ClusterInlinePrompt,
    decision: 'allow' | 'deny',
    answerText?: string,
    choice?: string,
  ): Promise<void> => {
    const remotes = env.getRemotes()
    if (prompt.answerElsewhere === true) {
      if (prompt.sessionId === undefined) window.location.hash = `#/inbox/${prompt.id}`
      else env.openSession(prompt.sessionId)
      return
    }
    if (prompt.source === 'inbox-approval') {
      const [name, input] = decision === 'allow'
        ? ['allowRequest', { id: prompt.id, scope: 'once' }] as const
        : ['denyRequest', { id: prompt.id }] as const
      await act(name, input, 'inbox', 'person')
      return
    }
    if (prompt.source === 'inbox-question') {
      if (decision === 'deny') await act('denyRequest', { id: prompt.id }, 'inbox')
      else {
        await act('answerInbox', {
          id: prompt.id,
          ...(answerText !== undefined && answerText.trim() !== '' ? { text: answerText.trim() } : {}),
          ...(choice !== undefined ? { choice } : {}),
        }, 'inbox')
      }
      return
    }
    if (prompt.source === 'session-question' && prompt.sessionId !== undefined && prompt.callId !== undefined) {
      const answerRpc = remotes.userQuestions?.answer
      if (typeof answerRpc === 'function') {
        const answers = (prompt.questions ?? []).map(q => ({
          id: q.id,
          selected: choice !== undefined ? [choice] : [],
          ...(answerText !== undefined && answerText.trim() !== '' ? { custom: answerText.trim() } : {}),
        }))
        const taken = unwrap(await answerRpc(prompt.sessionId, prompt.callId, { answers }))
        if (!taken) throw new Error(env.refusedText({ ok: false, status: 'invalid', reason: { key: 'inbox.question-closed' } }))
        return
      }
    }
    if (prompt.source === 'human-gate' && prompt.waveId !== undefined && prompt.stepId !== undefined) {
      const verdict = decision === 'allow' ? 'confirm' : 'abort'
      await act('respondCollabStep', { waveId: prompt.waveId, stepId: prompt.stepId, verdict }, 'group')
      return
    }
    if (prompt.source === 'fleet-approval' && typeof remotes.harnessFleet?.resolveFleetApproval === 'function') {
      unwrap(await remotes.harnessFleet.resolveFleetApproval(prompt.id, decision === 'allow' ? 'allow' : 'deny', env.getSignal()))
      return
    }
    // Nothing can deliver this answer: the prompt stays and says so.
    throw new Error(env.refusedText({ ok: false, status: 'unavailable' }))
  }

  const sendAgentMessage = async (agent: ClusterAgentItem, text: string): Promise<boolean> => {
    const trimmed = text.trim()
    if (trimmed === '') return false
    const fleetRemote = env.getRemotes().harnessFleet
    if (agent.fleetRunId !== undefined && typeof fleetRemote?.steerRun === 'function') {
      const { accepted } = unwrap(await fleetRemote.steerRun(agent.fleetRunId, trimmed, env.getSignal()))
      // A run that ended takes no message; it goes to the agent's own Session then.
      if (accepted) return true
    }
    if (agent.sessionId !== undefined) return await promptSession(agent.sessionId, trimmed, agent.state === 'working')
    if (agent.residentId !== undefined) {
      const openThread = env.getRemotes().residentProfile?.openThread
      if (typeof openThread === 'function') {
        const opened = unwrap<{ readonly sessionId: string }>(await openThread({ residentId: agent.residentId }, env.getSignal()))
        return await promptSession(opened.sessionId as SessionId, trimmed, false)
      }
      const created = await env.createSwarmSession({ agentIds: [agent.residentId] })
      if (typeof created === 'string') return await promptSession(created, trimmed, false)
    }
    return false
  }

  const sendPlanWish = async (
    mission: ClusterMissionGroup | undefined,
    text: string,
    targetAgentId: string | null,
  ): Promise<boolean> => {
    const trimmed = text.trim()
    if (trimmed === '') return false
    if (targetAgentId !== null) {
      // A named recipient is never replaced by the lead or another agent.
      const target = mission?.agents.find(a => a.id === targetAgentId || a.residentId === targetAgentId)
      if (target !== undefined) return await sendAgentMessage(target, trimmed)
      throw new Error(env.refusedText({ ok: false, status: 'invalid', reason: { key: 'mission.agent-missing' } }))
    }
    if (mission?.leadSessionId !== undefined) return await promptSession(mission.leadSessionId, trimmed, true)
    const firstWithSession = mission?.agents.find(a => a.sessionId !== undefined)
    if (firstWithSession?.sessionId !== undefined) {
      return await promptSession(firstWithSession.sessionId, trimmed, firstWithSession.state === 'working')
    }
    const created = await env.createSwarmSession()
    if (typeof created === 'string') return await promptSession(created, trimmed, false)
    return false
  }

  const stopAgentWork = async (agent: ClusterAgentItem): Promise<void> => {
    const { harnessFleet } = env.getRemotes()
    const { runId, fleetRunId, sessionId } = agent
    if (sessionId !== undefined) await sending.get(sessionId)
    const attempts = await Promise.allSettled([
      ...(sessionId === undefined ? [] : [env.ctx.sessions.using(sessionId, { source: 'controllerOperation' }, async (ref) => {
        await ref.binding.session.cancel()
      })]),
      ...(runId === undefined ? [] : [act('stopRun', { id: runId }, 'run', 'block')]),
      ...(fleetRunId === undefined || harnessFleet?.cancelRun === undefined ? [] : [
        harnessFleet.cancelRun(fleetRunId, env.getSignal()).then((raw) => { unwrap(raw) }),
      ]),
    ])
    // Stopping the Session settles its run, so a run that is already stopped is not a failure of the whole action.
    const failure = attempts.find(attempt => attempt.status === 'rejected')
    if (failure !== undefined && attempts.every(attempt => attempt.status === 'rejected')) throw failure.reason
  }

  const toggleAgentPaused = async (agent: ClusterAgentItem): Promise<void> => {
    if (agent.residentId === undefined) return
    const paused = !agent.paused
    const setPaused = env.getRemotes().residentProfile?.setPaused
    if (setPaused === undefined) await act('updateAgent', { id: agent.residentId, patch: { paused } })
    else unwrap(await setPaused({ residentId: agent.residentId, paused }, env.getSignal()))
    await reloadKind(env.getWs(), 'person')
    env.onRefreshVisible()
  }

  const assignQueueTask = (taskId: string, assignee: string | null): Promise<void> =>
    act('updateTask', { id: taskId, patch: { assignee } }, 'task')

  const setQueueTaskPriority = (taskId: string, prio: number): Promise<void> =>
    act('updateTask', { id: taskId, patch: { prio } }, 'task')

  const runQueueTaskNow = (taskId: string, agent?: string): Promise<void> =>
    act('startRun', { task: taskId, ...(agent === undefined ? {} : { agent }) }, 'run', 'task', 'block')

  /** Store the shown order of waiting tasks; entries of an outside engine keep their own order. */
  const storeQueueOrder = (ids: readonly string[]): Promise<void> => act('orderTasks', {
    ranks: ids.filter(id => !id.startsWith('fleet:')).map((id, rank) => ({ id, rank })),
  }, 'task')

  return {
    openAgentSession,
    decidePrompt,
    sendAgentMessage,
    sendPlanWish,
    stopAgentWork,
    toggleAgentPaused,
    assignQueueTask,
    setQueueTaskPriority,
    runQueueTaskNow,
    storeQueueOrder,
  }
}

/**
 * Words for a workspace action that did not go through.
 * @param result - the refused result.
 * @param t - Translator bound to `agent-team`.
 * @returns one sentence for the page.
 */
export function refusedActionText(result: ClusterActFailure, t: TranslateNS<typeof NS>): string {
  if (result.status === 'unavailable') return t('cluster.hostUnreachable')
  if (result.status === 'pending') return t('cluster.waitsForApproval')
  if (result.status === 'forbidden') return t('cluster.notAllowed')
  switch (result.reason?.key) {
    case 'run.already-started': return t('cluster.alreadyStarted')
    case 'run.agent-unavailable': return t('cluster.agentUnavailable')
    case 'task.not-found': return t('cluster.taskGone')
    case 'mission.agent-missing': return t('cluster.targetNotInMission')
    case 'inbox.question-closed': return t('cluster.questionClosed')
    case 'work.changed': return t('cluster.changedMeanwhile')
    default: return t('cluster.actionRefused')
  }
}
