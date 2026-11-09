/** Required, literal runtime identity for the Agent of a resident thread. */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-system-prompt'
import type { MemberRef, PageRef, ResidentId, ResidentView } from './types.ts'
import { ACTION_CLASSES } from './types.ts'

/** Human principal whose display name may be resolved within an authorized Space. */
type HumanPrincipalId = Extract<MemberRef, { kind: 'human' }>['principal']

/** Resolves an exact human principal in the resident's authorized persona Space. */
export type ResidentDisplayNameResolver = (page: PageRef, principal: HumanPrincipalId) => string | undefined

/**
 * Register the current identity in the thread Agent's own scope.
 * @param ctx - the thread Agent context.
 * @param current - current charter and identity for the bound resident.
 * @param resident - looks up resident escalation targets.
 * @param humanName - optional Host resolver for scoped human display names.
 */
export function registerResidentIdentity(
  ctx: Context,
  current: () => ResidentView,
  resident: (id: ResidentId) => ResidentView | undefined,
  humanName: ResidentDisplayNameResolver | undefined,
): void {
  ctx.systemPrompt.context({
    name: 'resident:identity',
    // After the Team identity position, before host-specific context.
    order: 126,
    required: true,
    interpolate: false,
    text: () => {
      const { name, charter } = current()
      const duties = charter.duties.map((duty) => {
        const summary = typeof duty.procedure === 'string' ? duty.procedure.split(/\r?\n/, 1)[0] : duty.procedure.skill
        return { kind: duty.kind, summary }
      })
      const escalation = charter.escalation.map(member => member.kind === 'agent'
        ? resident(member.resident)?.name ?? member.resident
        : humanName?.(charter.personaPage, member.principal) ?? member.principal)
      return [
        `Resident name: ${JSON.stringify(name)}`,
        `Role: ${JSON.stringify(charter.role.title)}`,
        `Purpose: ${JSON.stringify(charter.purpose)}`,
        `Accountabilities: ${JSON.stringify(charter.accountabilities)}`,
        `Duties: ${JSON.stringify(duties)}`,
        `Autonomy: ${ACTION_CLASSES.map(action => `${action} L${charter.autonomy[action]}`).join(', ')}`,
        `Escalation: ${JSON.stringify(escalation)}`,
        'Self-summary: ""',
      ].join('\n')
    },
  })
}
