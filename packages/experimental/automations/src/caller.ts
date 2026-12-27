/**
 * Whom an agent window works for, from the Session records of the Host. When that is not known, nobody is chosen.
 * @module @moonweaveai/orsus-experimental-automations/caller
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-experimental-resident'
import type {} from '@moonweaveai/orsus-space'
import type { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { AutomationCaller } from './tools.ts'

/** Resolve local charter aliases only through the verified Host organization binding.
 * @param ctx - Host services.
 * @param residentId - resident named in a rule or bound to a Session.
 * @returns the active resident's Space, null for an invalid resident, or undefined without a registry.
 */
export function residentSpaceOf(ctx: Context, residentId: ResidentId): string | null | undefined {
  const residents = ctx.get('residents')
  if (residents === undefined) return undefined
  try {
    const resident = residents.get(residentId)
    if (resident?.state !== 'active') return null
    const space = resident.charter.personaPage.spaceId
    if (space !== '$local') return space || null
    const host: { get(key: 'localOrganizationSpace'): { readOwner(): { spaceId: string } | undefined } | undefined } = ctx
    return host.get('localOrganizationSpace')?.readOwner()?.spaceId ?? null
  } catch (_missing: unknown) {
    // A removed resident or unavailable binding cannot authorize an action.
    return null
  }
}

const MAX_SESSION_DEPTH = 16

/** Read of the Host's own member: the single local owner or the signed-in account. */
type HostOwnerReader = (spaceId?: string) => { readonly principalId: string; readonly spaceId: string } | undefined

/**
 * Resolve the member a Session works for. The member recorded for the Session or a parent wins. A Session without a
 * record was started on this Host, so it works for the Host's own member; without that service, for the only person of
 * the Space. A Session outside every Space belongs to the Host's own Space.
 * @param ctx - Host context.
 * @param agent - agent of the Session.
 * @returns the caller, or `undefined` for an unknown Space or member and for a guest.
 */
export function automationCaller(ctx: Context, agent: Agent): AutomationCaller | undefined {
  const sessionId = String(agent.session.id)
  const spaceRoot: { spaceOfSession(id: string): string | undefined; starterOfSession(id: string): string | undefined } | undefined
    = ctx.get('spaceRoot')
  const host: { get(key: 'resolveLocalSpaceOwner'): HostOwnerReader | undefined } = ctx
  const hostOwner = host.get('resolveLocalSpaceOwner')
  const registry = ctx.spaceRegistry
  const parentOf = (id: string): string | undefined => {
    const header: { readonly parentSession?: unknown; readonly parentSessionId?: unknown } | undefined
      = id === sessionId ? agent.session.header : ctx.get('sessions')?.get(id as never)?.header
    const parent = header?.parentSession ?? header?.parentSessionId
    return typeof parent === 'string' && parent !== '' ? parent : undefined
  }
  const inherited = (read: (id: string) => string | undefined): string | undefined => {
    let current: string | undefined = sessionId
    for (let depth = 0; current !== undefined && depth < MAX_SESSION_DEPTH; depth += 1) {
      const found = read(current)
      if (found !== undefined) return found
      current = parentOf(current)
    }
    return undefined
  }
  const residentId = ctx.get('residentBindings')?.boundResidentId(agent.session.id)
  const home = residentId === undefined ? undefined : residentSpaceOf(ctx, residentId)
  const spaceId = inherited(id => spaceRoot?.spaceOfSession(id) ?? registry.getSessionWorkSet(id)?.spaceId)
    ?? home ?? hostOwner?.()?.spaceId
  if (residentId !== undefined && home !== spaceId) return undefined
  if (spaceId === undefined) return undefined
  const people = registry.listMembers(spaceId).filter((member) => {
    const kind = registry.getPrincipal(member.principalId)?.kind
    return member.status === 'active' && member.role !== 'guest' && (kind === 'local-user' || kind === 'account')
  })
  const starter = inherited(id => spaceRoot?.starterOfSession(id) ?? registry.getSessionWorkSet(id)?.authorizedBy ?? undefined)
  const owners = people.filter(member => member.role === 'owner')
  let candidates = people.filter(person => person.principalId === starter)
  if (starter === undefined) {
    const own = hostOwner?.(spaceId)?.principalId
    candidates = own === undefined ? people : people.filter(person => person.principalId === own)
  } else if (starter === 'owner') candidates = owners
  const member = candidates.length === 1 ? candidates[0]?.principalId : undefined
  if (member === undefined) return undefined
  return { member, spaceId, sessionId, ...(residentId === undefined ? {} : { residentId }) }
}
