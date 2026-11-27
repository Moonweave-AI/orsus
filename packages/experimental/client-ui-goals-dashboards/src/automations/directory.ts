/** The agents, teams, and channels a rule can name, read from whichever organization services are composed. */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-experimental-org'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-experimental-space-chat'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import { pageAccess } from './access.ts'
import type { AutomationDirectory } from './types.ts'

/**
 * Read the choices one member may bind a rule to. A kind is absent when its service is not composed.
 * @param ctx - Host context; organization services are read when mounted.
 * @param spaceId - the editor's Space.
 * @param member - verified caller.
 * @returns agents whose persona page the member can read, unarchived teams, and the member's channels.
 */
export function readDirectory(ctx: Context, spaceId: string, member: VerifiedSpaceMember): AutomationDirectory {
  const residents = ctx.get('residents')
  const org = ctx.get('org')
  const chat = ctx.get('spaceChat')
  return {
    ...(residents === undefined ? {} : {
      executors: residents.list().filter(resident => resident.state !== 'archived'
        && resident.charter.personaPage.spaceId === spaceId
        && pageAccess(ctx, spaceId, member.principalId, resident.charter.personaPage.pageId).access === 'visible')
        .map(resident => ({ id: String(resident.id), name: resident.name })),
    }),
    ...(org === undefined ? {} : { teams: org.circles().map(circle => ({ id: String(circle.id), name: circle.name })) }),
    ...(chat === undefined ? {} : {
      channels: chat.channels({ kind: 'human', principal: member.principalId })
        .filter(channel => channel.scope.kind !== 'dm' && (channel.scope.kind !== 'space' || channel.scope.ref === spaceId))
        .map(channel => ({ id: String(channel.id), name: channel.topic ?? channel.scope.ref })),
    }),
  }
}
