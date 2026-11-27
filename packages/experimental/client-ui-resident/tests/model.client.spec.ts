/** Configuration merge rules, the draft owner, and failure messages. */
import { describe, expect, it, vi } from 'vitest'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { AgentDrafts, isDirty } from '../src/agent/drafts.ts'
import { changedFields, initialPermission, permissionChoices, rebaseValues } from '../src/agent/values.ts'
import { failureMessage } from '../src/profile/model.ts'
import { en } from '../src/client/locales.ts'
import { CATALOG, CONFIG, conflict, fail, ok, port, RESIDENT } from './support.client.ts'

describe('configuration rules', () => {
  it('send only changed parts, and all three for an agent stored without a configuration', () => {
    expect(changedFields(CONFIG, { ...CONFIG, systemPrompt: 'New' })).toEqual({ systemPrompt: 'New' })
    expect(changedFields(CONFIG, { ...CONFIG, pluginPermissions: {} })).toEqual({ pluginPermissions: {} })
    expect(changedFields(undefined, CONFIG)).toEqual(CONFIG)
  })

  it('keep edited parts of a draft and take stored values for the rest', () => {
    const draft = { ...CONFIG, systemPrompt: 'Mine' }
    const next = { model: 'provider/other', systemPrompt: 'Theirs', pluginPermissions: {} }
    expect(rebaseValues(CONFIG, draft, next)).toEqual({ ...next, systemPrompt: 'Mine' })
  })

  it('offer the Host levels and every level up to the stored one, defaulting a new selection to ask', () => {
    const files = CATALOG.plugins[0]
    expect(permissionChoices(files, undefined)).toEqual(['read', 'ask'])
    expect(permissionChoices(files, 'write')).toEqual(['read', 'ask', 'write'])
    expect(permissionChoices(undefined, 'ask')).toEqual(['read', 'ask'])
    expect(permissionChoices(undefined, undefined)).toEqual([])
    expect(initialPermission(['read', 'ask', 'write'], undefined)).toBe('ask')
    expect(initialPermission(['read'], undefined)).toBe('read')
  })
})

describe('draft owner', () => {
  it('keeps a refused draft and rebases it onto the newer revision', async () => {
    const drafts = new AgentDrafts()
    drafts.adopt(RESIDENT, CONFIG, 3)
    drafts.change(RESIDENT, { ...CONFIG, systemPrompt: 'Mine' })
    await drafts.save(port({ updateAgent: () => Promise.resolve(conflict()) }), RESIDENT)
    expect(drafts.edit(RESIDENT).getSnapshot()).toMatchObject({ conflict: 4, draft: { systemPrompt: 'Mine' }, revision: 3 })
    drafts.adopt(RESIDENT, { ...CONFIG, model: 'provider/other' }, 4)
    const edit = drafts.edit(RESIDENT).getSnapshot()
    expect(edit).toMatchObject({ revision: 4, rebased: true, draft: { model: 'provider/other', systemPrompt: 'Mine' } })
    expect(edit?.conflict).toBeUndefined()
    expect(edit !== null && isDirty(edit)).toBe(true)
  })

  it('ignores an older read', () => {
    const drafts = new AgentDrafts()
    drafts.adopt(RESIDENT, CONFIG, 3)
    drafts.adopt(RESIDENT, { ...CONFIG, model: 'old/model' }, 2)
    expect(drafts.edit(RESIDENT).getSnapshot()?.draft).toEqual(CONFIG)
  })

  it('repeats the identical creation request after an unknown outcome', async () => {
    const drafts = new AgentDrafts()
    const changed = vi.fn()
    drafts.subscribe(changed)
    const scripted = port()
    scripted.createAgent.mockRejectedValueOnce(new Error('connection lost'))
    drafts.editCreation({ name: ' Scout ', values: CONFIG })
    expect(await drafts.submit(scripted)).toBeUndefined()
    drafts.editCreation({ name: 'Other' })
    drafts.prepare('role-free')
    expect(await drafts.submit(scripted)).toBe('res-new')
    expect(scripted.createAgent.mock.calls[1]?.[0]).toEqual(scripted.createAgent.mock.calls[0]?.[0])
    expect(scripted.createAgent.mock.calls[0]?.[0]).toMatchObject({ name: 'Scout', ...CONFIG })
    expect(drafts.creation.getSnapshot().name).toBe('')
    expect(changed).toHaveBeenCalledTimes(2)
  })

  it('unlocks the form after a refusal that stored nothing, and keeps it locked when an agent was stored', async () => {
    const drafts = new AgentDrafts()
    drafts.editCreation({ name: 'Scout', roleId: 'role-held', values: CONFIG })
    await drafts.submit(port({ createAgent: () => Promise.resolve(fail(new RemoteError(
      'resident-profile/role-unavailable', 'taken', { roleId: 'role-held', reason: 'occupied' }))) }))
    expect(drafts.creation.getSnapshot().pending).toBeUndefined()
    await drafts.submit(port({ createAgent: () => Promise.resolve(fail(new RemoteError(
      'resident-profile/role-unavailable', 'taken', { roleId: 'role-held', reason: 'occupied', residentId: 'res-half' }))) }))
    expect(drafts.creation.getSnapshot()).toMatchObject({ storedResidentId: 'res-half', pending: { name: 'Scout' } })
    const { requestId } = drafts.creation.getSnapshot()
    drafts.startOver()
    expect(drafts.creation.getSnapshot()).toMatchObject({ name: 'Scout', roleId: 'role-held' })
    expect(drafts.creation.getSnapshot().requestId).not.toBe(requestId)
    expect(await drafts.submit(port({ createAgent: () => Promise.resolve(
      ok({ residentId: 'res-new', personaPageId: 'p', revision: 1 })) }))).toBe('res-new')
  })
})

describe('failure messages', () => {
  it('name the refused part of each controller error', () => {
    const cases = [
      new RemoteError('resident-profile/agent-unavailable', 'm', { capability: 'revocation' }),
      new RemoteError('resident-profile/invalid-agent', 'm', { field: 'pluginPermissions', pluginId: 'files' }),
      new RemoteError('resident-profile/lifecycle-conflict', 'm', { residentId: RESIDENT, reason: 'archive-incomplete' }),
      new RemoteError('resident-profile/role-unavailable', 'm', { roleId: 'r', reason: 'not-found', residentId: RESIDENT }),
      new RemoteError('resident-profile/agent-limit', 'm', { limit: 2 }),
      new RemoteError('resident-profile/request-conflict', 'm', { requestId: 'r' }),
      new RemoteError('resident-profile/unauthenticated', 'm', { reason: 'r' }),
    ]
    for (const error of cases) expect(Object.hasOwn(en, failureMessage(error).key)).toBe(true)
    expect(failureMessage(cases[3]!).key).toBe('error.role.not-found.stored')
    expect(failureMessage(new RemoteError('org-chart/forbidden' as 'gateway/internal', 'm', {})).key).toBe('error.roleChange')
  })
})
