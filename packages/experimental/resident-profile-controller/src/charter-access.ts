/** Resolve charter references and bind grants to the recorded human Inbox decisions. */

import type { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/dsh-brand'
import type {} from '@moonweaveai/dsh-agent-preset-registry'
import { InboxItemId, type HumanInboxItem } from '@moonweaveai/dsh-experimental-human-inbox'
import {
  CharterProposalId, ResidentId, type ApprovalRef, type ApprovalVerdict, type CharterResolver, type PageRef, type ScopeRef,
} from '@moonweaveai/dsh-experimental-resident'
import type { RequisitionId, WorkforceProposalId } from '@moonweaveai/dsh-experimental-workforce'
import type SpaceRegistry from '@moonweaveai/dsh-space'
import { SpaceStateError } from '@moonweaveai/dsh-space'

/** Human Inbox section holding proposals to change an existing charter. */
export const CHARTER_APPROVAL_SECTION = 'resident-charter'

/** Human Inbox section holding the recorded decisions behind direct agent management. */
export const AGENT_APPROVAL_SECTION = 'resident-lifecycle'

/** A direct agent management operation that records a human decision. */
export type AgentOperation = 'create' | 'update' | 'archive' | 'restore'

/**
 * Find the persona page an unfinished operation's approval is bound to.
 * @param operation - approved operation.
 * @param residentId - approved agent.
 * @returns the page, or undefined when that operation is not in progress.
 */
export type ApprovedAgentPage = (operation: Exclude<AgentOperation, 'update'>, residentId: ResidentId) => PageRef | undefined

const AGENT_TRIGGER = /^resident:(create|archive|restore):([^:]+)$/
const AGENT_UPDATE_TRIGGER = /^resident:update:([^:]+):([1-9]\d*)$/

/**
 * Build the Inbox trigger of one direct agent management decision.
 * @param operation - approved operation.
 * @param residentId - approved agent.
 * @param revision - charter revision an update replaces.
 * @returns the trigger stored in the approval item.
 */
export function agentApprovalTrigger(operation: AgentOperation, residentId: string, revision?: number): string {
  return `resident:${operation}:${residentId}${revision === undefined ? '' : `:${revision}`}`
}

const REQUISITION_TRIGGER = /^workforce:(requisition|assembly-approval):([^:]+):([1-9]\d*)(:retry:[1-9]\d*)?$/
const LIFECYCLE_TRIGGER = /^workforce:(offboarding|rehire):([^:]+)$/

/** Build the exact Inbox trigger for a staged charter revision.
 * @param residentId - resident whose effective charter is being revised.
 * @param proposalId - staged revision.
 * @returns the trigger stored in the approval item.
 */
export function charterApprovalTrigger(residentId: string, proposalId: string): string {
  return `charter:${encodeURIComponent(residentId)}:${proposalId}`
}

/** What direct agent management adds to the charter resolvers. */
export interface AgentOperations {
  /** Reads unfinished direct agent operations. */
  readonly approvedPage: ApprovedAgentPage
  /** Settles once no admitted operation still needs the resolvers. */
  readonly drain: () => Promise<void>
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
      verifyApproval: (approval, persona) => verifyApproval(scope, approval, persona, agents.approvedPage),
    }, 'resident profile charter approvals')
  })
}

function verifyApproval(
  ctx: Context, approval: ApprovalRef, persona: PageRef, approvedPage: ApprovedAgentPage,
): ApprovalVerdict | undefined {
  const inbox = ctx.humanInbox
  const item = inbox.get(InboxItemId(approval.requestId))
  if (item === undefined) return undefined
  const trigger = item.basis.trigger ?? ''
  const requisition = REQUISITION_TRIGGER.exec(trigger)
  const lifecycle = LIFECYCLE_TRIGGER.exec(trigger)
  const agent = item.section === AGENT_APPROVAL_SECTION
  const ownerRequired = agent || requisition !== null || lifecycle !== null
  if (!ownerRequired && item.section !== CHARTER_APPROVAL_SECTION) return undefined
  if (item.state !== 'approved' || !item.to.includes(approval.principal)
    || !inbox.audit(item.id).some(entry => entry.action === 'approved' && entry.actor.kind === 'human'
      && entry.actor.principal === approval.principal && entry.at === approval.at.getTime())) return 'request-not-granted'
  if (agent) {
    if (!agentApproval(ctx, item, trigger, persona, approval.principal, approvedPage)) return 'request-not-granted'
  } else if (requisition !== null) {
    if (!assemblyApproval(ctx, item, requisition, persona, approval.principal)) return 'request-not-granted'
  } else if (lifecycle !== null) {
    if (!lifecycleApproval(ctx, item, lifecycle, persona, approval.principal)) return 'request-not-granted'
  } else if (!charterApproval(ctx, item, trigger, persona)) {
    return 'request-not-granted'
  }
  return editorVerdict(ctx, approval.principal, persona, ownerRequired)
}

/** Only the deciding human's own request counts, and only for the operation it names while that operation applies. */
function agentApproval(
  ctx: Context, item: HumanInboxItem, trigger: string, persona: PageRef, principal: string, approvedPage: ApprovedAgentPage,
): boolean {
  if (item.kind !== 'draft' || item.from.kind !== 'human' || item.from.principal !== principal) return false
  const update = AGENT_UPDATE_TRIGGER.exec(trigger)
  if (update !== null) {
    const resident = ctx.residents.get(ResidentId(String(update[1])))
    return resident !== undefined && String(resident.charterRevision) === update[2]
      && samePage(resident.charter.personaPage, persona)
  }
  const named = AGENT_TRIGGER.exec(trigger)
  if (named === null) return false
  return samePage(approvedPage(named[1] as 'create' | 'archive' | 'restore', ResidentId(String(named[2]))), persona)
}

function assemblyApproval(ctx: Context, item: HumanInboxItem, parts: RegExpExecArray, persona: PageRef, principal: string): boolean {
  const key = parts[2]
  if (key === undefined) return false
  const id = brandString<RequisitionId>(key)
  const workforce = ctx.get('workforce')
  const row = workforce?.requisition(id)
  const page = ctx.get('roleTemplates')?.personaForAssembly(id)
  if (row?.state !== 'assembly' || row.approval.decision !== 'approved'
    || row.approval.revision !== row.revision || row.request.revision !== row.revision || String(row.revision) !== parts[3]
    || !samePage(page, persona) || workforce?.records().some(record => record.requisitionId === id) === true) return false
  const registry = ctx.spaceRegistry
  if (!row.scopes.every(({ scope, access }) => {
    const target = scopePage(registry, scope)
    return target?.spaceId === persona.spaceId && permitsPageAction(registry, target.id, principal, access)
  })) return false
  if (parts[1] === 'requisition') {
    return parts[4] === undefined && item.kind === 'requisition' && row.request.inboxItemId === item.id
      && row.approval.inboxItemId === item.id && row.approval.by.kind === 'human' && row.approval.by.principal === principal
  }
  return item.kind === 'approval' && row.approval.by.kind === 'agent' && item.from.kind === 'agent'
    && row.approval.by.resident === item.from.resident && item.to.length === 1
}

function lifecycleApproval(ctx: Context, item: HumanInboxItem, parts: RegExpExecArray, persona: PageRef, principal: string): boolean {
  const key = parts[2]
  if (key === undefined) return false
  const workforce = ctx.get('workforce')
  const proposal = workforce?.proposal(brandString<WorkforceProposalId>(key))
  if (item.kind !== 'approval' || proposal?.state !== 'executed' || proposal.type !== parts[1] || proposal.inboxItemId !== item.id) return false
  const resident = ctx.residents.get(proposal.residentId)
  const record = workforce?.record(proposal.residentId)
  const state = proposal.type === 'offboarding' ? 'offboarding' : 'assembly'
  const transition = record?.history[proposal.recordSeq]
  return samePage(resident?.charter.personaPage, persona) && record?.state === state
    && transition?.kind === 'transition' && transition.to === state && transition.approvalRequestId === item.id
    && transition.by.kind === 'human' && transition.by.principal === principal
}

function charterApproval(ctx: Context, item: HumanInboxItem, trigger: string, persona: PageRef): boolean {
  if (item.kind !== 'draft') return false
  const resident = ctx.residents.list().find(candidate => samePage(candidate.charter.personaPage, persona))
  if (resident === undefined) return false
  const prefix = charterApprovalTrigger(resident.id, '')
  if (!trigger.startsWith(prefix)) return false
  const draft = ctx.residentCharters.getCharterProposal(CharterProposalId(trigger.slice(prefix.length)), resident.id)
  return draft?.baseRevision === resident.charterRevision && samePage(draft.charter.personaPage, persona)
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

function editorVerdict(ctx: Context, principal: string, persona: PageRef, ownerRequired: boolean): ApprovalVerdict {
  const registry = ctx.spaceRegistry
  const human = registry.getPrincipal(principal)
  if (human?.kind !== 'local-user' && human?.kind !== 'account') return 'not-human'
  const membership = registry.listMembers(persona.spaceId).find(entry => entry.principalId === principal)
  if (membership?.status !== 'active') return 'not-a-member'
  if (ownerRequired) {
    const binding = ctx.get('localOrganizationSpace')
    const owner = binding?.readOwner()
    if (membership.role !== 'owner' || (binding !== undefined && (owner?.spaceId !== persona.spaceId
      || owner.principalId !== principal))) return 'not-an-editor'
  }
  const page = registry.getPage(persona.pageId)
  if (page?.spaceId !== persona.spaceId || page.lifecycle !== 'active') return 'not-an-editor'
  return permitsPageAction(registry, persona.pageId, principal, 'write') ? 'accepted' : 'not-an-editor'
}
