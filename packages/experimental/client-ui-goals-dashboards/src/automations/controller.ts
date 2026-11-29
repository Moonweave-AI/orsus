/**
 * Host controller of the automation editor, under the `automationsPage` Remote namespace.
 * It adapts `ctx.automations` for one Space member and does not replace that service.
 * A cancelled save or delete may already have been stored; the next list shows it.
 * Dry runs call `ctx.automations.test` and never `ingest`.
 */

import { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-agent-preset-registry/types'
import { AutomationNotFound, AutomationRevisionConflict } from '@moonweaveai/dsh-experimental-automations'
import type {
  AutomationAction, AutomationEditor, AutomationId, AutomationProposalDecision, AutomationProposalId, AutomationRule,
  AutomationRulePatch, AutomationTrigger, NewAutomationRule, PrincipalId,
} from '@moonweaveai/dsh-experimental-automations/types'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-session-query'
import type {} from '@moonweaveai/dsh-space'
import { principalOf, Remote, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import { systemClock } from '@moonweaveai/dsh-util-time'
import { canWrite, pageAccess, requireMember, samplePages } from './access.ts'
import { compileDraft, parseDraft } from './compile.ts'
import { editorSpaceId } from './config.ts'
import { readDirectory } from './directory.ts'
import type { AutomationsConfig, AutomationsControllerConfig } from './config.ts'
import { engineAction, engineCondition, engineTrigger } from './engine.ts'
import { conflict, forbidden, invalid, mapEngine, notFound } from './failures.ts'
import { asNative, toCard, toRun } from './project.ts'
import { readRuleProposal } from './proposal.ts'
import { sampleEvent } from './sample-event.ts'
import { canServeLocalSpace, type LocalPageScope } from '../local-space.ts'
import type {
  AutomationCard, AutomationList, BindingDraft, AutomationRevisionView,
  CompiledDraft, EditorDraft, EditorLimits, HistoryRequest, HistoryView,
  RemoveRequest, RestoreRevisionRequest, RevisionsRequest, RuleProposalDecisionRequest, RuleProposalRequest, RuleProposalView,
  RunCard, RunNowRequest, RunNowView, SaveRequest, TestRequest, TestView,
} from './types.ts'

/** Required Host services. Residents, organization teams, and chat channels are read when composed. */
export const inject = ['automations', 'verifiedSpaceMember', 'spaceRegistry']

const CATALOG_RUN_COUNT = 14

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
        const recentRuns = this.ctx.automations.runs({ ruleId: rule.id, limit: CATALOG_RUN_COUNT })
          .filter(run => run.pageId === undefined || pageAccess(this.ctx, this.spaceId, member.principalId, run.pageId).access === 'visible')
          .map(run => ({ id: run.id, startedAt: run.startedAt, outcome: run.outcome }))
        const latest = recentRuns[0]
        cards.push({ ...toCard(rule, access.title, authorizerActive),
          editable: rule.origin.kind === 'native' && rule.authorizer === member.principalId && authorizerActive,
          ...(latest === undefined ? {} : { latest: { startedAt: latest.startedAt, outcome: latest.outcome } }),
          ...(recentRuns.length === 0 ? {} : { recentRuns }),
        })
      }
      cards.sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id))
      const rules = cards.slice(0, this.settings.maxListedRules)
      return {
        rules, truncated: cards.length > rules.length, limits: this.limits(),
        ...readDirectory(this.ctx, this.spaceId, member),
        pages: samplePages(this.ctx, member, this.settings.samplePageLimit, new Set(rules.map(rule => rule.scopePage))),
        ...(principalOf(this.ctx.invocation) === undefined && this.ctx.get('sessionQuery') !== undefined
          ? { canReviewProposals: true as const } : {}),
      }
    })
  }

  /**
   * Read a completed creator proposal and its current review state as a verified local reviewer.
   * @param request - original Session and assistant reply sequence.
   * @param signal - cancels a stale read.
   * @returns the logged proposal and writable scope choices, or the committed review decision.
   */
  @Remote
  async readProposal(request: RuleProposalRequest, signal: AbortSignal): Promise<RuleProposalView> {
    return this.guard(signal, async () => {
      const { id, draft, member } = await this.loggedProposal(request, signal)
      const decision = this.ctx.automations.proposalDecision(id, member.principalId)
      if (decision !== undefined) return this.proposalDecisionView(decision, member, draft.name)
      const pages = samplePages(this.ctx, member, this.settings.samplePageLimit, new Set()).filter(page => page.canWrite)
      return { kind: 'pending', draft, pages, limits: this.limits() }
    })
  }

  /**
   * Enable the exact logged rule with the reviewer's writable scope, or discard it without creating a rule.
   * The persisted decision prevents replay of an Enable after a reload, a retry, or rule deletion.
   * @param request - original assistant reply and the reviewer's decision.
   * @param signal - cancels the read before deciding. Cancellation cannot roll back a committed decision.
   * @returns the committed decision.
   */
  @Remote
  async decideProposal(request: RuleProposalDecisionRequest, signal: AbortSignal): Promise<RuleProposalView> {
    return this.guard(signal, async () => {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
      if (request?.kind !== 'enable' && request?.kind !== 'discard') throw invalid('proposal-decision')
      const { id, draft, member } = await this.loggedProposal(request, signal)
      const prior = this.ctx.automations.proposalDecision(id, member.principalId)
      if (prior !== undefined) return this.proposalDecisionView(prior, member, draft.name)
      if (request.kind === 'discard') {
        return this.proposalDecisionView(await this.ctx.automations.discardProposal(id, member.principalId), member, draft.name)
      }
      const compiled = this.compiled({ draft: { ...draft, scopePage: request.scopePage, enabled: true } })
      const editor = { principal: member.principalId }
      try {
        await this.created(member, compiled, editor, engineTrigger(compiled.trigger), compiled.actions.map(engineAction), id)
      } catch (error: unknown) {
        // A competing decision may have committed before Enable acquired the rule transaction.
        if (!(error instanceof AutomationRevisionConflict || error instanceof AutomationNotFound)) throw error
      }
      const decision = this.ctx.automations.proposalDecision(id, member.principalId)
      if (decision === undefined) throw conflict('proposal-decision')
      return this.proposalDecisionView(decision, member, draft.name)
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
   * Turn off a native rule the caller authorizes without rewriting it. This is the only change a rule
   * with an unsupported stored trigger can take short of replacing that trigger.
   * @param request - the id and the revision last read.
   * @param signal - cancels the request. It cannot undo a write the engine already committed.
   * @returns the stored, disabled rule.
   */
  @Remote
  async disable(request: RemoveRequest, signal: AbortSignal): Promise<AutomationCard> {
    return this.guard(signal, async () => {
      const member = requireMember(this.ctx, this.spaceId)
      const id = readId(request.id)
      const expected = readRevision(request.expectedRevision)
      if (id === undefined || expected === undefined) throw invalid('request')
      const current = this.owned(member, id, expected)
      let rule
      try {
        rule = await this.ctx.automations.update(asRuleId(id), { enabled: false }, { principal: member.principalId }, expected)
      } catch (error) {
        if (error instanceof AutomationRevisionConflict) throw conflict('revision')
        throw error
      }
      const access = pageAccess(this.ctx, this.spaceId, member.principalId, current.scopePage)
      const title = access.access === 'visible' ? access.title : current.scopePage
      return toCard(asNative(rule), title, canWrite(this.ctx, current.scopePage, current.authorizer))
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
   * Describe what Run now would do for a native rule the caller authorizes.
   * @param request - the rule id.
   * @param signal - cancels the read.
   * @returns the revision, the action kinds that would run, and whether approval would be needed.
   */
  @Remote
  async previewRunNow(request: RunNowRequest, signal: AbortSignal): Promise<RunNowView> {
    return this.guard(signal, () => {
      const member = requireMember(this.ctx, this.spaceId)
      const id = readId(request.id)
      if (id === undefined) throw invalid('request')
      const rule = this.visible(member, id)
      if (rule.origin.kind !== 'native') throw forbidden('legacy')
      if (rule.authorizer !== member.principalId) throw forbidden('authorizer')
      if (!canWrite(this.ctx, rule.scopePage, rule.authorizer)) throw forbidden('authorizer-write')
      return this.ctx.automations.previewRunNow(asRuleId(id))
    })
  }

  /**
   * Start one run of a native rule now, after the member confirmed the previewed revision.
   * @param request - the rule id and the confirmed revision.
   * @param signal - cancels the call before the run starts.
   * @returns the stored run.
   */
  @Remote
  async runNow(request: RunNowRequest, signal: AbortSignal): Promise<RunCard> {
    return this.guard(signal, async () => {
      const member = requireMember(this.ctx, this.spaceId)
      const id = readId(request.id)
      const confirmed = readRevision(request.confirmedRevision)
      if (id === undefined || confirmed === undefined) throw invalid('request')
      const rule = this.owned(member, id, confirmed)
      try {
        return toRun(await this.ctx.automations.runNow(asRuleId(rule.id), { principal: member.principalId }, confirmed))
      } catch (error) {
        if (error instanceof AutomationRevisionConflict) throw conflict('revision')
        throw error
      }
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
      return this.storeRevision(member, current, asRuleId(id), {
        name: entry.name,
        trigger: entry.trigger,
        conditions: entry.conditions,
        actions: [...entry.actions],
        enabled: entry.enabled,
        ...bindingPatch(entry.binding, current),
      }, { principal: member.principalId, approveExternal: request.approveExternal === true }, expected)
    })
  }

  private async created(
    member: VerifiedSpaceMember, compiled: CompiledDraft, editor: AutomationEditor, trigger: AutomationTrigger,
    actions: AutomationAction[], proposalId?: AutomationProposalId,
  ): Promise<AutomationCard> {
    const scope = pageAccess(this.ctx, this.spaceId, member.principalId, compiled.scopePage)
    if (scope.access !== 'visible') throw notFound('scope')
    if (!canWrite(this.ctx, compiled.scopePage, member.principalId)) throw forbidden('scope-write')
    const input: NewAutomationRule = {
      scopePage: compiled.scopePage, authorizer: member.principalId, name: compiled.name, trigger,
      conditions: engineCondition(compiled.conditions), actions, enabled: compiled.enabled,
      ...(compiled.binding === undefined ? {} : { binding: compiled.binding }),
      ...(compiled.overlap === undefined ? {} : { overlap: compiled.overlap }),
    }
    if (compiled.binding !== undefined) this.assertBindable(member, compiled.binding)
    const rule = proposalId === undefined ? await this.ctx.automations.create(input, editor)
      : await this.ctx.automations.create(input, editor, proposalId)
    const native = asNative(rule)
    const savedScope = native.scopePage === compiled.scopePage
      ? scope : pageAccess(this.ctx, this.spaceId, member.principalId, native.scopePage)
    if (savedScope.access !== 'visible') throw notFound('scope')
    return toCard(native, savedScope.title, canWrite(this.ctx, native.scopePage, member.principalId))
  }

  private async loggedProposal(request: RuleProposalRequest, signal: AbortSignal): Promise<{
    readonly id: AutomationProposalId
    readonly draft: EditorDraft
    readonly member: VerifiedSpaceMember
  }> {
    if (principalOf(this.ctx.invocation) !== undefined) throw forbidden('local-session')
    requireMember(this.ctx, this.spaceId)
    const query = this.ctx.get('sessionQuery')
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
    if (query === undefined || readId(request?.sessionId) === undefined || !Number.isSafeInteger(request.seq) || request.seq < 0) {
      throw invalid('proposal-reference')
    }
    using observation = await query.observeSession(request.sessionId, { signal })
    signal.throwIfAborted()
    if (observation.projections?.values.agentPreset !== 'automation-rule') throw notFound('proposal')
    if (Number(request.seq) < Number(observation.inheritedEventCount)) throw notFound('proposal')
    const event = observation.events[request.seq]
    if (event?.type !== 'assistant/message' || event.surfaceOp !== 'append' || event.data.interrupted === true) throw notFound('proposal')
    const settled = observation.events.slice(request.seq + 1).some(next => next.type === 'turn/end'
      && next.data.turn === event.data.turn && next.data.reason.kind === 'completed')
    if (!settled) throw notFound('proposal')
    const draft = readRuleProposal(event.data.message.content.map(block => block.type === 'text' ? block.text : '').join(''))
    if (draft === undefined) throw invalid('proposal-payload')
    return {
      id: JSON.stringify([this.spaceId, request.sessionId, request.seq]) as AutomationProposalId,
      draft, member: requireMember(this.ctx, this.spaceId),
    }
  }

  private proposalDecisionView(decision: AutomationProposalDecision, member: VerifiedSpaceMember, name: string): RuleProposalView {
    if (decision.kind === 'discarded') return { ...decision, name }
    const rule = this.ctx.automations.get(decision.ruleId)
    const visible = rule !== undefined && pageAccess(this.ctx, this.spaceId, member.principalId, rule.scopePage).access === 'visible'
    return { kind: 'enabled', name, ...(visible ? { ruleId: decision.ruleId } : {}) }
  }

  private async updated(
    member: VerifiedSpaceMember, request: SaveRequest, compiled: CompiledDraft, editor: AutomationEditor,
    trigger: AutomationTrigger, actions: AutomationAction[],
  ): Promise<AutomationCard> {
    const id = readId(request.id)
    const expected = readRevision(request.expectedRevision)
    if (id === undefined || expected === undefined) throw invalid('request')
    const current = this.owned(member, id, expected)
    // The engine never moves a rule, so accepting another scope would report a change that is not stored.
    if (compiled.scopePage !== current.scopePage) throw invalid('scope-immutable')
    const { binding } = compiled
    // A binding the rule already holds is kept even when its target is no longer offered.
    if (binding !== undefined && (binding.kind !== current.binding?.kind || binding.id !== current.binding.id)) {
      this.assertBindable(member, binding)
    }
    return this.storeRevision(member, current, asRuleId(id), {
      name: compiled.name, trigger, actions, enabled: compiled.enabled, ...bindingPatch(binding, current),
      ...(compiled.overlap === undefined ? {} : { overlap: compiled.overlap }),
      ...(compiled.conditionsLocked ? {} : { conditions: engineCondition(compiled.conditions) }),
    }, editor, expected)
  }

  /** Update one native rule at `expected` and return the card of the stored revision. */
  private async storeRevision(
    member: VerifiedSpaceMember, current: { readonly scopePage: string; readonly authorizer: PrincipalId },
    id: AutomationId, patch: AutomationRulePatch, editor: AutomationEditor, expected: number,
  ): Promise<AutomationCard> {
    let rule
    try {
      rule = await this.ctx.automations.update(id, patch, editor, expected)
    } catch (error) {
      if (error instanceof AutomationRevisionConflict) throw conflict('revision')
      throw error
    }
    const native = asNative(rule)
    const access = pageAccess(this.ctx, this.spaceId, member.principalId, current.scopePage)
    const title = access.access === 'visible' ? access.title : current.scopePage
    return toCard(native, title, canWrite(this.ctx, current.scopePage, current.authorizer))
  }

  private assertBindable(member: VerifiedSpaceMember, binding: BindingDraft): void {
    const directory = readDirectory(this.ctx, this.spaceId, member)
    const offered = binding.kind === 'team' ? directory.teams : directory.channels
    if (offered?.some(option => option.id === binding.id) !== true) throw invalid('binding')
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

/** Keep the stored binding, replace it, or clear it with `null`. */
function bindingPatch(next: BindingDraft | undefined, current: AutomationRule): { readonly binding?: BindingDraft | null } {
  if (next !== undefined) return { binding: next }
  return current.binding === undefined ? {} : { binding: null }
}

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
