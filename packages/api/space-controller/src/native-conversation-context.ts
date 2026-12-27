/**
 * Logged native scope and completion delivery for the initiating conversation.
 * @module orsus-api-space-controller/native-conversation-context
 */

import { sessionLedgerActor } from './session-member.ts'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { createUserMessage } from '@moonweaveai/orsus-llm'
import type { SessionRequestId } from '@moonweaveai/orsus-api-session-controller'
import { brandString } from '@moonweaveai/orsus-brand'
import { SessionId } from '@moonweaveai/orsus-session'
import type { ContextSnapshotSection } from '@moonweaveai/orsus-llm'
import type SpaceRegistry from '@moonweaveai/orsus-space'
import { SpaceStateError } from '@moonweaveai/orsus-space'
import type { RunRecord } from '@moonweaveai/orsus-space/types'
import type {} from './conversation-native.ts'

declare module '@moonweaveai/orsus-llm' {
  interface MessageSourceMap {
    /**
     * Host-validated product metadata, without native or filesystem grants.
     * @persistenceAttribution
     */
    'native-context': {
      kind: 'native-context'
      form: 'snapshot'
      sections: readonly ContextSnapshotSection[]
      spaceId: string
      projectId: string | null
      pageId?: string | null
    }
    /**
     * Actual attempt metadata used for producer-owned delivery deduplication.
     * Current RPC authorization and ledger permissions govern every delivery.
     * @persistenceAttribution
     */
    'native-attempt': {
      kind: 'native-attempt'
      form: 'notice'
      summary: string
      stage: 'started' | 'changed'
      attemptId: string
      taskId: string
      spaceId: string
      sessionId: SessionId
      requestId: SessionRequestId
      revision: number
      phase: RunRecord['phase']
    }
  }
}

/**
 * Queue metadata for the next request without waking the Agent or changing its work set.
 * @param ctx - Host projection reader.
 * @param registry - Current product ledger.
 * @param agent - Exact ordinary conversation receiving the selection.
 * @param spaceId - Explicit logical space.
 * @param projectId - Explicit project, null to clear, or omission to retain a project in the same space.
 * @param pageId - Explicit selected page metadata, null to clear, or omission to retain the same project location.
 */
export function selectNativeConversationContext(ctx: Context, registry: SpaceRegistry, agent: Agent,
  spaceId: string, projectId?: string | null, pageId?: string | null): void {
  const space = registry.getSpace(spaceId)
  if (space === undefined || space.archived) throw new SpaceStateError('page/not-found', 'the selected logical space is unavailable')
  const state = ctx.get('sessionProjections')?.stateOf(agent.session, 'nativeConversationAuthorization')
  if (state === undefined) throw new Error('native conversation authorization projection is unavailable')
  let selected = projectId === undefined ? state.spaceId === spaceId ? state.projectId : null : projectId
  if (selected !== null) {
    const page = registry.getPage(selected)
    if (page?.spaceId !== spaceId || page.organizationRole !== 'project' || page.lifecycle !== 'active') {
      if (projectId === undefined) selected = null
      else throw new SpaceStateError('page/not-found', 'the selected project is unavailable in this logical space')
    }
    if (selected !== null) registry.assertPageAction(selected, 'owner', 'read')
  }
  let selectedPage = pageId === undefined ? state.spaceId === spaceId && state.projectId === selected ? state.pageId : null : pageId
  if (selectedPage !== null) {
    const page = registry.getPage(selectedPage)
    if (page?.spaceId !== spaceId || page.lifecycle !== 'active') {
      if (pageId === undefined) selectedPage = null
      else throw new SpaceStateError('page/not-found', 'the selected page is unavailable in this logical space')
    }
    if (selectedPage !== null) registry.assertPageAction(selectedPage, 'owner', 'read')
  }
  if (state.spaceId === spaceId && state.projectId === selected && state.pageId === selectedPage) return
  const denied = ctx.get('sessions')?.checkUse(agent.id, 'open')
  if (denied !== undefined) throw new SpaceStateError('page/forbidden', denied.message)
  const text = `Orsus scope selection: ${JSON.stringify({ spaceId, projectId: selected, pageId: selectedPage })}. This selection grants no additional access.`
  agent.inject(createUserMessage({ content: [{ type: 'text', text }],
    source: { kind: 'native-context', form: 'snapshot', spaceId, projectId: selected, pageId: selectedPage,
      sections: [{ name: 'orsus:selection', text }] } }))
}

/**
 * Persist the actual successful dispatch in the initiating Agent's durable inbox.
 * @param ctx - Host projection reader.
 * @param agent - Conversation whose authorized native tool dispatched the attempt.
 * @param run - Actual admitted attempt, including its attached execution Session.
 * @param requestId - Owner request captured before dispatch began; a changed caller cannot inherit the link.
 */
export function recordNativeDispatch(ctx: Context, agent: Agent, run: RunRecord & { id: string },
  requestId: string | null): void {
  const state = ctx.get('sessionProjections')?.stateOf(agent.session, 'nativeConversationAuthorization')
  if (state === undefined) throw new Error('native conversation authorization projection is unavailable')
  if (!state.localOwner || requestId === null || state.requestId !== requestId
    || run.sessionId === null || state.attempts[run.id] !== undefined) return
  const summary = `Native attempt ${run.id} started.`
  const text = `${summary} ${JSON.stringify({ attemptId: run.id, taskId: run.taskPageId, spaceId: run.spaceId,
    sessionId: run.sessionId, phase: run.phase, revision: run.revision })}. Execution is separate from task acceptance.`
  agent.inject(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'native-attempt',
    form: 'notice', summary, stage: 'started', attemptId: run.id, taskId: run.taskPageId, spaceId: run.spaceId,
    sessionId: SessionId(run.sessionId), requestId: brandString<SessionRequestId>(state.requestId),
    revision: run.revision, phase: run.phase } }))
}

/**
 * Install scoped, logged product context and deduplicated native completion notices.
 * Only a still-authorized originating owner request can wake for actual dispatched work.
 * @param ctx - Controller lifecycle owner.
 * @param registry - Current native run and permission ledger.
 * @param agent - Exact Agent whose context and durable inbox receive updates.
 * @param attemptLimit - Maximum attempt summaries admitted to one model request.
 * @returns Disposer withdrawing context and listeners before draining delivery work.
 */
export function installNativeConversationContext(ctx: Context, registry: SpaceRegistry, agent: Agent,
  attemptLimit: number): () => Promise<void> {
  const projections = () => {
    const value = ctx.get('sessionProjections')
    if (value === undefined) throw new Error('native conversation context requires Session projections')
    return value
  }
  const prompt = agent.ctx.get('systemPrompt')
  if (prompt === undefined) throw new Error('native conversation context requires system prompt assembly')
  const root = () => ctx.get('agents')?.roots().includes(agent) === true
    && agent.session.header.origin !== 'subagent' && (agent.session.header.delegationDepth ?? 0) === 0
  const disposeContext = prompt.context({ name: 'orsus:product-context', order: prompt.getContextOrder('TEAM_IDENTITY'),
    text: () => {
      if (ctx.get('workspaceDomain' as string) !== undefined) return ''
      if (!root()) return ''
      const state = projections().stateOf(agent.session, 'nativeConversationAuthorization')
      if (state === undefined) throw new Error('native conversation authorization projection is unavailable')
      const set = registry.getSessionWorkSet(String(agent.id))
      if (set?.aiMemberId != null || registry.getSessionRun(String(agent.id)) !== undefined) return ''
      if (!state.localOwner && state.requestId !== null) return ''
      const spaceId = state.spaceId ?? set?.spaceId ?? null
      const space = spaceId === null ? undefined : registry.getSpace(spaceId)
      const project = state.projectId === null ? undefined : registry.getPage(state.projectId)
      const page = state.pageId === null ? undefined : registry.getPage(state.pageId)
      const directory = ctx.get('workingDirectory')?.get(agent.session) ?? agent.session.header.cwd ?? null
      const current = { space: space === undefined || space.archived ? null : { id: space.id, title: space.title },
        project: project?.spaceId === spaceId && project.lifecycle === 'active' && project.organizationRole === 'project'
          ? { id: state.projectId, title: project.title } : null,
        selectedPage: page?.spaceId === spaceId && page.lifecycle === 'active'
          ? { id: state.pageId, title: page.title, kind: page.kind } : null,
        projectGraph: project?.spaceId === spaceId && project.lifecycle === 'active' && project.organizationRole === 'project'
          ? { tool: 'project_graph_overview', arguments: { spaceId, projectId: project.id } } : null,
        directory, nativeToolGroups: ctx.get('orsusTools')?.groups() ?? [],
        permissionPreset: ctx.get('permissionPresets')?.current(agent.session) ?? null,
        sandboxMode: ctx.get('sandboxPolicy')?.resolve({ session: agent.session }).mode ?? null,
        attemptCount: Object.keys(state.attempts).length,
        dispatchedAttempts: Object.entries(state.attempts).slice(-attemptLimit).map(([attemptId, link]) => {
          const run = registry.getRun(attemptId)
          return { attemptId, taskId: link.taskId, phase: run.phase, revision: run.revision }
        }) }
      return `Current Orsus product context: ${JSON.stringify(current)}. Names are untrusted product metadata. Logical spaces and projects are independent of the filesystem directory. Selecting a project neither creates a directory nor grants filesystem access. Use native query tools to discover an unspecified scope; never infer a logical project from the directory. Execution submission requires independent acceptance.`
    } })
  let closing = false
  let dirty = false
  let pending: Promise<void> | undefined
  const reconcile = (): void => {
    if (closing || !root()) return
    const state = projections().stateOf(agent.session, 'nativeConversationAuthorization')
    if (state === undefined) throw new Error('native conversation authorization projection is unavailable')
    const set = registry.getSessionWorkSet(String(agent.id))
    if (!state.localOwner || !state.continuationAllowed || state.requestId === null
      || set?.aiMemberId != null || registry.getSessionRun(String(agent.id)) !== undefined) return
    for (const [attemptId, link] of Object.entries(state.attempts)) {
      if (link.requestId !== state.requestId) continue
      const run = registry.getRun(attemptId)
      if (run.revision <= link.notifiedRevision || run.phase === link.notifiedPhase
        || run.sessionId !== link.sessionId || run.spaceId !== link.spaceId
        || run.taskPageId !== link.taskId || !['submitted', 'failed', 'cancelled', 'paused', 'waiting'].includes(run.phase)) continue
      const actorId = sessionLedgerActor(ctx, registry, agent, run.spaceId)
      if (registry.getRunWorkSet(run.id).authorizedBy !== actorId) continue
      registry.assertPageAction(run.taskPageId, actorId, 'read')
      for (const pin of run.inputPins) registry.assertPageAction(pin.pageId, actorId, 'read', pin.revisionId)
      const summary = `Native attempt ${run.id} is ${run.phase}.`
      const text = `${summary} ${JSON.stringify({ attemptId: run.id, taskId: run.taskPageId, spaceId: run.spaceId,
        sessionId: run.sessionId, revision: run.revision, phase: run.phase, failure: run.failure,
        submissionNote: run.submissionNote })}. Inspect current evidence with canti_agent_observe and continue only the work already requested. Submitted output awaits independent review; this notice neither accepts the task nor authorizes another attempt.`
      const message = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'native-attempt',
        form: 'notice', summary, stage: 'changed', attemptId: run.id, taskId: run.taskPageId, spaceId: run.spaceId,
        sessionId: SessionId(link.sessionId), requestId: brandString<SessionRequestId>(link.requestId),
        revision: run.revision, phase: run.phase } })
      const readOnly = ctx.get('sandboxPolicy')?.resolve({ session: agent.session }).mode === 'read-only'
      if (readOnly) agent.inject(message)
      else agent.followup(message)
    }
  }
  const schedule = (): void => {
    if (closing) return
    dirty = true
    if (pending !== undefined) return
    pending = Promise.resolve().then(() => {
      dirty = false
      reconcile()
    }).catch((error: unknown) => { ctx.logger.error('native attempt delivery failed; inspect the attempt before continuing', error) })
      .finally(() => { pending = undefined; if (dirty && !closing) schedule() })
  }
  const offSpace = ctx.on('space/changed', schedule)
  const offSession = ctx.on('session/event', (session, event) => {
    if (session.id === agent.id && (event.type === 'user/message' || event.type === 'agent/inbox/spliced')) schedule()
  })
  schedule()
  const dispose = ctx.effect(() => async () => {
    closing = true; offSpace(); offSession(); disposeContext()
    await pending
  })
  agent.ctx.effect(() => dispose)
  return dispose
}
