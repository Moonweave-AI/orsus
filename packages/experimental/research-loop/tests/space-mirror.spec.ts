/** The Space mirror over the real workspace domain, projects, pages and databases. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { EvidenceActorId } from '@moonweaveai/orsus-experimental-evidence'
import * as workspaceDomain from '@moonweaveai/orsus-experimental-workspace-domain'
import { EntityId, type WorkspaceActor, type WorkspaceEntity } from '@moonweaveai/orsus-experimental-workspace-domain'
import * as knowledge from '@moonweaveai/orsus-experimental-workspace-knowledge'
import * as work from '@moonweaveai/orsus-experimental-workspace-work'
import SpaceRegistry from '@moonweaveai/orsus-space'
import {
  CampaignEdgeId, CampaignId, CampaignNodeId, Config, createResearchLoopPlugin, createWorkspaceDomainMirror, fingerprintPath,
  type CampaignEdgeRecord, type CampaignNodeRecord, type CampaignSnapshot, type CampaignSpaceMirrorRefs,
} from '../src/index.ts'
import { createCampaignTool } from '../src/tool.ts'
import { TEST_SESSION } from './support/harness.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

/** A Space with an owner, a guest and one agent that may write without asking. */
async function host() {
  const directory = await mkdtemp(join(tmpdir(), 'orsus-research-mirror-'))
  const ctx = new Context()
  cleanups.push(async () => {
    await ctx.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await mountMemoryStorageDomain(ctx)
  await ctx.plugin(SpaceRegistry)
  const space = await ctx.spaceRegistry.createSpace('Org', 'ws-1')
  const owner = (await ctx.spaceRegistry.inviteMember(space.id, null, 'Ada', 'owner', 'password-ada')).principalId
  const guest = (await ctx.spaceRegistry.inviteMember(space.id, owner, 'Gus', 'guest', 'password-gus')).principalId
  const resident = { state: 'active', charter: { personaPage: { spaceId: space.id }, autonomy: { 'write-domain': 3 } } }
  ctx.provide('humanInbox', { onChange: () => () => {}, registerApproverPolicy: () => () => {}, expireRetiredRequests: () => Promise.resolve() } as never)
  ctx.provide('residents', { get: (id: string) => id === 'full' ? resident : undefined } as never)
  ctx.provide('workspaceRegistry', { get: (id: string) => id === 'ws-1' ? { path: directory } : undefined } as never)
  await ctx.plugin(workspaceDomain, workspaceDomain.Config({ approvalTtlMinutes: 60, activityPageSize: 50, activityScanLimit: 200 }))
  await ctx.plugin(knowledge, knowledge.Config({ maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.orsus-trash' }))
  await ctx.plugin(work, work.Config({}))
  const human = (id: string): WorkspaceActor => ({ kind: 'human', id, spaceId: space.id })
  const agent = (id: string): WorkspaceActor => ({ kind: 'agent', id, spaceId: space.id })
  return { ctx, space, owner, guest, domain: ctx.workspaceDomain, human, agent }
}

const node = (id: string, title: string, more: Partial<CampaignNodeRecord> = {}): CampaignNodeRecord => ({
  id: CampaignNodeId(`node-${id}`), campaignId: CampaignId('camp-1'), kind: 'hypothesis', status: 'planned', title, summary: `${title} summary`,
  pathKey: fingerprintPath(title), claimIds: [], createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000, ...more,
})
const edge = (id: string, from: string, to: string): CampaignEdgeRecord => ({
  id: CampaignEdgeId(`edge-${id}`), campaignId: CampaignId('camp-1'), fromNodeId: CampaignNodeId(`node-${from}`), toNodeId: CampaignNodeId(`node-${to}`),
  kind: 'derived-from', reason: 'because', createdAt: 1_700_000_000_000,
})
function snapshot(
  refs: CampaignSpaceMirrorRefs, nodes: readonly CampaignNodeRecord[], edges: readonly CampaignEdgeRecord[] = [],
): CampaignSnapshot {
  return {
    campaign: {
      id: CampaignId('camp-1'), title: 'Sleep and memory', question: 'Does sleep help?', status: 'active', activeFrameNodeId: CampaignNodeId('node-a'),
      spaceMirror: refs, createdBy: { kind: 'resident', id: EvidenceActorId('full') }, session: TEST_SESSION, createdAt: 1, updatedAt: 1,
    },
    nodes, edges,
  }
}
const fresh = (spaceId: string): CampaignSpaceMirrorRefs => ({
  spaceId, projectId: 'pending:project', worldModelDocId: 'pending:page', nodesDbDocId: 'pending:nodes', edgesDbDocId: 'pending:edges',
})
const bodyOf = (entity: WorkspaceEntity | undefined) => entity?.['body'] as string
const rowsOf = (entity: WorkspaceEntity | undefined) =>
  (entity?.['db'] as { readonly rows?: readonly Readonly<Record<string, unknown>>[] }).rows ?? []

describe('Space mirror of a research campaign', () => {
  it('creates the project, page and databases once and follows every later change', async () => {
    const space = await host()
    const actor = space.agent('full')
    const mirror = createWorkspaceDomainMirror(() => space.domain, () => actor)
    const read = (kind: string, id: string) => space.domain.get(kind, EntityId(id), actor)

    const first = await mirror.syncCampaign(snapshot(fresh(space.space.id), [node('a', 'Frame'), node('b', 'Naps')], [edge('1', 'b', 'a')]))
    expect(first?.failures).toBeUndefined()
    expect(read('project', first!.projectId)).toMatchObject({ name: 'Sleep and memory', description: 'Does sleep help?' })
    expect(read('doc', first!.worldModelDocId)).toMatchObject({ title: 'Sleep and memory — World Model', project: first!.projectId })
    expect(rowsOf(read('doc', first!.nodesDbDocId))).toMatchObject([
      { id: 'node-a', title: 'Frame', status: 'todo', values: { kind: 'hypothesis', state: 'planned' } }, { id: 'node-b', title: 'Naps' },
    ])
    expect(rowsOf(read('doc', first!.edgesDbDocId))).toMatchObject([{ id: 'edge-1', title: 'Naps → Frame', values: { kind: 'derived-from', reason: 'because' } }])

    // The same state again writes nothing.
    const act = vi.spyOn(space.domain, 'act')
    expect(await mirror.syncCampaign(snapshot(first!, [node('a', 'Frame'), node('b', 'Naps')], [edge('1', 'b', 'a')]))).toEqual(first)
    expect(act).not.toHaveBeenCalled()

    // A person's own text and row stay while the campaign's part changes.
    const page = read('doc', first!.worldModelDocId)!
    await space.domain.act('writeDoc', { id: page.id, text: `My notes\n\n${bodyOf(page)}\n\n## Ideas\n\nTry naps.` }, space.human(space.owner))
    await space.domain.act('createDbRow', { docId: first!.nodesDbDocId, rowId: 'mine', title: 'My row' }, space.human(space.owner))
    act.mockClear()
    const next = await mirror.syncCampaign(snapshot(first!, [node('a', 'Frame'), node('c', 'Long nights', { status: 'running', score: 0.7 })], []))
    expect(next).toEqual(first)
    expect(act.mock.calls.map(call => call[0])).toEqual(['writeDoc', 'createDbRow', 'deleteDbRows', 'deleteDbRows'])
    const body = bodyOf(read('doc', first!.worldModelDocId))
    expect(body).toMatch(/^My notes\n/)
    expect(body).toContain('- **Long nights** — hypothesis, running, score 0.7')
    expect(body).not.toContain('Naps')
    expect(body).toContain('## Ideas\n\nTry naps.')
    expect(rowsOf(read('doc', first!.nodesDbDocId)).map(row => row['id'])).toEqual(['node-a', 'mine', 'node-c'])
    expect(rowsOf(read('doc', first!.edgesDbDocId))).toEqual([])

    act.mockClear()
    await mirror.syncCampaign(snapshot(first!, [node('a', 'Frame', { status: 'completed' }), node('c', 'Long nights', { status: 'running', score: 0.9 })], []))
    expect(act.mock.calls.map(call => call[0])).toEqual(['writeDoc', 'updateDbRow', 'updateDbRow'])
    expect(rowsOf(read('doc', first!.nodesDbDocId))[0]).toMatchObject({ status: 'done', values: { state: 'completed', kind: 'hypothesis' } })
  })

  it('makes no new copy of what a person removed and says so', async () => {
    const space = await host()
    const actor = space.agent('full')
    const mirror = createWorkspaceDomainMirror(() => space.domain, () => actor)
    const refs = (await mirror.syncCampaign(snapshot(fresh(space.space.id), [node('a', 'Frame')])))!
    await space.domain.act('deleteDoc', { id: refs.nodesDbDocId }, space.human(space.owner))
    await space.domain.act('writeDoc', { id: refs.worldModelDocId, text: 'Only my text.' }, space.human(space.owner))
    const after = await mirror.syncCampaign(snapshot(refs, [node('a', 'Frame'), node('b', 'Naps')]))
    expect(after).toEqual({ ...refs, failures: [
      { part: 'worldModel', status: 'removed', reason: 'doc.section-not-found' }, { part: 'nodes', status: 'removed', reason: 'doc.not-found' },
    ] })
    expect(space.domain.get('doc', EntityId(refs.worldModelDocId), actor)?.['body']).toBe('Only my text.')
  })

  it('does not repeat a call that waits for an approval or failed', async () => {
    const space = await host()
    const actor = space.agent('full')
    const mirror = createWorkspaceDomainMirror(() => space.domain, () => actor)
    const act = vi.spyOn(space.domain, 'act')
      .mockResolvedValueOnce({ ok: false, status: 'pending', reason: { key: 'approval.needed' }, itemId: 'item-1' as never })
      .mockRejectedValueOnce(new Error('disk full'))
    const nodes = [node('a', 'Frame')]
    const first = (await mirror.syncCampaign(snapshot(fresh(space.space.id), nodes)))!
    expect(first.failures).toMatchObject([
      { part: 'project', status: 'pending', reason: 'approval.needed' }, { part: 'worldModel', status: 'error', reason: 'disk full' },
    ])
    act.mockClear()
    expect(await mirror.syncCampaign(snapshot(first, nodes))).toEqual(first)
    expect(act).not.toHaveBeenCalled()
    // The page's text is another call after the next change, so the page is made then.
    const next = (await mirror.syncCampaign(snapshot(first, [...nodes, node('b', 'Naps')])))!
    expect(next.failures?.map(failure => failure.part)).toEqual(['project'])
    expect(next.worldModelDocId).not.toMatch(/^pending:/)
  })

  it('names a refused call and a missing Space service instead of inventing ids', async () => {
    const space = await host()
    const guest: WorkspaceActor = space.human(space.guest)
    const refused = await createWorkspaceDomainMirror(() => space.domain, () => guest).syncCampaign(snapshot(fresh(space.space.id), [node('a', 'Frame')]))
    expect(refused).toMatchObject(fresh(space.space.id))
    expect(refused?.failures?.map(failure => failure.part)).toEqual(['project', 'worldModel', 'nodes', 'edges'])
    const gone = await createWorkspaceDomainMirror(() => undefined, () => guest).syncCampaign(snapshot(fresh(space.space.id), []))
    expect(gone).toEqual({ ...fresh(space.space.id), failures: [{ part: 'space', status: 'unavailable', reason: 'space.unavailable' }] })
  })

  it('lets an agent start a campaign, add a hypothesis and see both in its Space', async () => {
    const space = await host()
    await space.ctx.plugin(createResearchLoopPlugin({}), Config({}))
    const tool = createCampaignTool({
      service: space.ctx.researchLoop,
      actorOf: () => Promise.resolve({ kind: 'session', id: EvidenceActorId(TEST_SESSION) }),
      memberRefOf: () => Promise.reject(new Error('not used')),
      cwdOf: () => '/',
      spaceOf: agent => space.ctx.get('executionEnvelope')?.resolve({ agent }).actor,
    })
    const agent = { id: TEST_SESSION, session: { id: TEST_SESSION, header: {}, snapshotEvents: () => [] } } as never as Agent
    const call = (args: object) => tool.execute(args, { agent } as never) as Promise<{
      readonly campaignId: string
      readonly result: Readonly<Record<string, string>>
    }>
    await expect(call({ action: 'create', title: 'Naps' })).rejects.toThrow('create requires title and question')
    const created = await call({ action: 'create', title: 'Naps', question: 'Do naps help?', criteria: ['p < 0.05'] })
    const projectId = created.result['projectId']!
    expect(space.domain.get('project', EntityId(projectId), space.human(space.owner))).toMatchObject({ name: 'Naps' })
    // In a person's own session, the Space is written in that person's name.
    expect(space.ctx.researchLoop.getCampaign(CampaignId(created.campaignId))?.campaign.spaceMirror).toMatchObject({
      projectId, actor: { kind: 'human', id: space.owner },
    })

    await expect(call({ action: 'transition', campaignId: created.campaignId, operator: 'add_node', title: 'x' })).rejects.toThrow('add_node requires kind and title')
    const added = await call({
      action: 'transition', campaignId: created.campaignId, operator: 'add_node', kind: 'hypothesis', title: 'Short naps suffice',
      nodeId: created.result['activeFrameNodeId'],
    })
    const table = space.domain.query('doc', {}, space.human(space.owner)).items.find(item => item['title'] === 'Naps — Steps')
    expect(rowsOf(table)).toMatchObject([{ title: 'Frame: Naps' }, { id: added.result['nodeId'], title: 'Short naps suffice' }])
  })
})
