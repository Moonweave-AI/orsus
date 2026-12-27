import { describe, expect, it, vi } from 'vitest'
import { CustomizeController, outcomeOf, reasonKey } from '../src/client/controller.ts'

type Status = 'idle' | 'loading' | 'ready' | 'error'
const view = (status: Status, items: readonly Record<string, unknown>[] = []) => ({ status, refreshing: false, items, byId: new Map(items.map(item => [item['id'], item])) })

function fakeStore(views: Record<string, ReturnType<typeof view>>, link = 'live') {
  const listeners = new Set<() => void>()
  const act = vi.fn(async (..._args: unknown[]) => ({ ok: true as const, value: 'x', id: 'a', patches: [] }))
  const store = {
    view: (kind: string) => views[kind],
    getSnapshot: () => ({ link }),
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    load: vi.fn(async () => undefined),
    refetch: vi.fn(async () => undefined),
    act,
  }
  return { store, act, notify: () => { for (const listener of listeners) listener() } }
}

const skill = (patch: Record<string, unknown> = {}) => ({ id: 's1', rev: 1, name: ['技', 'tech'], desc: ['说', 'desc'], body: 'b', scope: 'space', on: true, agents: ['a1'], updatedAt: 1, by: 'u', ...patch })

describe('outcomeOf', () => {
  it('passes success and chains undo', async () => {
    const undo = vi.fn(async () => ({ ok: true as const, value: null, id: 'u', patches: [] }))
    expect(outcomeOf({ ok: true, value: 1, id: 'a', patches: [] } as never)).toEqual({ ok: true, value: 1 })
    const withUndo = outcomeOf({ ok: true, value: 1, id: 'a', patches: [], undo: { id: 'a', label: { key: 'x' }, undo } } as never)
    expect(withUndo.ok && await withUndo.undo?.()).toEqual({ ok: true, value: null })
  })
  it('names the packages whose install scripts wait for permission', () => {
    const refusal = (builds?: string) => ({ ok: false, status: 'refused', reason: { key: 'plugin.builds-pending', ...builds === undefined ? {} : { params: { builds } } } }) as never
    expect(outcomeOf(refusal('esbuild,sharp'))).toEqual({ ok: false, key: 'reason.plugin.builds-pending', pendingBuilds: ['esbuild', 'sharp'] })
    expect(outcomeOf(refusal())).toEqual({ ok: false, key: 'reason.plugin.builds-pending' })
  })
  it('maps refusals to dictionary keys', () => {
    expect(outcomeOf({ ok: false, status: 'pending', reason: { key: 'p' } } as never)).toEqual({ ok: false, key: 'reason.pending' })
    expect(outcomeOf({ ok: false, status: 'unavailable', reason: { key: 'u' } } as never)).toEqual({ ok: false, key: 'reason.unavailable' })
    expect(outcomeOf({ ok: false, status: 'in-use', reason: { key: 'i' } } as never)).toEqual({ ok: false, key: 'reason.in-use' })
    expect(outcomeOf({ ok: false, status: 'refused', reason: { key: 'skill.not-found' } } as never)).toEqual({ ok: false, key: 'reason.skill.not-found' })
    expect(reasonKey({ key: 'something.else' })).toBe('reason.generic')
  })
})

describe('CustomizeController', () => {
  const ready = () => ({
    plugin: view('ready', [{ id: 'p', kind: 'plugin', rev: 1 }, { id: 'mcp:c', kind: 'connector', rev: 1 }]),
    skill: view('ready', [skill(), skill({ id: 's2', trashed: true })]),
    person: view('ready', [{ id: 'a1', kind: 'agent', status: 'active', name: 'Atlas', avatar: 'crown:coral', perms: { p: 'write' } }, { id: 'a2', kind: 'agent', status: 'retired', name: 'Gone' }, { id: 'h', kind: 'human', status: 'active', name: 'Me' }]),
    schedule: view('ready', [{ id: 'sc-1', rev: 1, title: 'Daily brief', owner: 'a1', every: 'Daily 09:00', paused: false }]),
    automation: view('ready', [{ id: 'au-1', rev: 1, title: 'Triage alerts', owner: 'a1', trigger: 'On alert', on: true }]),
    group: view('ready'),
    project: view('ready', [{ id: 'proj-1', rev: 1, name: 'Launch', status: 'active' }]),
  })
  it.each(['idle', 'connecting', 'live'])('does not call a %s stream offline', (link) => {
    const { store } = fakeStore(ready(), link)
    expect(new CustomizeController(store as never).source.getSnapshot().online).toBe(true)
  })

  it('splits plugins from connectors, live from trashed skills, and names active agents', () => {
    const { store } = fakeStore(ready())
    const model = new CustomizeController(store as never).source.getSnapshot()
    expect(model).toMatchObject({ status: 'ready', online: true, agents: [{ id: 'a1', name: 'Atlas', avatar: 'crown:coral', perms: { p: 'write' } }] })
    expect(model.plugins.map(item => item.id)).toEqual(['p'])
    expect(model.connectors.map(item => item.id)).toEqual(['mcp:c'])
    expect(model.skills.map(item => item.id)).toEqual(['s1'])
    expect(model.trashed.map(item => item.id)).toEqual(['s2'])
  })
  it('reports loading, error, and keeps one model object while nothing changed', () => {
    const views = { ...ready(), plugin: view('loading') }
    const { store } = fakeStore(views, 'closed')
    const controller = new CustomizeController(store as never)
    expect(controller.source.getSnapshot()).toMatchObject({ status: 'loading', online: false })
    expect(controller.source.getSnapshot()).toBe(controller.source.getSnapshot())
    views.plugin = view('error')
    expect(controller.source.getSnapshot().status).toBe('error')
    views.plugin = view('idle')
    expect(controller.source.getSnapshot().status).toBe('loading')
  })
  it('subscribes through the store, loads, and reloads the kinds', () => {
    const { store, notify } = fakeStore(ready())
    const controller = new CustomizeController(store as never)
    const listener = vi.fn()
    const stop = controller.source.subscribe(listener)
    notify()
    stop()
    notify()
    expect(listener).toHaveBeenCalledTimes(1)
    controller.start()
    controller.reload()
    expect(store.load).toHaveBeenCalledTimes(7)
    expect(store.refetch).toHaveBeenCalledTimes(7)
  })
  it('sends each command as its workspace action', async () => {
    const { store, act } = fakeStore(ready())
    const controller = new CustomizeController(store as never)
    await controller.setEnabled('p', true)
    await controller.install('p')
    await controller.remove('p')
    await controller.reauth('mcp:c')
    await controller.setAccess('a1', 'mcp:c', 'write')
    await controller.setSkillOn('s1', false)
    await controller.deleteSkill('s1')
    await controller.restoreSkill('s1')
    await controller.setAutomationActive('schedule', 'sc-1', false)
    await controller.setAutomationActive('automation', 'au-1', false)
    await controller.runNow('schedule', 'sc-1')
    await controller.deleteAutomationItem('schedule', 'sc-1')
    await controller.deleteAutomationItem('automation', 'au-1')
    expect(act.mock.calls.map(call => call[0])).toEqual([
      'setPluginEnabled', 'installPlugin', 'removePlugin', 'reauthConnector', 'setAccess', 'updateSkill', 'deleteSkill', 'restoreSkill',
      'setSchedulePaused', 'setAutomationOn', 'runNow', 'deleteSchedule', 'deleteAutomation',
    ])
  })
  it('forwards connector options to install and omits the package spec when testing a connector', async () => {
    const { store, act } = fakeStore(ready())
    const controller = new CustomizeController(store as never)
    const options = {
      spec: 'pkg@1', auth: 'apikey', transport: 'stdio', target: 'node', args: ['a.js'], headers: { 'x-key': 'k' },
    } as const
    await controller.install('mcp:c', options)
    await controller.testConnector('mcp:c', options)
    await controller.testConnector('mcp:c')
    expect(act.mock.calls).toEqual([
      ['installPlugin', { id: 'mcp:c', spec: 'pkg@1', auth: 'apikey', transport: 'stdio', target: 'node', args: ['a.js'], headers: { 'x-key': 'k' } }],
      ['testConnector', { id: 'mcp:c', auth: 'apikey', transport: 'stdio', target: 'node', args: ['a.js'], headers: { 'x-key': 'k' } }],
      ['testConnector', { id: 'mcp:c' }],
    ])
    await controller.install('mcp:c', {})
    expect(act).toHaveBeenLastCalledWith('installPlugin', { id: 'mcp:c' })
  })
  it('creates a skill, and saves an edited one while reconciling its agents', async () => {
    const { store, act } = fakeStore(ready())
    const controller = new CustomizeController(store as never)
    const draft = { name: 'n', desc: 'd', body: 'b', scope: 'space' as const, agents: ['a2'] }
    await controller.saveSkill(draft)
    expect(act).toHaveBeenLastCalledWith('createSkill', { name: 'n', agents: ['a2'], desc: ['d', 'd'], body: 'b', scope: 'space' })
    act.mockClear()
    await controller.saveSkill(draft, skill() as never)
    expect(act.mock.calls).toEqual([
      ['assignSkill', { id: 's1', agent: 'a2' }],
      ['assignSkill', { id: 's1', agent: 'a1', assign: false }],
      ['updateSkill', { id: 's1', desc: ['d', 'd'], body: 'b', scope: 'space' }],
    ])
  })
  it('creates and updates schedules and event automations', async () => {
    const { store, act } = fakeStore(ready())
    const controller = new CustomizeController(store as never)
    const base = { title: 'Daily brief', owner: 'a1', cadence: 'Daily 09:00', overlap: 'skip' as const, notify: true }
    await controller.saveAutomation({ ...base, kind: 'schedule' })
    await controller.saveAutomation({ ...base, kind: 'schedule', project: '', instruction: '' })
    await controller.saveAutomation({ ...base, kind: 'automation', cadence: 'On alert', project: 'proj-1', instruction: 'Check logs' })
    const existingSchedule = { kind: 'schedule' as const, id: 'sc-1', title: 'Old', owner: 'a1', cadence: '0 9 * * *', on: true, overlap: 'skip' as const, notify: true, history: [] }
    const existingAuto = { kind: 'automation' as const, id: 'au-1', title: 'Old', owner: 'a1', cadence: 'On alert', on: true, overlap: 'queue' as const, notify: false, history: [] }
    const actions = [{ kind: 'notify', to: [], text: 'x' }]
    await controller.saveAutomation({ ...base, kind: 'schedule', project: 'proj-1', instruction: 'Run check', actions }, existingSchedule)
    await controller.saveAutomation({ ...base, kind: 'schedule', project: '', instruction: '' }, existingSchedule)
    await controller.saveAutomation({ ...base, kind: 'automation', cadence: 'On PR' }, existingAuto)
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
    expect(act.mock.calls).toEqual([
      ['createSchedule', { title: 'Daily brief', owner: 'a1', overlap: 'skip', notify: true, every: 'Daily 09:00', timeZone }],
      ['createSchedule', { title: 'Daily brief', owner: 'a1', overlap: 'skip', notify: true, every: 'Daily 09:00', timeZone }],
      ['createAutomation', { title: 'Daily brief', owner: 'a1', overlap: 'skip', notify: true, project: 'proj-1', instruction: 'Check logs', trigger: 'On alert' }],
      ['updateSchedule', { id: 'sc-1', patch: { title: 'Daily brief', owner: 'a1', overlap: 'skip', notify: true, project: 'proj-1', actions, instruction: 'Run check', every: 'Daily 09:00', timeZone } }],
      ['updateSchedule', { id: 'sc-1', patch: { title: 'Daily brief', owner: 'a1', overlap: 'skip', notify: true, project: null, every: 'Daily 09:00', timeZone } }],
      ['updateAutomation', { id: 'au-1', patch: { title: 'Daily brief', owner: 'a1', overlap: 'skip', notify: true, project: null, trigger: 'On PR' } }],
    ])
  })

  it('forwards env, cwd, category and exposes inspectExtensionSource, installExtensionFromSource, and importMcpServersJson', async () => {
    const { store, act } = fakeStore(ready())
    const controller = new CustomizeController(store as never)
    await controller.install('mcp:slack', {
      auth: 'local',
      transport: 'stdio',
      target: 'npx -y @mcp/slack',
      env: { SLACK_BOT_TOKEN: 'xoxb' },
      cwd: '/tmp/bot',
      category: 'communication',
    })
    await controller.inspectExtensionSource('https://github.com/acme/skills/tree/main/demo')
    await controller.installExtensionFromSource({
      source: 'npx -y @mcp/slack',
      name: 'slack',
      category: 'communication',
      env: { SLACK_BOT_TOKEN: 'xoxb' },
      cwd: '/tmp/bot',
    })
    await controller.importMcpServersJson('{"mcpServers":{}}', 'development')
    expect(act.mock.calls).toEqual([
      ['installPlugin', {
        id: 'mcp:slack',
        auth: 'local',
        transport: 'stdio',
        target: 'npx -y @mcp/slack',
        env: { SLACK_BOT_TOKEN: 'xoxb' },
        cwd: '/tmp/bot',
        category: 'communication',
      }],
      ['inspectExtensionSource', { source: 'https://github.com/acme/skills/tree/main/demo' }],
      ['installExtensionFromSource', {
        source: 'npx -y @mcp/slack',
        name: 'slack',
        category: 'communication',
        env: { SLACK_BOT_TOKEN: 'xoxb' },
        cwd: '/tmp/bot',
      }],
      ['importMcpServersJson', { json: '{"mcpServers":{}}', category: 'development' }],
    ])
    expect(reasonKey({ key: 'extension.invalid-source' })).toBe('reason.extension.invalid-source')
    expect(reasonKey({ key: 'extension.fetch-failed' })).toBe('reason.extension.fetch-failed')
    expect(reasonKey({ key: 'extension.empty-import' })).toBe('reason.extension.empty-import')
    expect(reasonKey({ key: 'plugin.builds-pending' })).toBe('reason.plugin.builds-pending')
    expect(reasonKey({ key: 'CAPABILITY_APPROVAL_REQUIRED' })).toBe('reason.CAPABILITY_APPROVAL_REQUIRED')
    expect(reasonKey({ key: 'CAPABILITY_DIGEST_MISMATCH' })).toBe('reason.CAPABILITY_DIGEST_MISMATCH')
    expect(reasonKey({ key: 'CAPABILITY_SCOPE_DENIED' })).toBe('reason.CAPABILITY_SCOPE_DENIED')
    expect(outcomeOf({ ok: false, status: 'pending', itemId: 'item-77', reason: { key: 'p' } } as never)).toEqual({
      ok: false, key: 'reason.pending', draftId: 'item-77',
    })
    expect(outcomeOf({ ok: false, status: 'refused', reason: { key: 'CAPABILITY_APPROVAL_REQUIRED', params: { draftId: 'draft-42' } } } as never)).toEqual({
      ok: false, key: 'reason.CAPABILITY_APPROVAL_REQUIRED', draftId: 'draft-42', retryable: true,
    })
    expect(outcomeOf({ ok: false, status: 'refused', reason: { key: 'CAPABILITY_APPROVAL_REQUIRED', params: { drafts: 'draft-a,draft-b' } } } as never)).toEqual({
      ok: false, key: 'reason.CAPABILITY_APPROVAL_REQUIRED', draftId: 'draft-a,draft-b', retryable: true,
    })
    expect(outcomeOf({ ok: false, status: 'invalid', reason: { key: 'CAPABILITY_DIGEST_MISMATCH' } } as never)).toEqual({
      ok: false, key: 'reason.CAPABILITY_DIGEST_MISMATCH', retryable: true,
    })
    expect(outcomeOf({ ok: false, status: 'forbidden', reason: { key: 'CAPABILITY_SCOPE_DENIED' } } as never)).toEqual({
      ok: false, key: 'reason.CAPABILITY_SCOPE_DENIED',
    })
  })
})

it.each([['schedule', 'duplicateSchedule'], ['automation', 'duplicateAutomation']] as const)(
  'duplicates a %s through its own action',
  async (kind, action) => {
    const act = vi.fn(async () => ({ ok: true as const, value: 'copy', id: 'a', patches: [] }))
    const controller = new CustomizeController({ act } as never)
    await controller.duplicateAutomationItem(kind, 's1')
    expect(act).toHaveBeenCalledWith(action, { id: 's1' })
  },
)

describe('CustomizeController payloads', () => {
  it('lists rules in the order they were made and tells a guest of the Space apart', () => {
    const schedule = (id: string, createdAt?: number) => ({ id, title: id, owner: 'a1', every: 'daily', paused: false, ...createdAt === undefined ? {} : { createdAt } })
    const { store } = fakeStore({
      plugin: view('ready'), skill: view('ready'), project: view('ready'), automation: view('ready'),
      group: view('ready', [
        { id: 'g', name: 'Launch', kind: 'group', members: ['u', 'a1'] },
        { id: 'dm', name: 'Private', kind: 'dm', members: ['u', 'a1'] },
        { id: 'left', name: 'Old', kind: 'group', members: ['a1'] },
        { id: 'deleted', name: 'Gone', kind: 'group', members: ['u'], trashed: true },
      ]),
      schedule: view('ready', [schedule('b', 2), schedule('c'), schedule('a', 1)]),
      person: view('ready', [{ id: 'u', kind: 'human', status: 'active', name: 'Guest', self: true, spaceRole: 'guest' }]),
    })
    const model = new CustomizeController(store as never).source.getSnapshot()
    expect(model.automations.map(item => item.id)).toEqual(['c', 'a', 'b'])
    expect(model.replyGroups).toEqual([{ id: 'g', name: 'Launch', members: ['u', 'a1'] }])
    expect(model.viewer).toBe(true)
  })

  it('carries the allowed build scripts and clears an emptied instruction', async () => {
    const { store, act } = fakeStore({})
    const controller = new CustomizeController(store as never)
    await controller.install('p', { approvedBuilds: ['sharp'] })
    expect(act).toHaveBeenLastCalledWith(expect.any(String), { id: 'p', approvedBuilds: ['sharp'] })
    await controller.installExtensionFromSource({ source: 's', approvedBuilds: ['sharp'] })
    expect(act).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ approvedBuilds: ['sharp'] }))
    const current = { kind: 'automation', id: 'au', title: 'T', owner: 'a1', cadence: 'record.due', on: true, overlap: 'skip', notify: true, history: [] } as const
    for (const instruction of [undefined, '']) {
      await controller.saveAutomation({ kind: 'automation', title: 'T', cadence: 'record.due', overlap: 'skip', notify: true, actions: [], ...instruction === undefined ? {} : { instruction } }, current)
      expect(act).toHaveBeenLastCalledWith('updateAutomation', { id: 'au', patch: expect.objectContaining({ instruction: null }) as object })
    }
  })
})
