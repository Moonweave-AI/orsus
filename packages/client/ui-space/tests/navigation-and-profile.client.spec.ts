// @vitest-environment jsdom
/** Space switcher distinct navigation actions and removal of synthetic @acme.dev profiles. */

import { expect, vi } from 'vitest'
import { createClientTest, webApp } from '@moonweaveai/cantilune-client-test-runtime/src/assembly/index.ts'
import type { SpaceSnapshot } from '@moonweaveai/cantilune-api-space-controller/types'
import { spaceRecord } from '@moonweaveai/cantilune-space/src/spec.ts'
import type { SpaceLocalOwnerBinding } from '../src/client/member-peer.ts'

const test = createClientTest({ roster: webApp.closure(['@moonweaveai/cantilune-client-ui-space']) })

test('does not synthesize fake @acme.dev profile for local-owner and opens adopted member page on invite navigation', async ({ mock, start }) => {
  const at = '2026-01-01T00:00:00.000Z'
  const space = { id: 'space-1', ...spaceRecord.parse({
    title: 'Personal', archived: false, mountWorkspaceId: null, createdAt: at, updatedAt: at,
  }) }
  const snapshot: SpaceSnapshot = {
    space, projects: [], structuredPlans: [], taskRelations: [], pages: [], revisions: [], agents: [], comments: [],
    references: [], grants: [],
    members: [{
      spaceId: space.id, principalId: 'local-owner-space-1', role: 'owner', status: 'active',
      responsibility: '', roleDescription: '', collaboratorIds: [], addedAt: at, addedBy: null, removedAt: null,
    }],
    progress: { accepted: 0, planned: 0, ratio: null },
    buckets: { start: 0, active: 0, review: 0, done: 0 }, receipts: [], runs: [], acceptances: [], workSets: [],
    citations: [], databases: [], views: [], propertyValues: [], planItems: [], credentials: [], pageMeta: [],
    taskMeta: [], planProgress: null, mounts: [],
    principals: [{ id: 'local-owner-space-1', kind: 'local-user', displayName: 'Alice', accountId: null, createdAt: at }],
    previews: [], conflicts: [], projection: null,
    commentablePageIds: [], creatableParentPageIds: [], canCreateRoot: true, recentVisits: [], cursors: [], triggers: [],
    dependencies: [], checkReports: [], notices: [], blockStyles: [], assignments: [], audits: [],
  }
  mock.load({ unary: {
    'space/listSpaces': { ok: true, value: { spaces: [space] } },
    'space/watchMount': { ok: true, value: { changed: 0 } },
    'space/snapshot': { ok: true, value: snapshot },
    'space/bindings': { ok: true, value: { bindings: [], managedSessionIds: [] } },
  } })
  const { ctx } = await start()
  const lease = new AbortController()
  const selectSpace = vi.fn(async () => {})
  const binding: SpaceLocalOwnerBinding = {
    getSnapshot: id => id === space.id && !lease.signal.aborted ? lease.signal : undefined,
    getPrincipalId: id => id === space.id ? 'local-owner-space-1' : undefined,
    selectSpace,
    subscribe: () => () => {},
  }
  ctx.provide('spaceLocalOwnerBinding', binding)

  // Local owner without a real email credential must expose display name but NEVER synthesize @acme.dev or verified: true.
  await expect.poll(() => ctx.uiSpaceAccountName.getSnapshot()).toBe('Alice')
  expect(ctx.uiSpaceAccountProfile.getSnapshot()).toBeNull()

  // Adopted member page (People panel) takes precedence when navigating to `members` from switcher / setup.
  const openAdoptedPeople = vi.fn()
  const releaseAdopt = ctx.uiSpaceMembers.adoptPage(openAdoptedPeople)
  try {
    const switcherSlot = ctx.slots.entries('sidebar.space.switcher')[0]
    expect(switcherSlot).toBeDefined()
    const injected = switcherSlot!.inject!() as { navigate: (destination: 'create' | 'members' | 'settings' | 'all') => void }

    const panelBefore = ctx.layout.panelInfo.getSnapshot().activePanelId
    injected.navigate('members')
    expect(openAdoptedPeople).toHaveBeenCalledOnce()
    // Must not overwrite back to 'spaces' after the adopted member page opens.
    expect(ctx.layout.panelInfo.getSnapshot().activePanelId).toBe(panelBefore)

    injected.navigate('create')
    expect(ctx.layout.panelInfo.getSnapshot().activePanelId).toBe('spaces')

    injected.navigate('settings')
    expect(ctx.layout.panelInfo.getSnapshot().activePanelId).toBe('spaces')

    injected.navigate('all')
    expect(ctx.layout.panelInfo.getSnapshot().activePanelId).toBe('spaces')
  } finally {
    releaseAdopt()
  }
}, 120_000)
