/** Form submission authorizes the signed-in member and returns an exact response receipt. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { brandString, type Branded } from '@moonweaveai/dsh-brand'
import {
  AutomationClosed, AutomationId, AutomationInvalid, AutomationRunId, type AutomationRuleView, type AutomationRun,
} from '@moonweaveai/dsh-experimental-automations'
import { spacePeerUnaryEndpoints } from '../../space-peer-auth/src/protocol.ts'
import { NativeCommandError, SpaceStateError } from '@moonweaveai/dsh-space'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { api } from '../../../client/ui-space/tests/space-api.ts'
import * as plugin from '../src/index.ts'
import { FormController, type FormConfig } from '../src/form/controller.ts'
import { formFailure } from '../src/form/failure.ts'
import type { FormSubmitRequest } from '../src/form/types.ts'

const SPACE = 'space-1'
const VIEW = 'view-1'
const DB = 'db-1'
const ME = 'person-1'
const binding = { authorizer: ME, viewId: VIEW, databasePageId: DB, spaceId: SPACE }
const NOTE = 'note'
const roots: Context[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
})

interface Member {
  readonly spaceId: string
  readonly principalId: string
  readonly role: string
  readonly status: string
}

interface Options {
  readonly member?: Member | undefined
  readonly invocation?: boolean
  readonly config?: unknown
  readonly kind?: string
  readonly viewSpace?: string
  readonly properties?: readonly { readonly id: string; readonly name: string; readonly type: string }[]
  readonly database?: boolean
  readonly databaseSpace?: string
  readonly pages?: readonly { readonly id: string; readonly parentId: string | null }[]
  readonly values?: readonly { readonly pageId: string; readonly propertyId: string; readonly text: string }[]
  readonly assert?: (page: string, actor: string) => void
  readonly createError?: Error
  readonly propertyError?: Error
  readonly preview?: boolean
  readonly rules?: readonly AutomationRuleView[]
  readonly listError?: Error
  readonly ingestError?: Error
  readonly outcome?: AutomationRun['outcome']
  readonly authorizer?: Member
  readonly abortInProperty?: boolean
  readonly afterReservation?: () => Promise<void>
  readonly afterWriteError?: SpaceStateError
  readonly listed?: boolean
  readonly limits?: Partial<FormConfig>
}

function rule(patch: Partial<AutomationRuleView> = {}): AutomationRuleView {
  return Object.assign({
    id: AutomationId('listed'), enabled: true, origin: { kind: 'native' },
    trigger: { kind: 'form.submitted', formPageId: VIEW },
    scopePage: DB, authorizer: ME, name: 'Save', conditions: { kind: 'all', of: [] }, actions: [], revision: 1,
    createdAt: 0, updatedAt: 0,
  }, patch)
}

function fixture(options: Options = {}) {
  const ctx = new Context()
  roots.push(ctx)
  const state = { member: 'member' in options ? options.member : { spaceId: SPACE, principalId: ME, role: 'member', status: 'active' } }
  const member = state.member
  ctx.root.accessor('invocation', { get: () => options.invocation === false ? undefined : { peer: {} } })
  ctx.provide('verifiedSpaceMember', () => {
    const current = state.member
    if (current === undefined) return undefined
    return {
      kind: 'space-member',
      spaceId: brandString<Branded<'SpaceId'>>(current.spaceId),
      principalId: brandString<Branded<'SpacePrincipalId'>>(current.principalId),
    }
  })
  const pages = [...(options.pages ?? [{ id: DB, parentId: null }])]
  const values = [...(options.values ?? [])]
  const created: { id: string; title: string; actorId: string | undefined; requestId: string | undefined }[] = []
  const assertPageAction = vi.fn((page: string, actor: string, _action: string) => { options.assert?.(page, actor) })
  const createPage = vi.fn(async (input: {
    requestId?: string
    actorId?: string
    title: string
    parentId?: string | null
    text?: string | null
  }, authorize: () => void) => {
    authorize()
    if (options.createError !== undefined) throw options.createError
    const existing = created.find(page => page.requestId === input.requestId && page.actorId === input.actorId)
    if (existing !== undefined && existing.title !== input.title) {
      throw new SpaceStateError('page/revision-conflict', 'different content')
    }
    if (existing !== undefined) return { page: { id: existing.id } }
    const id = `page-${created.length + 1}`
    created.push({ id, title: input.title, actorId: input.actorId, requestId: input.requestId })
    pages.push({ id, parentId: input.parentId ?? null })
    return { page: { id } }
  })
  const setProperty = vi.fn(async (
    pageId: string, propertyId: string, text: string, _actor: string,
    _expected: string | null, _preview: string | null, authorize: () => void,
  ) => {
    authorize()
    if (options.abortInProperty) return { stored: true, previewId: null }
    if (options.propertyError !== undefined) throw options.propertyError
    if (options.preview === true) return { stored: false, previewId: 'preview-1' }
    values.push({ pageId, propertyId, text })
    if (options.afterWriteError !== undefined) throw options.afterWriteError
    return { stored: true, previewId: null }
  })
  const snapshot = vi.fn(() => ({
    members: options.listed === false || member === undefined ? [] : [member],
    views: [{
      id: VIEW, spaceId: options.viewSpace ?? SPACE, databasePageId: DB, kind: options.kind ?? 'form',
      config: 'config' in options ? options.config : { fields: [NOTE], submitter: 'members', onSubmit: ['listed'], automationBinding: binding },
    }],
    databases: options.database === false ? [] : [{
      pageId: DB, spaceId: options.databaseSpace ?? SPACE,
      properties: options.properties ?? [
        { id: NOTE, name: 'Note', type: 'text' },
        { id: 'calc', name: 'Calc', type: 'formula' },
      ],
    }],
    pages, propertyValues: values,
  }))
  type RunCommand = Context['spaceRegistry']['runNativeCommand']
  type Receipt = Awaited<ReturnType<RunCommand>>
  const receipts = new Map<string, { digest: string; result?: Receipt }>()
  const runNativeCommand: RunCommand = async (command, authorize, execute, precondition) => {
    authorize()
    const key = JSON.stringify([command.spaceId, command.actorId, command.requestId])
    const digest = JSON.stringify(command.input)
    const existing = receipts.get(key)
    if (existing !== undefined) {
      if (existing.digest !== digest) throw new NativeCommandError('command/request-conflict', command.requestId, 'Conflict.')
      if (existing.result === undefined) throw new NativeCommandError('command/outcome-unknown', command.requestId, 'Pending.')
      authorize(existing.result)
      return existing.result
    }
    await precondition?.()
    const receipt: { digest: string; result?: Receipt } = { digest }
    receipts.set(key, receipt)
    try {
      await options.afterReservation?.()
      receipt.result = await execute()
      return receipt.result
    } catch (error) {
      throw new NativeCommandError('command/outcome-unknown', command.requestId, 'Pending.', error)
    }
  }
  const saveView = vi.fn(async (_input: object, _id: string, _actor: string, authorize: () => void) => { authorize() })
  const listMembers = () => options.authorizer === undefined ? snapshot().members : [options.authorizer]
  const registry = { snapshot, listMembers, assertPageAction, createPage, setProperty, runNativeCommand, saveView }
  ctx.provide('spaceRegistry', registry as never)
  const ingest = vi.fn(async (
    _event: object, _selected: readonly AutomationId[], _authorize?: (ruleId: AutomationId) => boolean,
  ): Promise<readonly AutomationRun[]> => {
    if (options.ingestError !== undefined) throw options.ingestError
    return options.outcome === undefined ? [] : [{
      id: AutomationRunId('run'), ruleId: AutomationId('listed'), ruleRevision: 1,
      eventId: 'form:page-1', eventKind: 'form.submitted', startedAt: 0, outcome: options.outcome, receipts: [],
    }]
  })
  const list = vi.fn(() => {
    if (options.listError !== undefined) throw options.listError
    return options.rules ?? [rule()]
  })
  ctx.provide('automations', { list, get: (id: string) => list().find(item => item.id === id), ingest } as never)
  const controller = new FormController(ctx, plugin.Config(options.limits ?? {}))
  return { controller, snapshot, assertPageAction, createPage, setProperty, saveView, ingest, list, created, ctx, state, registry }
}

function request(patch: Partial<FormSubmitRequest> = {}): FormSubmitRequest {
  return { viewId: VIEW, requestId: 'req-1', title: 'Hello', fields: [{ propertyId: NOTE, text: 'body' }], ...patch }
}

const signal = () => new AbortController().signal

describe('authentication', () => {
  it('refuses a call with no invocation and a peer that is not a member', async () => {
    const missing = fixture({ invocation: false })
    await expect(missing.controller.submit(request(), signal())).rejects.toMatchObject({ code: 'form/unauthenticated' })
    expect(missing.snapshot).not.toHaveBeenCalled()
    const anonymous = fixture({ member: undefined })
    await expect(anonymous.controller.submit(request(), signal())).rejects.toMatchObject({ code: 'form/unauthenticated' })
    expect(anonymous.createPage).not.toHaveBeenCalled()
  })

  it('stops when the request is already cancelled', async () => {
    const { controller, createPage } = fixture()
    const aborted = new AbortController()
    aborted.abort()
    await expect(controller.submit(request(), aborted.signal)).rejects.toMatchObject({ code: 'form/cancelled' })
    expect(createPage).not.toHaveBeenCalled()
  })
})

describe('authorization', () => {
  it('refuses guests on a members form and allows them on guest and public-link forms', async () => {
    const guest = { spaceId: SPACE, principalId: 'guest-1', role: 'guest', status: 'active' }
    const members = fixture({ member: guest })
    await expect(members.controller.submit(request(), signal())).rejects.toMatchObject({ code: 'form/forbidden' })
    expect(members.createPage).not.toHaveBeenCalled()
    for (const submitter of ['guests', 'public-link'] as const) {
      const allowed = fixture({ member: guest, config: { fields: [NOTE], submitter, onSubmit: ['listed'] } })
      const saved = await allowed.controller.submit(request(), signal())
      expect(saved.pageId).toBe('page-1')
      expect(allowed.createPage).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'guest-1', text: null, parentId: DB }), expect.any(Function))
    }
  })

  it('refuses an inactive member, an unknown role, and a member the ledger does not list', async () => {
    const inactive = fixture({ member: { spaceId: SPACE, principalId: ME, role: 'member', status: 'removed' } })
    await expect(inactive.controller.submit(request(), signal())).rejects.toMatchObject({ code: 'form/forbidden' })
    const viewer = fixture({ member: { spaceId: SPACE, principalId: ME, role: 'viewer', status: 'active' } })
    await expect(viewer.controller.submit(request(), signal())).rejects.toMatchObject({ code: 'form/forbidden' })
    const unlisted = fixture({ listed: false })
    await expect(unlisted.controller.submit(request(), signal())).rejects.toMatchObject({ code: 'form/forbidden' })
    expect(unlisted.createPage).not.toHaveBeenCalled()
  })

  it('asks Space again before creating and maps grant failures without writing', async () => {
    const forbidden = fixture({ assert: () => { throw new SpaceStateError('page/forbidden', 'no') } })
    await expect(forbidden.controller.submit(request(), signal())).rejects.toMatchObject({ code: 'form/forbidden' })
    expect(forbidden.createPage).not.toHaveBeenCalled()
    const missing = fixture({ assert: () => { throw new SpaceStateError('page/not-found', 'no') } })
    await expect(missing.controller.submit(request(), signal())).rejects.toMatchObject({ code: 'form/not-found' })
    const other = fixture({ assert: () => { throw new SpaceStateError('page/cycle', 'no') } })
    await expect(other.controller.submit(request(), signal())).rejects.toMatchObject({
      code: 'form/unavailable', details: { code: 'page/cycle' },
    })
    const blown = fixture({ assert: () => { throw new Error('space down') } })
    await expect(blown.controller.submit(request(), signal())).rejects.toThrow('space down')
  })
})

describe('validation', () => {
  it('does not create a page for a bad form, a bad request, or an over-limit view', async () => {
    const cases = [
      fixture({ kind: 'table' }),
      fixture({ viewSpace: 'other-space' }),
      fixture({ config: { fields: [] } }),
      fixture({ config: { fields: [NOTE], submitter: 'members', onSubmit: Array.from({ length: 11 }, (_, index) => `rule-${index}`) } }),
      fixture({ database: false }),
      fixture({ databaseSpace: 'other-space' }),
      fixture({ config: { fields: ['calc'], submitter: 'members', onSubmit: [] } }),
      fixture({ limits: { maxFields: 1 } }),
    ]
    for (const host of cases) {
      const body = host === cases[7]
        ? request({ fields: [{ propertyId: NOTE, text: 'a' }, { propertyId: NOTE, text: 'b' }] })
        : request()
      await expect(host.controller.submit(body, signal())).rejects.toBeInstanceOf(RemoteError)
      expect(host.createPage).not.toHaveBeenCalled()
    }
    const blank = fixture()
    await expect(blank.controller.submit({ viewId: '', requestId: 'req', title: 'Hello', fields: [] }, signal()))
      .rejects.toMatchObject({ code: 'form/invalid', details: { reason: 'request' } })
    expect(blank.snapshot).not.toHaveBeenCalled()
    const odd = fixture()
    for (const value of [1, null, [], {}, { viewId: 1 }, { viewId: 'x'.repeat(501) }]) {
      const body = value as FormSubmitRequest
      await expect(odd.controller.submit(body, signal())).rejects.toMatchObject({
        code: 'form/invalid', details: { reason: 'request' },
      })
    }
    expect(odd.snapshot).not.toHaveBeenCalled()
  })

  it('stores markup as text and refuses control characters before creating a page', async () => {
    const { controller, createPage, setProperty } = fixture({ config: { fields: [NOTE], submitter: 'members', onSubmit: [] }, rules: [] })
    const saved = await controller.submit(request({
      title: '<script>alert(1)</script>', fields: [{ propertyId: NOTE, text: 'hello<img alt="x">' }],
    }), signal())
    expect(saved.automations).toBe('none')
    expect(createPage).toHaveBeenCalledWith(expect.objectContaining({
      actorId: ME, title: '<script>alert(1)</script>', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain',
    }), expect.any(Function))
    expect(setProperty).toHaveBeenCalledWith('page-1', NOTE, 'hello<img alt="x">', ME, null, null, expect.any(Function))
    await expect(controller.submit(request({ title: 'bad\u0000' }), signal())).rejects.toMatchObject({
      code: 'form/invalid', details: { reason: 'title' },
    })
    expect(createPage).toHaveBeenCalledTimes(1)
  })
})

describe('records and automations', () => {
  it('replays one response and refuses another payload under the same request id', async () => {
    const host = fixture({ rules: [] })
    const first = await host.controller.submit(request(), signal())
    const second = await host.controller.submit(request(), signal())
    expect(second).toEqual(first)
    expect(host.created).toHaveLength(1)
    expect(host.setProperty).toHaveBeenCalledTimes(1)
    await expect(host.controller.submit(request({ title: 'Other' }), signal())).rejects.toMatchObject({ code: 'form/conflict' })
    await expect(host.controller.submit(request({ fields: [] }), signal())).rejects.toMatchObject({ code: 'form/conflict' })
    expect(host.created).toHaveLength(1)
  })

  it('does not ingest when a field is not stored, a preview is pending, or the attempt is cancelled', async () => {
    const invalid = fixture({ propertyError: new SpaceStateError('property/invalid-value', 'no') })
    const partial = await invalid.controller.submit(request(), signal())
    expect(partial).toMatchObject({ automations: 'none', unstored: [NOTE], aborted: false })
    expect(invalid.ingest).not.toHaveBeenCalled()
    const conflict = fixture({ propertyError: new SpaceStateError('page/revision-conflict', 'stale') })
    expect(await conflict.controller.submit(request(), signal())).toMatchObject({ unstored: [NOTE] })
    const preview = fixture({ preview: true })
    expect(await preview.controller.submit(request(), signal())).toMatchObject({ unstored: [NOTE] })
    expect(preview.ingest).not.toHaveBeenCalled()
    const blown = fixture({ propertyError: new Error('disk') })
    await expect(blown.controller.submit(request(), signal())).rejects.toMatchObject({ code: 'form/outcome-unknown' })
    const cancelled = new AbortController()
    const during = fixture({
      properties: [{ id: NOTE, name: 'Note', type: 'text' }, { id: 'count', name: 'Count', type: 'number' }],
      config: { fields: [NOTE, 'count'], submitter: 'members', onSubmit: ['listed'] },
    })
    during.setProperty.mockImplementation(async () => {
      cancelled.abort()
      return { stored: true, previewId: null }
    })
    const stopped = await during.controller.submit(request({
      fields: [{ propertyId: NOTE, text: 'one' }, { propertyId: 'count', text: 'two' }],
    }), cancelled.signal)
    expect(stopped.aborted).toBe(true)
    expect(stopped.unstored).toContain('count')
    expect(during.ingest).not.toHaveBeenCalled()
  })

  it('passes only the saved rule ids and excludes response text from the event', async () => {
    const host = fixture({ outcome: 'succeeded' })
    const saved = await host.controller.submit(request({ title: 'Secret title' }), signal())
    expect(saved.automations).toBe('succeeded')
    expect(host.ingest).toHaveBeenCalledWith(expect.objectContaining({
      id: `form:${saved.pageId}`, kind: 'form.submitted', pageId: saved.pageId, actor: ME, trust: 'untrusted', data: { formPageId: VIEW },
    }), ['listed'], expect.any(Function))
    expect(JSON.stringify(host.ingest.mock.calls[0]?.[0])).not.toContain('Secret title')
  })

  it.each([
    ['skipped', 'incomplete'], ['denied', 'incomplete'], ['failed', 'incomplete'],
    ['pending-approval', 'pending-approval'], ['running', 'unknown'],
  ] as const)('reports a %s run as %s', async (outcome, automations) => {
    await expect(fixture({ outcome }).controller.submit(request(), signal())).resolves.toMatchObject({ automations })
  })

  it('reports unknown execution without attempting another dispatch', async () => {
    const closed = fixture({ ingestError: new AutomationClosed() })
    await expect(closed.controller.submit(request(), signal())).resolves.toMatchObject({ automations: 'unknown' })
    await expect(closed.controller.submit(request(), signal())).resolves.toMatchObject({ automations: 'unknown' })
    expect(closed.ingest).toHaveBeenCalledTimes(1)
    const invalid = fixture({ ingestError: new AutomationInvalid('event') })
    await expect(invalid.controller.submit(request(), signal())).resolves.toMatchObject({ automations: 'unknown' })
    const blown = fixture({ ingestError: new Error('rules down') })
    await expect(blown.controller.submit(request(), signal())).rejects.toMatchObject({ code: 'form/outcome-unknown' })
    await expect(blown.controller.submit(request(), signal())).rejects.toMatchObject({ code: 'form/outcome-unknown' })
    expect(blown.ingest).toHaveBeenCalledTimes(1)
  })

  it('rejects a recorded guest attempt when policy tightens before creation', async () => {
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const config = { fields: [NOTE], submitter: 'guests', onSubmit: ['listed'], automationBinding: binding }
    const guest = { spaceId: SPACE, principalId: ME, role: 'guest', status: 'active' }
    const host = fixture({ config, member: guest, afterReservation: async () => {
      entered.resolve(undefined)
      await release.promise
    } })
    const pending = host.controller.submit(request(), signal())
    const result = expect(pending).rejects.toMatchObject({ code: 'form/outcome-unknown' })
    await entered.promise
    config.submitter = 'members'
    release.resolve(undefined)
    await result
    expect(host.createPage).not.toHaveBeenCalled()
    expect(host.ingest).not.toHaveBeenCalled()
  })

  it('checks authorized persisted value when a field write fails after storing it', async () => {
    const host = fixture({ afterWriteError: new SpaceStateError('property/invalid-value', 'failure after storage') })
    await expect(host.controller.submit(request(), signal())).resolves.toMatchObject({ unstored: [] })
    expect(host.setProperty).toHaveBeenCalledTimes(1)
    expect(host.ingest).toHaveBeenCalledTimes(1)
  })

  it('preserves copied form settings but discards binding to the original view', async () => {
    const copied = fixture({ config: {
      fields: [NOTE], submitter: 'members', onSubmit: ['listed'], automationBinding: { ...binding, viewId: 'original' },
    } })
    await expect(copied.controller.submit(request(), signal())).resolves.toMatchObject({ pageId: 'page-1', automations: 'incomplete' })
    expect(copied.ingest).not.toHaveBeenCalled()
  })

  it('preserves a legacy form response without dispatching its unverified rules', async () => {
    const legacy = fixture({ config: { fields: [NOTE], submitter: 'members', onSubmit: ['listed'] } })
    await expect(legacy.controller.submit(request(), signal())).resolves.toMatchObject({ pageId: 'page-1', automations: 'incomplete' })
    expect(legacy.ingest).not.toHaveBeenCalled()
  })

  it.each(['removed', 'guest'] as const)('does not dispatch when the binding authorizer becomes %s', async (state) => {
    const authorizer = { spaceId: SPACE, principalId: ME, role: 'member', status: 'active' }
    const host = fixture({ authorizer })
    host.setProperty.mockImplementationOnce(async () => {
      if (state === 'removed') authorizer.status = state
      else authorizer.role = state
      return { stored: true, previewId: null }
    })
    await expect(host.controller.submit(request(), signal())).resolves.toMatchObject({ pageId: 'page-1', automations: 'incomplete' })
    expect(host.ingest).not.toHaveBeenCalled()
  })

  it('does not dispatch when the submitting member loses access during field storage', async () => {
    const member = { spaceId: SPACE, principalId: ME, role: 'member', status: 'active' }
    const host = fixture({ member })
    host.setProperty.mockImplementationOnce(async () => {
      member.status = 'removed'
      return { stored: true, previewId: null }
    })
    await expect(host.controller.submit(request(), signal())).resolves.toMatchObject({
      pageId: 'page-1', automations: 'incomplete',
    })
    expect(host.ingest).not.toHaveBeenCalled()
    await expect(host.controller.submit(request(), signal())).rejects.toMatchObject({ code: 'form/forbidden' })
  })

  it('does not rewrite a field whose text is already stored', async () => {
    const stored = fixture({ values: [{ pageId: 'page-1', propertyId: NOTE, text: 'body' }] })
    await stored.controller.submit(request(), signal())
    expect(stored.setProperty).not.toHaveBeenCalled()
    expect(stored.ingest).toHaveBeenCalled()
  })

  it('offers only matching rules the current database editor authorizes and saves chosen settings', async () => {
    const host = fixture({ rules: [rule(), rule({ id: AutomationId('another'), authorizer: 'another' }),
      rule({ id: AutomationId('different-view'), trigger: { kind: 'form.submitted', formPageId: 'different' } })] })
    await expect(host.controller.getEditor({ viewId: VIEW }, signal())).resolves.toMatchObject({ rules: [{ id: 'listed', name: 'Save' }] })
    const settings = { fields: [NOTE], submitter: 'guests', onSubmit: ['listed'] } as const
    await expect(host.controller.saveSettings({ viewId: VIEW, settings }, signal())).resolves.toEqual(settings)
    expect(host.saveView).toHaveBeenCalledWith(
      expect.objectContaining({ config: { ...settings, automationBinding: binding } }), VIEW, ME, expect.any(Function),
    )
    await expect(host.controller.saveSettings({ viewId: VIEW, settings: { ...settings, onSubmit: ['another'] } }, signal()))
      .rejects.toMatchObject({ code: 'form/invalid' })
    await expect(host.controller.getEditor({ viewId: 'other' }, signal())).rejects.toMatchObject({ code: 'form/not-found' })
    await expect(host.controller.saveSettings({ viewId: VIEW, settings: { ...settings, automationAuthorizer: 'another' } as never }, signal()))
      .rejects.toMatchObject({ code: 'form/invalid' })
  })

  it('returns the created page when the attempt is cancelled after the page exists and before fields', async () => {
    const host = fixture()
    const controller = new AbortController()
    host.createPage.mockImplementation(async () => {
      controller.abort()
      return { page: { id: 'page-created' } }
    })
    const saved = await host.controller.submit(request(), controller.signal)
    expect(saved).toMatchObject({ pageId: 'page-created', aborted: true, automations: 'none', unstored: [NOTE] })
    expect(host.ingest).not.toHaveBeenCalled()
  })

  it('accepts an unconfigured form as members and a title only', async () => {
    const host = fixture({ config: null, rules: [] })
    const saved = await host.controller.submit(request({ fields: [] }), signal())
    expect(saved).toMatchObject({ automations: 'none', unstored: [], aborted: false })
    expect(host.setProperty).not.toHaveBeenCalled()
    expect(host.createPage).toHaveBeenCalledWith(expect.objectContaining({ title: 'Hello', actorId: ME, text: null }), expect.any(Function))
  })

  it('cancels after the form is read and before a page exists', async () => {
    const host = fixture()
    const aborted = new AbortController()
    host.snapshot.mockImplementationOnce(() => {
      aborted.abort()
      return {
        members: [{ spaceId: SPACE, principalId: ME, role: 'member', status: 'active' }],
        views: [{
          id: VIEW, spaceId: SPACE, databasePageId: DB, kind: 'form',
          config: { fields: [NOTE], submitter: 'members', onSubmit: ['listed'] },
        }],
        databases: [{ pageId: DB, spaceId: SPACE, properties: [{ id: NOTE, name: 'Note', type: 'text' }] }],
        pages: [{ id: DB, parentId: null }],
        propertyValues: [],
      }
    })
    await expect(host.controller.submit(request(), aborted.signal)).rejects.toMatchObject({ code: 'form/cancelled' })
    expect(host.createPage).not.toHaveBeenCalled()
  })

  it('reports uncertain execution when page creation throws after reservation', async () => {
    const missing = fixture({ createError: new SpaceStateError('page/not-found', 'gone') })
    await expect(missing.controller.submit(request(), signal())).rejects.toMatchObject({ code: 'form/outcome-unknown' })
    const down = fixture({ createError: new Error('create down') })
    await expect(down.controller.submit(request(), signal())).rejects.toMatchObject({ code: 'form/outcome-unknown' })
  })
})

describe('plugin', () => {
  it('publishes form/submit and mounts the controller with the default limits', async () => {
    expect(spacePeerUnaryEndpoints).toContain('form/submit')
    expect(plugin.name).toBe('client-ui-space-views')
    expect(plugin.inject).toEqual(['spaceRegistry', 'automations', 'verifiedSpaceMember'])
    expect(plugin.Config({})).toMatchObject({
      maxTitleChars: 200, maxFieldChars: 8000, maxFields: 40, maxAutomations: 10,
    })
    expect(plugin.Config(undefined)).toMatchObject({ maxTitleChars: 200, maxFields: 40 })
    for (const input of [
      { maxTitleChars: 0 }, { maxTitleChars: 1.5 }, { maxTitleChars: 301 }, { maxFieldChars: 0 },
      { maxFields: 0 }, { maxAutomations: -1 },
    ]) expect(() => plugin.Config(input)).toThrow()
    expect(formFailure(new SpaceStateError('forbidden', 'no')).code).toBe('form/forbidden')
    expect(formFailure(new SpaceStateError('page/revision-conflict', 'no')).code).toBe('form/conflict')
    expect(formFailure(new SpaceStateError('property/invalid-value', 'no'))).toMatchObject({
      code: 'form/unavailable', details: { code: 'property/invalid-value' },
    })
    const ctx = new Context()
    roots.push(ctx)
    ctx.provide('spaceRegistry', {} as never)
    ctx.provide('automations', {} as never)
    ctx.provide('verifiedSpaceMember', (() => undefined) as never)
    const fiber = ctx.plugin(plugin, plugin.Config({}))
    await fiber.await()
    expect(ctx.get('form')).toBeInstanceOf(FormController)
    await fiber.dispose()
    expect(ctx.get('form')).toBeUndefined()
  })
})

describe('Space ledger', () => {
  it('keeps a copied database form usable without inheriting its original automation authority', async () => {
    const host = await api()
    const ctx = new Context()
    try {
      const space = await host.space.createSpace('Forms')
      const editor = await host.space.inviteMember(space.id, null, 'Editor', 'owner', 'fixture-secret')
      const parent = await host.space.createPage({ spaceId: space.id, actorId: editor.principalId,
        title: 'Intake root', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain' })
      const database = await host.space.createPage({ spaceId: space.id, actorId: editor.principalId, parentId: parent.page.id,
        title: 'Responses', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain' })
      const defined = await host.space.defineDatabase(database.page.id, [{ name: 'Note', type: 'text' }], editor.principalId)
      const view = await host.space.saveView({ ...defined.view, name: 'Intake', kind: 'form' }, undefined, editor.principalId)
      const selected = rule({ authorizer: editor.principalId, scopePage: parent.page.id, trigger: { kind: 'form.submitted' } })
      const ingest = vi.fn(async () => [])
      ctx.provide('spaceRegistry', host.space)
      ctx.provide('automations', { list: () => [selected], get: () => selected, ingest } as never)
      ctx.root.accessor('invocation', { get: () => ({ peer: {} }) })
      ctx.provide('verifiedSpaceMember', () => ({
        kind: 'space-member', spaceId: brandString<Branded<'SpaceId'>>(space.id),
        principalId: brandString<Branded<'SpacePrincipalId'>>(editor.principalId),
      }))
      const controller = new FormController(ctx, plugin.Config({}))
      await controller.saveSettings({ viewId: view.id, settings: { fields: [], submitter: 'members', onSubmit: [selected.id] } }, signal())
      const copied = await host.space.duplicatePage(database.page.id)
      const copiedView = host.space.snapshot(space.id, editor.principalId).views.find(item => item.databasePageId === copied.page.id && item.kind === 'form')
      if (copiedView === undefined) throw new Error('missing copied form')
      expect(copied.page.parentId).toBe(database.page.parentId)
      expect(copiedView.config).toMatchObject({ onSubmit: [selected.id] })
      await expect(controller.submit({ viewId: copiedView.id, requestId: 'copy', title: 'Sibling response', fields: [] }, signal()))
        .resolves.toMatchObject({ automations: 'incomplete', unstored: [] })
      expect(ingest).not.toHaveBeenCalled()
      await expect(controller.submit({ viewId: view.id, requestId: 'source', title: 'Original response', fields: [] }, signal()))
        .resolves.toMatchObject({ unstored: [] })
      expect(ingest).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ data: { formPageId: view.id } }),
        [selected.id], expect.any(Function))
    } finally {
      await ctx.fiber.dispose()
      await host.dispose()
    }
  })

  it('reports fields stored when a real Space legacy trigger fails after the property write', async () => {
    const host = await api()
    const ctx = new Context()
    try {
      const space = await host.space.createSpace('Forms')
      const owner = await host.space.inviteMember(space.id, null, 'Owner', 'owner', 'fixture-secret')
      const triggerEditor = await host.space.inviteMember(space.id, owner.principalId, 'Former editor', 'admin', 'fixture-secret')
      const database = await host.space.createPage({ spaceId: space.id, actorId: owner.principalId,
        title: 'Responses', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain' })
      const defined = await host.space.defineDatabase(database.page.id, [{ name: 'Note', type: 'text' }], owner.principalId)
      const propertyId = defined.database.properties[0]?.id
      if (propertyId === undefined) throw new Error('no property')
      const agent = await host.space.upsertAgent({
        spaceId: space.id, name: 'Agent', duty: '', instructions: '', modelId: 'cantilune/default',
        toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'monogram' }, shareLevel: 'interact',
      })
      await host.space.addTrigger(space.id, database.page.id, propertyId, agent.id, triggerEditor.principalId)
      await host.space.removeMember(space.id, owner.principalId, triggerEditor.principalId)
      const view = await host.space.saveView({ ...defined.view, name: 'Intake', kind: 'form',
        config: { fields: [propertyId], submitter: 'members', onSubmit: [] } }, undefined, owner.principalId)
      ctx.provide('spaceRegistry', host.space)
      ctx.provide('automations', {} as never)
      ctx.root.accessor('invocation', { get: () => ({ peer: {} }) })
      ctx.provide('verifiedSpaceMember', () => ({
        kind: 'space-member', spaceId: brandString<Branded<'SpaceId'>>(space.id),
        principalId: brandString<Branded<'SpacePrincipalId'>>(owner.principalId),
      }))
      const write = vi.spyOn(host.space, 'setProperty')
      const controller = new FormController(ctx, plugin.Config({}))
      const body = { viewId: view.id, requestId: 'stored', title: 'Response', fields: [{ propertyId, text: 'Persisted' }] }
      const result = await controller.submit(body, signal())
      await expect(write.mock.results[0]?.value).rejects.toThrow('property saved but automation dispatch failed')
      expect(result.unstored).toEqual([])
      expect(host.space.recordSnapshot(result.pageId)?.properties[propertyId]).toBe('Persisted')
      await expect(controller.submit(body, signal())).resolves.toEqual(result)
      expect(write).toHaveBeenCalledTimes(1)
    } finally {
      vi.restoreAllMocks()
      await ctx.fiber.dispose()
      await host.dispose()
    }
  })

  it('stores markup once for an owner and does not add a page for a member, a guest, or a bad retry', async () => {
    const host = await api()
    const ctx = new Context()
    try {
      const space = await host.space.createSpace('Forms')
      const owner = await host.space.inviteMember(space.id, null, 'Ada', 'owner', 'secret')
      const member = await host.space.inviteMember(space.id, owner.principalId, 'Bea', 'member', 'secret')
      const guest = await host.space.inviteMember(space.id, owner.principalId, 'Cy', 'guest', 'secret')
      const created = await host.space.createPage({
        spaceId: space.id, actorId: owner.principalId, title: 'Database', kind: 'organization',
        bodyKind: 'prose', mediaType: 'text/plain',
      })
      const defined = await host.space.defineDatabase(created.page.id, [{ name: 'Note', type: 'text' }], owner.principalId)
      const propertyId = defined.database.properties[0]?.id
      if (propertyId === undefined) throw new Error('property')
      const form = await host.space.saveView({
        ...defined.view, name: 'Form', kind: 'form',
        config: { fields: [propertyId], submitter: 'public-link', onSubmit: [] },
      }, undefined, owner.principalId)
      let who = owner.principalId
      ctx.root.accessor('invocation', { get: () => ({ peer: {} }) })
      ctx.provide('verifiedSpaceMember', () => ({
        kind: 'space-member',
        spaceId: brandString<Branded<'SpaceId'>>(space.id),
        principalId: brandString<Branded<'SpacePrincipalId'>>(who),
      }))
      const ingest = vi.fn(async () => [])
      ctx.provide('automations', {
        list: () => [rule({ id: AutomationId('extra'), scopePage: created.page.id, trigger: { kind: 'form.submitted' } })],
        ingest,
      } as never)
      ctx.provide('spaceRegistry', host.space)
      const controller = new FormController(ctx, plugin.Config({}))
      const responses = () => host.space.snapshot(space.id, owner.principalId).pages.filter(page => page.parentId === created.page.id)
      const saved = await controller.submit({
        viewId: form.id, requestId: 'req-real', title: '<script>alert(1)</script>',
        fields: [{ propertyId, text: 'hello<img alt="x">' }],
      }, signal())
      expect(saved.automations).toBe('none')
      expect(ingest).not.toHaveBeenCalled()
      const again = await controller.submit({
        viewId: form.id, requestId: 'req-real', title: '<script>alert(1)</script>',
        fields: [{ propertyId, text: 'hello<img alt="x">' }],
      }, signal())
      expect(again.pageId).toBe(saved.pageId)
      expect(responses()).toHaveLength(1)
      const snap = host.space.snapshot(space.id, owner.principalId)
      expect(snap.pages.find(page => page.id === saved.pageId)?.title).toBe('<script>alert(1)</script>')
      expect(snap.propertyValues.find(value => value.pageId === saved.pageId && value.propertyId === propertyId)?.text)
        .toBe('hello<img alt="x">')
      expect(snap.pageMeta.find(item => item.pageId === saved.pageId)?.createdBy).toBe(owner.principalId)
      await expect(controller.submit({
        viewId: form.id, requestId: 'req-real', title: 'Other', fields: [],
      }, signal())).rejects.toMatchObject({ code: 'form/conflict' })
      await expect(controller.submit({
        viewId: form.id, requestId: 'req-nul', title: 'bad\u0000', fields: [],
      }, signal())).rejects.toMatchObject({ code: 'form/invalid', details: { reason: 'title' } })
      who = member.principalId
      await expect(controller.submit({
        viewId: form.id, requestId: 'req-member', title: 'Member', fields: [],
      }, signal())).rejects.toMatchObject({ code: 'form/forbidden' })
      who = guest.principalId
      const visible = host.space.snapshot(space.id, guest.principalId).views.some(view => view.id === form.id)
      await expect(controller.submit({
        viewId: form.id, requestId: 'req-guest', title: 'Guest', fields: [],
      }, signal())).rejects.toMatchObject({ code: visible ? 'form/forbidden' : 'form/not-found' })
      expect(responses()).toHaveLength(1)
    } finally {
      await ctx.fiber.dispose()
      await host.dispose()
    }
  })
})

describe('automation event identity', () => {
  it('gives two members who share a request id distinct events and does not dispatch a retried response again', async () => {
    const member = { spaceId: SPACE, principalId: ME, role: 'member', status: 'active' }
    const host = fixture({ member, authorizer: { ...member } })
    await host.controller.submit(request(), signal())
    member.principalId = 'person-2'
    await host.controller.submit(request(), signal())
    member.principalId = ME
    await host.controller.submit(request(), signal())
    const ids = host.ingest.mock.calls.map(call => (call[0] as { id: string }).id)
    expect(ids).toEqual(['form:page-1', 'form:page-2'])
  })
})

describe('admission limits', () => {
  afterEach(() => { vi.useRealTimers() })

  it('refuses over the window limit before reading Space, and admits again when the window passes', async () => {
    vi.useFakeTimers()
    const host = fixture({ limits: { maxSubmissionsPerWindow: 2, submissionWindowMs: 1000 } })
    await host.controller.submit(request({ requestId: 'a' }), signal())
    await host.controller.submit(request({ requestId: 'b' }), signal())
    const reads = host.snapshot.mock.calls.length
    await expect(host.controller.submit(request({ requestId: 'c' }), signal())).rejects.toMatchObject({ code: 'form/rate-limited' })
    expect(host.snapshot.mock.calls.length).toBe(reads)
    expect(host.created).toHaveLength(2)
    vi.advanceTimersByTime(1001)
    await host.controller.submit(request({ requestId: 'c' }), signal())
    expect(host.created).toHaveLength(3)
  })

  it('counts each member separately', async () => {
    const member = { spaceId: SPACE, principalId: ME, role: 'member', status: 'active' }
    const host = fixture({ member, limits: { maxSubmissionsPerWindow: 1 } })
    await host.controller.submit(request(), signal())
    member.principalId = 'person-2'
    await host.controller.submit(request({ requestId: 'x' }), signal())
    member.principalId = ME
    await expect(host.controller.submit(request({ requestId: 'y' }), signal())).rejects.toMatchObject({ code: 'form/rate-limited' })
  })

  it('refuses a submission over the concurrency limit and frees the slot when one fails', async () => {
    const host = fixture({ limits: { maxConcurrentSubmissions: 1 } })
    let release: (() => void) | undefined
    host.createPage.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => { resolve({ page: { id: 'slow' } }) }
    }))
    const first = host.controller.submit(request({ requestId: 'a' }), signal())
    await expect(host.controller.submit(request({ requestId: 'b' }), signal())).rejects.toMatchObject({ code: 'form/rate-limited' })
    expect(host.createPage).toHaveBeenCalledTimes(1)
    release?.()
    await first
    host.createPage.mockRejectedValueOnce(new Error('down'))
    await expect(host.controller.submit(request({ requestId: 'c' }), signal())).rejects.toMatchObject({ code: 'form/outcome-unknown' })
    await host.controller.submit(request({ requestId: 'd' }), signal())
    expect(host.createPage).toHaveBeenCalledTimes(3)
  })

  it('keeps the slot count of a running submission when another one finishes first', async () => {
    const host = fixture({ limits: { maxConcurrentSubmissions: 2 } })
    let release: (() => void) | undefined
    host.createPage.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => { resolve({ page: { id: 'slow' } }) }
    }))
    const slow = host.controller.submit(request({ requestId: 'a' }), signal())
    await host.controller.submit(request({ requestId: 'b' }), signal())
    await host.controller.submit(request({ requestId: 'c' }), signal())
    const last = host.controller.submit(request({ requestId: 'd' }), signal())
    release?.()
    await Promise.all([slow, last])
  })
})

describe('settings editor and dispatch edge cases', () => {
  const settings = { fields: [NOTE], submitter: 'members', onSubmit: ['listed'] } as const
  const changedConfig = { fields: [NOTE], submitter: 'guests', onSubmit: ['listed'], automationBinding: binding }

  function currentSnapshot(host: ReturnType<typeof fixture>, config: unknown) {
    const base = host.snapshot()
    return { ...base, views: base.views.map(view => ({ ...view, config })) }
  }

  it('stores no automation binding for settings without rules', async () => {
    const host = fixture()
    const plain = { fields: [NOTE], submitter: 'members', onSubmit: [] } as const
    await host.controller.saveSettings({ viewId: VIEW, settings: plain }, signal())
    expect(host.saveView).toHaveBeenCalledWith(expect.objectContaining({ config: plain }), VIEW, ME, expect.any(Function))
  })

  it('refuses to save when the saved settings or the editable rules changed before the write', async () => {
    const stale = fixture()
    stale.saveView.mockImplementationOnce(async (_input, _id, _actor, authorize) => {
      stale.snapshot.mockReturnValue(currentSnapshot(stale, changedConfig) as never)
      authorize()
    })
    await expect(stale.controller.saveSettings({ viewId: VIEW, settings }, signal())).rejects.toMatchObject({ code: 'form/conflict' })
    const withdrawn = fixture()
    withdrawn.saveView.mockImplementationOnce(async (_input, _id, _actor, authorize) => {
      withdrawn.list.mockReturnValue([])
      authorize()
    })
    await expect(withdrawn.controller.saveSettings({ viewId: VIEW, settings }, signal())).rejects.toMatchObject({ code: 'form/forbidden' })
  })

  it('maps Space failures while saving and rethrows other failures', async () => {
    const refused = fixture()
    refused.saveView.mockRejectedValueOnce(new SpaceStateError('page/forbidden', 'no'))
    await expect(refused.controller.saveSettings({ viewId: VIEW, settings }, signal())).rejects.toMatchObject({
      code: formFailure(new SpaceStateError('page/forbidden', 'no')).code,
    })
    const boom = new Error('save down')
    const broken = fixture()
    broken.saveView.mockRejectedValueOnce(boom)
    await expect(broken.controller.saveSettings({ viewId: VIEW, settings }, signal())).rejects.toBe(boom)
  })

  it('reports an unauthenticated editor, a missing write grant, and an unreadable saved form', async () => {
    const anonymous = fixture({ member: undefined })
    await expect(anonymous.controller.getEditor({ viewId: VIEW }, signal())).rejects.toMatchObject({ code: 'form/unauthenticated' })
    const denied = fixture({ assert: () => { throw new SpaceStateError('page/forbidden', 'no write') } })
    await expect(denied.controller.getEditor({ viewId: VIEW }, signal())).rejects.toMatchObject({
      code: formFailure(new SpaceStateError('page/forbidden', 'no write')).code,
    })
    const boom = new Error('registry down')
    const broken = fixture({ assert: () => { throw boom } })
    await expect(broken.controller.getEditor({ viewId: VIEW }, signal())).rejects.toBe(boom)
    const unreadable = fixture({ config: 'unreadable' })
    await expect(unreadable.controller.getEditor({ viewId: VIEW }, signal())).rejects.toMatchObject({
      code: 'form/invalid', details: { reason: 'config' },
    })
  })

  it('leaves out a rule the editor cannot write and rethrows other failures while listing rules', async () => {
    const hidden = fixture({ assert: (page) => { if (page === 'rule-page') throw new SpaceStateError('page/forbidden', 'no') } })
    hidden.list.mockReturnValue([rule({ scopePage: 'rule-page' })])
    hidden.snapshot.mockReturnValue({
      ...hidden.snapshot(), pages: [{ id: DB, parentId: 'rule-page' }, { id: 'rule-page', parentId: null }],
    } as never)
    await expect(hidden.controller.getEditor({ viewId: VIEW }, signal())).resolves.toMatchObject({ rules: [] })
    const boom = new Error('registry down')
    const broken = fixture({ assert: (page) => { if (page === 'rule-page') throw boom } })
    broken.list.mockReturnValue([rule({ scopePage: DB }), rule({ scopePage: 'rule-page' })])
    broken.snapshot.mockReturnValue({
      ...broken.snapshot(), pages: [{ id: DB, parentId: 'rule-page' }, { id: 'rule-page', parentId: null }],
    } as never)
    await expect(broken.controller.getEditor({ viewId: VIEW }, signal())).rejects.toBe(boom)
  })

  it('refuses a submission when the form moved to another database after the first read', async () => {
    const host = fixture()
    let reads = 0
    const original = host.snapshot()
    host.snapshot.mockImplementation(() => {
      reads += 1
      if (reads === 1) return original
      return {
        ...original,
        views: original.views.map(view => ({ ...view, databasePageId: 'db-2' })),
        databases: [{ ...original.databases[0], pageId: 'db-2' }],
      } as never
    })
    await expect(host.controller.submit(request(), signal())).rejects.toMatchObject({ code: 'form/not-found' })
    expect(host.createPage).not.toHaveBeenCalled()
  })

  it('does not return a receipt when the command runner neither replays nor executes', async () => {
    const host = fixture()
    host.registry.runNativeCommand = (_command, authorize) => { authorize(); return Promise.resolve(undefined as never) }
    await expect(host.controller.submit(request(), signal())).rejects.toThrow('form submission did not return a receipt')
  })

  it('rejects replayed receipts that are malformed', async () => {
    const bad: readonly unknown[] = [
      null, 'text', {}, { pageId: 1 }, { pageId: 'p' }, { pageId: 'p', unstored: 'x' }, { pageId: 'p', unstored: [1] },
      { pageId: 'p', unstored: [] }, { pageId: 'p', unstored: [], aborted: 'no' }, { pageId: 'p', unstored: [], aborted: false },
    ]
    for (const cached of bad) {
      const host = fixture()
      host.registry.runNativeCommand = async (_command, authorize) => {
        authorize(cached as never)
        return await Promise.resolve(undefined as never)
      }
      await expect(host.controller.submit(request(), signal())).rejects.toThrow('invalid form submission receipt')
    }
    const host = fixture()
    host.registry.runNativeCommand = async (_command, authorize) => {
      authorize({ pageId: 'p', unstored: [], aborted: false, automations: 'weird' } as never)
      return await Promise.resolve(undefined as never)
    }
    await expect(host.controller.submit(request(), signal())).rejects.toThrow('invalid form submission outcome')
  })

  it('stops a reserved attempt that was cancelled before the page was created', async () => {
    const aborted = new AbortController()
    const host = fixture({ afterReservation: () => { aborted.abort(); return Promise.resolve() } })
    await expect(host.controller.submit(request(), aborted.signal)).rejects.toMatchObject({ code: 'form/outcome-unknown' })
    expect(host.createPage).not.toHaveBeenCalled()
  })

  it('refuses a reserved attempt when the form lost a field before the page was created', async () => {
    const host = fixture()
    host.registry.runNativeCommand = async (_command, authorize, execute) => {
      authorize()
      host.snapshot.mockReturnValue(currentSnapshot(host, { fields: [], submitter: 'members', onSubmit: [], automationBinding: binding }) as never)
      return await execute()
    }
    await expect(host.controller.submit(request(), signal())).rejects.toMatchObject({ code: 'form/conflict' })
    expect(host.createPage).not.toHaveBeenCalled()
  })

  it('refuses a submission when the peer member changes after the form was read', async () => {
    const host = fixture({ afterReservation: () => {
      host.state.member = { spaceId: SPACE, principalId: 'someone-else', role: 'member', status: 'active' }
      return Promise.resolve()
    } })
    await expect(host.controller.submit(request(), signal())).rejects.toMatchObject({ code: 'form/outcome-unknown' })
  })

  it('reports incomplete automations when the rule authorizer loses access or the dispatch is withdrawn', async () => {
    const owner2 = { spaceId: SPACE, principalId: 'owner-2', role: 'member', status: 'active' }
    const config = { fields: [NOTE], submitter: 'members', onSubmit: ['listed'], automationBinding: { ...binding, authorizer: 'owner-2' } }
    const noWrite = fixture({
      config, authorizer: owner2, rules: [rule({ authorizer: 'owner-2' })],
      assert: (_page, actor) => { if (actor === 'owner-2') throw new SpaceStateError('page/forbidden', 'no write') },
    })
    await expect(noWrite.controller.submit(request(), signal())).resolves.toMatchObject({ automations: 'incomplete' })
    expect(noWrite.ingest).not.toHaveBeenCalled()
    const down = new Error('registry down')
    const broken = fixture({
      config, authorizer: owner2, rules: [rule({ authorizer: 'owner-2' })],
      assert: (_page, actor) => { if (actor === 'owner-2') throw down },
    })
    await expect(broken.controller.submit(request(), signal())).rejects.toMatchObject({ code: 'form/outcome-unknown' })
    const noMembers = fixture({ rules: [rule()] })
    noMembers.registry.listMembers = () => { throw new SpaceStateError('space/not-member', 'gone') }
    await expect(noMembers.controller.submit(request(), signal())).resolves.toMatchObject({ automations: 'incomplete' })
    expect(noMembers.ingest).not.toHaveBeenCalled()
  })

  it('reports incomplete automations when dispatch is refused or the rule is withdrawn during ingestion', async () => {
    const refused = fixture({ ingestError: new RemoteError('form/forbidden', 'no', {}) })
    await expect(refused.controller.submit(request(), signal())).resolves.toMatchObject({ automations: 'incomplete' })
    const withdrawn = fixture()
    withdrawn.ingest.mockImplementationOnce(async (_event, _selected, authorize) => {
      withdrawn.list.mockReturnValue([rule({ authorizer: 'someone-else' })])
      authorize?.(AutomationId('listed'))
      return await Promise.resolve([])
    })
    await expect(withdrawn.controller.submit(request(), signal())).resolves.toMatchObject({ automations: 'incomplete' })
  })
})
