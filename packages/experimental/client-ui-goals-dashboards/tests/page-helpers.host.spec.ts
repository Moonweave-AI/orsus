/** Rule binding choices, binding drafts, the dashboard header path, and the local-Space mount retry. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import { compileDraft, parseDraft } from '../src/automations/compile.ts'
import { readDirectory } from '../src/automations/directory.ts'
import { editBinding } from '../src/automations/edit.ts'
import { dashboardBreadcrumbs } from '../src/dashboards/breadcrumbs.ts'
import { summaryFacts } from '../src/dashboards/summary-facts.ts'
import { bindLocalSpace } from '../src/local-space.ts'
import type { EditorDraft } from '../src/automations/types.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

function context(): Context {
  const ctx = new Context()
  roots.push(ctx)
  return ctx
}

const draft: EditorDraft = {
  name: 'Rule', scopePage: 'page-1', enabled: true, approveExternal: false, triggerKind: 'record.created', triggerFields: {},
  combiner: 'all', conditions: [], conditionsLocked: false,
  actions: [{ kind: 'set-property', fields: { propertyId: 'status', value: 'done' } }],
}
const limits = { maxActions: 2, maxConditions: 1, maxFieldChars: 500 }

describe('rule binding', () => {
  it.each(['team', 'channel'] as const)('keeps a %s binding through parsing and compilation', (kind) => {
    const binding = { kind, id: 'one' }
    expect(parseDraft({ ...draft, binding })).toEqual({ ...draft, binding })
    expect(compileDraft({ ...draft, binding }, limits)).toMatchObject({ binding })
  })

  it.each([
    ['not an object', 'team'],
    ['an unknown kind', { kind: 'dm', id: 'one' }],
    ['a missing id', { kind: 'team' }],
    ['a blank id', { kind: 'team', id: ' ' }],
    ['an oversized id', { kind: 'channel', id: 'x'.repeat(501) }],
  ])('rejects a draft whose binding is %s', (_label, binding) => {
    expect(parseDraft({ ...draft, binding })).toBeUndefined()
  })

  it('sets and removes the binding of a draft', () => {
    const bound = editBinding(draft, { kind: 'team', id: 'one' })
    expect(bound.binding).toEqual({ kind: 'team', id: 'one' })
    expect(editBinding(bound, undefined)).toEqual(draft)
  })
})

describe('directory', () => {
  const member = { principalId: 'me' } as VerifiedSpaceMember

  function resident(id: string, patch: { state?: string; spaceId?: string; pageId?: string } = {}) {
    return {
      id, name: `Agent ${id}`, state: patch.state ?? 'active',
      charter: { personaPage: { spaceId: patch.spaceId ?? 'space-1', pageId: patch.pageId ?? 'open' } },
    }
  }

  it('offers nothing when no organization service is composed', () => {
    expect(readDirectory(context(), 'space-1', member)).toEqual({})
  })

  it('offers readable current agents, teams, and the Space channels the member belongs to', () => {
    const ctx = context()
    ctx.provide('spaceRegistry', {
      getPage: (id: string) => ({ id, spaceId: 'space-1', lifecycle: 'active', title: id }),
      assertPageAction: (pageId: string) => {
        if (pageId === 'secret') throw Object.assign(new Error('no'), { name: 'SpaceStateError', code: 'page/forbidden' })
      },
    } as never)
    ctx.provide('residents', {
      list: () => [resident('a'), resident('old', { state: 'archived' }), resident('far', { spaceId: 'space-2' }),
        resident('hidden', { pageId: 'secret' })],
    } as never)
    ctx.provide('org', { circles: () => [{ id: 'c1', name: 'Core' }] } as never)
    const channels = vi.fn(() => [
      { id: 'dm', scope: { kind: 'dm', ref: 'x' } },
      { id: 'other', scope: { kind: 'space', ref: 'space-2' } },
      { id: 'general', scope: { kind: 'space', ref: 'space-1' } },
      { id: 'topic', topic: 'Launch', scope: { kind: 'project', ref: 'p1' } },
    ])
    ctx.provide('spaceChat', { channels } as never)
    expect(readDirectory(ctx, 'space-1', member)).toEqual({
      executors: [{ id: 'a', name: 'Agent a' }],
      teams: [{ id: 'c1', name: 'Core' }],
      channels: [{ id: 'general', name: 'space-1' }, { id: 'topic', name: 'Launch' }],
    })
    expect(channels).toHaveBeenCalledWith({ kind: 'human', principal: 'me' })
  })
})

describe('dashboard header path', () => {
  it('names the open dashboard until its own disposer runs, and follows copy changes', () => {
    let panel = 'Dashboards'
    const path = dashboardBreadcrumbs(() => panel)
    const heard = vi.fn()
    const stop = path.source.subscribe(heard)
    const close = vi.fn()
    const first = path.showDetail({ id: 'a', label: 'First', close })
    expect(path.source.getSnapshot()).toEqual([
      { id: 'dashboards', label: 'Dashboards', select: close }, { id: 'dashboards:a', label: 'First' },
    ])
    const second = path.showDetail({ id: 'b', label: 'Second', close })
    first()
    expect(path.source.getSnapshot()[1]?.label).toBe('Second')
    panel = 'Boards'
    path.refresh()
    expect(path.source.getSnapshot()[0]?.label).toBe('Boards')
    second()
    expect(path.source.getSnapshot()).toEqual([{ id: 'dashboards', label: 'Boards' }])
    expect(heard).toHaveBeenCalledTimes(4)
    stop()
    path.refresh()
    expect(heard).toHaveBeenCalledTimes(4)
  })
})

describe('a local Space bound after startup', () => {
  it('refuses a Host that accepts remote authorities', async () => {
    const ctx = context()
    ctx.provide('connection', { allowsRemoteAuthorities: true } as never)
    ctx.provide('localOrganizationSpace', { readOwner: () => undefined } as never)
    const mount = vi.fn(async () => {})
    await expect(bindLocalSpace(ctx, mount)).rejects.toThrow('loopback-only Host')
    expect(mount).not.toHaveBeenCalled()
  })

  it('logs a failed mount and mounts again on the next membership change', async () => {
    const ctx = context()
    const bound: { owner?: { spaceId: string } } = {}
    const logged = vi.fn()
    ctx.provide('connection', { allowsRemoteAuthorities: false } as never)
    ctx.provide('localOrganizationSpace', { readOwner: () => bound.owner } as never)
    const failure = new Error('storage unavailable')
    const mount = vi.fn<(scope: Context) => Promise<void>>(async () => {})
    mount.mockImplementationOnce(async (scope: Context) => {
      vi.spyOn(scope.logger, 'error').mockImplementation(logged)
      throw failure
    })
    await bindLocalSpace(ctx, mount)
    expect(mount).not.toHaveBeenCalled()
    bound.owner = { spaceId: 'space-1' }
    ctx.emit('space/changed', { spaceId: 'space-1', reason: 'member' })
    await vi.waitFor(() => { expect(logged).toHaveBeenCalledWith(failure) })
    ctx.emit('space/changed', { spaceId: 'space-1', reason: 'member' })
    await vi.waitFor(() => { expect(mount).toHaveBeenCalledTimes(2) })
  })
})

describe('summary draft facts', () => {
  it('names the task status beside each task-status chart value', () => {
    expect(summaryFacts([{
      id: 'p', title: 'Shares', kind: 'pie', source: 'task-status', status: 'ok', truncated: false,
      points: [{ label: 'done', value: 2 }],
    }])).toEqual([{ title: 'Shares', kind: 'pie', values: { values: [{ status: 'done', count: 2 }], truncated: false } }])
  })
})
