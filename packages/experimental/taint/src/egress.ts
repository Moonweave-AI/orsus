/**
 * Switches the egress of leased environments to `strict` while a Session carries untrusted influence.
 * @module @moonweaveai/dsh-experimental-taint/egress
 */

import type { Context } from '@moonweaveai/cordis'
import type { EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import type {} from '@moonweaveai/dsh-experimental-environment-egress'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type { Session, SessionId } from '@moonweaveai/dsh-session'

/** Tracks which Sessions marked which environments tainted, so one Session's clean input cannot clear another's taint. */
export class EgressSignal {
  private readonly bySession = new Map<SessionId, Set<EnvironmentId>>()
  private readonly bySource = new Map<EnvironmentId, Set<SessionId>>()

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
    const next = tainted ? this.environmentsOf(session) : []
    const marked = this.bySession.get(session.id) ?? new Set<EnvironmentId>()
    for (const environment of next) {
      const sources = this.bySource.get(environment) ?? new Set<SessionId>()
      sources.add(session.id)
      this.bySource.set(environment, sources)
      marked.add(environment)
      // A reloaded egress service starts clean, so the mark is repeated whenever the service does not hold it.
      if (!egress.isTainted(environment)) egress.setTainted(environment, true, reason)
    }
    for (const environment of [...marked]) {
      if (next.includes(environment)) continue
      marked.delete(environment)
      const sources = this.bySource.get(environment)
      sources?.delete(session.id)
      if (sources?.size === 0) {
        this.bySource.delete(environment)
        egress.setTainted(environment, false, 'verified input')
      }
    }
    if (marked.size === 0) this.bySession.delete(session.id)
    else this.bySession.set(session.id, marked)
  }

  /** Clear every environment this signal marked; used when the plugin unloads. */
  clear(): void {
    const egress = this.ctx.get('egress')
    if (egress !== undefined) {
      for (const environment of this.bySource.keys()) egress.setTainted(environment, false, 'taint plugin unloaded')
    }
    this.bySource.clear()
    this.bySession.clear()
  }

  private environmentsOf(session: Session): EnvironmentId[] {
    const leases = this.ctx.get('environments')?.listLeases() ?? []
    const resident = this.ctx.get('residentBindings')?.boundResidentId(session.id)
    const found = new Set<EnvironmentId>()
    for (const lease of leases) {
      if (lease.state !== 'active') continue
      const { kind, id } = lease.holder
      if ((kind === 'session' && id === session.id) || (kind === 'resident' && id === resident)) found.add(lease.environmentId)
    }
    return [...found]
  }
}
