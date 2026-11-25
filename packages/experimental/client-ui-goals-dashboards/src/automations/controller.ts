/**
 * Host controller of the automation editor, under the `automationsPage` Remote namespace.
 * It adapts `ctx.automations` for one Space member and does not replace that service.
 * A cancelled save or delete may already have been stored; the next list shows it.
 * Dry runs call `ctx.automations.test` and never `ingest`.
 */

import { Context } from '@moonweaveai/cordis'
import { AutomationRevisionConflict } from '@moonweaveai/dsh-experimental-automations'
import type { AutomationAction, AutomationEditor, AutomationId, AutomationRule, AutomationTrigger } from '@moonweaveai/dsh-experimental-automations/types'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-space'
import { Remote, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import { systemClock } from '@moonweaveai/dsh-util-time'
import { canWrite, pageAccess, requireMember, samplePages } from './access.ts'
import { compileDraft, parseDraft } from './compile.ts'
import { editorSpaceId } from './config.ts'
import type { AutomationsConfig, AutomationsControllerConfig } from './config.ts'
import { engineAction, engineCondition, engineTrigger } from './engine.ts'
import { conflict, forbidden, invalid, mapEngine, notFound } from './failures.ts'
import { asNative, toCard, toRun } from './project.ts'
import { sampleEvent } from './sample-event.ts'
import { canServeLocalSpace, type LocalPageScope } from '../local-space.ts'
import type {
  AutomationCard, AutomationList, AutomationRevisionView, CompiledDraft, EditorLimits, HistoryRequest, HistoryView,
  RemoveRequest, RestoreRevisionRequest, RevisionsRequest, SaveRequest, TestRequest, TestView,
} from './types.ts'

/** Required Host services. */
export const inject = ['automations', 'verifiedSpaceMember', 'spaceRegistry']

export { Config } from './config.ts'
export type { AutomationsConfig, AutomationsControllerConfig } from './config.ts'

/** Editor binding: the Goals Space plus the nested `automations` settings. */
export type AutomationsHostConfig = AutomationsControllerConfig & { readonly spaceId: string }

/**
 * Remote adapter. Every method rechecks the caller and, for a change or a dry run, the authorizer's write access.
 */
export class AutomationsController extends TypertRemoteService {
  static readonly inject = inject
  private readonly spaceId: string
  private readonly settings: AutomationsConfig
  private readonly scope: LocalPageScope & { readonly spaceId: string }

  /**
   * @param ctx - Host with automations, verified Space membership, and the Space registry.
   * @param config - validated plugin configuration. `editorSpaceId` chooses the Space.
   */
  constructor(ctx: Context, config: AutomationsHostConfig & LocalPageScope) {
    super(ctx, 'automationsPage')
    this.spaceId = editorSpaceId(config)
    this.settings = config.automations
    this.scope = { spaceId: this.spaceId, ...(config.localSpaceOnly === true ? { localSpaceOnly: true } : {}) }
  }

  /**
   * List rules whose scope page the caller can read, plus readable pages and the editor limits.
   * A lapsed authorizer stays in the list with `authorizerActive` false.
   * @param signal - cancels the read.
   * @returns the list. `truncated` is true when readable rules exceed `maxListedRules`.
   */
  @Remote
  async list(signal: AbortSignal): Promise<AutomationList> {
    return this.guard(signal, () => {
      const member = requireMember(this.ctx, this.spaceId)
      const cards = []
      for (const rule of this.ctx.automations.list()) {
        signal.throwIfAborted()
        const access = pageAccess(this.ctx, this.spaceId, member.principalId, rule.scopePage)
        if (access.access !== 'visible') continue
        const authorizerActive = canWrite(this.ctx, rule.scopePage, rule.authorizer)
        const latest = this.ctx.automations.runs({ ruleId: rule.id, limit: 1 })
          .find(run => run.pageId === undefined || pageAccess(this.ctx, this.spaceId, member.principalId, run.pageId).access === 'visible')
        cards.push({ ...toCard(rule, access.title, authorizerActive),
          editable: rule.origin.kind === 'native' && rule.authorizer === member.principalId && authorizerActive,
          ...(latest === undefined ? {} : { latest: { startedAt: latest.startedAt, outcome: latest.outcome } }),
        })
      }
      cards.sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id))
      const rules = cards.slice(0, this.settings.maxListedRules)
      return {
        rules, truncated: cards.length > rules.length, limits: this.limits(),
        pages: samplePages(this.ctx, member, this.settings.samplePageLimit, new Set(rules.map(rule => rule.scopePage))),
      }
    })
  }

  /**
   * Create a rule as the caller, or replace a native rule the caller authorizes.
   * Update keeps the stored scope. A locked draft keeps the stored condition tree.
   * A cancellation after the engine accepts the write can still leave the rule stored.
   * @param request - the draft and, for an update, the id and revision last read.
   * @param signal - cancels the request. It cannot undo a write the engine already committed.
   * @returns the stored rule.
   */
  @Remote
  async save(request: SaveRequest, signal: AbortSignal): Promise<AutomationCard> {
    return this.guard(signal, async () => {
      const member = requireMember(this.ctx, this.spaceId)
      const compiled = this.compiled(request)
      const editor = { principal: member.principalId, approveExternal: compiled.approveExternal }
      const trigger = engineTrigger(compiled.trigger)
      const actions = compiled.actions.map(engineAction)
      if (request.id === undefined) return this.created(member, compiled, editor, trigger, actions)
      return this.updated(member, request, compiled, editor, trigger, actions)
    })
  }

  /**
   * Delete a native rule the caller authorizes, when the revision still matches.
   * A cancellation after the engine accepts the delete can still remove the rule.
   * @param request - the id and the revision last read.
   * @param signal - cancels the request. It cannot restore a rule the engine already deleted.
   * @returns confirmation after the delete.
   */
  @Remote
  async deleteRule(request: RemoveRequest, signal: AbortSignal): Promise<{ readonly removed: true }> {
    return this.guard(signal, async () => {
      const member = requireMember(this.ctx, this.spaceId)
      const id = readId(request.id)
      const expected = readRevision(request.expectedRevision)
      if (id === undefined || expected === undefined) throw invalid('request')
      this.owned(member, id, expected)
      try {
        await this.ctx.automations.remove(asRuleId(id), { principal: member.principalId }, expected)
      } catch (error) {
        if (error instanceof AutomationRevisionConflict) throw conflict('revision')
        throw error
      }
      return { removed: true as const }
    })
  }

  /**
   * Dry-run a rule the caller authorizes against one active sample record.
   * The authorizer must still be able to write the scope and read the sample. No action is performed.
   * @param request - the rule and the sample page.
   * @param signal - cancels the read.
   * @returns what the engine would do.
   */
  @Remote
  async test(request: TestRequest, signal: AbortSignal): Promise<TestView> {
    return this.guard(signal, () => {
      const member = requireMember(this.ctx, this.spaceId)
      const id = readId(request.id)
      const samplePageId = readId(request.samplePageId)
      if (id === undefined || samplePageId === undefined) throw invalid('request')
      const rule = this.visible(member, id)
      if (rule.authorizer !== member.principalId) throw forbidden('authorizer')
      if (!canWrite(this.ctx, rule.scopePage, rule.authorizer)) throw forbidden('authorizer-write')
      const sample = pageAccess(this.ctx, this.spaceId, rule.authorizer, samplePageId)
      if (sample.access === 'missing') throw notFound('sample')
      if (sample.access === 'denied') throw forbidden('sample-read')
      const event = sampleEvent(id, rule.trigger, samplePageId, rule.authorizer, systemClock.now().getTime())
      return this.ctx.automations.test(asRuleId(id), event)
    })
  }

  /**
   * Read run history for a rule the caller can read.
   * The authorizer's current write access is reported and is not required.
   * @param request - the rule id.
   * @param signal - cancels the read.
   * @returns the newest runs, without inbox item ids and without runs on records the caller cannot read.
   */
  @Remote
  async history(request: HistoryRequest, signal: AbortSignal): Promise<HistoryView> {
    return this.guard(signal, () => {
      const member = requireMember(this.ctx, this.spaceId)
      const id = readId(request.id)
      if (id === undefined) throw invalid('request')
      const rule = this.visible(member, id)
      return {
        authorizerActive: canWrite(this.ctx, rule.scopePage, rule.authorizer),
        runs: this.ctx.automations.runs({ ruleId: asRuleId(id), limit: this.settings.maxRuns })
          .filter(run => run.pageId === undefined || pageAccess(this.ctx, this.spaceId, member.principalId, run.pageId).access === 'visible')
          .map(toRun),
      }
    })
  }

  /**
   * List recorded revision snapshots for a rule the caller can read, newest first.
   * @param request - the rule id.
   * @param signal - cancels the read.
   * @returns recorded revision views.
   */
  @Remote
  async listRevisions(request: RevisionsRequest, signal: AbortSignal): Promise<readonly AutomationRevisionView[]> {
    return this.guard(signal, () => {
      const member = requireMember(this.ctx, this.spaceId)
      const id = readId(request.id)
      if (id === undefined) throw invalid('request')
      const current = this.visible(member, id)
      if (current.origin.kind !== 'native') return []
      const snapshots = this.ctx.automations.revisions(current.id)
      return snapshots.length === 0 ? [revisionView(current, current.authorizer)]
        : snapshots.map(({ rule, savedBy }) => revisionView(rule, savedBy))
    })
  }

  /**
   * Restore a native rule owned by the caller to a previously recorded revision.
   * @param request - rule id, target revision number, and expected current revision.
   * @param signal - cancels the request.
   * @returns the updated rule card at the new revision.
   */
  @Remote
  async restoreRevision(request: RestoreRevisionRequest, signal: AbortSignal): Promise<AutomationCard> {
    return this.guard(signal, async () => {
      const member = requireMember(this.ctx, this.spaceId)
      const id = readId(request.id)
      const targetRev = readRevision(request.revision)
      const expected = readRevision(request.expectedRevision)
      if (id === undefined || targetRev === undefined || expected === undefined) throw invalid('request')
      if (request.approveExternal !== undefined && typeof request.approveExternal !== 'boolean') throw invalid('request')
      const current = this.owned(member, id, expected)
      const entry = this.ctx.automations.revisions(current.id).find(item => item.rule.revision === targetRev)?.rule
      if (entry === undefined) throw notFound('revision')
      let rule
      try {
        rule = await this.ctx.automations.update(asRuleId(id), {
          name: entry.name,
          trigger: entry.trigger,
          conditions: entry.conditions,
          actions: [...entry.actions],
          enabled: entry.enabled,
        }, { principal: member.principalId, approveExternal: request.approveExternal === true }, expected)
      } catch (error) {
        if (error instanceof AutomationRevisionConflict) throw conflict('revision')
        throw error
      }
      const native = asNative(rule)
      const access = pageAccess(this.ctx, this.spaceId, member.principalId, current.scopePage)
      const title = access.access === 'visible' ? access.title : current.scopePage
      return toCard(native, title, canWrite(this.ctx, current.scopePage, current.authorizer))
    })
  }

  private async created(
    member: VerifiedSpaceMember, compiled: CompiledDraft, editor: AutomationEditor, trigger: AutomationTrigger,
    actions: AutomationAction[],
  ): Promise<AutomationCard> {
    const scope = pageAccess(this.ctx, this.spaceId, member.principalId, compiled.scopePage)
    if (scope.access !== 'visible') throw notFound('scope')
    if (!canWrite(this.ctx, compiled.scopePage, member.principalId)) throw forbidden('scope-write')
    const rule = await this.ctx.automations.create({
      scopePage: compiled.scopePage, authorizer: member.principalId, name: compiled.name, trigger,
      conditions: engineCondition(compiled.conditions), actions, enabled: compiled.enabled,
    }, editor)
    const native = asNative(rule)
    return toCard(native, scope.title, canWrite(this.ctx, compiled.scopePage, member.principalId))
  }

  private async updated(
    member: VerifiedSpaceMember, request: SaveRequest, compiled: CompiledDraft, editor: AutomationEditor,
    trigger: AutomationTrigger, actions: AutomationAction[],
  ): Promise<AutomationCard> {
    const id = readId(request.id)
    const expected = readRevision(request.expectedRevision)
    if (id === undefined || expected === undefined) throw invalid('request')
    const current = this.owned(member, id, expected)
    let rule
    try {
      rule = await this.ctx.automations.update(asRuleId(id), {
        name: compiled.name, trigger, actions, enabled: compiled.enabled,
        ...(compiled.conditionsLocked ? {} : { conditions: engineCondition(compiled.conditions) }),
      }, editor, expected)
    } catch (error) {
      if (error instanceof AutomationRevisionConflict) throw conflict('revision')
      throw error
    }
    const native = asNative(rule)
    const access = pageAccess(this.ctx, this.spaceId, member.principalId, current.scopePage)
    const title = access.access === 'visible' ? access.title : current.scopePage
    return toCard(native, title, canWrite(this.ctx, current.scopePage, current.authorizer))
  }

  private visible(member: VerifiedSpaceMember, id: string) {
    const rule = this.ctx.automations.get(asRuleId(id))
    if (rule === undefined) throw notFound('rule')
    const access = pageAccess(this.ctx, this.spaceId, member.principalId, rule.scopePage)
    if (access.access !== 'visible') throw notFound('rule')
    return rule
  }

  private owned(member: VerifiedSpaceMember, id: string, expected: number) {
    const rule = this.visible(member, id)
    if (rule.origin.kind !== 'native') throw forbidden('legacy')
    if (rule.authorizer !== member.principalId) throw forbidden('authorizer')
    if (!canWrite(this.ctx, rule.scopePage, rule.authorizer)) throw forbidden('authorizer-write')
    if (rule.revision !== expected) throw conflict('revision')
    return rule
  }

  private compiled(request: SaveRequest): CompiledDraft {
    const body = requestBody(request)
    if (body === undefined) throw invalid('request')
    const draft = parseDraft(body.draft)
    const compiled = draft === undefined ? undefined : compileDraft(draft, this.limits())
    if (compiled === undefined) throw invalid('draft')
    return compiled
  }

  private limits(): EditorLimits {
    return {
      maxActions: this.settings.maxActions,
      maxConditions: this.settings.maxConditions,
      maxFieldChars: this.settings.maxFieldChars,
    }
  }

  private async guard<T>(signal: AbortSignal, run: () => T | Promise<T>): Promise<T> {
    try {
      signal.throwIfAborted()
      if (!canServeLocalSpace(this.ctx, this.scope)) throw forbidden('space')
      const value = await run()
      signal.throwIfAborted()
      return value
    } catch (error: unknown) {
      mapEngine(error)
    }
  }
}

export default AutomationsController

function revisionView(rule: AutomationRule, savedBy: string): AutomationRevisionView {
  return { revision: rule.revision, savedAt: rule.updatedAt, savedBy, name: rule.name, enabled: rule.enabled }
}

function asRuleId(value: string): AutomationId {
  return value as AutomationId
}

function requestBody(value: unknown): { readonly draft?: unknown } | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  return value
}

function readId(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 500) return undefined
  return value
}

function readRevision(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) return undefined
  return value
}
