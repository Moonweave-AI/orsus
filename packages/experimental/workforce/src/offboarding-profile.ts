/** Organization-profile policy for an owner-reviewed offboarding on a Space Host. */
import type { Context } from '@moonweaveai/cordis'
import schema from '@moonweaveai/schemastery'
import { organizationOwner, organizationSpace } from '@moonweaveai/dsh-experimental-space-peer-auth'
import { OrgCoordinatorUnassigned, OrgRoleNotFound } from '@moonweaveai/dsh-experimental-org'
import { offboardingLogStore, OffboardingHostConfig, registerOffboardingHost } from './offboarding-host.ts'
import { OffboardingFailed } from './offboarding.ts'
import type { CircleId, MemberRef, ResidentId } from './types.ts'

/** Settings for private knowledge drafts and memory reads in a real offboarding. */
export interface OffboardingProfileConfig extends OffboardingHostConfig {
  /** Space receiving private knowledge drafts, or `$local` to use the bound local organization Space. */
  readonly spaceId: string
}

/** Loader schema for enabling the organization-profile adapter. */
export const OffboardingProfileConfig: schema<OffboardingProfileConfig> = schema.intersect([
  OffboardingHostConfig,
  schema.object({ spaceId: schema.string().min(1).required() }),
])

/** Enable the concrete Host adapter when all owning services are available.
 * @param ctx - Workforce plugin scope that has published the lifecycle provider.
 * @param config - configured knowledge draft Space and memory page size.
 * @param ownerPrincipal - configured organization owner or local Space binding.
 */
export async function mountOffboardingProfile(ctx: Context, config: OffboardingProfileConfig,
  ownerPrincipal: string): Promise<void> {
  await ctx.inject(['storageDomain', 'workforce', 'workforceAdmission', 'residents', 'residentControls', 'org',
    'spaceRegistry', 'agentBus', 'humanInbox', 'memory', 'sessionPersistence', 'duties', 'budget',
    'workforceCredentialGrants'], async (scope) => {
    await registerOffboardingHost(scope, {
      factPageSize: config.factPageSize,
      logs: offboardingLogStore(scope.sessionPersistence),
      workforce: scope.workforce,
      residents: scope.residents,
      controls: scope.residentControls,
      org: scope.org,
      space: scope.spaceRegistry,
      bus: scope.agentBus,
      inbox: scope.humanInbox,
      memory: scope.memory,
      duties: scope.duties,
      budget: scope.budget,
      spacePrincipal(resident) {
        if (scope.residents.get(resident) === undefined) throw new OffboardingFailed('resident-missing')
        return resident
      },
      destination(circle, departing) {
        const actor = organizationOwner(scope, ownerPrincipal)
        const spaceId = organizationSpace(scope, config.spaceId)
        const owner: MemberRef = { kind: 'human', principal: actor }
        const principal = scope.spaceRegistry.getPrincipal(actor)
        const member = scope.spaceRegistry.listMembers(spaceId).find(item => item.principalId === actor)
        if (member?.role !== 'owner' || (principal?.kind !== 'account' && principal?.kind !== 'local-user')) {
          throw new OffboardingFailed('draft-reviewer-unavailable')
        }
        const transition = scope.workforce.record(departing)?.history.findLast(item =>
          item.kind === 'transition' && item.to === 'offboarding')
        if (transition?.kind !== 'transition' || transition.by.kind !== 'human'
          || transition.by.principal !== actor || transition.approvalRequestId === undefined) {
          throw new OffboardingFailed('approval')
        }
        const approvalId = transition.approvalRequestId
        return {
          actor, librarian: actor, spaceId, successor: () => successorFor(scope, circle, departing, owner),
          handoffThread: async (from, to) => {
            const account = scope.budget.accountFor({ kind: 'resident', ref: to.kind === 'agent' ? to.resident : from })
            if (account === undefined) throw new OffboardingFailed('budget-account-missing')
            const thread = await scope.agentBus.openThread(owner, {
              topic: 'Workforce offboarding handoff',
              participants: [to],
              budgetRef: account.id,
              requestKey: JSON.stringify(['workforce-offboarding', from, approvalId]),
            })
            return thread.id
          },
        }
      },
      // A lifecycle approval carries no resource grants. Subsequent grants require their own approval.
      freshGrants: async () => ({ scopes: [], memberships: [], pages: [], credentials: [], bus: false }),
    }).catch((error: unknown) => {
      // Rejecting would unload Workforce, and with it resident admission and the credential gate.
      scope.logger.error('workforce: the offboarding host did not start. Every resident stays refused and offboarding is '
        + `unavailable until the cause is repaired and Workforce restarts: ${String(error)}`)
    })
  })
}

function successorFor(ctx: Context, circle: CircleId, departing: ResidentId, owner: MemberRef): MemberRef {
  try {
    const coordinator = ctx.org.coordinatorOf(circle)
    return coordinator.kind === 'agent' && coordinator.resident === departing ? owner : coordinator
  } catch (error) {
    if (error instanceof OrgCoordinatorUnassigned) return owner
    if (error instanceof OrgRoleNotFound && ctx.org.circle(circle)?.coordinatorRole === error.id) return owner
    throw error
  }
}
