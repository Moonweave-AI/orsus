/** Organization-seat handoff adapter using the organization's atomic assignment compare-and-set operation. */
import { brandString } from '@moonweaveai/dsh-brand'
import type { OrgService } from '@moonweaveai/dsh-experimental-org'
import { RoleId } from '@moonweaveai/dsh-experimental-org'
import { z } from 'zod'
import { OffboardingFailed, type OffboardingWork, type OffboardingWorkId, type OffboardingWorkRevision } from './offboarding.ts'
import type { MemberRef, ResidentId } from './types.ts'

/** Organization operations needed to enumerate all occupied seats and transfer each without overwriting concurrent changes. */
export type OffboardingSeatRegistry = Pick<OrgService, 'circles' | 'roles' | 'assignments' | 'handoffAssignment'>

/** Consumes the org registry for the seat portion of an OffboardingHost's work and transfer methods. */
export class OffboardingSeatHandoffs {
  /** @param org - authoritative organization registry. */
  constructor(private readonly org: OffboardingSeatRegistry) {}

  /**
   * Capture every occupied seat across circles, including seats outside the workforce record's primary circle.
   * @param resident - resident whose open assignments to capture.
   * @returns original assignment timestamps as CAS tokens; no assignment changes.
   */
  work(resident: ResidentId): readonly OffboardingWork[] {
    return this.org.circles().flatMap(circle => this.org.roles(circle.id).flatMap(role =>
      this.org.assignments(role.id).filter(assignment => assignment.until === undefined
        && assignment.member.kind === 'agent' && assignment.member.resident === resident).map(assignment => ({
        kind: 'seat' as const, id: brandString<OffboardingWorkId>(role.id),
        revision: brandString<OffboardingWorkRevision>(String(assignment.since)),
      }))))
  }

  /**
   * Transfer a captured seat using the exact owner and timestamp.
   * Durable replay returns without another assignment, including after later seat changes.
   * @param work - persisted seat inventory entry.
   * @param from - original resident owner.
   * @param to - coordinator or approved successor.
   * @throws OffboardingFailed when the inventory is invalid; org failures propagate without an ownership write.
   */
  async transfer(work: OffboardingWork, from: ResidentId, to: MemberRef): Promise<void> {
    const parsed = z.strictObject({
      kind: z.literal('seat'), id: z.string().min(1),
      revision: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().nonnegative().safe()),
    }).safeParse(work)
    if (!parsed.success) throw new OffboardingFailed('seat-inventory')
    await this.org.handoffAssignment({
      roleId: RoleId(parsed.data.id), since: parsed.data.revision, member: { kind: 'agent', resident: from },
    }, to)
  }
}
