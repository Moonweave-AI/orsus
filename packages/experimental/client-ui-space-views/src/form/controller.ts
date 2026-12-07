/** Remote controller that stores a form response with the signed-in member's authority. */

import { isDeepStrictEqual } from 'node:util'
import { Context } from '@moonweaveai/cordis'
import { AutomationError, AutomationId, type AutomationRun } from '@moonweaveai/cantilune-experimental-automations'
import type {} from '@moonweaveai/cantilune-experimental-automations'
import type {} from '@moonweaveai/cantilune-experimental-space-peer-auth'
import { NativeCommandError, SpaceStateError } from '@moonweaveai/cantilune-space'
import type {} from '@moonweaveai/cantilune-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/cantilune-typert-protocol'
import type {} from '@moonweaveai/cantilune-typert-protocol'
import z from '@moonweaveai/schemastery'
import { formFailure } from './failure.ts'
import { formFields, formSettings, parseSubmit, savedFormSettings, submitterAllows } from './model.ts'
import type { FormAutomationOutcome, FormEditor, FormFieldInput, FormRuleOption, FormSettings, FormSubmitRequest, FormSubmitResult, SaveFormRequest } from './types.ts'

/** Validated limits for titles, fields, listed automations, and admission. */
export interface FormConfig {
  /** Most characters in a title. The raw title and the trimmed title must both fit. At most 300. */
  readonly maxTitleChars: number
  /** Most characters in one field before trim. */
  readonly maxFieldChars: number
  /** Most configured fields, and most fields in one submission. */
  readonly maxFields: number
  /** Most automation ids stored on the form. */
  readonly maxAutomations: number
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
  readonly automationAuthorizer?: string
}

/**
 * Serves `form/submit`. A null actor is never used. Guests are refused when the form says members.
 * Automations run only after every accepted field is stored, using the saved form’s selected rules.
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
   * Create a response or replay its exact receipt. Dispatch the saved form’s rules after every field is stored.
   * If an earlier execution may have changed state without recording a receipt, do not repeat it.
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
   * Read the persisted settings and rule options for a database editor.
   * @param request - selected view id.
   * @param signal - cancels the read.
   * @returns the settings and available form rules.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous authorization failures into rejections
  async getEditor(request: { readonly viewId: string }, signal: AbortSignal): Promise<FormEditor> {
    signal.throwIfAborted()
    const { settings, rules } = this.editor(request.viewId)
    return { settings, rules }
  }

  /**
   * Replace settings of a form in the current member's database.
   * @param request - view id and selected settings.
   * @param signal - cancels the attempt before writing.
   * @returns the stored settings.
   */
  @Remote
  async saveSettings(request: SaveFormRequest, signal: AbortSignal): Promise<FormSettings> {
    signal.throwIfAborted()
    const { member, view, database, rules } = this.editor(request.viewId)
    const settings = formSettings(request.settings)
    if (settings === null || settings.fields.length > this.config.maxFields || settings.onSubmit.length > this.config.maxAutomations
      || formFields(settings, database.properties).unavailable > 0
      || settings.onSubmit.some(id => !rules.some(rule => rule.id === id))) {
      throw new RemoteError('form/invalid', 'The form settings are not valid.', { reason: 'config' })
    }
    const { id, ...input } = view
    const config = {
      fields: [...settings.fields], submitter: settings.submitter, onSubmit: [...settings.onSubmit],
      ...(settings.onSubmit.length === 0 ? {} : { automationBinding: {
        authorizer: member.principalId, viewId: id, databasePageId: view.databasePageId, spaceId: view.spaceId,
      } }),
    }
    try {
      await this.ctx.spaceRegistry.saveView({ ...input, config }, id, member.principalId, () => {
        signal.throwIfAborted()
        const current = this.editor(id)
        if (!isDeepStrictEqual(current.view.config, view.config)) {
          throw new RemoteError('form/conflict', 'The form settings changed. Open the settings again.', {})
        }
        if (current.member.principalId !== member.principalId
          || current.view.databasePageId !== view.databasePageId
          || settings.onSubmit.some(ruleId => !current.rules.some(rule => rule.id === ruleId))) {
          throw new RemoteError('form/forbidden', 'You cannot save these form settings.', {})
        }
      })
    } catch (error) {
      if (error instanceof SpaceStateError) throw formFailure(error)
      throw error
    }
    return settings
  }

  private editor(viewId: string) {
    const member = this.member()
    if (member === undefined) throw new RemoteError('form/unauthenticated', 'Sign in as a Space member.', {})
    const snapshot = this.ctx.spaceRegistry.snapshot(member.spaceId, member.principalId)
    const view = snapshot.views.find(item => item.id === viewId && item.spaceId === member.spaceId && item.kind === 'form')
    const database = snapshot.databases.find(item => item.pageId === view?.databasePageId && item.spaceId === member.spaceId)
    if (view === undefined || database === undefined) throw new RemoteError('form/not-found', 'This form is unavailable.', {})
    try {
      this.ctx.spaceRegistry.assertPageAction(view.databasePageId, member.principalId, 'write')
    } catch (error) {
      if (error instanceof SpaceStateError) throw formFailure(error)
      throw error
    }
    const stored = savedFormSettings(view.config)
    if (stored === null) throw new RemoteError('form/invalid', 'This form cannot be opened.', { reason: 'config' })
    const { settings } = stored
    const scopes = new Set<string>()
    let scope: string | null = view.databasePageId
    while (scope !== null && !scopes.has(scope)) {
      scopes.add(scope)
      scope = snapshot.pages.find(page => page.id === scope)?.parentId ?? null
    }
    const rules = this.ctx.automations.list().flatMap((rule): FormRuleOption[] => {
      if (rule.origin.kind !== 'native' || rule.authorizer !== member.principalId || !scopes.has(rule.scopePage)
        || rule.trigger.kind !== 'form.submitted' || (rule.trigger.formPageId !== undefined && rule.trigger.formPageId !== viewId)) return []
      try {
        this.ctx.spaceRegistry.assertPageAction(rule.scopePage, member.principalId, 'write')
      } catch (error) {
        if (error instanceof SpaceStateError) return []
        throw error
      }
      return [{ id: rule.id, name: rule.name }]
    })
    return { member, view, database, settings, rules }
  }

  /** Admit one attempt and return its slot release. Refuse before reads or writes if the member is over either limit. */
  private admit(key: string): () => void {
    const now = Date.now()
    const cutoff = now - this.config.submissionWindowMs
    for (const [other, times] of this.starts) {
      const live = times.filter(time => time > cutoff)
      if (live.length === 0) this.starts.delete(other)
      else this.starts.set(other, live)
    }
    const times = this.starts.get(key) ?? []
    if (times.length >= this.config.maxSubmissionsPerWindow || (this.running.get(key)?.size ?? 0) >= this.config.maxConcurrentSubmissions) {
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
    let result: FormSubmitResult | undefined
    try {
      await this.ctx.spaceRegistry.runNativeCommand({
        spaceId: member.spaceId, actorId: member.principalId, operation: 'form/submit', requestId: request.requestId,
        input: { viewId, title: parsed.title, fields: parsed.fields.map(({ propertyId, text }) => ({ propertyId, text })) },
      }, (cached) => {
        const verified = this.open(member, viewId)
        if (verified.databasePageId !== opened.databasePageId) throw new RemoteError('form/not-found', 'This form is unavailable.', {})
        this.ctx.spaceRegistry.assertPageAction(verified.databasePageId, member.principalId, 'write')
        if (cached !== undefined) {
          result = readReceipt(cached)
          this.ctx.spaceRegistry.assertPageAction(result.pageId, member.principalId, 'read')
        }
      }, async () => {
        result = await this.writeResponse(member, viewId, opened, parsed.title, parsed.fields, request.requestId, signal)
        const { pageId, automations, unstored, aborted } = result
        return { pageId, automations, unstored: [...unstored], aborted }
      }, () => {
        this.currentResponseAuthorization(member, viewId, opened, parsed.fields, signal)
      })
    } catch (error) {
      if (error instanceof NativeCommandError) {
        if (error.code === 'command/request-conflict') throw new RemoteError('form/conflict', error.message, {})
        throw new RemoteError('form/outcome-unknown', 'The earlier attempt may have created a response. Inspect the database before submitting again.', {})
      }
      if (error instanceof SpaceStateError) throw formFailure(error)
      throw error
    }
    if (result === undefined) throw new Error('form submission did not return a receipt')
    return result
  }

  private async writeResponse(
    member: Member, viewId: string, opened: OpenForm, title: string, fields: readonly FormFieldInput[],
    requestId: string, signal: AbortSignal,
  ): Promise<FormSubmitResult> {
    const authorize = () => { this.currentResponseAuthorization(member, viewId, opened, fields, signal) }
    authorize()
    const pageId = await this.create(member, opened.databasePageId, title, requestId, authorize)
    const unstored = await this.writeFields(member, pageId, fields, signal, authorize)
    if (signal.aborted || unstored.length > 0 || opened.settings.onSubmit.length === 0) {
      return { pageId, automations: 'none', unstored, aborted: signal.aborted }
    }
    if (opened.automationAuthorizer === undefined) return { pageId, automations: 'incomplete', unstored, aborted: false }
    let runs: readonly AutomationRun[]
    let withdrawn = false
    const authorizeRule = (ruleId: AutomationId): boolean => {
      try {
        authorize()
        const current = this.open(member, viewId)
        const authorizer = current.automationAuthorizer
        const allowed = authorizer !== undefined && authorizer === opened.automationAuthorizer
          && current.settings.onSubmit.includes(ruleId)
          && this.ctx.automations.get(ruleId)?.authorizer === authorizer
          && this.canDispatch(member.spaceId, current.databasePageId, authorizer)
        if (!allowed) withdrawn = true
        return allowed
      } catch (error) {
        if (!(error instanceof RemoteError || error instanceof SpaceStateError)) throw error
        withdrawn = true
        return false
      }
    }
    try {
      const selected = opened.settings.onSubmit.map(AutomationId).filter(authorizeRule)
      if (selected.length === 0) return { pageId, automations: 'incomplete', unstored, aborted: signal.aborted }
      runs = await this.ctx.automations.ingest({
        id: `form:${pageId}`, kind: 'form.submitted', pageId, actor: member.principalId, at: Date.now(),
        trust: 'untrusted', data: { formPageId: viewId },
      }, selected, authorizeRule)
    } catch (error) {
      if (error instanceof RemoteError) return { pageId, automations: 'incomplete', unstored, aborted: false }
      if (error instanceof AutomationError) return { pageId, automations: 'unknown', unstored, aborted: false }
      throw error
    }
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- authorizeRule can set the flag while ingest is awaited.
    return { pageId, automations: withdrawn ? 'incomplete' : summarize(runs), unstored, aborted: false }
  }

  private currentResponseAuthorization(
    member: Member, viewId: string, expected: OpenForm, fields: readonly FormFieldInput[], signal: AbortSignal,
  ): void {
    if (signal.aborted) throw new RemoteError('form/cancelled', 'The submission was cancelled.', {})
    const current = this.open(member, viewId)
    if (current.databasePageId !== expected.databasePageId || fields.some(field => !current.allowed.has(field.propertyId))) {
      throw new RemoteError('form/conflict', 'The form changed while the submission started.', {})
    }
    this.ctx.spaceRegistry.assertPageAction(current.databasePageId, member.principalId, 'write')
  }

  private canDispatch(spaceId: string, databasePageId: string, authorizer: string): boolean {
    const member = this.ctx.spaceRegistry.listMembers(spaceId)
      .find(item => item.principalId === authorizer && item.status === 'active')
    if (member === undefined || !submitterAllows('members', member.role)) return false
    try {
      this.ctx.spaceRegistry.assertPageAction(databasePageId, authorizer, 'write')
      return true
    } catch (error) {
      if (error instanceof SpaceStateError) return false
      throw error
    }
  }

  private member(): Member | undefined {
    const invocation = this.ctx.invocation
    if (invocation === undefined) return undefined
    const verified = this.ctx.verifiedSpaceMember(invocation.peer)
    if (verified === undefined) return undefined
    return { spaceId: verified.spaceId, principalId: verified.principalId }
  }

  private open(member: Member, viewId: string): OpenForm {
    const verified = this.member()
    if (verified === undefined || verified.spaceId !== member.spaceId || verified.principalId !== member.principalId) {
      throw new RemoteError('form/unauthenticated', 'Sign in as a Space member.', {})
    }
    const snapshot = this.ctx.spaceRegistry.snapshot(member.spaceId, member.principalId)
    const membership = snapshot.members.find(item => item.principalId === member.principalId && item.spaceId === member.spaceId)
    if (membership?.status !== 'active') throw new RemoteError('form/forbidden', 'You cannot add a response to this form.', {})
    const view = snapshot.views.find(item => item.id === viewId && item.spaceId === member.spaceId && item.kind === 'form')
    if (view === undefined) throw new RemoteError('form/not-found', 'This form is unavailable.', {})
    const stored = savedFormSettings(view.config)
    if (stored === null) throw new RemoteError('form/invalid', 'This form cannot be opened.', { reason: 'config' })
    const { settings } = stored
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
    const binding = stored.automationBinding
    const bound = binding !== undefined && binding.viewId === viewId
      && binding.databasePageId === view.databasePageId && binding.spaceId === member.spaceId
    return { settings, databasePageId: view.databasePageId, allowed, ...(bound ? { automationAuthorizer: binding.authorizer } : {}) }
  }

  private async create(
    member: Member, databasePageId: string, title: string, requestId: string, authorize: () => void,
  ): Promise<string> {
    const created = await this.ctx.spaceRegistry.createPage({
      requestId, spaceId: member.spaceId, actorId: member.principalId, title, kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', parentId: databasePageId, text: null,
    }, authorize)
    return created.page.id
  }

  private async writeFields(
    member: Member, pageId: string, fields: readonly FormFieldInput[], signal: AbortSignal, authorize: () => void,
  ): Promise<string[]> {
    const snapshot = this.ctx.spaceRegistry.snapshot(member.spaceId, member.principalId)
    const unstored: string[] = []
    let index = 0
    for (const field of fields) {
      if (signal.aborted) return [...unstored, ...fields.slice(index).map(item => item.propertyId)]
      index += 1
      const current = snapshot.propertyValues.find(value => value.pageId === pageId && value.propertyId === field.propertyId)?.text ?? null
      if (current === field.text) continue
      try {
        authorize()
        const written = await this.ctx.spaceRegistry.setProperty(
          pageId, field.propertyId, field.text, member.principalId, current, null, authorize,
        )
        if (!written.stored) unstored.push(field.propertyId)
      } catch (error) {
        authorize()
        this.ctx.spaceRegistry.assertPageAction(pageId, member.principalId, 'read')
        const fresh = this.ctx.spaceRegistry.snapshot(member.spaceId, member.principalId)
        const stored = fresh.propertyValues.find(value => value.pageId === pageId && value.propertyId === field.propertyId)
        if (stored?.text === field.text) continue
        if (!(error instanceof SpaceStateError || error instanceof RemoteError)) throw error
        unstored.push(field.propertyId)
      }
    }
    return unstored
  }

}

function summarize(runs: readonly AutomationRun[]): FormAutomationOutcome {
  if (runs.length === 0) return 'none'
  if (runs.some(run => run.outcome === 'running')) return 'unknown'
  if (runs.some(run => run.outcome !== 'succeeded' && run.outcome !== 'pending-approval')) return 'incomplete'
  return runs.some(run => run.outcome === 'pending-approval') ? 'pending-approval' : 'succeeded'
}

function readReceipt(value: unknown): FormSubmitResult {
  if (typeof value !== 'object' || value === null || !('pageId' in value) || typeof value.pageId !== 'string'
    || !('unstored' in value) || !Array.isArray(value.unstored) || !value.unstored.every(item => typeof item === 'string')
    || !('aborted' in value) || typeof value.aborted !== 'boolean' || !('automations' in value)) {
    throw new Error('invalid form submission receipt')
  }
  const automations = value.automations
  if (automations !== 'none' && automations !== 'succeeded' && automations !== 'pending-approval'
    && automations !== 'incomplete' && automations !== 'unknown') throw new Error('invalid form submission outcome')
  return { pageId: value.pageId, unstored: value.unstored, aborted: value.aborted, automations }
}

function readViewId(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || !('viewId' in value)) return undefined
  const viewId = value.viewId
  return typeof viewId === 'string' && viewId.length > 0 && viewId.length <= 500 ? viewId : undefined
}
