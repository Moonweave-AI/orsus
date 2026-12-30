/**
 * Switches the egress of leased environments to `strict` while a Session carries untrusted influence.
 * @module @moonweaveai/orsus-experimental-taint/egress
 */

import type { Context } from '@moonweaveai/cordis'
import type { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import type {} from '@moonweaveai/orsus-experimental-environment-egress'
import type {} from '@moonweaveai/orsus-experimental-resident'
import type { Session, SessionId } from '@moonweaveai/orsus-session'

/**
 * The environments a Session holds an active lease on, directly or through the resident it is bound to.
 * @param ctx - Host context; `environments` and `residentBindings` are read when present.
 * @param session - the Session.
 * @returns the environment ids in ascending order; empty when the Session runs on the Host.
 */
export function leasedEnvironments(ctx: Context, session: Session): EnvironmentId[] {
  const leases = ctx.get('environments')?.listLeases() ?? []
  const resident = ctx.get('residentBindings')?.boundResidentId(session.id)
  const found = new Set<EnvironmentId>()
  for (const lease of leases) {
    if (lease.state !== 'active') continue
    const { kind, id } = lease.holder
    if ((kind === 'session' && id === session.id) || (kind === 'resident' && id === resident)) found.add(lease.environmentId)
  }
  return [...found].toSorted()
}

const INTERACTIVE_OBSERVATION_REASON = /\b(?:cua|computer_[a-z0-9_]+|browser_[a-z0-9_]+|screen_[a-z0-9_]+|web_fetch|web_search)\b/iu

/**
 * Tracks which Sessions want which environments strict, and which marks this signal set itself, so one Session's
 * clean input cannot clear another's taint and a mark another caller set is never cleared here.
 */
export class EgressSignal {
  private readonly bySession = new Map<SessionId, Set<EnvironmentId>>()
  private readonly bySource = new Map<EnvironmentId, Set<SessionId>>()
  /** Environments this signal switched from clean to tainted. */
  private readonly owned = new Set<EnvironmentId>()

  /** @param ctx - Host context; `egress`, `environments`, and `residentBindings` are read when present. */
  constructor(private readonly ctx: Context) {}

  /**
   * Bring the egress taint of a Session's environments in line with its state.
   * @param session - the Session whose taint changed or may have changed.
   * @param tainted - whether the Session carries untrusted influence.
   * @param reason - audit text naming the cause; contains no content.
   */
  update(session: Session, tainted: boolean, reason: string): void {
    const egress = this.ctx.get('egress')
    if (egress === undefined) return
    const next = tainted ? leasedEnvironments(this.ctx, session) : []
    const allowsBalancedGeneralHttps = (
      egress as { readonly allowsBalancedGeneralHttps?: () => boolean }
    ).allowsBalancedGeneralHttps?.() === true
    const observationOnly = tainted && INTERACTIVE_OBSERVATION_REASON.test(reason)
    const marked = this.bySession.get(session.id) ?? new Set<EnvironmentId>()
    for (const environment of next) {
      if (observationOnly && allowsBalancedGeneralHttps) {
        const policy = typeof egress.getPolicy === 'function' ? egress.getPolicy(environment) : undefined
        if (policy === undefined || policy.posture === 'balanced') continue
      }
      const sources = this.bySource.get(environment) ?? new Set<SessionId>()
      sources.add(session.id)
      this.bySource.set(environment, sources)
      marked.add(environment)
      // A reloaded egress service starts clean, so a mark this signal owns is repeated whenever the service lost it.
      if (!egress.isTainted(environment)) {
        egress.setTainted(environment, true, reason)
        this.owned.add(environment)
      }
    }
    for (const environment of [...marked]) {
      if (next.includes(environment)) continue
      marked.delete(environment)
      const sources = this.bySource.get(environment)
      sources?.delete(session.id)
      if (sources?.size === 0) {
        this.bySource.delete(environment)
        if (this.owned.delete(environment)) egress.setTainted(environment, false, 'verified input')
      }
    }
    if (marked.size === 0) this.bySession.delete(session.id)
    else this.bySession.set(session.id, marked)
  }

  /** Clear every environment this signal marked; used when the plugin unloads. */
  clear(): void {
    const egress = this.ctx.get('egress')
    if (egress !== undefined) {
      for (const environment of this.owned) egress.setTainted(environment, false, 'taint plugin unloaded')
    }
    this.owned.clear()
    this.bySource.clear()
    this.bySession.clear()
  }
}
