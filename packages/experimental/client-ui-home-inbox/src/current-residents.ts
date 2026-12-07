/** Filter resident rows against the current Space persona authorization. */
import type { Context } from '@moonweaveai/cordis'
import type { ResidentView } from '@moonweaveai/cantilune-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/cantilune-experimental-space-peer-auth'
import type {} from '@moonweaveai/cantilune-space'

/**
 * Check that the member may read this resident's current persona in the bound Space.
 * @param registry - Space page access owner.
 * @param member - verified requester.
 * @param resident - resident roster entry.
 * @returns whether the resident is visible to this member and its state is available to project.
 */
export function canReadResident(
  registry: Context['spaceRegistry'], member: VerifiedSpaceMember, resident: ResidentView,
): resident is ResidentView & { readonly state: Exclude<ResidentView['state'], 'archived'> } {
  if (resident.state === 'archived' || resident.charter.personaPage.spaceId !== member.spaceId) return false
  try {
    registry.assertPageAction(resident.charter.personaPage.pageId, member.principalId, 'read')
    return true
  } catch (denied: unknown) {
    if (denied instanceof Error && denied.name === 'SpaceStateError') return false
    throw denied
  }
}

/** A projected row and the roster entry used to assemble it. */
export interface ResidentProjection<Row> {
  readonly row: Row
  readonly resident: ResidentView
}

/**
 * Withdraw results if their roster or persona access changed while a ledger read was pending.
 * @param registry - Space page access owner.
 * @param member - verified requester.
 * @param current - current resident roster.
 * @param projected - assembled rows in display order.
 * @returns rows whose current resident state, charter and access still match.
 */
export function currentResidentRows<Row>(
  registry: Context['spaceRegistry'], member: VerifiedSpaceMember, current: readonly ResidentView[],
  projected: readonly ResidentProjection<Row>[],
): Row[] {
  const residents = new Map(current.map(resident => [resident.id, resident]))
  return projected.flatMap(({ resident, row }) => {
    const now = residents.get(resident.id)
    return now !== undefined && now.state === resident.state && now.charterRevision === resident.charterRevision
      && canReadResident(registry, member, now) ? [row] : []
  })
}
