// @vitest-environment jsdom
/** Space switcher distinct navigation actions and removal of synthetic @acme.dev profiles. */

import { expect, vi } from 'vitest'
import { createClientTest, webApp } from '@moonweaveai/orsus-client-test-runtime/src/assembly/index.ts'
import type { SpaceSnapshot } from '@moonweaveai/orsus-api-space-controller/types'
import { spaceRecord } from '@moonweaveai/orsus-space/src/spec.ts'
import type { SpaceLocalOwnerBinding } from '../src/client/member-peer.ts'

const test = createClientTest({ roster: webApp.closure(['@moonweaveai/orsus-client-ui-space']) })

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
  let presentation: object = {}
  const bindingListeners = new Set<() => void>()
  const notifyBinding = () => { for (const listener of bindingListeners) listener() }
  const binding: SpaceLocalOwnerBinding = {
    getSnapshot: id => id === space.id && !lease.signal.aborted ? lease.signal : undefined,
    getPresentation: id => id === space.id ? presentation : undefined,
    getPrincipalId: id => id === space.id ? 'local-owner-space-1' : undefined,
    selectSpace,
    subscribe: (listener) => { bindingListeners.add(listener); return () => { bindingListeners.delete(listener) } },
  }
  ctx.provide('spaceLocalOwnerBinding', binding)

  // Local owner without a real email credential must expose display name but NEVER synthesize @acme.dev or verified: true.
  await expect.poll(() => ctx.uiSpaceAccountName.getSnapshot()).toBe('Alice')
  expect(ctx.uiSpaceAccountProfile.getSnapshot()).toBeNull()

  // Adopted member page (People panel) takes precedence when navigating to `members-invite` from switcher / setup.
  const openAdoptedPeople = vi.fn()
  const releaseAdopt = ctx.uiSpaceMembers.adoptPage(openAdoptedPeople)
  try {
    const switcherSlot = ctx.slots.entries('sidebar.space.switcher')[0]
    expect(switcherSlot).toBeDefined()
    const injected = switcherSlot!.inject!() as { navigate: (destination: 'create' | 'members-invite' | 'settings' | 'all') => void }

    const panelBefore = ctx.layout.panelInfo.getSnapshot().activePanelId
    injected.navigate('members-invite')
    expect(openAdoptedPeople.mock.calls).toEqual([[true]])
    // Must not overwrite back to 'spaces' after the adopted member page opens.
    expect(ctx.layout.panelInfo.getSnapshot().activePanelId).toBe(panelBefore)

    ctx.uiSpaceNavigateSetup('members-invite')
    ctx.uiSpaceNavigateSetup('members')
    expect(openAdoptedPeople.mock.calls).toEqual([[true], [true], [false]])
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

  // The name stays while the connection is down and goes when the Host binds another owner.
  lease.abort()
  notifyBinding()
  expect(ctx.uiSpaceMemberAccess.getSnapshot().signal).toBeUndefined()
  expect(ctx.uiSpaceAccountName.getSnapshot()).toBe('Alice')
  presentation = {}
  notifyBinding()
  expect(ctx.uiSpaceAccountName.getSnapshot()).toBeNull()
}, 120_000)
