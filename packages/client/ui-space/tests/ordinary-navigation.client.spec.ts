/** Ordinary browsing preserves verification evidence while excluding its system hierarchy. */
import { afterEach, expect, it } from 'vitest'
import { ordinaryNavigationPages } from '../src/client/ordinary-navigation.ts'
import { api } from './space-api.ts'

const disposers: (() => Promise<void>)[] = []
afterEach(async () => { for (const dispose of disposers.splice(0).reverse()) await dispose() })

it('excludes classified verification tasks and their report subtree without matching titles or moving pages', async () => {
  const host = await api(); disposers.push(host.dispose)
  const space = await host.space.createSpace('Navigation')
  const project = await host.space.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'ordinary-project',
    action: 'create', project: { title: 'Project' } })
  const verifier = await host.space.createPage({ spaceId: space.id, kind: 'task', title: 'Milestone verification',
    bodyKind: 'prose', mediaType: 'text/plain' })
  await host.space.relateTask({ taskPageId: verifier.page.id, actorId: 'owner', requestId: 'classify-verifier-project',
    expectedRevision: 0, projectIds: [project.projectId], primaryProjectId: project.projectId })
  await host.space.markVerificationTask(verifier.page.id, { projectId: project.projectId, projectRunId: 'retained-project-run',
    kind: 'milestone', milestoneId: 'm1' })
  const report = await host.space.createPage({ spaceId: space.id, parentId: verifier.page.id,
    kind: 'content', title: 'Verification report', bodyKind: 'prose', mediaType: 'text/plain' })
  const appendix = await host.space.createPage({ spaceId: space.id, parentId: report.page.id,
    kind: 'content', title: 'Evidence appendix', bodyKind: 'prose', mediaType: 'text/plain' })
  const ordinary = await host.space.createPage({ spaceId: space.id, kind: 'content', title: 'Milestone verification',
    bodyKind: 'prose', mediaType: 'text/plain' })
  const snapshot = host.space.snapshot(space.id, 'owner'), before = structuredClone(snapshot.pages)
  const visible = ordinaryNavigationPages({ pages: snapshot.pages, taskMeta: snapshot.taskMeta })
  expect(visible.some(page => page.id === ordinary.page.id)).toBe(true)
  for (const id of [verifier.page.id, report.page.id, appendix.page.id]) {
    expect(visible.some(page => page.id === id)).toBe(false)
    expect(host.space.getPage(id)?.id).toBe(id)
  }
  expect(snapshot.pages).toEqual(before)
  expect(host.space.getPage(report.page.id)?.parentId).toBe(verifier.page.id)
})

it('honors the host navigation projection even when a readable report has an unreadable verification ancestor', async () => {
  const host = await api(); disposers.push(host.dispose)
  const space = await host.space.createSpace('Filtered navigation')
  const ordinary = await host.space.createPage({ spaceId: space.id, kind: 'content', title: 'Ordinary content',
    bodyKind: 'prose', mediaType: 'text/plain' })
  const hiddenParentReport = await host.space.createPage({ spaceId: space.id, kind: 'content', title: 'System report',
    bodyKind: 'prose', mediaType: 'text/plain' })
  const snapshot = host.space.snapshot(space.id, 'owner')
  const projected = { ...snapshot, navigationPageIds: [ordinary.page.id], taskMeta: [] }
  expect(ordinaryNavigationPages(projected).map(page => page.id)).toEqual([ordinary.page.id])
  expect(snapshot.pages.some(page => page.id === hiddenParentReport.page.id)).toBe(true)
  expect(ordinaryNavigationPages(undefined)).toEqual([])
})

it('never lists the internal records behind agent personas', () => {
  const page = (id: string, organizationRole: string | null) => ({ id, kind: 'organization', organizationRole, lifecycle: 'active' })
  const pages = [page('persona', 'index'), page('folder', 'folder')] as never
  expect(ordinaryNavigationPages({ pages, taskMeta: [] }).map(item => item.id)).toEqual(['folder'])
})
