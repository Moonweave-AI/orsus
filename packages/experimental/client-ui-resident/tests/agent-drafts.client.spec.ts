/** The draft owner, the configuration merge rules, and the failure messages. */
import { describe, expect, it, vi } from 'vitest'
import { RemoteError, type RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import { AgentDrafts, isDirty } from '../src/agent/drafts.ts'
import { changedFields, rebaseValues, withPermission, type AgentValues } from '../src/agent/values.ts'
import { failureMessage } from '../src/profile/model.ts'
import { CONFIG, conflict, fail, ok, port, RESIDENT } from './support.client.ts'

const NEXT: AgentValues = { model: 'provider/other', systemPrompt: 'Stored prompt', pluginPermissions: { search: 'read' } }

function edit(drafts: AgentDrafts) {
  return drafts.edit(RESIDENT).getSnapshot()!
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('stored agent drafts', () => {
  it('ignores edits, discards, and saves before the stored configuration is read', async () => {
    const drafts = new AgentDrafts()
    const scripted = port()
    drafts.change(RESIDENT, NEXT)
    drafts.discard(RESIDENT)
    await drafts.save(scripted, RESIDENT)
    expect(drafts.edit(RESIDENT).getSnapshot()).toBeNull()
    expect(scripted.updateAgent).not.toHaveBeenCalled()
  })

  it('treats an agent stored without a configuration as empty and sends all three parts', async () => {
    const drafts = new AgentDrafts()
    const scripted = port()
    drafts.adopt(RESIDENT, undefined, 1)
    expect(isDirty(edit(drafts))).toBe(false)
    drafts.discard(RESIDENT)
    expect(edit(drafts).draft).toEqual({ model: '', systemPrompt: '', pluginPermissions: {} })
    drafts.change(RESIDENT, NEXT)
    expect(isDirty(edit(drafts))).toBe(true)
    await drafts.save(scripted, RESIDENT)
    expect(scripted.updateAgent.mock.calls[0]?.[0]).toEqual({ residentId: RESIDENT, expectedRevision: 1, ...NEXT })
  })

  it('moves a draft onto a newer stored configuration, whether or not one existed before', () => {
    const drafts = new AgentDrafts()
    drafts.adopt(RESIDENT, undefined, 1)
    // An unchanged reread keeps the same snapshot.
    const before = edit(drafts)
    drafts.adopt(RESIDENT, undefined, 1)
    expect(edit(drafts)).toBe(before)
    drafts.change(RESIDENT, { ...before.draft, systemPrompt: 'Mine' })
    drafts.adopt(RESIDENT, NEXT, 2)
    expect(edit(drafts)).toMatchObject({ rebased: true, revision: 2, draft: { ...NEXT, systemPrompt: 'Mine' } })
    drafts.adopt(RESIDENT, undefined, 3)
    expect(edit(drafts).draft).toEqual({ model: '', systemPrompt: 'Mine', pluginPermissions: {} })
    // An older read never replaces a newer base.
    drafts.adopt(RESIDENT, CONFIG, 2)
    expect(edit(drafts).revision).toBe(3)
    drafts.discard(RESIDENT)
    drafts.adopt(RESIDENT, undefined, 4)
    expect(edit(drafts)).toMatchObject({ rebased: false, draft: { model: '' } })
  })

  it('locks the draft while a save is in flight and records a refusal without a conflict', async () => {
    const answer = deferred<Awaited<ReturnType<ReturnType<typeof port>['updateAgent']>>>()
    const scripted = port({ updateAgent: () => answer.promise })
    const drafts = new AgentDrafts()
    drafts.adopt(RESIDENT, CONFIG, 3)
    drafts.change(RESIDENT, NEXT)
    const saving = drafts.save(scripted, RESIDENT)
    drafts.change(RESIDENT, CONFIG)
    drafts.discard(RESIDENT)
    drafts.adopt(RESIDENT, CONFIG, 9)
    await drafts.save(scripted, RESIDENT)
    expect(edit(drafts)).toMatchObject({ saving: true, draft: NEXT, revision: 3 })
    answer.resolve(fail(new RemoteError('resident-profile/forbidden', 'no', { reason: 'no' })))
    await saving
    expect(edit(drafts)).toMatchObject({ saving: false, draft: NEXT, failure: { key: 'error.forbidden' } })
    expect(edit(drafts).conflict).toBeUndefined()
    expect(scripted.updateAgent).toHaveBeenCalledOnce()
  })

  it('records a conflict revision, and a transport failure keeps the draft and asks views to reread', async () => {
    const scripted = port({ updateAgent: () => Promise.resolve(conflict()) })
    const drafts = new AgentDrafts()
    const listener = vi.fn()
    const stop = drafts.subscribe(listener)
    drafts.adopt(RESIDENT, CONFIG, 3)
    await drafts.save(scripted, RESIDENT)
    expect(scripted.updateAgent).not.toHaveBeenCalled()
    drafts.change(RESIDENT, NEXT)
    await drafts.save(scripted, RESIDENT)
    expect(edit(drafts).conflict).toBe(4)
    scripted.updateAgent.mockRejectedValueOnce(new Error('offline'))
    await drafts.save(scripted, RESIDENT)
    expect(edit(drafts)).toMatchObject({ draft: NEXT, failure: { key: 'error.transport' } })
    expect(listener).toHaveBeenCalledOnce()
    stop()
    drafts.changed()
    expect(listener).toHaveBeenCalledOnce()
  })
})

describe('agent creation requests', () => {
  const releasing: readonly [string, RemoteFailure, boolean][] = [
    ['a bad request', new RemoteError('gateway/bad-request', 'bad', {}), true],
    ['a reused request id', new RemoteError('resident-profile/request-conflict', 'used', { requestId: 'r' }), true],
    ['a refused name', new RemoteError('resident-profile/invalid-agent', 'bad', { field: 'name' }), true],
    ['a refused charter', new RemoteError('resident-profile/invalid-agent', 'bad', { field: 'charter' }), false],
    ['a missing role before storage', new RemoteError('resident-profile/role-unavailable', 'gone', { roleId: 'r', reason: 'not-found' }), true],
    ['a taken role after storage', new RemoteError('resident-profile/role-unavailable', 'taken', { roleId: 'r', reason: 'occupied', residentId: 'res-7' }), false],
    ['an archived creation', new RemoteError('resident-profile/lifecycle-conflict', 'gone', { residentId: 'r', reason: 'archived' }), true],
    ['an unfinished creation', new RemoteError('resident-profile/lifecycle-conflict', 'wait', { residentId: 'r', reason: 'creation-incomplete' }), false],
    ['a forbidden member', new RemoteError('resident-profile/forbidden', 'no', { reason: 'no' }), false],
  ]

  it.each(releasing)('after %s the form unlocks only when the Host stored nothing', async (_label, error, released) => {
    const drafts = new AgentDrafts()
    drafts.editCreation({ name: 'Scout', values: NEXT })
    const requestId = drafts.creation.getSnapshot().requestId
    await drafts.submit(port({ createAgent: () => Promise.resolve(fail(error)) }))
    const state = drafts.creation.getSnapshot()
    expect(state.pending === undefined).toBe(released)
    expect(state.requestId === requestId).toBe(!released)
    expect(state.storedResidentId).toBe(error.code === 'resident-profile/role-unavailable' && !released ? 'res-7' : undefined)
  })

  it('resends the same request, refuses edits while pending, and clears only when idle', async () => {
    const answer = deferred<Awaited<ReturnType<ReturnType<typeof port>['createAgent']>>>()
    const scripted = port({ createAgent: () => answer.promise })
    const drafts = new AgentDrafts()
    drafts.prepare(undefined)
    drafts.editCreation({ name: '  Scout  ', values: NEXT })
    const first = drafts.submit(scripted)
    await expect(drafts.submit(scripted)).resolves.toBeUndefined()
    drafts.editCreation({ name: 'Other' })
    drafts.prepare('role-x')
    drafts.startOver()
    drafts.resetCreation()
    expect(drafts.creation.getSnapshot()).toMatchObject({ name: '  Scout  ', roleId: '', busy: true })
    answer.resolve(ok({ residentId: 'res-new', personaPageId: 'p', revision: 1 }))
    await expect(first).resolves.toBe('res-new')
    expect(scripted.createAgent.mock.calls[0]?.[0]).toEqual({
      requestId: expect.any(String) as string, name: 'Scout', ...NEXT,
    })
    drafts.editCreation({ name: 'Next' })
    drafts.resetCreation()
    expect(drafts.creation.getSnapshot().name).toBe('')
  })

  it('keeps a request of unknown outcome pending until the member starts over', async () => {
    const drafts = new AgentDrafts()
    drafts.editCreation({ name: 'Scout', roleId: 'role-free', values: NEXT })
    await drafts.submit(port({ createAgent: () => Promise.reject(new Error('offline')) }))
    expect(drafts.creation.getSnapshot()).toMatchObject({ busy: false, failure: { key: 'error.transport' } })
    const pending = drafts.creation.getSnapshot().pending!
    drafts.startOver()
    expect(drafts.creation.getSnapshot()).toMatchObject({ name: 'Scout', roleId: 'role-free', values: NEXT })
    expect(drafts.creation.getSnapshot().requestId).not.toBe(pending.requestId)
    expect(drafts.creation.getSnapshot().pending).toBeUndefined()
  })
})

describe('configuration merge rules', () => {
  const base: AgentValues = { model: 'a', systemPrompt: 'p', pluginPermissions: { files: 'ask' } }

  it('takes the stored value for each untouched part and keeps each edited one', () => {
    const next: AgentValues = { model: 'z', systemPrompt: 'q', pluginPermissions: { files: 'read' } }
    expect(rebaseValues(base, base, next)).toEqual(next)
    const mine: AgentValues = { model: 'b', systemPrompt: 'r', pluginPermissions: { files: 'write' } }
    expect(rebaseValues(base, mine, next)).toEqual(mine)
  })

  it('sends only changed parts and removes a plugin set to no level', () => {
    expect(changedFields(base, base)).toEqual({})
    expect(changedFields(base, { model: 'b', systemPrompt: 'r', pluginPermissions: {} }))
      .toEqual({ model: 'b', systemPrompt: 'r', pluginPermissions: {} })
    expect(withPermission(base.pluginPermissions, 'search', 'read')).toEqual({ files: 'ask', search: 'read' })
    expect(withPermission(base.pluginPermissions, 'files', undefined)).toEqual({})
  })
})

describe('failure messages', () => {
  const cases: readonly [RemoteFailure, unknown][] = [
    [new RemoteError('gateway/bad-request', 'name is blank', {}), { key: 'error.badRequest', params: { message: 'name is blank' } }],
    [new RemoteError('resident-profile/unauthenticated', 'x', { reason: 'x' }), { key: 'error.unauthenticated' }],
    [new RemoteError('resident-profile/forbidden', 'x', { reason: 'x' }), { key: 'error.forbidden' }],
    [new RemoteError('resident-profile/not-found', 'x', { residentId: 'r' }), { key: 'error.notFound' }],
    [new RemoteError('resident-profile/agent-unavailable', 'x', { capability: 'model' }), { key: 'error.unavailable.model' }],
    [new RemoteError('resident-profile/invalid-agent', 'bad', { field: 'model' }),
      { key: 'error.invalid.model', params: { plugin: '', message: 'bad' } }],
    [new RemoteError('resident-profile/invalid-agent', 'bad', { field: 'pluginPermissions', pluginId: 'files' }),
      { key: 'error.invalid.pluginPermissions', params: { plugin: 'files', message: 'bad' } }],
    [new RemoteError('resident-profile/agent-limit', 'x', { limit: 5 }), { key: 'error.agentLimit', params: { limit: 5 } }],
    [new RemoteError('resident-profile/lifecycle-conflict', 'x', { residentId: 'r', reason: 'restore-incomplete' }),
      { key: 'error.lifecycle.restore-incomplete' }],
    [new RemoteError('org-chart/role-not-found' as 'gateway/internal', 'x', {}), { key: 'error.roleChange' }],
  ]

  it.each(cases)('names the failure %#', (error, message) => {
    expect(failureMessage(error)).toEqual(message)
  })

  it('logs a code it has no message for and shows the code', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const error = new RemoteError('gateway/internal', 'boom', {})
    expect(failureMessage(error)).toEqual({ key: 'error.unmapped', params: { code: 'gateway/internal' } })
    expect(logged).toHaveBeenCalledOnce()
    logged.mockRestore()
  })
})
