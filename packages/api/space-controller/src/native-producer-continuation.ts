/** Bounded durable continuation of truncated project-owned native producer attempts. @module */
import { createHash } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/cantilune-storage-domain'
import type { KvTable } from '@moonweaveai/cantilune-storage-domain'
import { createUserMessage } from '@moonweaveai/cantilune-llm'
import type { UserMessage } from '@moonweaveai/cantilune-llm'
import { SessionId } from '@moonweaveai/cantilune-session'
import type { TurnEndReason } from '@moonweaveai/cantilune-session'
import { SpaceStateError } from '@moonweaveai/cantilune-space'
import { ProjectRunId } from '@moonweaveai/cantilune-cantilune-tools'

const projection = z.object({ marker: z.string().nullable(), messageId: z.string().nullable().default(null),
  messageDigest: z.string().nullable().default(null), consumed: z.boolean(),
  end: z.object({ turn: z.number().int(), maxTokens: z.boolean() }).nullable() })
declare module '@moonweaveai/cantilune-session-projection/types' {
  interface SessionProjectionMap { nativeProducerContinuation: z.infer<typeof projection> }
  interface SessionProjectionStateMap {
    /** Latest producer continuation delivery and actual terminal turn. */
    nativeProducerContinuation: z.infer<typeof projection>
  }
}
const pin = z.object({ pageId: z.string(), revisionId: z.string(), digest: z.string() })
const receipt = z.object({ runId: z.string(), sessionId: z.string().transform(SessionId), projectRunId: z.string().transform(ProjectRunId),
  count: z.number().int().nonnegative(), limit: z.number().int().nonnegative(), lastTurn: z.number().int().nonnegative(),
  phase: z.enum(['continuing', 'stopped']), error: z.string().nullable(), authorityDigest: z.string(), modelOptions: z.string(),
  inputs: z.array(pin), writableHeads: z.array(z.object({ pageId: z.string(), revisionId: z.string() })),
  pending: z.object({ marker: z.string(), turn: z.number().int() }).nullable() })
/** Durable continuation allowance and delivery reservation for one native attempt. */
export type NativeProducerContinuation = z.infer<typeof receipt>
const domainSpec = defineDomain({ name: 'native_producer_continuations', version: 1,
  tables: { attempts: domainTable(receipt) } })
/** Current project authority, checked again before reserving, delivering, and making model requests. */
export interface ProducerContinuationAuthority {
  readonly projectRunId: ProjectRunId
  readonly spaceId: string
  readonly projectId: string
  readonly taskId: string
  readonly sessionId: SessionId
  readonly authorizer: string
  readonly digest: string
}

/** Persists continuation reservations without changing the original Session, attempt, or acceptance state. */
export class NativeProducerContinuations {
  private table?: KvTable<string, NativeProducerContinuation>
  private closeDomain?: () => Promise<void>
  private readonly writes = new Map<string, Promise<unknown>>()
  private closing = false
  private readonly claims = new Map<string, { marker: string; messageId: string; turn: number; step: number }>()

  /**
   * @param ctx - current native runtime services.
   * @param max - configured continuation allowance per attempt; zero disables admission.
   * @param authority - current project, plan, producer, permission and fixed-scope checks; null for unrelated runs.
   * @param restore - reopen only the retained Session, without prompting or granting permissions.
   */
  constructor(private readonly ctx: Context, private readonly max: number,
    private readonly authority: (runId: string) => ProducerContinuationAuthority | null,
    private readonly restore: (sessionId: SessionId) => Promise<void>) {
    ctx.effect(() => ctx.sessionProjections.register({ key: 'nativeProducerContinuation', stateVersion: 3, stateSchema: projection,
      wire: { viewSchema: projection, view: state => state },
      init: () => ({ marker: null, messageId: null, messageDigest: null, consumed: false, end: null }),
      apply(state, event) {
        if (event.type === 'turn/end') return { ...state, end: { turn: event.data.turn, maxTokens: event.data.reason.kind === 'max-tokens' } }
        const messages = event.type === 'user/message' ? [event.data]
          : event.type === 'agent/inbox/spliced' ? event.data.inserted : []
        for (const message of messages) if (message.source.kind === 'native-context') {
          const marker = message.source.sections.find(section => section.name.startsWith('cantilune:producer-continuation:'))?.name
          if (marker === undefined) continue
          const digest = createHash('sha256').update(JSON.stringify(message)).digest('hex')
          if (event.type === 'user/message') {
            if (state.marker === marker && state.messageId === message.id && state.messageDigest === digest) {
              state = { ...state, consumed: true }
            }
          } else if (state.marker !== marker) state = { ...state, marker, messageId: message.id, messageDigest: digest, consumed: false }
        }
        return state
      } }))
    ctx.on('session/event', (session, event) => {
      if (this.table === undefined || this.closing) return
      const current = [...this.table.entries()].map(([, row]) => row).find(row => row.sessionId === session.id && row.phase === 'continuing')
      if (current === undefined) return
      if (event.type === 'user/message' && current.pending !== null && event.data.source.kind === 'native-context'
        && event.data.source.sections.some(section => section.name === current.pending?.marker)) {
        void this.serial(current.runId, async () => {
          const latest = this.records().get(current.runId)
          const delivery = this.ctx.sessionProjections.stateOf(session, 'nativeProducerContinuation')
          if (latest !== undefined && latest.pending !== null && latest.pending.marker === current.pending?.marker
            && delivery?.messageId === event.data.id && delivery.consumed) {
            try {
              this.check(latest, true)
              await this.records().put(latest.runId, { ...latest, pending: null })
              this.claims.delete(latest.runId)
            } catch (error) { await this.stop(latest, error) }
          }
        }).catch((error: unknown) => { ctx.logger.error('Producer continuation consumption could not be retained.', error) })
      }
      if (event.type !== 'turn/end' || event.data.reason.kind === 'max-tokens') return
      void this.serial(current.runId, async () => {
        const latest = this.records().get(current.runId)
        if (latest?.phase === 'continuing') await this.records().put(latest.runId, { ...latest, phase: 'stopped', pending: null })
        this.claims.delete(current.runId)
      }).catch((error: unknown) => { ctx.logger.error('Producer continuation terminal state could not be retained.', error) })
    })
    ctx.on('agent/pre-step', async ({ agent, turn, step }, next) => {
      const decision = await next()
      const current = this.table?.get(this.ctx.spaceRegistry.getSessionRun(String(agent.id))?.id ?? '')
      if (current?.phase !== 'continuing' || current.pending === null) return decision
      await this.serial(current.runId, async () => {
        const latest = this.records().get(current.runId)
        if (latest?.phase !== 'continuing' || latest.pending === null) return
        try {
          this.check(latest, true)
          const delivery = this.ctx.sessionProjections.stateOf(agent.session, 'nativeProducerContinuation')
          const message = decision.kind === 'enter' ? decision.messages.find(item => item.id === delivery?.messageId
            && item.source.kind === 'native-context' && item.source.sections.some(section => section.name === latest.pending?.marker)) : undefined
          if (turn <= latest.pending.turn || delivery?.marker !== latest.pending.marker
            || message === undefined || delivery.messageId === null
            || delivery.messageDigest !== createHash('sha256').update(JSON.stringify(message)).digest('hex')
            || [...agent.inbox.nextTurn, ...agent.inbox.nextStep].some(item => item.id === message.id)) {
            throw new Error('The producer step did not claim its exact retained continuation input.')
          }
          this.claims.set(latest.runId, { marker: latest.pending.marker, messageId: delivery.messageId, turn, step })
        } catch (error) { await this.stop(latest, error); throw error }
      })
      return decision
    })
    ctx.on('agent/request', async ({ agent, turn, step }, next) => {
      const current = this.table?.get(this.ctx.spaceRegistry.getSessionRun(String(agent.id))?.id ?? '')
      if (current?.phase === 'stopped' && current.error !== null) {
        throw new SpaceStateError('page/forbidden', 'The producer continuation stopped; inspect its retained failure before resuming.')
      }
      if (current?.phase === 'continuing') await this.serial(current.runId, async () => {
        const latest = this.records().get(current.runId)
        if (latest?.phase === 'stopped' && latest.error !== null) {
          throw new SpaceStateError('page/forbidden', 'The producer continuation stopped; inspect its retained failure before resuming.')
        }
        if (latest?.phase !== 'continuing') return
        if (this.ctx.spaceRegistry.getRun(latest.runId).phase === 'submitted') {
          await this.records().put(latest.runId, { ...latest, phase: 'stopped', pending: null, error: null })
          this.claims.delete(latest.runId)
          return
        }
        try {
          this.check(latest, latest.pending !== null)
          if (latest.pending !== null) {
            const delivery = this.ctx.sessionProjections.stateOf(agent.session, 'nativeProducerContinuation')
            const claim = this.claims.get(latest.runId)
            const claimed = claim?.turn === turn && claim.step === step && claim.marker === latest.pending.marker
              && claim.messageId === delivery?.messageId
            if (delivery?.marker !== latest.pending.marker || !delivery.consumed && !claimed) {
              throw new Error('The producer continuation request has no exact claimed or logged input reservation.')
            }
            if (delivery.consumed) {
              await this.records().put(latest.runId, { ...latest, pending: null })
              this.claims.delete(latest.runId)
            }
          }
        } catch (error) { await this.stop(latest, error); throw error }
      })
      return next()
    })
  }

  /** Open retained reservations before project scheduling resumes. */
  async open(): Promise<void> {
    const domain = await this.ctx.storageDomain.open(domainSpec)
    this.table = domain.table('attempts'); this.closeDomain = () => domain.close()
    for (const [, current] of this.table.entries()) if (current.phase === 'continuing') {
      await this.serial(current.runId, async () => {
        try {
          if (this.max === 0) throw new Error('Automatic producer continuation is disabled.')
          this.check(current, current.pending !== null)
          const delivery = await this.readDelivery(current.sessionId)
          const agent = this.ctx.agents.get(current.sessionId)
          if (current.pending === null && agent?.status === 'running') return undefined
          if (current.pending === null || delivery?.marker === current.pending.marker && delivery.consumed) {
            if (delivery?.end !== null && delivery?.end !== undefined && delivery.end.turn > current.lastTurn) {
              if (!delivery.end.maxTokens) throw new Error('The consumed producer continuation ended without native submission; inspect its Session.')
              await this.records().put(current.runId, { ...current, pending: null })
              return { turn: delivery.end.turn, reason: { kind: 'max-tokens' as const } }
            }
            throw new Error('The producer continuation was consumed without a retained completed turn; inspect the Session before resuming.')
          }
          await this.queue(current, true)
        } catch (error) { await this.stop(current, error) }
        return undefined
      }).then(async (result) => { if (result !== undefined) await this.handle(current.runId, result.turn, result.reason) })
    }
  }

  /** Wait for reservations and close their durable storage. */
  async close(): Promise<void> {
    this.closing = true
    await Promise.allSettled(this.writes.values())
    await this.closeDomain?.()
  }

  /**
   * Identify a worker whose exact Session has a reserved continuation awaiting delivery.
   * @param projectRunId - Project execution inspecting its worker.
   * @param runId - Original task attempt.
   * @param sessionId - Worker Session retained for the attempt.
   * @returns Whether continuation delivery currently owns the worker's restoration.
   */
  hasPendingDelivery(projectRunId: string, runId: string, sessionId: string): boolean {
    const current = this.table?.get(runId)
    return current?.phase === 'continuing' && current.pending !== null
      && current.projectRunId === projectRunId && current.sessionId === sessionId
  }

  /**
   * Handle only explicit max-token endings of an active project-owned producer.
   * @param runId - original native attempt.
   * @param turn - durable terminal turn identity.
   * @param reason - actual Session terminal reason.
   * @returns true once delivery or a visible terminal recovery failure is durable; false for unrelated endings.
   */
  async handle(runId: string, turn: number, reason: TurnEndReason): Promise<boolean> {
    if (this.max === 0 || reason.kind !== 'max-tokens') return false
    return this.serial(runId, async () => {
      const previous = this.records().get(runId)
      if (previous !== undefined && turn <= previous.lastTurn) return true
      const owner = this.authority(runId)
      if (owner === null) return false
      const run = this.ctx.spaceRegistry.getRun(runId)
      const next: NativeProducerContinuation = { runId, sessionId: owner.sessionId, projectRunId: owner.projectRunId,
        count: previous?.count ?? 0, limit: previous?.limit ?? this.max, lastTurn: turn, phase: 'continuing', error: null,
        authorityDigest: owner.digest, modelOptions: this.modelOptions(owner.sessionId),
        inputs: run.inputPins.map(input => ({ pageId: input.pageId, revisionId: input.revisionId,
          digest: this.inputDigest(input.pageId, input.revisionId, owner.authorizer) })),
        writableHeads: this.ctx.spaceRegistry.getRunWorkSet(runId).writablePageIds.map((pageId) => {
          const page = this.ctx.spaceRegistry.getPage(pageId)
          if (page === undefined) throw new SpaceStateError('page/not-found', 'A writable producer page is unavailable.')
          return { pageId, revisionId: page.headRevisionId }
        }), pending: null }
      if (next.count >= next.limit) {
        await this.stop(next, new Error(`The producer reached max-tokens before submission and exhausted its ${next.limit} continuation allowance.`))
        return true
      }
      const reserved: NativeProducerContinuation = { ...next, count: next.count + 1,
        pending: { turn, marker: `cantilune:producer-continuation:${runId}:${next.count + 1}` } }
      await this.records().put(runId, reserved)
      try { await this.queue(reserved) } catch (error) { await this.stop(reserved, error) }
      return true
    })
  }

  private records(): KvTable<string, NativeProducerContinuation> {
    if (this.table === undefined) throw new Error('Producer continuation storage is unavailable.')
    return this.table
  }
  private modelOptions(sessionId: SessionId): string {
    const options = this.ctx.agents.get(sessionId)?.options
    return JSON.stringify({ provider: options?.provider, model: options?.model,
      reasoningEffort: options?.reasoningEffort, maxTokens: options?.maxTokens })
  }
  private inputDigest(pageId: string, revisionId: string, authorizer: string): string {
    const revision = this.ctx.spaceRegistry.resolveReadableRevision(pageId, authorizer, revisionId)
    if (revision === undefined) throw new SpaceStateError('page/forbidden', 'A fixed producer input is no longer readable.')
    return createHash('sha256').update(JSON.stringify(revision)).digest('hex')
  }
  private check(record: NativeProducerContinuation, heads: boolean): ProducerContinuationAuthority {
    const owner = this.authority(record.runId)
    if (owner === null || owner.sessionId !== record.sessionId || owner.projectRunId !== record.projectRunId
      || owner.digest !== record.authorityDigest) throw new SpaceStateError('page/forbidden', 'The retained producer continuation authority changed.')
    const agent = this.ctx.agents.get(record.sessionId)
    if (agent !== undefined && this.modelOptions(record.sessionId) !== record.modelOptions) {
      throw new SpaceStateError('page/revision-conflict', 'The producer model configuration changed before continuation.')
    }
    for (const input of record.inputs) if (this.inputDigest(input.pageId, input.revisionId, owner.authorizer) !== input.digest) {
      throw new SpaceStateError('page/revision-conflict', 'A fixed producer input changed before continuation.')
    }
    if (heads) for (const page of record.writableHeads) {
      if (this.ctx.spaceRegistry.getPage(page.pageId)?.headRevisionId !== page.revisionId) {
        throw new SpaceStateError('page/revision-conflict', 'A writable producer page changed while continuation was queued; inspect before resuming.')
      }
    }
    return owner
  }
  private async readDelivery(sessionId: SessionId): Promise<z.infer<typeof projection> | undefined> {
    const agent = this.ctx.agents.get(sessionId)
    if (agent !== undefined) return this.ctx.sessionProjections.stateOf(agent.session, 'nativeProducerContinuation')
    const query = this.ctx.get('sessionQuery')
    if (query !== undefined) {
      using observation = await query.observeSession(sessionId)
      return observation.projections?.values.nativeProducerContinuation
    }
    await this.restore(sessionId)
    const restored = this.ctx.agents.get(sessionId)
    return restored === undefined ? undefined : this.ctx.sessionProjections.stateOf(restored.session, 'nativeProducerContinuation')
  }

  private async queue(record: NativeProducerContinuation, restored = false): Promise<void> {
    const owner = this.check(record, true), pending = record.pending
    if (pending === null) throw new Error('The producer continuation has no durable delivery reservation.')
    const agent = this.ctx.agents.get(record.sessionId)
    const matches = (message: UserMessage): boolean => message.source.kind === 'native-context'
      && message.source.sections.some(section => section.name === pending.marker)
    const queued = agent === undefined ? undefined : [...agent.inbox.nextTurn, ...agent.inbox.nextStep].find(matches)
    if (queued !== undefined) {
      if (restored && agent?.status === 'idle') {
        if (!agent.inbox.remove(queued.id)) throw new Error('The reserved producer continuation left the Inbox before restoration.')
        agent.followup(queued)
      }
      return
    }
    if ((await this.readDelivery(record.sessionId))?.marker === pending.marker) {
      throw new Error('The reserved producer continuation was consumed or removed without a retained delivery outcome.')
    }
    const text = `Project execution ${record.projectRunId}, task ${owner.taskId}, attempt ${record.runId}. The previous response ended at max-tokens before candidate submission. Continue in this same Session and attempt (${record.count}/${record.limit} continuations). Reuse completed checks and retained outputs; read current writable heads before editing. Finish the remaining deliverable, register the real native candidate and submit it for independent review. Do not repeat completed work, weaken criteria, treat text as submission, or accept your own work. Existing exact input revisions and permissions remain unchanged.`
    const message = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'native-context', form: 'snapshot',
      spaceId: owner.spaceId, projectId: owner.projectId, pageId: owner.taskId, sections: [{ name: pending.marker, text }] } })
    if (agent !== undefined && agent.session.header.origin !== 'subagent') agent.followup(message)
    else await this.ctx.spaceController.continueExecution(record.sessionId, message)
  }
  private async stop(record: NativeProducerContinuation, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : 'Producer continuation failed; inspect the original Session and attempt.'
    await this.records().put(record.runId, { ...record, phase: 'stopped', pending: null, error: message })
    this.claims.delete(record.runId)
    const agent = this.ctx.agents.get(record.sessionId)
    if (agent !== undefined && record.pending !== null) {
      for (const queued of [...agent.inbox.nextTurn, ...agent.inbox.nextStep]) {
        if (queued.source.kind !== 'native-context'
          || !queued.source.sections.some(section => section.name === record.pending?.marker)) continue
        try { agent.inbox.remove(queued.id) } catch (error) {
          this.ctx.logger.error('The stopped producer continuation could not be removed from its Inbox.', error)
        }
      }
    }
    const run = this.ctx.spaceRegistry.getRun(record.runId)
    if (run.endedAt === null && run.phase !== 'submitted' && run.phase !== 'cancelled') {
      await this.ctx.spaceRegistry.setRunPhase(run.id, 'failed', null, { code: 'max-tokens', message })
    }
  }
  private async serial<T>(id: string, operation: () => Promise<T>): Promise<T> {
    if (this.closing) throw new Error('Producer continuations are closing.')
    const pending = (this.writes.get(id) ?? Promise.resolve()).catch(() => undefined).then(operation)
    this.writes.set(id, pending)
    try { return await pending } finally { if (this.writes.get(id) === pending) this.writes.delete(id) }
  }
}
