/** Remote controller that stores a form response with the signed-in member's authority. */

import { Context } from '@moonweaveai/cordis'
import type { AutomationRuleView } from '@moonweaveai/dsh-experimental-automations'
import { AutomationError } from '@moonweaveai/dsh-experimental-automations'
import type {} from '@moonweaveai/dsh-experimental-automations'
import type {} from '@moonweaveai/dsh-experimental-space-peer-auth'
import { SpaceStateError } from '@moonweaveai/dsh-space'
import type {} from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import type {} from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import { formFailure } from './failure.ts'
import { formFields, formSettings, parseSubmit, submitterAllows } from './model.ts'
import { automationPlan, type RuleProbe } from './plan.ts'
import type { FormFieldInput, FormSettings, FormSubmitRequest, FormSubmitResult } from './types.ts'

/** Validated limits for titles, fields, listed automations, and the scope walk. */
export interface FormConfig {
  /** Most characters in a title. The raw title and the trimmed title must both fit. At most 300. */
  readonly maxTitleChars: number
  /** Most characters in one field before trim. */
  readonly maxFieldChars: number
  /** Most configured fields, and most fields in one submission. */
  readonly maxFields: number
  /** Most automation ids stored on the form. */
  readonly maxAutomations: number
  /** Most ancestors walked while deciding whether a rule is in scope. */
  readonly maxScopeDepth: number
  /** Most submissions one member may start in one window, counting retries. */
  readonly maxSubmissionsPerWindow: number
  /** Length in milliseconds of the admission window. */
  readonly submissionWindowMs: number
  /** Most submissions one member may have running at once. */
  readonly maxConcurrentSubmissions: number
}

/** Deployment limits. Every field has a default. Titles stay within the Space page title limit of 300. */
export const Config = z.object({
  maxTitleChars: z.number().step(1).min(1).max(300).default(200),
  maxFieldChars: z.number().step(1).min(1).max(20_000).default(8000),
  maxFields: z.number().step(1).min(1).max(100).default(40),
  maxAutomations: z.number().step(1).min(0).max(50).default(10),
  maxScopeDepth: z.number().step(1).min(1).max(64).default(16),
  maxSubmissionsPerWindow: z.number().step(1).min(1).max(10_000).default(30),
  submissionWindowMs: z.number().step(1).min(1000).max(86_400_000).default(60_000),
  maxConcurrentSubmissions: z.number().step(1).min(1).max(100).default(3),
}).default({})

/** Host services the controller reads at submit time. */
export const inject = ['spaceRegistry', 'automations', 'verifiedSpaceMember']

interface Member {
  readonly spaceId: string
  readonly principalId: string
}

interface OpenForm {
  readonly settings: FormSettings
  readonly databasePageId: string
  readonly allowed: ReadonlySet<string>
}

/**
 * Serves `form/submit`. A null actor is never used. Guests are refused when the form says members.
 * Automations run only after every accepted field is stored, and only when no extra form rule would also match.
 */
export class FormController extends TypertRemoteService {
  static readonly inject = inject

  private readonly starts = new Map<string, number[]>()
  private readonly running = new Map<string, Set<symbol>>()

  /**
   * @param ctx - Host context with Space, automations, and verified member lookup.
   * @param config - validated limits.
   */
  constructor(ctx: Context, private readonly config: FormConfig) {
    super(ctx, 'form')
  }

  /**
   * Create or continue one response, then maybe ingest `form.submitted`.
   * A refusal before `createPage` writes nothing. After the page exists, a field or automation failure
   * is reported on the result and ingest does not run unless every field was stored and the plan is `ingest`.
   * @param request - untrusted form id, attempt id, title, and field text.
   * @param signal - cancels the attempt. Cancellation after the page exists does not ingest.
   * @returns the page and what was not finished.
   * @throws RemoteError when the member, form, or request is refused before a page exists.
   */
  @Remote
  async submit(request: FormSubmitRequest, signal: AbortSignal): Promise<FormSubmitResult> {
    if (signal.aborted) throw new RemoteError('form/cancelled', 'The submission was cancelled.', {})
    const member = this.member()
    if (member === undefined) throw new RemoteError('form/unauthenticated', 'Sign in as a Space member.', {})
    const key = `${member.spaceId}\u0000${member.principalId}`
    const release = this.admit(key)
    try {
      return await this.run(request, signal, member)
    } finally {
      release()
    }
  }

  /**
   * Refuses before any read or write when the member exceeds the window or concurrency limit.
   * Otherwise records the start.
   * @returns the function that frees the concurrency slot.
   */
  private admit(key: string): () => void {
    const now = Date.now()
    const cutoff = now - this.config.submissionWindowMs
    for (const [other, times] of this.starts) {
      const live = times.filter(time => time > cutoff)
      if (live.length === 0) this.starts.delete(other)
      else this.starts.set(other, live)
    }
    const times = this.starts.get(key) ?? []
    const overRate = times.length >= this.config.maxSubmissionsPerWindow
    const overConcurrency = (this.running.get(key)?.size ?? 0) >= this.config.maxConcurrentSubmissions
    if (overRate || overConcurrency) {
      throw new RemoteError('form/rate-limited', 'Too many submissions. Try again later.', {})
    }
    this.starts.set(key, [...times, now])
    const slots = this.running.get(key) ?? new Set<symbol>()
    const slot = Symbol('form-submission')
    slots.add(slot)
    this.running.set(key, slots)
    return () => {
      slots.delete(slot)
      if (slots.size === 0) this.running.delete(key)
    }
  }

  private async run(request: FormSubmitRequest, signal: AbortSignal, member: Member): Promise<FormSubmitResult> {
    const viewId = readViewId(request)
    if (viewId === undefined) throw new RemoteError('form/invalid', 'The submission was rejected.', { reason: 'request' })
    const opened = this.open(member, viewId)
    const parsed = parseSubmit(request, this.config, opened.allowed)
    if (!parsed.ok) throw new RemoteError('form/invalid', 'The submission was rejected.', { reason: parsed.reason })
    if (signal.aborted) throw new RemoteError('form/cancelled', 'The submission was cancelled.', {})
    const pageId = await this.create(member, opened.databasePageId, parsed.title, request.requestId)
    if (signal.aborted) return unfinished(pageId, parsed.fields, true)
    const unstored = await this.writeFields(member, pageId, parsed.fields, signal)
    if (signal.aborted || unstored.length > 0) return { pageId, automations: 'none', unstored, aborted: signal.aborted }
    const plan = this.plan(member, opened.settings.onSubmit, pageId, viewId, opened.databasePageId)
    if (plan === 'failed') return { pageId, automations: 'failed', unstored, aborted: false }
    if (plan === 'withhold') return { pageId, automations: 'withheld', unstored, aborted: false }
    if (plan === 'none') return { pageId, automations: 'none', unstored, aborted: false }
    try {
      await this.ctx.automations.ingest({
        id: `form:${pageId}`, kind: 'form.submitted', pageId, actor: member.principalId, at: Date.now(),
        trust: 'untrusted', data: { formPageId: viewId },
      })
    } catch (error) {
      if (error instanceof AutomationError) return { pageId, automations: 'failed', unstored, aborted: false }
      throw error
    }
    return { pageId, automations: 'ran', unstored, aborted: false }
  }

  private member(): Member | undefined {
    const invocation = this.ctx.invocation
    if (invocation === undefined) return undefined
    const verified = this.ctx.verifiedSpaceMember(invocation.peer)
    if (verified === undefined) return undefined
    return { spaceId: verified.spaceId, principalId: verified.principalId }
  }

  private open(member: Member, viewId: string): OpenForm {
    const snapshot = this.ctx.spaceRegistry.snapshot(member.spaceId, member.principalId)
    const membership = snapshot.members.find(item => item.principalId === member.principalId && item.spaceId === member.spaceId)
    if (membership?.status !== 'active') throw new RemoteError('form/forbidden', 'You cannot add a response to this form.', {})
    const view = snapshot.views.find(item => item.id === viewId && item.spaceId === member.spaceId && item.kind === 'form')
    if (view === undefined) throw new RemoteError('form/not-found', 'This form is unavailable.', {})
    const settings = formSettings(view.config)
    if (settings === null) throw new RemoteError('form/invalid', 'This form cannot be opened.', { reason: 'config' })
    if (!submitterAllows(settings.submitter, membership.role)) {
      throw new RemoteError('form/forbidden', 'You cannot add a response to this form.', {})
    }
    if (settings.fields.length > this.config.maxFields || settings.onSubmit.length > this.config.maxAutomations) {
      throw new RemoteError('form/invalid', 'This form exceeds its configured limits.', { reason: 'limit' })
    }
    const database = snapshot.databases.find(item => item.pageId === view.databasePageId)
    if (database === undefined || database.spaceId !== member.spaceId) {
      throw new RemoteError('form/not-found', 'This form is unavailable.', {})
    }
    const allowed = new Set(formFields(settings, database.properties).fields.map(field => field.id))
    return { settings, databasePageId: view.databasePageId, allowed }
  }

  private async create(member: Member, databasePageId: string, title: string, requestId: string): Promise<string> {
    try {
      this.ctx.spaceRegistry.assertPageAction(databasePageId, member.principalId, 'write')
      const created = await this.ctx.spaceRegistry.createPage({
        requestId, spaceId: member.spaceId, actorId: member.principalId, title, kind: 'content',
        bodyKind: 'prose', mediaType: 'text/plain', parentId: databasePageId, text: null,
      })
      return created.page.id
    } catch (error) {
      if (error instanceof SpaceStateError) throw formFailure(error)
      throw error
    }
  }

  private async writeFields(member: Member, pageId: string, fields: readonly FormFieldInput[], signal: AbortSignal): Promise<string[]> {
    const snapshot = this.ctx.spaceRegistry.snapshot(member.spaceId, member.principalId)
    const unstored: string[] = []
    let index = 0
    for (const field of fields) {
      if (signal.aborted) return [...unstored, ...fields.slice(index).map(item => item.propertyId)]
      index += 1
      const current = snapshot.propertyValues.find(value => value.pageId === pageId && value.propertyId === field.propertyId)?.text ?? null
      if (current === field.text) continue
      try {
        const written = await this.ctx.spaceRegistry.setProperty(pageId, field.propertyId, field.text, member.principalId, current, null)
        if (!written.stored) unstored.push(field.propertyId)
      } catch (error) {
        if (error instanceof SpaceStateError) {
          unstored.push(field.propertyId)
          continue
        }
        throw error
      }
    }
    return unstored
  }

  private plan(
    member: Member, onSubmit: readonly string[], pageId: string, viewId: string, databasePageId: string,
  ): 'none' | 'ingest' | 'withhold' | 'failed' {
    let rules: readonly AutomationRuleView[]
    try {
      rules = this.ctx.automations.list()
    } catch (error) {
      if (error instanceof AutomationError) return 'failed'
      throw error
    }
    const snapshot = this.ctx.spaceRegistry.snapshot(member.spaceId, member.principalId)
    const parents = new Map<string, string | null>()
    for (const page of snapshot.pages) parents.set(page.id, page.parentId)
    parents.set(pageId, databasePageId)
    const parentOf = (id: string): string | null | undefined => parents.has(id) ? parents.get(id) ?? null : undefined
    return automationPlan(onSubmit, rules.map(probe), pageId, viewId, parentOf, this.config.maxScopeDepth)
  }
}

function unfinished(pageId: string, fields: readonly FormFieldInput[], aborted: boolean): FormSubmitResult {
  return { pageId, automations: 'none', unstored: fields.map(field => field.propertyId), aborted }
}

function readViewId(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || !('viewId' in value)) return undefined
  const viewId = value.viewId
  return typeof viewId === 'string' && viewId.length > 0 && viewId.length <= 500 ? viewId : undefined
}

function probe(rule: AutomationRuleView): RuleProbe {
  const formPageId = rule.trigger.kind === 'form.submitted' ? rule.trigger.formPageId : undefined
  return {
    id: rule.id, enabled: rule.enabled, native: rule.origin.kind === 'native', kind: rule.trigger.kind, scopePage: rule.scopePage,
    ...(formPageId === undefined ? {} : { formPageId }),
  }
}
