/** Open-page commands against the real ledger: each stores its change, and a Host refusal is reported without one. */
import { expect, it } from 'vitest'
import { RemoteError } from '@moonweaveai/cantilune-typert-protocol'
import { api } from './space-api.ts'
import { SpaceScreenStore, type SpaceApi } from '../src/client/store.ts'

type Command = 'grant' | 'revoke' | 'setAudience' | 'deleteComment' | 'saveView' | 'deleteView' | 'savePlan'

async function fixture() {
  const host = await api()
  const refused = new Set<Command>()
  const guard = <K extends Command>(name: K): NonNullable<SpaceApi[K]> => ((request: never) => refused.has(name)
    ? Promise.resolve({ ok: false as const, error: new RemoteError('space/forbidden', `Refused ${name}`, {}) })
    : (host.api[name] as (value: never) => unknown)(request)) as NonNullable<SpaceApi[K]>
  const store = new SpaceScreenStore({ ...host.api, grant: guard('grant'), revoke: guard('revoke'),
    setAudience: guard('setAudience'), deleteComment: guard('deleteComment'), saveView: guard('saveView'),
    deleteView: guard('deleteView'), savePlan: guard('savePlan') })
  await store.createSpace('Page commands')
  const spaceId = store.getSnapshot().spaceId!
  const saved = () => host.space.snapshot(spaceId)
  const refuses = async (name: Command, run: () => Promise<unknown>) => {
    refused.add(name)
    const before = JSON.stringify(saved())
    const result = await run()
    expect(store.getSnapshot().error).toBe(`Refused ${name}`)
    expect(JSON.stringify(saved())).toBe(before)
    refused.delete(name)
    await store.refresh()
    return result
  }
  return { host, store, spaceId, saved, refuses }
}

it('stores page access, audience and comment removal, or reports the refusal', async () => {
  const { host, store, spaceId, saved, refuses } = await fixture()
  try {
    await store.grant('nobody')
    await store.revoke('nobody')
    await store.setAudience('private')
    const agent = await host.space.upsertAgent({ spaceId, name: 'Reader', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'workspace-write', mayOwnTasks: false, avatar: { kind: 'monogram' } })
    await store.createPage('content', 'Guarded')
    const pageId = store.getSnapshot().pageId!
    const grants = () => saved().grants.filter(item => item.pageId === pageId)
    await refuses('grant', () => store.grant(agent.id))
    await store.grant(agent.id)
    expect(grants()).toHaveLength(1)
    await refuses('revoke', () => store.revoke(agent.id))
    await store.revoke(agent.id)
    expect(grants()).toHaveLength(0)
    await refuses('setAudience', () => store.setAudience('private'))
    await store.setAudience('private')
    expect(saved().pageMeta.find(item => item.pageId === pageId)?.audience).toBe('private')
    expect(await store.comment('Check the units', 'page', 'page')).toBe(true)
    const commentId = saved().comments.find(item => item.body === 'Check the units')!.id
    expect(await refuses('deleteComment', () => store.deleteComment(commentId))).toBe(false)
    expect(await store.deleteComment(commentId)).toBe(true)
    expect(saved().comments.some(item => item.id === commentId && item.body === 'Check the units')).toBe(false)
  } finally { await host.dispose() }
})

it('saves and deletes database views of the open database only', async () => {
  const { host, store, saved, refuses } = await fixture()
  try {
    expect(await store.saveDatabaseView({ name: 'Nowhere' }, true)).toBe(false)
    expect(await store.deleteDatabaseView('missing')).toBe(false)
    await store.createDatabase('Samples')
    expect(await store.saveDatabaseView({ viewId: 'missing', name: 'Lost' })).toBe(false)
    expect(await refuses('saveView', () => store.saveDatabaseView({ name: 'Board', kind: 'board' }, true))).toBe(false)
    expect(await store.saveDatabaseView({ name: 'Board', kind: 'board' }, true)).toBe(true)
    const viewId = store.getSnapshot().selectedViewId!
    expect(await store.saveDatabaseView({ viewId, name: 'Kanban', sortDirection: 'desc', config: null })).toBe(true)
    expect(saved().views.find(view => view.id === viewId)).toMatchObject({ name: 'Kanban', kind: 'board' })
    expect(await refuses('deleteView', () => store.deleteDatabaseView(viewId))).toBe(false)
    store.selectDatabaseView(viewId)
    expect(await store.deleteDatabaseView(viewId)).toBe(true)
    expect(store.getSnapshot().selectedViewId).toBeNull()
    expect(saved().views.some(view => view.id === viewId)).toBe(false)
  } finally { await host.dispose() }
})

it('appends plan items under a parent, or reports the refusal', async () => {
  const { host, store, saved, refuses } = await fixture()
  try {
    await store.createPage('task', 'Survey')
    const taskId = store.getSnapshot().pageId!
    await store.addPlanItem('   ', 1, null)
    await store.addPlanItem('Ignored', 1, null, 'missing')
    await store.addPlanItem('Collect', 2, null)
    const latest = () => {
      const items = saved().planItems.filter(item => item.taskPageId === taskId)
      const revision = Math.max(0, ...items.map(item => item.planRevision))
      return items.filter(item => item.planRevision === revision)
    }
    const parent = latest()[0]!
    await refuses('savePlan', () => store.addPlanItem('Label', 1, parent.id, taskId))
    await store.addPlanItem('Label', 1, parent.id, taskId)
    expect(latest().map(item => [item.title, item.countable])).toEqual(expect.arrayContaining([['Collect', false], ['Label', true]]))
    await store.addPlanItem('Weigh', 1, null)
    expect(latest()).toHaveLength(3)
    expect(latest().find(item => item.title === 'Label')?.parentItemId)
      .toBe(latest().find(item => item.title === 'Collect')?.id)
  } finally { await host.dispose() }
})
