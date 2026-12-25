/* oxlint-disable @stylistic/max-len -- one-line fixtures */
import type { WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { describe, expect, it, vi } from 'vitest'
import { OrgController, outcomeErrorText, outcomeOf, reasonKey } from '../src/client/controller.ts'
import { en, zh } from '../src/client/locales.ts'

type Status = 'idle' | 'loading' | 'ready' | 'error'
const view = (status: Status, items: readonly { id: string; rev: number }[] = []) => ({ status, refreshing: false, items, byId: new Map(items.map(item => [item.id, item])) })

function fakeStore(views: Record<string, ReturnType<typeof view>>, link = 'live') {
  const listeners = new Set<() => void>()
  const store = {
    view: (kind: string) => views[kind],
    getSnapshot: () => ({ link, kinds: views }),
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    load: vi.fn(async () => undefined),
    refetch: vi.fn(async () => undefined),
    act: vi.fn(),
  }
  return { store, notify: () => { for (const listener of listeners) listener() } }
}

describe('outcomeOf', () => {
  it('passes success and chains undo', async () => {
    const undo = vi.fn(async () => ({ ok: true as const, value: null, id: 'u', patches: [] }))
    const plain = outcomeOf({ ok: true, value: 1, id: 'a', patches: [] } as never)
    expect(plain).toEqual({ ok: true, value: 1 })
    const withUndo = outcomeOf({ ok: true, value: 1, id: 'a', patches: [], undo: { id: 'a', label: { key: 'x' }, undo } } as never)
    expect(withUndo.ok && await withUndo.undo?.()).toEqual({ ok: true, value: null })
  })
  it('maps refusals to dictionary keys', () => {
    expect(outcomeOf({ ok: false, status: 'pending', reason: { key: 'p' } } as never)).toEqual({ ok: false, key: 'reason.pending' })
    expect(outcomeOf({ ok: false, status: 'unavailable', reason: { key: 'u' } } as never)).toEqual({ ok: false, key: 'reason.unavailable' })
    expect(outcomeOf({ ok: false, status: 'refused', reason: { key: 'role.not-found' } } as never)).toEqual({ ok: false, key: 'reason.role.not-found' })
    expect(outcomeOf({ ok: false, status: 'invalid', reason: { key: 'agent.model-required' } } as never)).toEqual({ ok: false, key: 'reason.agent.model-required' })
    expect(outcomeOf({ ok: false, status: 'invalid', reason: { key: 'error.agent-profile/invalid-agent', params: { message: 'Model not found' } } } as never)).toEqual({ ok: false, key: 'reason.error.agent-profile/invalid-agent', message: 'Model not found' })
    expect(outcomeOf({ ok: false, status: 'invalid', reason: { key: 'error.resident-profile/invalid-agent', params: { detail: 'Plugin not grantable' } } } as never)).toEqual({ ok: false, key: 'reason.error.resident-profile/invalid-agent', message: 'Plugin not grantable' })
    expect(outcomeOf({ ok: false, status: 'invalid', reason: { key: 'error.resident-profile/agent-limit', params: { detail: 'Too many agents' } } } as never)).toEqual({ ok: false, key: 'reason.error.resident-profile/agent-limit', message: 'Too many agents' })
    expect(outcomeOf({ ok: false, status: 'invalid', reason: { key: 'error.resident-profile/agent-unavailable', params: { detail: 'Plugins unavailable' } } } as never)).toEqual({ ok: false, key: 'reason.error.resident-profile/agent-unavailable', message: 'Plugins unavailable' })
    expect(outcomeOf({ ok: false, status: 'refused', reason: { key: 'something.else', params: { message: 'Detailed refusal' } } } as never)).toEqual({ ok: false, key: 'reason.generic', message: 'Detailed refusal' })
    expect(outcomeOf({ ok: false, status: 'invalid', reason: { key: 'error.resident-profile/forbidden', params: { detail: 'Forbidden by Host' } } } as never)).toEqual({ ok: false, key: 'reason.generic', message: 'Forbidden by Host' })
    expect(reasonKey({ key: 'something.else' })).toBe('reason.generic')
    const tEn = (key: keyof typeof en) => en[key]
    const tZh = (key: keyof typeof zh) => zh[key]
    expect(outcomeErrorText({ ok: false, key: 'reason.error.resident-profile/invalid-agent', message: 'Plugin not grantable' }, tEn)).toBe('Plugin not grantable')
    expect(outcomeErrorText({ ok: false, key: 'reason.error.resident-profile/invalid-agent' }, tZh)).toBe(zh['reason.error.resident-profile/invalid-agent'])
    expect(outcomeErrorText({ ok: false, key: 'reason.error.resident-profile/agent-limit', message: 'Too many agents' }, tEn)).toBe(en['reason.error.resident-profile/agent-limit'])
    expect(outcomeErrorText({ ok: false, key: 'reason.error.resident-profile/agent-unavailable' }, tZh)).toBe(zh['reason.error.resident-profile/agent-unavailable'])
    expect(outcomeErrorText({ ok: false, key: 'reason.generic', message: 'Forbidden by Host' }, tZh)).toBe('Forbidden by Host')
  })
})

describe('OrgController', () => {
  const ready = { person: view('ready', [{ id: 'p', rev: 1 }]), team: view('ready'), role: view('ready'), allowance: view('ready') }
  it('reports loading, error, and ready, keeping one model object while nothing changed', () => {
    const loading = new OrgController(fakeStore({ ...ready, person: view('loading') }).store as never as WorkspaceStore)
    expect(loading.source.getSnapshot().status).toBe('loading')
    const failed = new OrgController(fakeStore({ ...ready, role: view('error') }).store as never as WorkspaceStore)
    expect(failed.source.getSnapshot().status).toBe('error')
    const { store } = fakeStore(ready, 'reconnecting')
    const controller = new OrgController(store as never as WorkspaceStore)
    const first = controller.source.getSnapshot()
    expect(first).toMatchObject({ status: 'ready', online: false })
    expect(controller.source.getSnapshot()).toBe(first)
  })
  it.each(['idle', 'connecting', 'live'])('does not call a %s stream offline', (link) => {
    const controller = new OrgController(fakeStore(ready, link).store as never as WorkspaceStore)
    expect(controller.source.getSnapshot().online).toBe(true)
  })
  it('subscribes through the store', () => {
    const { store, notify } = fakeStore(ready)
    const controller = new OrgController(store as never as WorkspaceStore)
    const listener = vi.fn()
    const stop = controller.source.subscribe(listener)
    notify()
    stop()
    notify()
    expect(listener).toHaveBeenCalledTimes(1)
  })
  it('loads, reloads, and assigns through the store', async () => {
    const { store } = fakeStore(ready)
    store.act.mockResolvedValue({ ok: true, value: null, id: 'a', patches: [] })
    const controller = new OrgController(store as never as WorkspaceStore)
    controller.start()
    controller.reload()
    expect(store.load.mock.calls.map(call => (call as unknown[])[0])).toEqual([
      'person', 'team', 'role', 'allowance', 'space', 'inbox', 'plugin', 'skill', 'run', 'task', 'file', 'doc',
    ])
    expect(store.refetch).toHaveBeenCalledTimes(12)
    expect(await controller.assign('r', 'p')).toEqual({ ok: true, value: null })
    expect(store.act).toHaveBeenCalledWith('assignRole', { role: 'r', holder: 'p' })
  })
  it('creates roles, teams, and invitations through the store', async () => {
    const { store } = fakeStore(ready)
    store.act.mockResolvedValue({ ok: true, value: 'x', id: 'a', patches: [] })
    const controller = new OrgController(store as never as WorkspaceStore)
    await controller.createRole({ name: 'Scribe', team: 't' })
    await controller.createRole({ name: 'Scribe', team: 't', desc: 'Writes' })
    await controller.createRole({ name: 'DefaultRole' })
    await controller.createTeam({ name: 'Care' })
    await controller.createTeam({ name: 'Care', owner: 'p' })
    await controller.deleteTeam('t1', 't2')
    await controller.invite('a@b.co')
    expect(store.act.mock.calls).toEqual([
      ['createRole', { name: 'Scribe', team: 't' }], ['createRole', { name: 'Scribe', team: 't', desc: 'Writes' }],
      ['createRole', { name: 'DefaultRole' }],
      ['createTeam', { name: 'Care' }], ['createTeam', { name: 'Care', owner: 'p' }],
      ['deleteTeam', { id: 't1', mergeInto: 't2' }],
      ['inviteMember', { email: 'a@b.co' }],
    ])
  })
  it('maps a taken team name to its own message', () => {
    expect(reasonKey({ key: 'team.name-taken' })).toBe('reason.team.name-taken')
  })
  it('sends every other command as its action and reads the activity log', async () => {
    const { store } = fakeStore(ready)
    store.act.mockResolvedValue({ ok: true, value: null, id: 'a', patches: [] })
    ;(store as never as { activity: unknown }).activity = vi.fn(async (request: { cursor?: string }) => (request.cursor === 'bad' ? { ok: false } : { ok: true, value: { items: [{ id: 'x' }], nextCursor: 'n' } }))
    const controller = new OrgController(store as never as WorkspaceStore)
    await controller.createAgent({ name: 'A', model: 'p/m', about: '', duties: [] })
    await controller.createAgent({ name: 'A', model: 'p/m', about: 'Hi', roleId: 'r', autonomy: 'full', duties: [{ id: 'd', text: 'x', cadence: 'daily', on: true }] })
    await controller.retire('a', null)
    await controller.retire('a', 'p', true)
    await controller.restore('a')
    await controller.purge('a')
    await controller.setAutonomy('a', 'ask')
    await controller.setAccess('a', 'web', 'read')
    await controller.updateAgent('a', { about: 'x' })
    await controller.updateAgent('a', { model: 'm', duties: [{ id: 'd', text: 'x', cadence: 'daily', on: false }] })
    await controller.revokeAllowance('al')
    expect(store.act.mock.calls.map((call: readonly unknown[]) => call[0])).toEqual(['createAgent', 'createAgent', 'retireAgent', 'retireAgent', 'restoreAgent', 'purge', 'setAutonomy', 'setAccess', 'updateAgent', 'updateAgent', 'revokeAllowance'])
    expect(store.act.mock.calls[3]).toEqual(['retireAgent', { id: 'a', reassignTo: 'p' }, { force: true }])
    expect(await controller.activity('e1', 'c1')).toEqual({ ok: true, items: [{ id: 'x' }], nextCursor: 'n' })
    expect(await controller.activity()).toMatchObject({ ok: true })
    expect(await controller.activity(undefined, 'bad')).toEqual({ ok: false })
  })
  it('sends an agent environment and a full profile draft as copies, keeping a cleared environment as null', async () => {
    const { store } = fakeStore(ready)
    store.act.mockResolvedValue({ ok: true, value: null, id: 'a', patches: [] })
    const controller = new OrgController(store as never as WorkspaceStore)
    const environment = { mode: 'own' as const, profile: 'core' as const }
    const duties = [{ id: 'd', text: 'x', cadence: 'daily' as const, on: true }]
    const skills = ['search']
    expect(await controller.setAgentEnvironment('a', environment)).toMatchObject({ ok: true })
    await controller.setAgentEnvironment('a', null)
    await controller.saveAgentProfile({ id: 'a', name: 'A', duties, skills, environment })
    await controller.saveAgentProfile({ id: 'a', environment: null })
    await controller.saveAgentProfile({ id: 'a', about: 'x' })
    expect(store.act.mock.calls.map((call: readonly unknown[]) => call.slice(0, 2))).toEqual([
      ['setAgentEnvironment', { agent: 'a', environment }],
      ['setAgentEnvironment', { agent: 'a', environment: null }],
      ['saveAgentProfile', { id: 'a', name: 'A', duties, skills, environment }],
      ['saveAgentProfile', { id: 'a', environment: null }],
      ['saveAgentProfile', { id: 'a', about: 'x' }],
    ])
    const sent = store.act.mock.calls.map(call => call[1] as { environment?: unknown; duties?: readonly unknown[]; skills?: unknown })
    expect(sent[0]?.environment).not.toBe(environment)
    expect(sent[2]?.environment).not.toBe(environment)
    expect(sent[2]?.duties?.[0]).not.toBe(duties[0])
    expect(sent[2]?.skills).not.toBe(skills)
  })
  it('reconciles approvals and person.waiting live when inbox items close, and reads space.defaultAutonomy', () => {
    const inboxItems: Array<Record<string, unknown>> = [
      { id: 'in-1', rev: 1, status: 'open', kind: 'approval', title: 'Approve deploy', agent: 'a1', createdAt: 100 },
    ]
    const views: Record<string, ReturnType<typeof view>> = {
      person: view('ready', [{ id: 'a1', rev: 1, kind: 'agent', name: 'Scout', status: 'active', waiting: [{ id: 'in-1', title: 'Approve deploy', at: 100 }] } as never]),
      team: view('ready'),
      role: view('ready'),
      allowance: view('ready'),
      space: view('ready', [{ id: 'sp-1', rev: 1, defaultAutonomy: 'ask' } as never]),
      inbox: view('ready', inboxItems as never),
    }
    const { store, notify } = fakeStore(views)
    const controller = new OrgController(store as never as WorkspaceStore, undefined, () => 'sp-1')
    const first = controller.source.getSnapshot()
    expect(first.defaultAutonomy).toBe('ask')
    expect(first.approvals).toHaveLength(1)
    expect(first.people[0]!.waiting).toHaveLength(1)

    // Clear the inbox item: approvals and waiting drop to 0 immediately
    views.inbox = view('ready', [{ id: 'in-1', rev: 2, status: 'approved', kind: 'approval', title: 'Approve deploy', agent: 'a1', createdAt: 100 } as never])
    notify()
    const next = controller.source.getSnapshot()
    expect(next.approvals).toHaveLength(0)
    expect(next.people[0]!.waiting ?? []).toEqual([])
  })

  it('maps an in-use refusal to the bindings that block it and maps undo failure reasons', () => {
    expect(outcomeOf({ ok: false, status: 'in-use', reason: { key: 'k' }, bindings: [{ id: 'b1', label: 'Task A' }, { id: 'b2' }] } as never)).toEqual({ ok: false, key: 'reason.in-use', bindings: ['Task A', 'b2'] })
    for (const code of [
      'undo.changed-since', 'undo.not-undoable', 'undo.not-found', 'undo.forbidden', 'undo.blocked', 'file.changed-outside', 'file.not-utf8',
      'file.folder-not-empty', 'file.undo-unverifiable', 'file.exists', 'file.missing', 'file.not-found', 'file.not-trash-root', 'file.parent-trashed',
    ] as const) {
      expect(outcomeOf({ ok: false, status: 'refused', reason: { key: code } } as never)).toEqual({ ok: false, key: `reason.${code}` })
    }
  })
})

describe('catalog model names', () => {
  it('offers each model by its catalog name, telling two providers of one name apart', async () => {
    const group = (id: string, name: string, models: readonly string[]) => ({ id, name, models: models.map(model => ({ id: model.toLowerCase(), name: model })) })
    const controller = new OrgController(fakeStore({ person: view('ready'), team: view('ready'), role: view('ready'), allowance: view('ready') }).store as never as WorkspaceStore, async () => ({
      ok: true as const,
      value: { default: { provider: '', model: '' }, routableProviders: [], failures: [], groups: [group('a', 'Alpha', ['Haiku', 'Opus']), group('b', 'Beta', ['Haiku'])] },
    }))
    await controller.refreshModels()
    expect(controller.source.getSnapshot().modelOptions?.map(option => option.label)).toEqual(['Haiku · Alpha', 'Opus', 'Haiku · Beta'])
  })
})

describe('actions a person starts', () => {
  it('announces commands, queued agent changes, and Undo until the listener stops', async () => {
    const { store } = fakeStore({})
    store.act.mockResolvedValue({ ok: true, value: null, id: 'a', patches: [] })
    const controller = new OrgController({ ...store, undo: vi.fn(async () => ({ ok: true, value: null, id: 'a', patches: [] })) } as never as WorkspaceStore)
    const listener = vi.fn()
    const stop = controller.onPersonAction(listener)
    await controller.assign('r', null)
    await controller.setAutonomy('atlas', 'auto')
    await controller.undo('a' as never)
    expect(listener.mock.calls.length).toBeGreaterThanOrEqual(3)
    stop()
    listener.mockClear()
    await controller.assign('r', null)
    expect(listener).not.toHaveBeenCalled()
  })
})
