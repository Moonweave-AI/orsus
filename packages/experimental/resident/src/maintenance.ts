/** Serialized maintenance admission and durable self-summaries for resident identity. */

import type { Context } from '@moonweaveai/cordis'
import type { Agent, AgentOptions } from '@moonweaveai/cantilune-agent'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import { ResidentArchived, ResidentInputInvalid, ResidentNotFound, ResidentThreadsClosed } from './errors.ts'
import { residentRecordSchema, type residentDomainSpec } from './schema.ts'
import type { ResidentThreads } from './threads.ts'
import type { ResidentId } from './types.ts'

/** Host-owned model route, cancellation, and Agent isolation for a maintenance turn. */
export interface MaintenanceRequest {
  readonly owner: Context
  readonly model: AgentOptions
  readonly signal: AbortSignal
  readonly setup: (ctx: Context, agent: Agent) => void
}

/** Shared Host admission for episode extraction and consolidation. */
export class ResidentMaintenance {
  private readonly abort = new AbortController()
  private readonly pending = new Set<Promise<unknown>>()

  /**
   * @param domain - resident records kept open until close settles.
   * @param threads - shared daily maintenance Session owner.
   */
  constructor(private readonly domain: Domain<typeof residentDomainSpec>, private readonly threads: ResidentThreads) {}

  /**
   * Read the durable summary without opening a Session.
   * @param id - resident to read.
   * @returns the summary, empty before the first successful consolidation.
   */
  readSummary(id: ResidentId): string {
    this.assertOpen()
    const row = this.domain.table('residents').get(id)
    if (row === undefined) throw new ResidentNotFound(id)
    return row.selfSummary ?? ''
  }

  /**
   * Read the trust of the durable summary without opening a Session.
   * An empty summary carries no untrusted content (`internal`); a non-empty summary without a stored trust stamp
   * fails closed as `untrusted`.
   * @param id - resident to read.
   * @returns `internal` when the summary is empty or built only from trusted facts, otherwise `untrusted`.
   */
  readSummaryTrust(id: ResidentId): 'internal' | 'untrusted' {
    this.assertOpen()
    const row = this.domain.table('residents').get(id)
    if (row === undefined) throw new ResidentNotFound(id)
    if (row.selfSummary === undefined || row.selfSummary.trim() === '') return 'internal'
    return row.selfSummaryTrust ?? 'untrusted'
  }

  /**
   * Replace a summary after checking the resident and the 200-word limit. Rejection writes nothing.
   * @param id - resident to update.
   * @param summary - plain summary text, at most 200 whitespace-separated words and 8000 characters.
   * @param trust - trust of the facts that produced the summary; defaults to `untrusted` for non-empty summaries.
   * @returns after the replacement is durable.
   */
  async writeSummary(id: ResidentId, summary: string, trust: 'internal' | 'untrusted' = 'untrusted'): Promise<void> {
    this.assertOpen()
    const operation = this.domain.transaction((tx) => {
      this.assertOpen()
      const table = tx.table('residents')
      const row = table.get(id)
      if (row === undefined) throw new ResidentNotFound(id)
      if (row.state === 'archived') throw new ResidentArchived(id, 'write a self-summary')
      const selfSummaryTrust = summary.trim() === '' ? 'internal' : trust
      const parsed = residentRecordSchema.safeParse({ ...row, selfSummary: summary, selfSummaryTrust })
      if (!parsed.success) throw new ResidentInputInvalid(parsed.error.issues.map(issue => ({
        path: issue.path.join('.'), message: issue.message,
      })))
      table.put(id, parsed.data)
    })
    await this.track(operation)
  }

  /**
   * Await earlier maintenance leases, run one isolated turn, and dispose its Agent before releasing admission.
   * @param id - owning resident.
   * @param day - UTC maintenance date.
   * @param request - model, scope, cancellation, and restrictions installed before Agent publication.
   * @param run - operation using the admitted Agent; must honor request cancellation.
   * @returns the operation's result after releasing the Agent.
   */
  async run<T>(id: ResidentId, day: string, request: MaintenanceRequest, run: (agent: Agent) => Promise<T>): Promise<T> {
    this.assertOpen()
    const signal = AbortSignal.any([request.signal, this.abort.signal])
    const operation = (async () => {
      const handle = await this.threads.openExtraction(id, day, request.owner, request.model, signal, request.setup)
      const cancel = () => { handle.agent.cancel({ kind: 'disposed' }) }
      signal.addEventListener('abort', cancel, { once: true })
      try {
        signal.throwIfAborted()
        return await run(handle.agent)
      } finally {
        signal.removeEventListener('abort', cancel)
        await handle.dispose()
      }
    })()
    return await this.track(operation)
  }

  /** Stop admission, cancel the active turn, and drain all operations before resident storage closes. */
  async close(): Promise<void> {
    this.abort.abort(new ResidentThreadsClosed())
    await Promise.allSettled([...this.pending])
  }

  private assertOpen(): void {
    if (this.abort.signal.aborted) throw new ResidentThreadsClosed()
  }

  private async track<T>(operation: Promise<T>): Promise<T> {
    this.pending.add(operation)
    try { return await operation } finally { this.pending.delete(operation) }
  }
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Host-only maintenance admission and resident identity summary storage. */
    residentMaintenance: ResidentMaintenance
  }
}
