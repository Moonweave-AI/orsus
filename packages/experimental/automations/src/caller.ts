/**
 * Whom an agent window works for, from the Session records of the Host. When that is not known, nobody is chosen.
 * @module @moonweaveai/orsus-experimental-automations/caller
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-experimental-resident'
import type {} from '@moonweaveai/orsus-space'
import type { AutomationCaller } from './tools.ts'

const MAX_SESSION_DEPTH = 16

/**
 * Resolve the member who steers a Session: the recorded starter of the Session or of a parent, `owner` standing for
 * the single owner of the Space; with no record, the only person of the Space.
 * @param ctx - Host context.
 * @param agent - agent of the Session.
 * @returns the caller, or `undefined` for an unknown Space or member and for a guest.
 */
export function automationCaller(ctx: Context, agent: Agent): AutomationCaller | undefined {
  const sessionId = String(agent.session.id)
  const spaceRoot: { spaceOfSession(id: string): string | undefined; starterOfSession(id: string): string | undefined } | undefined
    = ctx.get('spaceRoot')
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
  const spaceId = inherited(id => spaceRoot?.spaceOfSession(id) ?? registry.getSessionWorkSet(id)?.spaceId)
  if (spaceId === undefined) return undefined
  const people = registry.listMembers(spaceId).filter((member) => {
    const kind = registry.getPrincipal(member.principalId)?.kind
    return member.status === 'active' && member.role !== 'guest' && (kind === 'local-user' || kind === 'account')
  })
  const starter = inherited(id => spaceRoot?.starterOfSession(id) ?? registry.getSessionWorkSet(id)?.authorizedBy ?? undefined)
  const owners = people.filter(member => member.role === 'owner')
  let candidates = people.filter(person => person.principalId === starter)
  if (starter === undefined) candidates = people
  else if (starter === 'owner') candidates = owners
  const member = candidates.length === 1 ? candidates[0]?.principalId : undefined
  if (member === undefined) return undefined
  const residentId = ctx.get('residentBindings')?.boundResidentId(agent.session.id)
  if (residentId !== undefined) {
    let resident: { readonly state?: unknown; readonly charter?: { readonly personaPage?: { readonly spaceId?: unknown } } } | undefined
    try {
      resident = ctx.get('residents')?.get(residentId)
    } catch (_missing: unknown) {
      // A Session bound to an unknown resident cannot resolve a valid caller.
      return undefined
    }
    if (resident === undefined || resident.state !== 'active' || resident.charter?.personaPage?.spaceId !== spaceId) {
      return undefined
    }
  }
  return { member, spaceId, sessionId, ...(residentId === undefined ? {} : { residentId }) }
}
