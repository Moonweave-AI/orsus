/** Authorized personnel discovery and creation of confined AI profiles. @module dsh-cantilune-tools/team */

import SpaceRegistry, { SpaceStateError, pageMutationRevision, type SpaceDirectoryAgentCreated, type SpaceDirectoryAgentRequest } from '@moonweaveai/cantilune-space'
import { teamMembers } from '@moonweaveai/cantilune-space/types'
import { snapshotJsonValue, type JsonValue } from '@moonweaveai/cantilune-util-values'
import type { CantiluneArguments, CantiluneExecution } from './types.ts'

/** Host authority for a selected logical space; delegated executions can deny profile management. */
export interface NativeTeamContext {
  readonly registry: SpaceRegistry
  readonly spaceId: string
  readonly actorId: string
  readonly assertSpace: (spaceId: string) => void
  readonly assertRead: (pageId: string) => void
  readonly assertManageTeam: (spaceId: string) => void
  /** Validate the available model and constrain the requested preset to the calling Session's current permissions. */
  readonly assertProfile: (profile: { modelId: string; toolPreset: string; mayOwnTasks: boolean }) => void
  /**
   * Create the agent through the one agent runtime; the Space then lists it as a directory projection.
   * @param request - validated profile and the caller's retry identity.
   * @returns the created agent's id, Space anchor page, and charter revision.
   */
  readonly createAgent: (request: SpaceDirectoryAgentRequest) => Promise<SpaceDirectoryAgentCreated>
  /**
   * Reverse one recorded operation.
   * @param request - activity row, retry identity, and the Session tool call that issued the undo.
   * @returns the reversed row and the row that records the undo.
   */
  readonly undoActivity: (request: {
    readonly activityId: string
    readonly requestId: string
    readonly origin: ActivityOrigin
  }) => Promise<{ readonly activityId: string; readonly undoActivityId: string; readonly operation: string }>
}

/** Permission preset a Space tool preset maps to: read-only agents start careful, every other preset balanced. */
function permissionPresetOf(toolPreset: string): 'careful' | 'balanced' {
  return toolPreset === 'read-only' ? 'careful' : 'balanced'
}

type TeamExecution = Pick<CantiluneExecution, 'teamQuery' | 'teamApply' | 'activityUndo'>
type ActivityOrigin = { readonly kind: 'session-tool-call'; readonly sessionId: string; readonly toolCallId: string }
function json(value: unknown): JsonValue {
  const result = snapshotJsonValue(value)
  if (result === undefined) throw new Error('native personnel result is not lossless JSON')
  return result as JsonValue
}

/**
 * Read existing human and AI members and create AI profiles with selected-page access only.
 * Creation preserves durable request receipts and never updates an existing profile or creates a human identity.
 * @param context - fixed authorizer, selected space, current read and team-management authority, and model/preset validation.
 * @returns semantic personnel callbacks for the space capability group.
 */
export function createNativeTeamExecution(context: NativeTeamContext): TeamExecution {
  const { registry, spaceId, actorId } = context
  const authorize = (id: string): void => {
    if (id !== spaceId) throw new SpaceStateError('page/forbidden', 'the personnel tool belongs to another space')
    context.assertSpace(spaceId)
  }
  const members = () => {
    const state = registry.snapshot(spaceId, actorId)
    return teamMembers(state).filter((member) => {
      const agent = state.agents.find(item => item.id === member.id)
      const pageId = agent?.pageId ?? state.directoryAgents?.find(item => item.id === member.id)?.pageId
      if (pageId === undefined) return member.kind === 'human'
      try { context.assertRead(pageId); return true } catch (error) {
        if (error instanceof SpaceStateError && (error.code === 'page/forbidden' || error.code === 'page/not-found')) return false
        throw error
      }
    }).map((member) => {
      const agent = state.agents.find(item => item.id === member.id)
      const pageId = agent?.pageId ?? state.directoryAgents?.find(item => item.id === member.id)?.pageId
      const page = pageId === undefined ? undefined : registry.getPage(pageId)
      const fields = { name: member.name, responsibility: member.responsibility, roleDescription: member.roleDescription }
      return { id: member.id, kind: member.kind, name: fields.name.slice(0, 4000),
        responsibility: fields.responsibility.slice(0, 4000), roleDescription: fields.roleDescription.slice(0, 4000),
        modelId: member.modelId, status: member.status, mayOwnTasks: agent?.mayOwnTasks ?? true,
        pageId: pageId ?? null, revision: page === undefined ? null : pageMutationRevision(page),
        permissions: member.permissions,
        truncatedFields: Object.entries(fields).filter(([, value]) => value.length > 4000).map(([key]) => key) }
    })
  }
  const getMember = (id: string) => {
    const member = members().find(item => item.id === id)
    if (member === undefined) throw new SpaceStateError('page/not-found', 'the selected member is unavailable in this space')
    return member
  }
  const validateProfile = (args: CantiluneArguments<'teamApply'>): void => {
    for (const [field, value] of Object.entries(args.profile)) {
      if (typeof value === 'string' && value.trim() === '') throw new SpaceStateError('forbidden', `profile.${field} must not be empty`)
    }
    const slash = args.profile.modelId.indexOf('/')
    if (slash <= 0 || slash === args.profile.modelId.length - 1) {
      throw new SpaceStateError('forbidden', 'profile.modelId must select an explicit available provider/model')
    }
    context.assertProfile(args.profile)
  }
  return {
    async teamQuery(args, signal) {
      signal.throwIfAborted()
      authorize(args.spaceId)
      if (args.view === 'get') {
        if (args.memberId === undefined) throw new SpaceStateError('page/not-found', 'memberId is required to read one member')
        return await Promise.resolve(json(getMember(args.memberId)))
      }
      let items = members()
      if (args.kind !== undefined) items = items.filter(item => item.kind === args.kind)
      if (args.status !== undefined) items = items.filter(item => item.status === args.status)
      if (args.query !== undefined) {
        const query = args.query.toLocaleLowerCase()
        items = items.filter(item => `${item.name}\n${item.responsibility}\n${item.roleDescription}`.toLocaleLowerCase().includes(query))
      }
      items.sort((left, right) => left.id.localeCompare(right.id))
      const limit = args.limit ?? 100
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new SpaceStateError('forbidden', 'limit must be from 1 to 100')
      const start = args.cursor === undefined ? 0 : Math.max(0, items.findIndex(item => item.id === args.cursor) + 1)
      const selected = items.slice(start, start + limit)
      return await Promise.resolve(json({ items: selected, total: items.length,
        nextCursor: start + selected.length < items.length ? selected.at(-1)?.id ?? null : null }))
    },
    async teamApply(args, signal) {
      const validate = (): void => {
        signal.throwIfAborted()
        authorize(args.spaceId)
        context.assertManageTeam(spaceId)
        validateProfile(args)
      }
      return registry.runNativeCommand({ spaceId, actorId, operation: 'team.create', requestId: args.requestId, input: json(args) },
        (cached) => {
          validate()
          if (cached !== null && typeof cached === 'object' && !Array.isArray(cached) && typeof cached['id'] === 'string') getMember(cached['id'])
        }, async () => {
          const { profile } = args
          const created = await context.createAgent({ requestId: args.requestId, name: profile.name, model: profile.modelId,
            systemPrompt: `${profile.duty}\n\n${profile.instructions}`, permissionPreset: permissionPresetOf(profile.toolPreset) })
          return json({ id: created.id, kind: 'ai', name: profile.name, pageId: created.pageId, revision: created.revision,
            modelId: profile.modelId, status: 'active', mayOwnTasks: profile.mayOwnTasks })
        }, () => {
          registry.assertDirectoryAgentCreator()
          if (members().some(member => member.kind === 'ai' && member.name === args.profile.name)) {
            throw new SpaceStateError('page/revision-conflict', 'an AI member already uses this name; query the team and reuse its identity')
          }
        })
    },
    async activityUndo(args, signal, call) {
      signal.throwIfAborted()
      authorize(args.spaceId)
      if (call?.agent === undefined) throw new SpaceStateError('forbidden', 'undo needs the calling Session')
      return json(await context.undoActivity({ activityId: args.activityId, requestId: args.requestId,
        origin: { kind: 'session-tool-call', sessionId: String(call.agent.session.id), toolCallId: String(call.callId) } }))
    },
  }
}
