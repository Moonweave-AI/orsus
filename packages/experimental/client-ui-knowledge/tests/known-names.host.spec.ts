/** Remembered names take the type of the member, agent, project, task, page, or app that carries the same name. */
import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/orsus-brand'
import type { VerifiedSpaceMember } from '@moonweaveai/orsus-experimental-space-peer-auth'
import { expect, it, vi } from 'vitest'
import { knownNameTypes } from '../src/known-names.ts'

function setup() {
  const ctx = new Context()
  const readablePages = vi.fn(() => ['plan', 'todo', 'persona'])
  const pages = [
    { id: 'plan', title: 'Launch plan', kind: 'content', lifecycle: 'active' },
    { id: 'secret', title: 'Salary list', kind: 'content', lifecycle: 'active' },
    { id: 'old', title: 'Old plan', kind: 'content', lifecycle: 'trashed' },
    { id: 'todo', title: 'Order badges', kind: 'task', lifecycle: 'active' },
    { id: 'persona', title: 'Scout', kind: 'content', lifecycle: 'active' },
  ]
  ctx.provide('spaceRegistry', {
    listMembers: () => [{ principalId: 'chika', status: 'active' }, { principalId: 'left', status: 'removed' }],
    getPrincipal: (id: string) => ({ displayName: id === 'chika' ? 'Chika' : 'Former member' }),
    getPage: (id: string) => pages.find(page => page.id === id),
    listProjects: () => [{ title: 'Website' }],
    listPages: () => pages,
    ordinaryNavigationPageIds: readablePages,
  } as never)
  ctx.provide('residents', {
    list: () => [
      { state: 'active', name: 'resident-1', charter: { personaPage: { spaceId: 's1', pageId: 'persona' } } },
      { state: 'active', name: 'Foreign agent', charter: { personaPage: { spaceId: 's2', pageId: 'none' } } },
    ],
  } as never)
  return { ctx, readablePages }
}
const member = { spaceId: brandString<VerifiedSpaceMember['spaceId']>('s1'), principalId: brandString<VerifiedSpaceMember['principalId']>('chika') }
const types = (ctx: Context, names: readonly string[]) => Object.fromEntries(knownNameTypes(ctx, member, new Set(names)))

it('uses what the member may see and leaves every other name alone', () => {
  const { ctx } = setup()
  expect(types(ctx, [
    'chika', 'former member', 'scout', 'foreign agent', 'website', 'launch plan', 'salary list', 'old plan', 'order badges', 'refund rules',
  ])).toEqual({ chika: 'person', scout: 'agent', website: 'project', 'launch plan': 'document', 'order badges': 'task' })
})

it('reads projects, tasks and apps from the services that are present, and a project wins over a page of the same name', () => {
  const { ctx } = setup()
  const rows: Record<string, readonly object[]> = {
    project: [{ id: 'p1', name: 'Launch plan' }, { id: 'p2', name: 'Closed', status: 'archived' }],
    task: [{ id: 't1', title: 'Fix login' }],
  }
  ctx.provide('workspaceDomain', { listKinds: () => Object.keys(rows), query: (kind: string) => ({ items: rows[kind], nextCursor: null }) } as never)
  ctx.provide('integrations', { apps: () => [{ name: 'Vikunja' }], catalogue: () => [{ name: 'Grafana' }] } as never)
  expect(types(ctx, ['launch plan', 'closed', 'fix login', 'vikunja', 'grafana']))
    .toEqual({ 'launch plan': 'project', 'fix login': 'task', vikunja: 'technology', grafana: 'technology' })
})

it('checks no page permissions when no page carries a wanted name', () => {
  const { ctx, readablePages } = setup()
  expect(types(ctx, ['refund rules'])).toEqual({})
  expect(types(ctx, [])).toEqual({})
  expect(readablePages).not.toHaveBeenCalled()
})
