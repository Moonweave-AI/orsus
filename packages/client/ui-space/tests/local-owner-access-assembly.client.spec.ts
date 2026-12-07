// @vitest-environment jsdom
/** The mounted Space client opens member access from an optional local owner binding. */
import { expect } from 'vitest'
import { createClientTest, webApp } from '@moonweaveai/cantilune-client-test-runtime/src/assembly/index.ts'
import type { SpaceSnapshot } from '@moonweaveai/cantilune-api-space-controller/types'
import { spaceRecord } from '@moonweaveai/cantilune-space/src/spec.ts'
import type { SpaceLocalOwnerBinding } from '../src/client/member-peer.ts'

const test = createClientTest({ roster: webApp.closure(['@moonweaveai/cantilune-client-ui-space']) })

test('grants member access while the selected Space matches the local owner lease', async ({ mock, start }) => {
  const at = '2026-01-01T00:00:00.000Z'
  const space = { id: 'space-1', ...spaceRecord.parse({ title: 'Locally bound Space', archived: false,
    mountWorkspaceId: null, createdAt: at, updatedAt: at }) }
  const snapshot: SpaceSnapshot = {
    space, projects: [], structuredPlans: [], taskRelations: [], pages: [], revisions: [], agents: [], comments: [],
    references: [], grants: [], members: [], progress: { accepted: 0, planned: 0, ratio: null },
    buckets: { start: 0, active: 0, review: 0, done: 0 }, receipts: [], runs: [], acceptances: [], workSets: [],
    citations: [], databases: [], views: [], propertyValues: [], planItems: [], credentials: [], pageMeta: [],
    taskMeta: [], planProgress: null, mounts: [], principals: [], previews: [], conflicts: [], projection: null,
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
  expect(ctx.uiSpaceMemberAccess.getSnapshot().signal).toBeUndefined()
  const lease = new AbortController()
  const listeners = new Set<() => void>()
  const binding: SpaceLocalOwnerBinding = {
    getSnapshot: spaceId => lease.signal.aborted || spaceId !== space.id ? undefined : lease.signal,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
  const unprovide = ctx.provide('spaceLocalOwnerBinding', binding)
  await expect.poll(() => ctx.uiSpaceMemberAccess.getSnapshot().signal?.aborted).toBe(false)
  lease.abort()
  for (const listener of listeners) listener()
  expect(ctx.uiSpaceMemberAccess.getSnapshot().signal).toBeUndefined()
  unprovide()
  await expect.poll(() => listeners.size).toBe(0)
}, 120_000)
