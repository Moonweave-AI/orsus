import { assertHelperScope } from './delegation.ts'
import { nativeGraphCapabilities } from './native-graph.ts'
import { nativeDataCapabilities, nativeDataReferenceReadable, type NativeDataAuthority } from './native-data.ts'
/** Native application access authorized by the latest local-owner RPC prompt. @module dsh-api-space-controller/conversation-native */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import { ContentCapabilityError, createContentCapabilities, createNativeAgencyExecution, createNativeProjectExecution,
  createNativeTeamExecution, createNativeWorkExecution } from '@moonweaveai/dsh-cantilune-tools'
import type { CantiluneArguments, CantiluneExecution, CantiluneOperation, NativeAgencyContext } from '@moonweaveai/dsh-cantilune-tools'
import SpaceRegistry, { SpaceStateError } from '@moonweaveai/dsh-space'
import { snapshotJsonValue, type JsonValue } from '@moonweaveai/dsh-util-values'
import { z } from 'zod'
import { intersectPreset } from './gates.ts'
import { nativeReviewObservation } from './native-review-observation.ts'
import { selectNativeConversationContext } from './native-conversation-context.ts'
import type {} from './native-conversation-context.ts'

type Runtime = Pick<NativeAgencyContext, 'message' | 'cancel' | 'resume' | 'runtimeEvents' | 'readArtifactFile'> & {
  readonly reviewRequest: CantiluneExecution['reviewRequest']
  readonly projectRun: CantiluneExecution['projectRun']
  readonly dispatch: (...args: [...Parameters<NativeAgencyContext['dispatch']>, requestId: string | null]) => Promise<void>
}

interface ConversationAuthorization {
  readonly localOwner: boolean
  readonly modelId: string | null
  readonly requestId: string | null
  readonly continuationAllowed: boolean
  readonly spaceId: string | null
  readonly projectId: string | null
  readonly pageId: string | null
  readonly attempts: Record<string, {
    taskId: string
    spaceId: string
    sessionId: string
    requestId: string
    notifiedRevision: number
    notifiedPhase: string
  }>
}

declare module '@moonweaveai/dsh-session-projection/types' {
  interface SessionProjectionStateMap {
    /** Current caller, product selection, and delivered native attempt notices reconstructed from the Session. */
    nativeConversationAuthorization: ConversationAuthorization
  }
}

/**
 * Register replayable caller identity without retaining arbitrary Session history.
 * @param ctx - Controller owner of this projection registration.
 */
export function registerConversationAuthorization(ctx: Context): void {
  ctx.inject(['sessionProjections'], (scope) => {
    scope.sessionProjections.register({ key: 'nativeConversationAuthorization', stateVersion: 2,
      stateSchema: z.object({ localOwner: z.boolean(), modelId: z.string().nullable(), requestId: z.string().nullable(),
        continuationAllowed: z.boolean(), spaceId: z.string().nullable(), projectId: z.string().nullable(), pageId: z.string().nullable(),
        attempts: z.record(z.string(), z.object({ taskId: z.string(), spaceId: z.string(), sessionId: z.string(),
          requestId: z.string(), notifiedRevision: z.number().int().nonnegative(), notifiedPhase: z.string() })) }),
      init: () => ({ localOwner: false, modelId: null, requestId: null, continuationAllowed: false,
        spaceId: null, projectId: null, pageId: null, attempts: {} }),
      apply(state, event) {
        if (event.type === 'session/end-seed' && event.data.inherited === true) {
          return { ...state, localOwner: false, requestId: null, continuationAllowed: false, attempts: {} }
        }
        if (event.type === 'space/context') return { ...state, spaceId: event.data.spaceId,
          projectId: state.spaceId === event.data.spaceId ? state.projectId : null,
          pageId: state.spaceId === event.data.spaceId ? state.pageId : null }
        if (event.type === 'turn/end' && (event.data.reason.kind === 'aborted' || event.data.reason.kind === 'error')) {
          return { ...state, continuationAllowed: false }
        }
        if (event.type === 'request/header') {
          const { provider, model } = event.data.header.config
          return { ...state, modelId: `${provider}/${model}` }
        }
        const messages = event.type === 'agent/inbox/spliced' ? event.data.inserted
          : event.type === 'user/message' ? [event.data] : []
        for (const message of messages) {
          const source = message.source
          if (source.kind === 'native-context') {
            state = { ...state, spaceId: source.spaceId, projectId: source.projectId, pageId: source.pageId ?? null }
          } else if (source.kind === 'native-attempt') {
            const previous = state.attempts[source.attemptId]
            if (previous === undefined && source.stage !== 'started' || previous !== undefined
              && previous.notifiedRevision >= source.revision) continue
            state = { ...state, attempts: { ...state.attempts, [source.attemptId]: { taskId: source.taskId,
              spaceId: source.spaceId, sessionId: source.sessionId, requestId: source.requestId,
              notifiedRevision: source.revision, notifiedPhase: source.phase } } }
          } else if (event.type === 'agent/inbox/spliced' && source.kind === 'user') {
            state = { ...state, continuationAllowed: false,
              localOwner: 'rpcId' in source && source.principal === undefined ? state.localOwner : false }
          } else if (event.type === 'agent/inbox/spliced'
            && 'form' in source && (source.form === 'relay' || source.form === 'recall')) {
            state = { ...state, localOwner: false, continuationAllowed: false }
          }
        }
        if (event.type !== 'user/message') return state
        const source = event.data.source
        if ('form' in source && (source.form === 'snapshot' || source.form === 'notice'
          || source.form === 'instructions' || source.form === 'catalog') || source.kind === 'goal') return state
        const localOwner = source.kind === 'user' && 'rpcId' in source && source.principal === undefined
        return { ...state, localOwner, continuationAllowed: localOwner,
          requestId: source.kind === 'user' && 'rpcId' in source ? source.rpcId : null }
      },
    })
  })
}

function json(value: unknown): JsonValue {
  const result = snapshotJsonValue(value)
  if (result === undefined) throw new Error('native conversation result is not JSON')
  return result as JsonValue
}

/**
 * Bind ordinary root conversations to the actual local RPC authorizer. Delegated
 * Sessions must use their work-set provider instead. Each callback checks the
 * latest admitted caller again, including durable command replay.
 * @param ctx - Host lifecycle, permission, and sandbox services.
 * @param registry - Native application ledger.
 * @param agent - Exact root conversation receiving the tools.
 * @param runtime - Actual native attempt execution and control operations.
 * @returns Semantic callbacks that retain the Session's existing model and permissions.
 */
export function ordinaryConversationExecution(ctx: Context, registry: SpaceRegistry, agent: Agent,
  runtime: Runtime): CantiluneExecution {
  let pending: Promise<unknown> = Promise.resolve()
  let closing = false
  const dispose = ctx.effect(() => async () => { closing = true; await pending.catch(() => undefined) })
  agent.ctx.effect(() => dispose)
  const authorize = (): void => {
    if (closing) throw new SpaceStateError('page/forbidden', 'native conversation access is closing')
    const delegated = registry.getSessionWorkSet(String(agent.id))
    if (agent.session.header.origin === 'subagent' && delegated?.authorizedBy === 'owner'
      && delegated.aiMemberId === null && delegated.purpose === null) {
      assertHelperScope(ctx, registry, agent.session, delegated)
      if (registry.getSpace(delegated.spaceId)?.lifecycle !== 'active') throw new SpaceStateError('page/forbidden', 'The delegated logical space is unavailable.')
      return
    }
    if (!ctx.get('agents')?.roots().includes(agent) || agent.session.header.origin === 'subagent'
      || (agent.session.header.delegationDepth ?? 0) > 0) {
      throw new SpaceStateError('page/forbidden', 'native application access requires a root conversation')
    }
    const set = registry.getSessionWorkSet(String(agent.id))
    if (set?.aiMemberId != null || registry.getSessionRun(String(agent.id)) !== undefined) {
      throw new SpaceStateError('page/forbidden', 'this Session requires its delegated execution authorization')
    }
    const authorization = ctx.get('sessionProjections')?.stateOf(agent.session, 'nativeConversationAuthorization')
    if (authorization === undefined) throw new Error('native conversation authorization projection is unavailable')
    if (!authorization.localOwner) {
      throw new SpaceStateError('page/forbidden', 'native application access requires a current local-owner conversation prompt')
    }
  }
  const assertMutation = (): void => {
    authorize()
    const sandbox = ctx.get('sandboxPolicy')
    const permissions = ctx.get('permissionPresets')
    if (sandbox === undefined || permissions === undefined
      || sandbox.resolve({ session: agent.session }).mode === 'read-only'
      || permissions.resolve(permissions.current(agent.session)).sandbox === 'read-only') {
      throw new SpaceStateError('page/forbidden', 'the current conversation permissions permit reading only')
    }
  }
  const assertSpace = (spaceId: string): void => {
    authorize()
    if (registry.getSpace(spaceId) === undefined) throw new SpaceStateError('page/not-found', 'the logical space is unavailable')
  }
  const assertEditPolicy = (spaceId: string): void => {
    assertMutation()
    if (registry.getSpace(spaceId)?.settings.confirm.edit === 'confirm') {
      throw new ContentCapabilityError('APPROVAL_REQUIRED', 'this space requires human confirmation before editing projects, tasks, or formal plans')
    }
  }
  const assertProfilePermissions = (toolPreset: string): void => {
    assertMutation()
    const permissions = ctx.get('permissionPresets')
    if (permissions === undefined || intersectPreset(permissions, toolPreset, permissions.current(agent.session)) !== toolPreset) {
      throw new SpaceStateError('page/forbidden', 'the Agent permissions exceed this conversation permission preset')
    }
  }
  const pageSpace = (pageId: JsonValue | undefined): string => {
    if (typeof pageId !== 'string') throw new SpaceStateError('page/not-found', 'select an existing native page')
    const page = registry.getPage(pageId)
    if (page === undefined) throw new SpaceStateError('page/not-found', 'the native page is unavailable')
    return page.spaceId
  }
  const spaceFor = (args: Record<string, JsonValue>): string => {
    if (typeof args['spaceId'] === 'string') return args['spaceId']
    for (const key of ['projectId', 'taskId', 'targetId'] as const) {
      if (args[key] !== undefined) return pageSpace(args[key])
    }
    const dataRoot = args['target'] ?? (args['reference'] !== null && typeof args['reference'] === 'object' && !Array.isArray(args['reference']) ? args['reference']['target'] : undefined)
      ?? (Array.isArray(args['roots']) ? args['roots'][0] : undefined)
      ?? (Array.isArray(args['operations']) && args['operations'][0] !== null && typeof args['operations'][0] === 'object'
        && !Array.isArray(args['operations'][0]) ? args['operations'][0]['target'] : undefined)
    if (dataRoot !== null && typeof dataRoot === 'object' && !Array.isArray(dataRoot) && typeof dataRoot['scopeId'] === 'string') {
      return dataRoot['sourceKind'] === 'files' ? registry.authorizeMount(dataRoot['scopeId'], 'owner').spaceId : dataRoot['scopeId']
    }
    const refs = args['refs']
    if (Array.isArray(refs)) {
      const first = refs[0]
      if (first !== null && typeof first === 'object' && !Array.isArray(first) && typeof first['spaceId'] === 'string') return first['spaceId']
    }
    if (typeof args['attemptId'] === 'string') return registry.getRun(args['attemptId']).spaceId
    const authorization = ctx.get('sessionProjections')?.stateOf(agent.session, 'nativeConversationAuthorization')
    if (authorization === undefined) throw new Error('native conversation authorization projection is unavailable')
    if (authorization.spaceId !== null) {
      authorize()
      if (!registry.visibleSpaces('owner').some(space => space.id === authorization.spaceId)) {
        throw new SpaceStateError('page/not-found', 'the selected logical space is unavailable')
      }
      return authorization.spaceId
    }
    const current = registry.getSessionWorkSet(String(agent.id))
    if (current === undefined) throw new SpaceStateError('page/not-found', 'select a logical space explicitly or list spaces first')
    return current.spaceId
  }
  const operations = async (spaceId: string, requestId: string | null): Promise<CantiluneExecution> => {
    assertSpace(spaceId)
    const permissions = ctx.get('permissionPresets')
    if (permissions === undefined) throw new Error('native conversations require permission presets')
    let set = registry.getSessionWorkSet(String(agent.id))
    if (agent.session.header.origin === 'subagent' && (set?.spaceId !== spaceId || set.purpose !== null)) {
      throw new SpaceStateError('page/forbidden', 'Delegated operations must remain inside their retained work set.')
    }
    if (agent.session.header.origin !== 'subagent' && (set?.spaceId !== spaceId || set.toolPreset !== permissions.current(agent.session))) {
      set = await registry.bindWorkSet({ spaceId, authorizedBy: 'owner', aiMemberId: null, runId: null,
        sessionId: String(agent.id), purpose: 'conversation', spaceReadable: true, spaceWritable: true,
        readablePageIds: [], writablePageIds: [], searchRootIds: [], includeChildren: false, followReferences: false,
        toolPreset: permissions.current(agent.session), maxTokens: null, instruction: null })
      agent.session.append('space/context', { spaceId, taskPageId: null, runId: null, workSetRevision: set.revision,
        readablePageIds: [], toolPreset: set.toolPreset }, { ignorable: true })
    }
    if (set === undefined) throw new SpaceStateError('page/forbidden', 'The execution work set is unavailable.')
    const workSetId = set.id
    const assertRead = (pageId: string, revisionId?: string): void => {
      assertSpace(spaceId)
      if (registry.getPage(pageId)?.spaceId !== spaceId) throw new SpaceStateError('page/forbidden', 'the page belongs to another logical space')
      registry.assertWorkSetPage(workSetId, pageId, 'read')
      registry.assertPageAction(pageId, 'owner', 'read', revisionId)
    }
    const assertWrite = (pageId: string): void => {
      assertMutation(); assertRead(pageId)
      registry.assertWorkSetPage(workSetId, pageId, 'write')
      registry.assertPageAction(pageId, 'owner', 'write')
    }
    const assertDestination = (id: string, parentId: string | null): void => {
      assertMutation(); assertSpace(id)
      if (id !== spaceId) throw new SpaceStateError('page/forbidden', 'the destination belongs to another logical space')
      if (parentId !== null) assertWrite(parentId)
      else if (agent.session.header.origin === 'subagent' && !set.spaceWritable) throw new SpaceStateError('page/forbidden', 'The delegated scope does not permit root creation.')
    }
    const assertEdit = (pageId: string): void => { assertWrite(pageId); assertEditPolicy(spaceId) }
    const content = createContentCapabilities(registry, { spaceId, actorId: 'owner', assertRead, assertWrite, assertDestination,
      assertSpace(id, action) { if (id !== null) assertSpace(id); if (action !== 'read') assertMutation() },
      assertRestore(pageId) { assertMutation(); registry.assertWorkSetRestorablePage(workSetId, pageId) },
      readRevision(pageId, revisionId) {
        assertRead(pageId, revisionId)
        const revision = registry.resolveWorkSetRevision(workSetId, pageId, revisionId)
        if (revision === undefined) throw new SpaceStateError('page/not-found', 'the requested page revision is unavailable')
        return revision
      } })
    const dataAuthority: NativeDataAuthority = { spaceId, actorId: 'owner', workSetId,
      assertRead, assertWrite: assertEdit, assertMutation, assertCurrent: authorize,
      selectVersion: (pageId, versionId) => registry.resolveWorkSetRevision(workSetId, pageId, versionId)?.id }
    const data = nativeDataCapabilities(ctx, agent.session, dataAuthority)
    const reviewStatus = (taskId: string, sourceRunId: string | null) => nativeReviewObservation(ctx, 'owner', taskId, sourceRunId,
      reference => nativeDataReferenceReadable(ctx, agent.session, dataAuthority, reference))
    const graph = nativeGraphCapabilities(ctx, { spaceId, actorId: 'owner', scopeKey: `${agent.id}:${workSetId}`, selectVersion: id => registry.resolveWorkSetRevision(workSetId, id)?.id,
      assertCurrent: authorize, assertRead,
      canReadVersion: (id, revision) => registry.resolveWorkSetRevision(workSetId, id, revision) !== undefined, assertWrite: assertEdit })
    return { ...content, ...data.execution, ...graph.execution,
      ...createNativeProjectExecution({ registry, graph: ctx.projectGraph, graphScopeKey: `${agent.id}:${workSetId}`, graphSelectVersion: id => registry.resolveWorkSetRevision(workSetId, id)?.id, graphCanReadVersion: (id, revision) => registry.resolveWorkSetRevision(workSetId, id, revision) !== undefined, spaceId, actorId: 'owner', assertRead, assertWrite: assertEdit,
        assertDestination: (id, parent) => { assertDestination(id, parent); assertEditPolicy(id) },
        assertManageSpace: (id) => { assertSpace(id); assertEditPolicy(id) } }),
      ...createNativeWorkExecution({ registry, spaceId, actorId: 'owner', workSetId, executingAgentId: null,
        reviewAuthority: 'none', assertWrite, assertDestination, verifyDataEvidence: data.verifyDataEvidence,
        reviewStatus }),
      ...createNativeTeamExecution({ registry, spaceId, actorId: 'owner', assertSpace, assertRead,
        assertManageTeam: assertEditPolicy,
        assertProfile: (profile) => { assertProfilePermissions(profile.toolPreset) },
        createAgent: request => registry.createDirectoryAgent(spaceId, request),
        undoActivity: request => registry.undoActivity({ spaceId, actorId: 'owner', source: 'agent', ...request }) }),
      ...createNativeAgencyExecution({ registry, spaceId, actorId: 'owner', workSetId, executingAgentId: null,
        assertRead, assertWrite, ...runtime, verifyDataEvidence: data.verifyDataEvidence,
        dispatch: (...args) => runtime.dispatch(...args, requestId) }),
      reviewRequest: runtime.reviewRequest, projectRun: runtime.projectRun,
      taskApply: (args, signal) => {
        assertEditPolicy(spaceId)
        return createNativeWorkExecution({ registry, spaceId, actorId: 'owner', workSetId, executingAgentId: null,
          reviewAuthority: 'none', assertWrite: assertEdit, verifyDataEvidence: data.verifyDataEvidence,
          reviewStatus,
          assertDestination: (id, parent) => { assertDestination(id, parent); assertEditPolicy(id) } }).taskApply(args, signal)
      },
      taskPlan: (args, signal) => {
        assertEditPolicy(spaceId)
        return createNativeWorkExecution({ registry, spaceId, actorId: 'owner', workSetId, executingAgentId: null,
          reviewAuthority: 'none', assertWrite: assertEdit, verifyDataEvidence: data.verifyDataEvidence, assertDestination,
          reviewStatus }).taskPlan(args, signal)
      },
    }
  }
  const forward = <K extends CantiluneOperation>(operation: K): CantiluneExecution[K] =>
    ((args, signal, call) => {
      const execute = async (): Promise<JsonValue> => {
        signal.throwIfAborted(); authorize()
        if (operation === 'reviewDecide') throw new SpaceStateError('page/forbidden', 'Only the admitted independent reviewer Session can record this decision. The coordinator can request AI review with canti_review_request, or start canti_project_run for authorized full-project acceptance.')
        const requestId = ctx.get('sessionProjections')?.stateOf(agent.session, 'nativeConversationAuthorization')?.requestId ?? null
        const fields = args as Record<string, JsonValue>
        if (operation === 'spaceApply' && fields['action'] === 'create') {
          assertMutation()
          const creation = createContentCapabilities(registry, { spaceId: `host-conversation:${agent.id}`, actorId: 'owner',
            assertRead(pageId, revisionId) { authorize(); registry.assertPageAction(pageId, 'owner', 'read', revisionId) },
            assertWrite(pageId) { assertMutation(); registry.assertPageAction(pageId, 'owner', 'write') },
            assertDestination(id, parentId) { assertMutation(); assertSpace(id); if (parentId !== null) registry.assertPageAction(parentId, 'owner', 'write') },
            assertSpace(id, action) { authorize(); if (id !== null) assertSpace(id); if (action !== 'read') assertMutation() },
            assertRestore(pageId) { assertMutation(); registry.assertPageAction(pageId, 'owner', 'write') },
            readRevision(pageId, revisionId) {
              authorize()
              const revision = registry.resolveReadableRevision(pageId, 'owner', revisionId)
              if (revision === undefined) throw new SpaceStateError('page/not-found', 'the requested page revision is unavailable')
              return revision
            } })
          const result = await creation.spaceApply(fields as CantiluneArguments<'spaceApply'>, signal)
          if (result !== null && typeof result === 'object' && !Array.isArray(result) && typeof result['spaceId'] === 'string') {
            selectNativeConversationContext(ctx, registry, agent, result['spaceId'], null)
          }
          return result
        }
        if (operation === 'reviewRequest' || operation === 'projectRun' && fields['action'] !== 'observe') assertMutation()
        if (operation === 'teamApply') {
          if (agent.session.header.origin === 'subagent') throw new SpaceStateError('page/forbidden', 'Delegate team configuration to the authorized coordinator.')
          const profile = fields['profile']
          if (profile !== null && typeof profile === 'object' && !Array.isArray(profile)
            && typeof profile['modelId'] === 'string' && typeof profile['toolPreset'] === 'string') {
            assertProfilePermissions(profile['toolPreset'])
            const split = profile['modelId'].indexOf('/')
            if (split < 1) throw new SpaceStateError('page/forbidden', 'select an available provider/model for the Agent')
            const llm = ctx.get('llm')
            if (llm === undefined) throw new Error('native Agent configuration requires the model registry')
            await llm.resolveModelInfo(profile['modelId'].slice(0, split), profile['modelId'].slice(split + 1))
          }
        }
        if (operation === 'agentDispatch' || operation === 'agentControl'
          && fields['action'] !== 'cancel') {
          const memberId = typeof fields['agentProfile'] === 'string' ? fields['agentProfile']
            : typeof fields['attemptId'] === 'string' ? registry.getRun(fields['attemptId']).ownerPrincipalId : null
          const member = memberId === null ? undefined : registry.getAgent(memberId)
          if (member === undefined) throw new SpaceStateError('page/not-found', 'the task-owning Agent is unavailable')
          assertProfilePermissions(member.toolPreset)
        }
        if (operation === 'spaceQuery' && fields['view'] === 'list') {
          const spaces = registry.visibleSpaces('owner').sort((left, right) => left.id.localeCompare(right.id))
          const cursor = fields['cursor']
          const start = typeof cursor === 'string' ? Math.max(0, spaces.findIndex(space => space.id === cursor) + 1) : 0
          const limit = typeof fields['limit'] === 'number' ? fields['limit'] : 50
          const selected = spaces.slice(start, start + limit)
          const authorization = ctx.get('sessionProjections')?.stateOf(agent.session, 'nativeConversationAuthorization')
          const modelId = authorization?.modelId ?? (agent.options.provider !== undefined && agent.options.model !== undefined
            ? `${agent.options.provider}/${agent.options.model}` : null)
          return json({ items: selected.map(space => ({ spaceId: space.id, title: space.title, revision: space.revision,
            dataRoot: { sourceKind: 'space', scopeId: space.id, objectId: 'root' },
            sessionRoot: { sourceKind: 'session', scopeId: space.id, objectId: 'root' },
            fileRoots: registry.snapshot(space.id, 'owner').mounts.filter(mount => mount.status === 'active').map(mount =>
              ({ sourceKind: 'files', scopeId: mount.id, objectId: 'root', name: mount.label })),
            status: space.archived ? 'archived' : 'active', homeNodeId: space.homeNodeId })), total: spaces.length,
          conversation: { modelId,
            toolPreset: ctx.get('permissionPresets')?.current(agent.session) ?? null },
          nextCursor: start + selected.length < spaces.length ? selected.at(-1)?.id ?? null : null })
        }
        const spaceId = spaceFor(fields)
        const bound = await operations(spaceId, requestId)
        const result = await bound[operation](args, signal, call)
        const value = result !== null && typeof result === 'object' && !Array.isArray(result) ? result : null
        const resource = value?.['executionResource']
        const resourceProjectId = resource !== null && typeof resource === 'object' && !Array.isArray(resource)
          && typeof resource['projectId'] === 'string' ? resource['projectId'] : undefined
        const selectedProjectId = typeof fields['projectId'] === 'string' ? fields['projectId']
          : typeof value?.['projectId'] === 'string' ? value['projectId']
            : typeof fields['primaryProjectId'] === 'string' ? fields['primaryProjectId'] : resourceProjectId
        const currentSpace = registry.getSpace(spaceId)
        if (currentSpace !== undefined && !currentSpace.archived) {
          const project = selectedProjectId === undefined ? undefined : registry.getPage(selectedProjectId)
          selectNativeConversationContext(ctx, registry, agent, spaceId, project !== undefined
            && project.lifecycle !== 'active' ? null : selectedProjectId)
        }
        return result
      }
      const result = pending.catch(() => undefined).then(execute)
      pending = result
      return result
    }) as CantiluneExecution[K]
  return forwardedExecution(forward)
}

/**
 * Build the full tool execution table from one per-operation forwarder.
 * @param forward - returns the handler for the named operation.
 * @returns a handler for every Cantilune tool operation.
 */
export function forwardedExecution(
  forward: <K extends CantiluneOperation>(operation: K) => CantiluneExecution[K],
): CantiluneExecution {
  return {
    spaceQuery: forward('spaceQuery'), spaceApply: forward('spaceApply'), projectQuery: forward('projectQuery'),
    projectApply: forward('projectApply'), projectPlan: forward('projectPlan'), contentFind: forward('contentFind'),
    contentRead: forward('contentRead'), contentEdit: forward('contentEdit'), contentOrganize: forward('contentOrganize'),
    taskQuery: forward('taskQuery'), taskApply: forward('taskApply'), taskPlan: forward('taskPlan'),
    taskTransition: forward('taskTransition'), reviewDecide: forward('reviewDecide'), reviewRequest: forward('reviewRequest'), projectRun: forward('projectRun'), teamQuery: forward('teamQuery'),
    teamApply: forward('teamApply'), activityUndo: forward('activityUndo'), agentDispatch: forward('agentDispatch'), agentObserve: forward('agentObserve'),
    agentControl: forward('agentControl'), artifactSubmit: forward('artifactSubmit'),
    projectGraphOverview: forward('projectGraphOverview'),
    projectGraphExpand: forward('projectGraphExpand'),
    projectGraphPath: forward('projectGraphPath'),
    projectGraphInspect: forward('projectGraphInspect'),
    projectGraphChanges: forward('projectGraphChanges'),
    projectExecutionNext: forward('projectExecutionNext'),
    projectCheckpoint: forward('projectCheckpoint'),
    dataTreeQuery: forward('dataTreeQuery'),
    dataObjectRead: forward('dataObjectRead'),
    dataReferenceResolve: forward('dataReferenceResolve'),
    dataChangeApply: forward('dataChangeApply'),
    dataHistoryQuery: forward('dataHistoryQuery'),
    dataSnapshotCreate: forward('dataSnapshotCreate'),
    dataChangeObserve: forward('dataChangeObserve'),
  }
}
