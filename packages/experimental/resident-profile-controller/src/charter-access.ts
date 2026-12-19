/** Resolve charter references and bind grants to the recorded human Inbox decisions. */

import { createHash } from 'node:crypto'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-agent-preset-registry'
import {
  AGENT_APPROVAL_SECTION, canonicalizeJson, InboxItemId, agentApprovalTrigger,
  type AgentOperation, type HumanInboxItem,
} from '@moonweaveai/orsus-experimental-human-inbox'
import {
  ResidentId, type ApprovalRef, type ApprovalVerdict, type CharterResolver, type PageRef, type ScopeRef,
} from '@moonweaveai/orsus-experimental-resident'
import type SpaceRegistry from '@moonweaveai/orsus-space'
import { SpaceStateError } from '@moonweaveai/orsus-space'

export { AGENT_APPROVAL_SECTION, agentApprovalTrigger, type AgentOperation }

/**
 * Find the persona page an unfinished operation's approval is bound to.
 * @param operation - approved operation.
 * @param residentId - approved agent.
 * @returns the page, or undefined when that operation is not in progress.
 */
export type ApprovedAgentPage = (operation: Exclude<AgentOperation, 'update'>, residentId: ResidentId) => PageRef | undefined

const AGENT_TRIGGER = /^resident:(create|archive|restore):([^:]+)$/
const AGENT_UPDATE_TRIGGER = /^resident:update:([^:]+):([1-9]\d*)(?::([0-9a-f]{64}))?$/

/**
 * Compute the lowercase SHA-256 hex digest of a charter amendment payload for approval trigger binding.
 * @param amendment - exact charter amendment payload submitted to `amendCharter`.
 * @returns 64-character lowercase hex SHA-256 digest.
 */
export function charterAmendmentDigest(amendment: unknown): string {
  return createHash('sha256').update(canonicalizeJson(amendment)).digest('hex')
}

/**
 * Verify that an update approval trigger binds the exact canonical charter amendment payload.
 * @param trigger - trigger string stored on the approval draft or grant.
 * @param amendment - exact charter amendment payload being applied.
 * @returns `true` only when `trigger` carries a 64-char SHA-256 digest matching `amendment`.
 */
export function verifyCharterAmendmentTrigger(trigger: string, amendment: unknown): boolean {
  const match = AGENT_UPDATE_TRIGGER.exec(trigger)
  if (match === null || match[3] === undefined) return false
  return match[3] === charterAmendmentDigest(amendment)
}

/** Request ID prefix identifying a single-use direct human manager grant (never a Human Inbox item). */
export const DIRECT_HUMAN_GRANT_PREFIX = 'direct-human:'

interface DirectHumanGrant {
  readonly requestId: string
  readonly principal: string
  readonly trigger: string
  readonly at: number
}

/**
 * In-process single-operation grant store for direct authenticated human management actions.
 * Distinct from Human Inbox approvals: callers cannot replay a grant after `release()` or forge an ID.
 */
export class DirectHumanGrantStore {
  private readonly active = new Map<string, DirectHumanGrant>()

  /**
   * Issue a scoped direct-human approval reference bound to one principal and lifecycle trigger.
   * @param principal - verified human manager principal id.
   * @param trigger - lifecycle trigger built by {@link agentApprovalTrigger}.
   * @param fixed - optional persisted approval identity used solely when resuming an unfinished durable archive.
   * @returns the approval reference and a release callback that invalidates it immediately.
   */
  issue(
    principal: string,
    trigger: string,
    fixed?: { readonly requestId: string; readonly at: number },
  ): { readonly ref: ApprovalRef; readonly release: () => void } {
    const requestId = fixed?.requestId ?? `${DIRECT_HUMAN_GRANT_PREFIX}${randomUUID()}`
    const at = fixed?.at ?? Date.now()
    const grant: DirectHumanGrant = { requestId, principal, trigger, at }
    this.active.set(requestId, grant)
    return {
      ref: { kind: 'human', principal, at: new Date(at), requestId },
      release: () => {
        if (this.active.get(requestId) === grant) this.active.delete(requestId)
      },
    }
  }

  /**
   * Look up an active grant matching an approval reference.
   * @param approval - approval reference supplied to charter validation.
   * @returns the matching grant, or undefined when absent or mismatched.
   */
  lookup(approval: ApprovalRef): DirectHumanGrant | undefined {
    const grant = this.active.get(approval.requestId)
    if (grant === undefined) return undefined
    if (grant.principal !== approval.principal || grant.at !== approval.at.getTime()) return undefined
    return grant
  }
}

/** What direct agent management adds to the charter resolvers. */
export interface AgentOperations {
  /** Reads unfinished direct agent operations. */
  readonly approvedPage: ApprovedAgentPage
  /** Settles once no admitted operation still needs the resolvers. */
  readonly drain: () => Promise<void>
  /** Active direct-human grants issued by authenticated management operations. */
  readonly directGrants?: DirectHumanGrantStore
}

const NO_AGENT_OPERATIONS: AgentOperations = { approvedPage: () => undefined, drain: () => Promise.resolve() }

/** Install Space, preset, skill, and Inbox resolvers for the controller's lifetime.
 * @param ctx - current Host composition.
 * @param agents - direct agent management; omitted, none is in progress.
 */
export function registerCharterAccess(ctx: Context, agents: AgentOperations = NO_AGENT_OPERATIONS): void {
  const register = (scope: Context, resolver: CharterResolver, label: string): void => {
    scope.effect(() => {
      const unregister = scope.residents.registerCharterResolver(resolver)
      // Sibling effects are disposed concurrently, so removal waits for the operations that still verify against it.
      return async () => {
        await agents.drain()
        unregister()
      }
    }, label)
  }
  register(ctx, {
    hasScope: (scope) => {
      const page = scopePage(ctx.spaceRegistry, scope)
      if (page === undefined) return false
      const binding = ctx.get('localOrganizationSpace')
      return binding === undefined || binding.readOwner()?.spaceId === page.spaceId
    },
    hasHuman: (principal) => {
      const registry = ctx.spaceRegistry
      const human = registry.getPrincipal(principal)
      if (human?.kind !== 'local-user' && human?.kind !== 'account') return false
      const binding = ctx.get('localOrganizationSpace')
      if (binding !== undefined) {
        const spaceId = binding.readOwner()?.spaceId
        return spaceId !== undefined && registry.listMembers(spaceId).some(member =>
          member.principalId === principal && member.status === 'active')
      }
      return registry.listSpaces().some(space => registry.listMembers(space.id).some(member =>
        member.principalId === principal && member.status === 'active'))
    },
  }, 'resident profile charter references')
  ctx.inject(['agentPresets'], (scope) => {
    register(scope, {
      hasPreset: async id => (await scope.agentPresets.list()).some(preset => preset.id === id && preset.broken === undefined),
    }, 'resident profile Agent presets')
  })
  ctx.inject(['skills'], (scope) => {
    register(scope, {
      hasSkill: async name => (await scope.skills.list()).some(skill => skill.name === name),
    }, 'resident profile skills')
  })
  ctx.inject(['humanInbox'], (scope) => {
    register(scope, {
      verifyApproval: (approval, persona, amendment) => (
        verifyApproval(scope, approval, persona, agents.approvedPage, agents.directGrants, amendment)
      ),
    }, 'resident profile charter approvals')
  })
}

function verifyApproval(
  ctx: Context,
  approval: ApprovalRef,
  persona: PageRef,
  approvedPage: ApprovedAgentPage,
  directGrants?: DirectHumanGrantStore,
  expectedAmendment?: unknown,
): ApprovalVerdict | undefined {
  if (approval.requestId.startsWith(DIRECT_HUMAN_GRANT_PREFIX)) {
    const grant = directGrants?.lookup(approval)
    if (grant === undefined) return 'request-not-granted'
    if (!agentTriggerMatches(grant.trigger, persona, approvedPage, ctx, expectedAmendment)) return 'request-not-granted'
    return managerVerdict(ctx, approval.principal, persona)
  }
  const inbox = ctx.humanInbox
  const item = inbox.get(InboxItemId(approval.requestId))
  if (item === undefined) return undefined
  // Every grant this resolver accepts needs the organization owner or an admin, so a persona editor cannot change a charter.
  if (item.section !== AGENT_APPROVAL_SECTION) return undefined
  const granted = item.from.kind === 'agent'
    ? postedByStandingAgent(ctx, item, approval)
    : item.state === 'approved' && item.to.includes(approval.principal)
      && inbox.audit(item.id).some(entry => entry.action === 'approved' && entry.actor.kind === 'human'
        && entry.actor.principal === approval.principal && entry.at === approval.at.getTime())
  if (!granted) return 'request-not-granted'
  if (!agentApproval(item, item.basis.trigger ?? '', persona, approval.principal, approvedPage, ctx, expectedAmendment)) {
    return 'request-not-granted'
  }
  return managerVerdict(ctx, approval.principal, persona)
}

/**
 * An agent's operation counts when its brief to the accountable owner was posted by that agent, and the agent still
 * holds a workforce autonomy of L2 or more: a member approved the call at L2, and L3 acts and reports.
 */
function postedByStandingAgent(ctx: Context, item: HumanInboxItem, approval: ApprovalRef): boolean {
  if (item.kind !== 'brief' || item.from.kind !== 'agent' || !item.to.includes(approval.principal)) return false
  const creator = item.from.resident
  const resident = ctx.residents.get(creator)
  if (resident === undefined || resident.state === 'archived' || resident.charter.autonomy.workforce < 2) return false
  return ctx.humanInbox.audit(item.id).some(entry => entry.action === 'posted' && entry.actor.kind === 'agent'
    && entry.actor.resident === creator && entry.at === approval.at.getTime())
}

/** Only the request of the deciding human or of the standing agent counts, and only for the operation it names. */
function agentApproval(
  item: HumanInboxItem,
  trigger: string,
  persona: PageRef,
  principal: string,
  approvedPage: ApprovedAgentPage,
  ctx: Context,
  expectedAmendment?: unknown,
): boolean {
  if (item.from.kind === 'human' && (item.kind !== 'draft' || item.from.principal !== principal)) return false
  return agentTriggerMatches(trigger, persona, approvedPage, ctx, expectedAmendment)
}

function agentTriggerMatches(
  trigger: string,
  persona: PageRef,
  approvedPage: ApprovedAgentPage,
  ctx: Context,
  expectedAmendment?: unknown,
): boolean {
  const update = AGENT_UPDATE_TRIGGER.exec(trigger)
  if (update !== null) {
    if (update[3] === undefined || expectedAmendment === undefined) return false
    if (!verifyCharterAmendmentTrigger(trigger, expectedAmendment)) return false
    const resident = ctx.residents.get(ResidentId(String(update[1])))
    return resident !== undefined && String(resident.charterRevision) === update[2]
      && samePage(resident.charter.personaPage, persona)
  }
  const named = AGENT_TRIGGER.exec(trigger)
  if (named === null) return false
  return samePage(approvedPage(named[1] as 'create' | 'archive' | 'restore', ResidentId(String(named[2]))), persona)
}

function samePage(page: PageRef | undefined, expected: PageRef): boolean {
  return page?.spaceId === expected.spaceId && page.pageId === expected.pageId
}

function scopePage(registry: SpaceRegistry, scope: ScopeRef): ReturnType<SpaceRegistry['getPage']> {
  const page = registry.getPage(scope.id)
  if (page?.lifecycle !== 'active') return undefined
  if (scope.kind === 'project-object' && page.project === undefined && page.kind !== 'task') return undefined
  return page
}

function permitsPageAction(registry: SpaceRegistry, id: string, principal: string, action: 'read' | 'write'): boolean {
  try {
    registry.assertPageAction(id, principal, action)
    return true
  } catch (error: unknown) {
    if (error instanceof SpaceStateError) return false
    throw error
  }
}

/** The organization owner, or an admin of the organization's Space, may decide a lifecycle approval. */
function managerVerdict(ctx: Context, principal: string, persona: PageRef): ApprovalVerdict {
  const registry = ctx.spaceRegistry
  const human = registry.getPrincipal(principal)
  if (human?.kind !== 'local-user' && human?.kind !== 'account') return 'not-human'
  const membership = registry.listMembers(persona.spaceId).find(entry => entry.principalId === principal)
  if (membership?.status !== 'active') return 'not-a-member'
  const binding = ctx.get('localOrganizationSpace')
  const owner = binding?.readOwner()
  if (membership.role !== 'owner' && membership.role !== 'admin') return 'not-an-editor'
  if (binding !== undefined && (owner?.spaceId !== persona.spaceId
    || (membership.role === 'owner' && owner.principalId !== principal))) return 'not-an-editor'
  const page = registry.getPage(persona.pageId)
  if (page === undefined) return 'accepted'
  if (page.spaceId !== persona.spaceId || page.lifecycle !== 'active') return 'not-an-editor'
  return permitsPageAction(registry, persona.pageId, principal, 'write') ? 'accepted' : 'not-an-editor'
}
