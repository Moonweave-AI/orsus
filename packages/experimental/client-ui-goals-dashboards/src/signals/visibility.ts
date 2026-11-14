/** Shared viewer checks for dashboard signal cards and the signal radar. */
import type { Context } from '@moonweaveai/cordis'
import type { ResidentView } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { SignalRecord, SignalStory } from '@moonweaveai/dsh-experimental-signals'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type { SignalsRoute } from './types.ts'

const HUMAN_PRINCIPAL_KINDS: readonly string[] = ['local-user', 'account']
const DUTY_KEY_SEPARATOR = '\u001f'

/** Viewer-specific access to the Host's Space-bound signal store. */
export class SignalVisibility {
  /**
   * @param ctx - Host signal, resident, and Space services.
   * @param spaceId - Space configured to read this Host's signals.
   */
  constructor(private readonly ctx: Context, private readonly spaceId: string) {}

  /**
   * Check whether this member may read the Space-bound signal store.
   * @param member - authenticated Space member.
   * @returns denial reason, or undefined for an active human in the configured Space.
   */
  denial(member: VerifiedSpaceMember): string | undefined {
    if (member.spaceId !== this.spaceId) return 'this Space cannot read these signals'
    const registry = this.ctx.spaceRegistry
    const active = registry.listMembers(member.spaceId).some(row => row.principalId === member.principalId && row.status === 'active')
    if (!active) return 'caller is not an active member of this Space'
    const principal = registry.getPrincipal(member.principalId)
    if (principal === undefined || !HUMAN_PRINCIPAL_KINDS.includes(principal.kind)) {
      return 'caller is not an active human Space principal'
    }
    return undefined
  }

  /**
   * Withhold the whole story when any source signal is missing or message-derived.
   * @param story - story whose source signals must remain readable.
   * @returns source records, or undefined if any is missing or message-derived.
   */
  readable(story: SignalStory): readonly SignalRecord[] | undefined {
    const records: SignalRecord[] = []
    for (const id of story.signals) {
      const record = this.ctx.signals.signal(id)
      if (record === undefined || record.messageScope !== undefined) return undefined
      records.push(record)
    }
    return records
  }

  /**
   * Residents the story reached, grouped with their duties. A resident the member cannot read, whether unknown or
   * outside the persona-page permission, is left out so the viewer cannot discover who exists.
   * @param story - story with routed duty keys.
   * @param member - authenticated viewer.
   * @returns readable residents grouped with their duties.
   */
  routes(story: SignalStory, member: VerifiedSpaceMember): readonly SignalsRoute[] {
    const duties = new Map<string, string[]>()
    for (const key of story.routedDuties) {
      const at = key.indexOf(DUTY_KEY_SEPARATOR)
      const residentId = key.slice(0, at)
      duties.set(residentId, [...duties.get(residentId) ?? [], key.slice(at + 1)])
    }
    const routes: SignalsRoute[] = []
    for (const [residentId, dutyIds] of duties) {
      const resident = this.visibleResident(member, residentId)
      if (resident !== undefined) routes.push({ residentId, residentName: resident.name, dutyIds })
    }
    return routes
  }

  private visibleResident(member: VerifiedSpaceMember, residentId: string): ResidentView | undefined {
    const resident = this.ctx.residents.get(ResidentId(residentId))
    if (resident === undefined || resident.charter.personaPage.spaceId !== member.spaceId) return undefined
    try {
      this.ctx.spaceRegistry.assertPageAction(resident.charter.personaPage.pageId, member.principalId, 'read')
      return resident
    } catch (denied: unknown) {
      if (denied instanceof Error && denied.name === 'SpaceStateError') return undefined
      throw denied
    }
  }
}
