/** Team membership, continuable-child provisioning, and roster-owned teardown. */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/orsus-brand'
import type { Agent, AgentOptions } from '@moonweaveai/orsus-agent'
import type { ContentBlock, MessageId } from '@moonweaveai/orsus-llm'
import type { SessionId } from '@moonweaveai/orsus-session'
import { foldSubagentDescriptor } from '@moonweaveai/orsus-subagent'
import { errorMessage, TeamError } from './error.ts'
import type { TeamJournal } from './journal.ts'
import type { TeamRuntimeLifecycle } from './lifecycle.ts'
import {
  bindSessionOrgResident,
  buildOrgPersonaPrefix,
  listActiveOrgResidents,
  matchOrgResident,
  matchOrgResidentIn,
  mergeOrgIdentity,
  pickOrgFields,
  previewSpecialistOrgResident,
  provisionSpecialistOrgResident,
  residentSlug,
  resolveSessionOrgResident,
  toOrgMemberIdentity,
  type OrgResidentQuery,
  type ResolvedOrgResident,
} from './org-bridge.ts'
import { readPersistedSession } from './persisted.ts'
import type { TeamState } from './projection.ts'
import { messageAccepted } from './session-message.ts'
import { TeamId } from './types.ts'
import type {
  OrgMemberIdentity,
  SpawnTeammateRequest,
  SpawnTeammateResult,
  TeamMemberSnapshot,
  TeamMemberView,
} from './types.ts'
import { requiredText } from './validation.ts'

const MEMBER_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u

/**
 * Extract a concise human-readable role label (<= 24 chars) from a teammate description
 * by splitting on `：`, `:`, `—`, or `-` while preserving single ASCII lower-kebab-case slugs.
 * @param description - teammate responsibility or role description.
 * @returns concise trimmed role label, or undefined when empty.
 */
export function extractConciseRoleLabel(description: string | undefined): string | undefined {
  const trimmed = description?.trim() ?? ''
  if (trimmed.length === 0) return undefined
  const head = MEMBER_NAME.test(trimmed)
    ? trimmed
    : (trimmed.split(/[：:—\-]/u)[0]?.trim() || trimmed)
  if (head.length === 0) return undefined
  return head.length <= 24 ? head : head.slice(0, 24).trimEnd()
}

function normKey(value: string | undefined): string {
  return value?.trim().toLowerCase() ?? ''
}

function disambiguateMemberSlug(
  base: string,
  existingNames: ReadonlySet<string>,
  blockedSlugs: ReadonlySet<string>,
): string {
  const cleaned = residentSlug(base)
  if (
    cleaned.length > 0
    && cleaned !== 'lead'
    && !blockedSlugs.has(cleaned)
    && !existingNames.has(cleaned)
  ) {
    return cleaned
  }
  const prefix = cleaned.length > 0 && cleaned !== 'lead'
    ? cleaned.slice(0, 48).replace(/-+$/gu, '') || 'worker'
    : 'worker'
  let index = 1
  while (index < 10_000) {
    const candidate = prefix === 'worker' ? `worker-${index}` : `${prefix}-worker-${index}`
    if (!blockedSlugs.has(candidate) && !existingNames.has(candidate)) return candidate
    index += 1
  }
  const fallbackPrefix = prefix.slice(0, 44).replace(/-+$/gu, '') || 'worker'
  return `${fallbackPrefix}-worker-${randomUUID().slice(0, 6)}`
}

/** Caller identity inside one implicit Team. */
export interface TeamMembership {
  readonly root: Agent
  readonly id: TeamId
  readonly role: 'lead' | 'teammate'
  readonly name: string
}

/**
 * Resolve one active Team member by model-facing name, display name, slug, or Org Resident id, including the Lead pseudo-row.
 * @param root - exact live Team Lead.
 * @param state - current Team state.
 * @param rawName - candidate member name, display name, slug, or resident id.
 * @returns resolved durable id and normalized member slug.
 */
export function resolveActiveMember(
  root: Agent,
  state: TeamState,
  rawName: string,
): { id: SessionId; name: string } {
  const name = rawName.trim()
  if (name === 'lead') return { id: root.id, name }
  const lower = name.toLowerCase()
  const slug = residentSlug(name)
  const member = state.members.find(candidate => candidate.name === name)
    ?? state.members.find(candidate => candidate.phase === 'active' && (
      candidate.name.toLowerCase() === lower
      || (slug.length > 0 && candidate.name === slug)
      || (candidate.displayName !== undefined && candidate.displayName.trim().toLowerCase() === lower)
      || (candidate.residentId !== undefined && candidate.residentId === name)
    ))
  if (member === undefined || member.phase !== 'active') {
    throw new TeamError(`active teammate "${name}" not found`, 'TEAM_MEMBER_NOT_FOUND')
  }
  return { id: member.id, name: member.name }
}

/** Owns Team identities and the lifecycle of rostered continuable children. */
export class TeamRoster {
  /**
   * @param ctx - Team service context with Agent, Session, persistence, and subagent services.
   * @param journal - authoritative Lead-log transaction owner.
   * @param lifecycle - shared Team runtime admission cutoff.
   * @param maxMembers - maximum immutable roster entries per Team.
   */
  constructor(
    private readonly ctx: Context,
    private readonly journal: TeamJournal,
    private readonly lifecycle: TeamRuntimeLifecycle,
    private readonly maxMembers: number,
  ) {}

  /**
   * Resolve one exact live Agent's Team role.
   * @param agent - exact live Agent used as the authority credential.
   * @returns its root, Team identity, role, and model-facing name.
   */
  membership(agent: Agent): TeamMembership {
    const membership = this.tryMembership(agent)
    if (membership === undefined) {
      throw new TeamError(`agent "${agent.id}" is not a member of an active Agent Team`, 'TEAM_NOT_MEMBER')
    }
    return membership
  }

  /**
   * Resolve a caller without throwing for scoped installation and lifecycle observers.
   * @param agent - candidate exact live Agent.
   * @returns Team membership, or undefined for non-Team subagents and stale identities.
   */
  tryMembership(agent: Agent): TeamMembership | undefined {
    if (this.ctx.agents.get(agent.id) !== agent) return undefined
    try {
      const parentId = agent.session.header.parentSession
      if (parentId !== undefined) {
        const root = this.ctx.agents.get(parentId)
        if (root !== undefined) {
          const member = this.journal.state(root).members.find(candidate => candidate.id === agent.id)
          if (member?.phase === 'active' || member?.phase === 'provisioning') {
            return { root, id: TeamId(root.id), role: 'teammate', name: member.name }
          }
          // A direct child outside the durable roster is not a teammate. Ordinary
          // host forks are independent roots; subagent descriptors distinguish
          // provider-owned workers that must not receive a nested Team identity.
          if (this.subagentDescriptor(agent)) return undefined
          return { root: agent, id: TeamId(agent.id), role: 'lead', name: 'lead' }
        }
      }
      // A continuation can briefly outlive its parent during child-first teardown.
      // Do not reinterpret that durable child as a new implicit root Team. A host-
      // resumed ordinary fork has no descriptor in its own suffix and remains a
      // valid new root whose inherited Team records stay outside its projected Team state.
      if (this.subagentDescriptor(agent)) return undefined
      return { root: agent, id: TeamId(agent.id), role: 'lead', name: 'lead' }
    } catch {
      // This method is used by lifecycle observers and teardown discovery. A
      // malformed durable stream is surfaced by authoritative Team operations;
      // the non-throwing probe must not veto unrelated Agent lifecycle edges.
      return undefined
    }
  }

  /**
   * List active Org Resident agents mounted on the Host context, if any.
   * @returns active Org residents, or an empty array when Org services are absent.
   */
  listOrgResidents(): ResolvedOrgResident[] {
    return listActiveOrgResidents(this.ctx)
  }

  /**
   * Match a teammate request against active Org Resident agents.
   * @param query - candidate resident id, name, display name, or role.
   * @returns matched Org resident, or undefined when none matches.
   */
  matchOrgResident(query: OrgResidentQuery): ResolvedOrgResident | undefined {
    return matchOrgResident(this.ctx, query)
  }

  /**
   * Resolve the full Org Resident bound to one Team Lead Session, if any.
   * @param rootId - Lead Session identity.
   * @returns resolved Org resident, or undefined when unbound.
   */
  resolveLeadOrgResident(rootId: SessionId): ResolvedOrgResident | undefined {
    return resolveSessionOrgResident(this.ctx, rootId)
  }

  /**
   * Resolve the Org identity bound to one Team Lead Session, if any.
   * @param rootId - Lead Session identity.
   * @returns bound Org identity and model, or undefined when unbound.
   */
  resolveLeadIdentity(rootId: SessionId): (OrgMemberIdentity & { readonly model?: string }) | undefined {
    const resolved = this.resolveLeadOrgResident(rootId)
    if (resolved === undefined) return undefined
    return {
      ...toOrgMemberIdentity(resolved),
      ...resolved.model === undefined ? {} : { model: resolved.model },
    }
  }

  /**
   * Resolve an unclaimed Org Resident for a spawned teammate without colliding with the Lead
   * or any active/provisioning teammate's claimed Org Resident identity.
   * @param root - exact live Team Lead Agent.
   * @param query - candidate resident id, name, display name, or role.
   * @param extraMembers - optional simulated members already planned earlier in the same wave.
   * @param extraResidents - optional simulated specialist residents planned earlier in the same wave.
   * @returns Lead resident, claimed resident ids, resolved unclaimed resident (if any), and whether a collision occurred.
   */
  resolveUnclaimedOrgResident(
    root: Agent,
    query: OrgResidentQuery,
    extraMembers: readonly Pick<TeamMemberSnapshot, 'phase' | 'residentId' | 'displayName'>[] = [],
    extraResidents: readonly ResolvedOrgResident[] = [],
  ): {
    readonly leadOrg: ResolvedOrgResident | undefined
    readonly claimedResidentIds: Set<string>
    readonly matchedOrg: ResolvedOrgResident | undefined
    readonly collided: boolean
  } {
    const leadOrg = this.resolveLeadOrgResident(root.id)
    const state = this.journal.state(root)
    const claimedResidentIds = new Set<string>()
    const claimedDisplayNames = new Set<string>()
    if (leadOrg !== undefined) {
      claimedResidentIds.add(leadOrg.residentId)
      const leadDisplay = normKey(leadOrg.displayName)
      if (leadDisplay.length > 0) claimedDisplayNames.add(leadDisplay)
    }
    for (const existing of [...state.members, ...extraMembers]) {
      if (existing.phase !== 'active' && existing.phase !== 'provisioning') continue
      if (existing.residentId !== undefined) {
        claimedResidentIds.add(existing.residentId)
        const existingDisplay = normKey(existing.displayName)
        if (existingDisplay.length > 0) claimedDisplayNames.add(existingDisplay)
      }
    }

    const activeResidents = extraResidents.length === 0
      ? this.listOrgResidents()
      : [...this.listOrgResidents(), ...extraResidents]
    const unclaimedResidents = activeResidents.filter(row => !claimedResidentIds.has(row.residentId))
    const directMatch = matchOrgResidentIn(activeResidents, query)

    const reqResidentNorm = normKey(query.residentId)
    const reqNameNorm = normKey(query.name)
    const reqDisplayNorm = normKey(query.displayName)
    const reqNameSlug = residentSlug(query.name ?? '')
    const leadIdNorm = normKey(leadOrg?.residentId)
    const leadDisplayNorm = normKey(leadOrg?.displayName)
    const leadSlugNorm = normKey(leadOrg?.slug)
    const leadDisplaySlug = leadOrg === undefined ? '' : residentSlug(leadOrg.displayName)

    const reqResidentClaimed = reqResidentNorm.length > 0
      && [...claimedResidentIds].some(id => normKey(id) === reqResidentNorm)
    const directMatchClaimed = directMatch !== undefined && claimedResidentIds.has(directMatch.residentId)
    const collidesWithLead = leadOrg !== undefined && (
      (reqResidentNorm.length > 0 && reqResidentNorm === leadIdNorm)
      || (reqDisplayNorm.length > 0 && reqDisplayNorm === leadDisplayNorm)
      || (reqNameNorm.length > 0 && (
        reqNameNorm === leadIdNorm
        || reqNameNorm === leadDisplayNorm
        || reqNameNorm === leadSlugNorm
        || (leadDisplaySlug.length > 0 && reqNameNorm === leadDisplaySlug)
        || (reqNameSlug.length > 0 && (reqNameSlug === leadSlugNorm || reqNameSlug === leadDisplaySlug))
      ))
    )
    const collidesWithClaimedDisplay = reqDisplayNorm.length > 0 && claimedDisplayNames.has(reqDisplayNorm)
    const collided = reqResidentClaimed || directMatchClaimed || collidesWithLead || collidesWithClaimedDisplay

    if (!collided) {
      return { leadOrg, claimedResidentIds, matchedOrg: directMatch, collided: false }
    }
    const fallbackOrg = matchOrgResidentIn(unclaimedResidents, query) ?? unclaimedResidents[0]
    return { leadOrg, claimedResidentIds, matchedOrg: fallbackOrg, collided: true }
  }

  /**
   * List the runtime-enriched roster visible to one Team member.
   * @param membership - exact caller membership resolved by this roster.
   * @returns Lead and teammate rows in creation order.
   */
  list(membership: TeamMembership): TeamMemberView[] {
    const { root } = membership
    const state = this.journal.state(root)
    const leadOrg = this.resolveLeadIdentity(root.id)
    const leadModel = explicitLeadModelSelection(root) ?? root.options.model ?? leadOrg?.model
    const result: TeamMemberView[] = [{
      id: root.id,
      name: 'lead',
      role: 'lead',
      status: availability(root),
      ...leadOrg === undefined ? {} : pickOrgFields(leadOrg),
      ...leadModel === undefined ? {} : { model: leadModel },
      diagnostics: [],
    }]
    for (const member of state.members) {
      const live = this.ctx.agents.get(member.id)
      const model = live?.options.model ?? member.model ?? root.options.model
      result.push({
        id: member.id,
        name: member.name,
        role: 'teammate',
        status: member.phase === 'failed'
          ? 'failed'
          : member.phase === 'provisioning'
            ? 'provisioning'
            : availability(live),
        description: member.description,
        provider: member.provider,
        context: member.context,
        ...pickOrgFields(member),
        ...model === undefined ? {} : { model },
        diagnostics: member.error === undefined ? [] : [member.error],
      })
    }
    return result
  }

  /**
   * Create one named, continuable direct child of the Team Lead.
   * @param caller - exact live Lead Agent.
   * @param request - immutable name, description, prompt, context mode, provider, and cancellation.
   * @returns the active roster row.
   */
  async spawn(caller: Agent, request: SpawnTeammateRequest): Promise<SpawnTeammateResult> {
    if (this.lifecycle.disposed) throw new TeamError('Agent Teams service is disposing', 'TEAM_DISPOSED')
    return await this.lifecycle.track(this.spawnAdmitted(caller, request))
  }

  /**
   * Reconcile provisioning state when one Team member Session starts.
   * @param agent - newly started exact live Agent.
   * @param signal - shared runtime cancellation.
   */
  async recoverFor(agent: Agent, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    const membership = this.tryMembership(agent)
    if (membership?.role === 'lead') await this.reconcileProvisioning(membership.root, signal)
  }

  /**
   * Interrupt one live teammate turn without clearing its pending inbox.
   * @param caller - exact live Lead Agent.
   * @param targetName - durable teammate name.
   * @returns the target status sampled before cancellation.
   */
  interrupt(caller: Agent, targetName: string): { previousStatus: 'running' | 'inactive' } {
    const membership = this.membership(caller)
    if (membership.role !== 'lead') throw new TeamError('only the Team Lead can interrupt teammates', 'TEAM_LEAD_REQUIRED')
    const state = this.journal.state(membership.root)
    const target = resolveActiveMember(membership.root, state, targetName)
    if (target.id === membership.root.id) throw new TeamError('the Team Lead cannot interrupt itself', 'TEAM_INVALID_TARGET')
    const live = this.ctx.agents.get(target.id)
    if (live === undefined) return { previousStatus: 'inactive' }
    const previousStatus = availability(live)
    this.ctx.subagents.interrupt(target.id, { kind: 'ancestor', agent: caller })
    return { previousStatus }
  }

  /**
   * Group exact live roster children by their current Lead for runtime teardown.
   * @returns each live Lead and the roster child ids currently in the Agent registry.
   */
  liveChildrenByRoot(): Map<Agent, SessionId[]> {
    const teams = new Map<Agent, SessionId[]>()
    for (const agent of this.ctx.agents.list()) {
      const rootId = agent.session.header.parentSession
      if (rootId === undefined) continue
      const root = this.ctx.agents.get(rootId)
      if (root === undefined
        || !this.journal.state(root).members.some(member => member.id === agent.id)) continue
      const children = teams.get(root) ?? []
      children.push(agent.id)
      teams.set(root, children)
    }
    return teams
  }

  /**
   * Release exact teammate Activations through the continuation lifecycle owner.
   * @param root - exact live Team Lead authorizing release.
   * @param childIds - selected roster child ids.
   */
  async stopTeammates(root: Agent, childIds: readonly SessionId[]): Promise<void> {
    await this.lifecycle.withTimeout(this.ctx.subagents.drainChildren(root, childIds))
  }

  /**
   * Plan the final immutable member slug and Org identity for a teammate spawn,
   * matching the exact collision and disambiguation rules used during creation.
   * @param root - exact live Team Lead Agent.
   * @param input - requested slug, description, and optional explicit Org identity fields.
   * @param childId - generated child session id when executing an actual spawn.
   * @param extraMembers - optional simulated members already planned earlier in the same wave.
   * @param extraNames - optional simulated member slugs already claimed earlier in the same wave.
   * @param extraResidents - optional simulated specialist residents planned earlier in the same wave.
   * @returns resolved Lead/matched Org residents, collision flag, final slug, planned Org identity, and any simulated specialist resident.
   */
  planSpawnIdentity(
    root: Agent,
    input: OrgMemberIdentity & {
      readonly requestedName: string
      readonly description: string
      readonly model?: string
    },
    childId?: SessionId,
    extraMembers: readonly Pick<TeamMemberSnapshot, 'phase' | 'residentId' | 'displayName'>[] = [],
    extraNames?: ReadonlySet<string>,
    extraResidents: readonly ResolvedOrgResident[] = [],
  ): {
    readonly leadOrg: ResolvedOrgResident | undefined
    readonly matchedOrg: ResolvedOrgResident | undefined
    readonly collided: boolean
    readonly name: string
    readonly orgIdentity: OrgMemberIdentity
    readonly simulatedResident?: ResolvedOrgResident
  } {
    const state = this.journal.state(root)
    const existingNames = new Set(state.members.map(existing => existing.name))
    if (extraNames !== undefined) {
      for (const extraName of extraNames) existingNames.add(extraName)
    }
    const { leadOrg, matchedOrg, collided } = this.resolveUnclaimedOrgResident(root, {
      ...input.residentId === undefined ? {} : { residentId: input.residentId },
      name: input.requestedName,
      ...input.displayName === undefined ? {} : { displayName: input.displayName },
      role: input.roleTitle ?? input.description,
    }, extraMembers, extraResidents)

    const leadDisplayNorm = normKey(leadOrg?.displayName)
    const blockedSlugs = new Set<string>()
    if (leadOrg !== undefined) {
      const slugA = normKey(leadOrg.slug)
      const slugB = residentSlug(leadOrg.displayName)
      if (slugA.length > 0) blockedSlugs.add(slugA)
      if (slugB.length > 0) blockedSlugs.add(slugB)
    }
    let name = input.requestedName
    let orgIdentity: OrgMemberIdentity

    if (!collided) {
      orgIdentity = mergeOrgIdentity(input, matchedOrg)
    } else if (matchedOrg !== undefined) {
      orgIdentity = toOrgMemberIdentity(matchedOrg)
      const nameCollides = existingNames.has(input.requestedName)
        || blockedSlugs.has(normKey(input.requestedName))
        || (leadDisplayNorm.length > 0 && normKey(input.requestedName) === leadDisplayNorm)
      if (nameCollides) {
        const replacementBase = matchedOrg.slug || residentSlug(matchedOrg.displayName) || input.requestedName
        name = disambiguateMemberSlug(replacementBase, existingNames, blockedSlugs)
      }
    } else {
      const rawRoleLabel = extractConciseRoleLabel(input.description)
      const roleLabel = rawRoleLabel !== undefined && normKey(rawRoleLabel) !== leadDisplayNorm
        ? rawRoleLabel
        : undefined
      const roleSlug = roleLabel === undefined ? '' : residentSlug(roleLabel)
      if (
        roleSlug.length > 0
        && roleSlug !== 'lead'
        && !blockedSlugs.has(roleSlug)
        && !existingNames.has(roleSlug)
      ) {
        name = roleSlug
      } else {
        name = disambiguateMemberSlug(input.requestedName, existingNames, blockedSlugs)
      }
      orgIdentity = {
        displayName: roleLabel ?? name,
        ...childId === undefined ? {} : { avatarSeed: `member:${childId}` },
      }
    }

    let simulatedResident: ResolvedOrgResident | undefined
    if (childId === undefined && matchedOrg === undefined && orgIdentity.residentId === undefined) {
      const specialistDisplayName = orgIdentity.displayName ?? extractConciseRoleLabel(input.description) ?? name
      const specialistRoleTitle = orgIdentity.roleTitle ?? extractConciseRoleLabel(input.description)
      const specialistModel = input.model ?? explicitLeadModelSelection(root) ?? leadOrg?.model
      const takenIds = new Set([
        ...this.listOrgResidents().map(row => row.residentId),
        ...extraResidents.map(row => row.residentId),
      ])
      let previewIndex = extraResidents.length + 1
      let previewId = `__preview_specialist_${previewIndex}`
      while (takenIds.has(previewId)) {
        previewIndex += 1
        previewId = `__preview_specialist_${previewIndex}`
      }
      const previewed = previewSpecialistOrgResident(this.ctx, {
        name: specialistDisplayName,
        ...specialistRoleTitle === undefined ? {} : { roleTitle: specialistRoleTitle },
        description: input.description,
        ...specialistModel === undefined ? {} : { model: specialistModel },
        ...leadOrg?.residentId === undefined ? {} : { leadResidentId: leadOrg.residentId },
        ...leadOrg?.ownerId === undefined ? {} : { leadOwnerId: leadOrg.ownerId },
      }, previewId, extraResidents)
      if (previewed !== undefined) {
        simulatedResident = previewed
        orgIdentity = mergeOrgIdentity(
          {
            ...orgIdentity,
            residentId: previewed.residentId,
            displayName: previewed.displayName,
            avatarSeed: previewed.avatarSeed,
          },
          previewed,
        )
      }
    }

    return {
      leadOrg,
      matchedOrg,
      collided,
      name,
      orgIdentity,
      ...simulatedResident === undefined ? {} : { simulatedResident },
    }
  }

  /** Perform one creation admitted before the Team runtime disposal cutoff. */
  private async spawnAdmitted(
    caller: Agent,
    request: SpawnTeammateRequest,
  ): Promise<SpawnTeammateResult> {
    const membership = this.membership(caller)
    if (membership.role !== 'lead') {
      throw new TeamError('only the Team Lead can create teammates', 'TEAM_LEAD_REQUIRED')
    }
    const signal = AbortSignal.any([request.signal, this.lifecycle.signal])
    signal.throwIfAborted()
    const root = membership.root
    const requestedName = this.memberName(request.name)
    const description = requiredText(request.description, 'description', 200)
    const provider = requiredText(request.provider, 'provider', 200)
    const leadOverrideModel = explicitLeadModelSelection(root)
    const childId = brandString<SessionId>(randomUUID())

    const prepared = await this.journal.transact(root.id, async () => {
      const state = this.journal.state(root)
      const planned = this.planSpawnIdentity(root, {
        requestedName,
        description,
        ...request.residentId === undefined ? {} : { residentId: request.residentId },
        ...request.displayName === undefined ? {} : { displayName: request.displayName },
        ...request.roleTitle === undefined ? {} : { roleTitle: request.roleTitle },
        ...request.teamId === undefined ? {} : { teamId: request.teamId },
        ...request.teamName === undefined ? {} : { teamName: request.teamName },
        ...request.ownerId === undefined ? {} : { ownerId: request.ownerId },
        ...request.avatarSeed === undefined ? {} : { avatarSeed: request.avatarSeed },
      }, childId)
      const { leadOrg, matchedOrg, name } = planned
      let { orgIdentity } = planned

      if (state.members.some(existing => existing.name === name)) {
        throw new TeamError(`teammate name "${name}" was already used in this Team`, 'TEAM_MEMBER_NAME_TAKEN')
      }
      if (state.members.length >= this.maxMembers) {
        throw new TeamError(`Team member limit ${this.maxMembers} reached`, 'TEAM_MEMBER_LIMIT')
      }

      let effectiveOrg: ResolvedOrgResident | undefined = matchedOrg
      let effectiveModel = request.model ?? leadOverrideModel ?? effectiveOrg?.model

      if (effectiveOrg === undefined && orgIdentity.residentId === undefined) {
        const specialistDisplayName = orgIdentity.displayName ?? extractConciseRoleLabel(description) ?? name
        const specialistRoleTitle = orgIdentity.roleTitle ?? extractConciseRoleLabel(description)
        const promptBrief = request.prompt
          .flatMap(block => (block.type === 'text' ? [block.text.trim()] : []))
          .filter(text => text.length > 0)
          .join('\n')
        const specialistModel = effectiveModel ?? leadOrg?.model
        const provisioned = await provisionSpecialistOrgResident(this.ctx, {
          name: specialistDisplayName,
          ...specialistRoleTitle === undefined ? {} : { roleTitle: specialistRoleTitle },
          description,
          ...promptBrief.length === 0 ? {} : { brief: promptBrief },
          ...specialistModel === undefined ? {} : { model: specialistModel },
          ...leadOrg?.residentId === undefined ? {} : { leadResidentId: leadOrg.residentId },
          ...leadOrg?.ownerId === undefined ? {} : { leadOwnerId: leadOrg.ownerId },
        })
        if (provisioned !== undefined) {
          effectiveOrg = provisioned
          orgIdentity = mergeOrgIdentity(
            {
              ...orgIdentity,
              residentId: provisioned.residentId,
              displayName: provisioned.displayName,
              avatarSeed: provisioned.avatarSeed,
            },
            provisioned,
          )
          effectiveModel = effectiveModel ?? provisioned.model
        }
      }

      const personaPrefix = effectiveOrg === undefined ? undefined : buildOrgPersonaPrefix(effectiveOrg)
      const prompt: ContentBlock[] = personaPrefix === undefined
        ? request.prompt
        : [{ type: 'text', text: personaPrefix }, ...request.prompt]
      const agentOptions = parseModelAgentOptions(effectiveModel)

      const member: TeamMemberSnapshot = {
        id: childId,
        name,
        description,
        provider,
        context: request.context,
        phase: 'provisioning',
        ...orgIdentity,
        ...effectiveModel === undefined ? {} : { model: effectiveModel },
      }
      await this.journal.appendAndFlush(root, 'team/member', { version: 2, teamId: TeamId(root.id), member })
      return { name, orgIdentity, prompt, agentOptions, member }
    })

    const { name, orgIdentity, prompt, agentOptions, member } = prepared
    const releaseResidentBinding = member.residentId === undefined
      ? () => undefined
      : bindSessionOrgResident(this.ctx, childId, member.residentId)

    let initialMessageId: MessageId
    try {
      const started = await this.ctx.subagents.startActivation({
        delivery: 'parent',
        childId,
        provider: request.provider,
        label: orgIdentity.displayName ?? description,
        request: {
          prompt,
          parent: root,
          source: { kind: 'agent-message', form: 'relay', senderSessionId: root.id },
          ...agentOptions === undefined ? {} : { agentOptions },
        },
        signal,
      })
      initialMessageId = started.messageId
      await this.checkpointInitialPrompt(childId, started.messageId, signal)
    } catch (error: unknown) {
      releaseResidentBinding()
      const failed: TeamMemberSnapshot = {
        ...member,
        phase: 'failed',
        error: errorMessage(error),
      }
      try {
        const phase = await this.settleProvisioning(root, failed)
        await this.stopTeammates(root, [childId])
        if (phase === 'active') {
          throw new TeamError(
            `teammate "${name}" became active while its creator reported failure`,
            'TEAM_PROVISIONING_CONFLICT',
            { cause: error },
          )
        }
      } catch (recordError: unknown) {
        throw new AggregateError([error, recordError], 'teammate creation and durable failure recording both failed')
      }
      throw error
    }
    const active = {
      ...member,
      phase: 'active' as const,
    } satisfies TeamMemberSnapshot
    // Once the continuation accepted its first prompt, it is a real child. If
    // this checkpoint fails, keep the in-memory active edge instead of inventing
    // an impossible active -> failed transition; restart reconciliation covers
    // the provisioning-only durable prefix.
    const settledPhase = await this.settleProvisioning(root, active)
    if (settledPhase === 'failed') {
      releaseResidentBinding()
      const conflict = new TeamError(
        `teammate "${name}" was reconciled as failed while creation was in progress`,
        'TEAM_PROVISIONING_CONFLICT',
      )
      try {
        await this.stopTeammates(root, [childId])
      } catch (cleanupError: unknown) {
        /* v8 ignore next -- requires the independently tested HMR settlement conflict and cleanup failure together. */
        throw new AggregateError([conflict, cleanupError], 'provisioning conflict cleanup failed')
      }
      throw conflict
    }
    return { member: this.memberView(active), initialMessageId }
  }

  /** Flush the accepted initial inbox item before the Lead can commit `active`. */
  private async checkpointInitialPrompt(
    childId: SessionId,
    messageId: MessageId,
    signal: AbortSignal,
  ): Promise<void> {
    while (true) {
      signal.throwIfAborted()
      const session = this.ctx.sessions.get(childId)
      if (session === undefined) {
        const stored = await readPersistedSession(this.ctx.sessionPersistence, childId, signal)
        const suffix = stored.events.slice(stored.inheritedEventCount)
        if (messageAccepted(suffix, message => message.id === messageId)) return
        throw new TeamError(
          `teammate "${childId}" initial prompt was not durably accepted`,
          'TEAM_PROVISIONING_CONFLICT',
        )
      }

      const progress = Promise.withResolvers<void>()
      // Abort can win while the durability flush is still pending; mark the
      // later-awaited rejection handled without changing its eventual result.
      void progress.promise.catch(() => undefined)
      const stopEvent = this.ctx.on('session/event', (candidate) => {
        if (candidate === session) progress.resolve()
      })
      const stopDisposed = this.ctx.on('session/disposed', (candidate) => {
        if (candidate === session) progress.resolve()
      })
      const onAbort = (): void => {
        const reason: unknown = signal.reason
        progress.reject(reason instanceof Error
          ? reason
          : new TeamError(`teammate creation aborted: ${errorMessage(reason)}`, 'TEAM_DISPOSED'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      try {
        signal.throwIfAborted()
        await this.ctx.sessions.flush(session)
        // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
        const suffix = session.snapshotEvents(session.inheritedEventCount)
        if (messageAccepted(suffix, message => message.id === messageId)) return
        if (this.ctx.sessions.get(childId) !== session) continue
        await progress.promise
      } finally {
        signal.removeEventListener('abort', onAbort)
        stopDisposed()
        stopEvent()
      }
    }
  }

  /** Settle provisioning-only members from their independently durable child Sessions. */
  private async reconcileProvisioning(root: Agent, signal: AbortSignal): Promise<void> {
    const provisioning = this.journal.state(root).members.filter(member => member.phase === 'provisioning')
    for (const member of provisioning) {
      signal.throwIfAborted()
      // A live child means creation is still completing in this process. Its
      // creator owns the terminal member edge.
      if (this.ctx.agents.get(member.id) !== undefined) continue
      let phase: 'active' | 'failed' = 'failed'
      let failure = 'provisioning did not leave a resumable child Session'
      try {
        const loaded = await readPersistedSession(this.ctx.sessionPersistence, member.id, signal)
        const suffix = loaded.events.slice(loaded.inheritedEventCount)
        const descriptor = foldSubagentDescriptor(suffix)
        const acceptedInitialPrompt = messageAccepted(suffix, message => isTeamInitialPrompt(message, root.id))
        if (loaded.header.parentSession === root.id
          && descriptor?.mode === 'continuable'
          && descriptor.provider === member.provider
          && acceptedInitialPrompt) {
          phase = 'active'
        } else {
          failure = 'persisted child Session does not match the provisioned continuation'
        }
      } catch (error: unknown) {
        failure = `child Session recovery failed: ${errorMessage(error)}`
      }
      signal.throwIfAborted()
      await this.journal.transact(root.id, async () => {
        signal.throwIfAborted()
        const current = this.journal.state(root).members.find(candidate => candidate.id === member.id)
        if (current?.phase !== 'provisioning') return
        const settled: TeamMemberSnapshot = {
          ...current,
          phase,
          ...phase === 'failed' ? { error: failure } : {},
        }
        await this.journal.appendAndFlush(root, 'team/member', {
          version: 2,
          teamId: TeamId(root.id),
          member: settled,
        })
      })
    }
  }

  /** Build one runtime member row after successful creation. */
  private memberView(member: TeamMemberSnapshot & { readonly phase: 'active' }): TeamMemberView {
    const live = this.ctx.agents.get(member.id)
    const model = live?.options.model ?? member.model
    return {
      id: member.id,
      name: member.name,
      role: 'teammate',
      status: availability(live),
      description: member.description,
      provider: member.provider,
      context: member.context,
      ...pickOrgFields(member),
      ...model === undefined ? {} : { model },
      diagnostics: [],
    }
  }

  /**
   * Validate a never-reused model-facing teammate name without mutating Team state.
   * @param value - candidate teammate slug.
   * @returns validated lower-kebab-case teammate name.
   */
  assertMemberName(value: string): string {
    return this.memberName(value)
  }

  /**
   * Fail loud before wave mutations when spawning `additionalCount` new members would exceed `maxMembers`.
   * @param root - exact live Team Lead.
   * @param additionalCount - number of new teammates the operation plans to spawn.
   */
  assertCanSpawn(root: Agent, additionalCount: number): void {
    const state = this.journal.state(root)
    if (state.members.length + additionalCount > this.maxMembers) {
      throw new TeamError(`Team member limit ${this.maxMembers} reached`, 'TEAM_MEMBER_LIMIT')
    }
  }

  /** Validate a never-reused model-facing teammate name. */
  private memberName(value: string): string {
    if (!MEMBER_NAME.test(value) || value.length > 64 || value === 'lead') {
      throw new TeamError(
        'teammate name must be lower-kebab-case, at most 64 characters, and not "lead"',
        'TEAM_INVALID_MEMBER_NAME',
      )
    }
    return value
  }

  /** Append one terminal provisioning edge unless recovery already settled it. */
  private async settleProvisioning(
    root: Agent,
    terminal: TeamMemberSnapshot,
  ): Promise<'active' | 'failed'> {
    return this.journal.transact(root.id, async () => {
      const current = this.journal.state(root).members.find(member => member.id === terminal.id)
      /* v8 ignore next 3 -- the append-only provisioning event is committed by this operation before settlement. */
      if (current === undefined) {
        throw new TeamError(`provisioned teammate "${terminal.id}" disappeared`, 'TEAM_PROVISIONING_CONFLICT')
      }
      if (current.phase !== 'provisioning') return current.phase
      await this.journal.appendAndFlush(root, 'team/member', {
        version: 2,
        teamId: TeamId(root.id),
        member: terminal,
      })
      return terminal.phase === 'active' ? 'active' : 'failed'
    })
  }

  /** Whether a Session's own suffix identifies a provider-owned subagent child. */
  private subagentDescriptor(agent: Agent): boolean {
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    return foldSubagentDescriptor(agent.session.snapshotEvents(agent.session.inheritedEventCount)) !== undefined
  }
}

/** Whether a durable message is the Team Lead's initial activation prompt (or a legacy user-originated prompt). */
function isTeamInitialPrompt(
  message: { readonly source: { readonly kind: string; readonly form?: string; readonly senderSessionId?: string } },
  rootId: SessionId,
): boolean {
  if (message.source.kind === 'user') return true
  return message.source.kind === 'agent-message'
    && message.source.form === 'relay'
    && message.source.senderSessionId === rootId
}

/** Turn availability is independent of whether the Agent is loaded. */
function availability(agent: Agent | undefined): 'running' | 'inactive' {
  return agent?.status === 'running' ? 'running' : 'inactive'
}

/** Read the latest explicit `model/selection` event recorded on the Lead Session, if any. */
function explicitLeadModelSelection(root: Agent): string | undefined {
  // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
  const events = root.session.snapshotEvents()
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event: { readonly type?: string; readonly data?: unknown } | undefined = events[i]
    if (event?.type !== 'model/selection' || typeof event.data !== 'object' || event.data === null) continue
    const data = event.data as Readonly<Record<string, unknown>>
    const model = typeof data['model'] === 'string' ? data['model'].trim() : ''
    if (model.length === 0) continue
    const provider = typeof data['provider'] === 'string' ? data['provider'].trim() : ''
    return provider.length > 0 ? `${provider}/${model}` : model
  }
  return undefined
}

/** Parse a `provider/model` or bare `model` string into child AgentOptions overrides. */
function parseModelAgentOptions(spec: string | undefined): AgentOptions | undefined {
  if (spec === undefined) return undefined
  const trimmed = spec.trim()
  if (trimmed.length === 0) return undefined
  const slash = trimmed.indexOf('/')
  if (slash > 0 && slash < trimmed.length - 1) {
    return { provider: trimmed.slice(0, slash), model: trimmed.slice(slash + 1) }
  }
  return { model: trimmed }
}
