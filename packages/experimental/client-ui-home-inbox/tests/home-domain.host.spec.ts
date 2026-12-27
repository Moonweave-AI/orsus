/** Host tests for the `home` kind: the per-member aggregate, its count rules, and the Home actions. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { localDayOf } from '@moonweaveai/orsus-util-time'
import { SpaceStateError } from '@moonweaveai/orsus-space'
import * as hostEntry from '../src/index.ts'
import { waitingItems } from '../src/home/domain.ts'
import { applied, boot, item, NOW, patchSnapshot } from './home-domain.support.host.ts'

afterEach(() => { vi.useRealTimers() })

const HOUR = 3_600_000

describe('presence reports', () => {
  it('passes a member report to the interrupt gate without an activity row', async () => {
    const h = await boot()
    const report = vi.fn(() => ({ state: 'focus', idleSeconds: 3 }))
    expect(applied(await h.act('reportPresence', { state: 'active' }, h.human(h.owner))).value).toEqual({ recorded: false })
    h.ctx.provide('intervention', { reportPresence: report } as never)
    const sent = { state: 'busy', idleSeconds: 3, typing: true, source: 'electron-power-monitor' }
    expect(applied(await h.act('reportPresence', sent, h.human(h.owner))).value).toEqual({ state: 'focus', idleSeconds: 3 })
    expect(report).toHaveBeenCalledWith({ human: h.owner, state: 'focus', idleSeconds: 3, typing: true, source: 'electron' })
    expect(h.domain.activity({ limit: 10 }, h.human(h.owner)).items).toEqual([])
    expect((await h.act('reportPresence', { state: 'active' }, h.agent('scout'))).ok).toBe(false)
  })
})

describe('aggregate entity', () => {
  it('serves one entity to a member, none to a stranger or an agent, and none by a foreign id', async () => {
    const h = await boot()
    const mine = h.home(h.human(h.owner))
    expect(mine).toMatchObject({ id: h.owner, viewerName: 'Ada', needsCount: 0, running: 0, needs: [], today: [], later: [] })
    expect(h.home(h.agent('scout'))).toBeUndefined()
    expect(h.home(h.human('stranger'))).toBeUndefined()
    expect(h.domain.get('home', h.member as never, h.human(h.owner))).toBeUndefined()
    expect(h.domain.query('home', {}, h.human(h.owner)).items).toHaveLength(1)
    expect(h.domain.query('home', {}, h.agent('scout')).items).toEqual([])
  })

  it('keeps the revision until the content changes', async () => {
    const h = await boot()
    const first = h.home(h.human(h.owner))
    expect(h.home(h.human(h.owner))?.rev).toBe(first?.rev)
    h.inbox.items.push(item('a', h.owner, { kind: 'proposal' }))
    expect(h.home(h.human(h.owner))?.rev).toBeGreaterThan(first?.rev ?? 0)
  })

  it('counts and lists the open, unsnoozed requests that need more than an acknowledgement', async () => {
    const h = await boot()
    h.inbox.items.push(
      item('old', h.owner, { kind: 'proposal', createdAt: NOW.getTime() - 5000 }),
      item('new', h.owner, { kind: 'question', createdAt: NOW.getTime() - 1000 }),
      item('note', h.owner, { kind: 'mention' }),
      item('brief', h.owner, { kind: 'brief' }),
      item('later', h.owner, { kind: 'draft', snoozedFor: [{ principal: h.owner, until: NOW.getTime() + HOUR }] }),
      item('theirs', h.member, { kind: 'proposal' }),
    )
    const home = h.home(h.human(h.owner))
    expect(home?.needsCount).toBe(2)
    expect(home?.needs.map(row => row.id)).toEqual(['new', 'old'])
    expect(home?.needs[0]).toMatchObject({ kind: 'question', from: { kind: 'agent', name: 'Scout' }, snoozable: true })
    expect(home?.needs[1]).toMatchObject({ kind: 'decision', snoozable: true })
  })

  it('names a human requester and leaves an unknown agent without a name', async () => {
    const h = await boot()
    h.inbox.items.push(
      item('person', h.owner, { kind: 'question', from: { kind: 'human', principal: h.member } as never }),
      item('ghost', h.owner, { kind: 'question', from: { kind: 'agent', resident: 'ghost' } as never }),
    )
    const names = h.home(h.human(h.owner))?.needs.map(row => row.from.name).toSorted()
    expect(names).toEqual(['', 'Bo'])
  })

  it('hands on the words of a title that Orsus wrote, also for the plain approval of a tool', async () => {
    const h = await boot()
    const input = 'x'.repeat(1_000)
    h.inbox.items.push(
      item('auto', h.owner, {
        kind: 'approval', createdAt: 1, title: 'English', wording: {
          title: { key: 'automation.mcp-call', params: { name: 'Report' } },
          body: { key: 'automation.mcp-call.body', params: { tool: 'send', server: 'mail', input } },
        },
      }),
      item('tool', h.owner, {
        kind: 'approval', createdAt: 2, title: 'Approve bash', body: "Tool 'bash' needs approval.",
        toolCall: { sessionId: 's', callId: 'c', toolName: 'bash' } as never,
      }),
    )
    const needs = new Map(h.home(h.human(h.owner))?.needs.map(row => [row.id, row.wording]))
    expect(needs.get('auto')).toEqual({
      title: { key: 'automation.mcp-call', params: { name: 'Report' } },
      body: { key: 'automation.mcp-call.body', params: { tool: 'send', server: 'mail', input: input.slice(0, 280) } },
    })
    expect(needs.get('tool')).toEqual({
      title: { key: 'tool.approve', params: { tool: 'bash' } }, body: { key: 'tool.approve.body', params: { tool: 'bash' } },
    })
  })

  it('limits the listed requests and reads the inbox page by page', async () => {
    const h = await boot({ awaitingLimit: 2 })
    for (let index = 0; index < 205; index++) h.inbox.items.push(item(`i${index}`, h.owner, { kind: 'question' }))
    const home = h.home(h.human(h.owner))
    expect(home?.needsCount).toBe(205)
    expect(home?.needs).toHaveLength(2)
  })

  it('lists runtime approvals and questions, and leaves out updates, handled, snoozed, and lifecycle items', () => {
    const now = NOW.getTime()
    const row = (id: string, kind: string, patch: Record<string, unknown> = {}) =>
      ({ id, kind, agent: 'scout', title: id, status: 'open', at: now - 100, ...patch })
    const rows = [
      row('approval', 'approval', { at: now - 300 }),
      row('question', 'question', { at: now - 200 }),
      row('failure', 'failure'),
      row('update', 'info'),
      row('mention', 'mention'),
      row('closed', 'decision', { status: 'allowed' }),
      row('dismissed', 'decision', { dismissed: true }),
      row('deferred', 'decision', { later: true }),
      row('lifecycle', 'decision', { section: 'resident-lifecycle' }),
    ]
    expect(waitingItems(rows, now).map(item => item.id)).toEqual(['failure', 'question', 'approval'])
  })

  it('builds Today and Later from calendar blocks and tasks', async () => {
    const h = await boot()
    const todayDay = localDayOf(NOW.getTime())
    const nowHour = NOW.getHours() + NOW.getMinutes() / 60
    const block = (id: string, day: number, from: number, hours: number, principal = h.owner, spaceId = h.space.id, state?: string) => {
      h.blocks.push({ id, spaceId, who: principal, title: `Block ${id}`, day, from, to: from + hours, ...state === undefined ? {} : { state } })
    }
    block('00000000-0000-4000-8000-000000000001', todayDay, nowHour + 1, 1)
    block('00000000-0000-4000-8000-000000000002', todayDay, nowHour - 1, 3, h.owner, h.space.id, 'running')
    block('00000000-0000-4000-8000-000000000003', todayDay + 1, 9, 1)
    block('00000000-0000-4000-8000-000000000004', todayDay, nowHour + 1, 1, h.member)
    block('00000000-0000-4000-8000-000000000005', todayDay, nowHour + 1, 1, h.owner, 'other-space')
    const dueToday = applied<{ id: string }>(await h.act('capture', { title: 'Due today', due: new Date(NOW.getTime() + HOUR / 2).toISOString() }, h.human(h.owner))).value.id
    applied(await h.act('capture', { title: 'Due next week', due: new Date(NOW.getTime() + 7 * 24 * HOUR).toISOString() }, h.human(h.owner)))
    applied(await h.act('capture', { title: 'Undated' }, h.human(h.owner)))
    const overdue = applied<{ id: string }>(await h.act('capture', { title: 'Overdue', due: new Date(NOW.getTime() - 30 * HOUR).toISOString() }, h.human(h.owner))).value.id
    const home = h.home(h.human(h.owner))
    expect(home?.today.map(row => row.title)).toEqual(['Block 00000000-0000-4000-8000-000000000002', 'Block 00000000-0000-4000-8000-000000000001', 'Overdue', 'Due today'])
    expect(home?.today[0]).toMatchObject({ type: 'block', running: true, done: false })
    expect(home?.today[1]).toMatchObject({ running: false, done: false })
    expect(home?.today.find(row => row.id === dueToday)).toMatchObject({ type: 'task', who: { name: 'Ada', kind: 'human' } })
    expect(home?.today.find(row => row.id === dueToday)?.key).toMatch(/-\d+$/)
    expect(home?.today.find(row => row.id === overdue)?.dueAt).toBeLessThan(NOW.getTime())
    expect(home?.later.map(row => row.title)).toEqual(['Due next week'])
    expect(home?.openTitles.map(row => row.title).toSorted()).toEqual(['Due next week', 'Due today', 'Overdue', 'Undated'])
  })

  it('takes a block\u2019s running and done state from the record, not the clock', async () => {
    const h = await boot()
    const todayDay = localDayOf(NOW.getTime())
    const nowHour = NOW.getHours() + NOW.getMinutes() / 60
    h.blocks.push({
      id: '00000000-0000-4000-8000-000000000009', spaceId: h.space.id, who: h.owner, title: 'Done',
      day: todayDay, from: nowHour - 3, to: nowHour - 2, state: 'done',
    })
    const task = applied<{ id: string }>(await h.act('capture', { title: 'Agent job', assignee: { kind: 'agent', id: h.agentId } }, h.human(h.owner))).value.id
    patchSnapshot(h, real => ({ pages: real.pages.map(page => page.id === task ? { ...page, status: 'running' as const } : page) }))
    const home = h.home(h.human(h.owner))
    expect(home?.running).toBe(1)
    expect(home?.today.find(row => row.id === task)).toMatchObject({ running: true, who: { id: h.agentId, name: 'Scout', kind: 'agent' } })
    expect(home?.today.find(row => row.title === 'Done')?.done).toBe(true)
  })

  it('leaves a past block without a recorded state neither running nor done', async () => {
    const h = await boot()
    const todayDay = localDayOf(NOW.getTime())
    const nowHour = NOW.getHours() + NOW.getMinutes() / 60
    h.blocks.push({
      id: '00000000-0000-4000-8000-000000000010', spaceId: h.space.id, who: h.owner, title: 'Past',
      day: todayDay, from: nowHour - 3, to: nowHour - 2,
    })
    expect(h.home(h.human(h.owner))?.today[0]).toMatchObject({ running: false, done: false })
  })

  it('reports setup steps and capture choices', async () => {
    const h = await boot()
    const home = h.home(h.human(h.owner))
    expect(home?.onboarding.steps).toEqual([
      { id: 'agent', done: true }, { id: 'task', done: false }, { id: 'invite', done: true }, { id: 'project', done: true }, { id: 'folder', done: false },
    ])
    expect(home?.choices.projects).toEqual([{ id: h.project, title: 'Atlas' }])
    expect(home?.choices.people.map(row => row.name)).toEqual(['Ada', 'Bo'])
    expect(home?.choices.agents).toEqual([{ id: h.agentId, name: 'Scout' }])
    patchSnapshot(h, () => ({
      agents: [{ id: 'scout', name: 'Scout', status: 'active', mayOwnTasks: true }] as never,
      directoryAgents: [{ id: 'dir', name: 'Dir', status: 'active' }] as never,
    }))
    expect(h.home(h.human(h.owner))?.choices.agents).toEqual([{ id: 'dir', name: 'Dir' }, { id: 'scout', name: 'Scout', role: 'Analyst' }])
  })

  it('marks the folder step done once a linked folder is active', async () => {
    const h = await boot()
    patchSnapshot(h, () => ({ mounts: [{ id: 'm1', status: 'active' }, { id: 'm2', status: 'removed' }] as never }))
    expect(h.home(h.human(h.owner))?.onboarding.steps.find(step => step.id === 'folder')?.done).toBe(true)
  })

  it('lists runs that ended since the last visit', async () => {
    const h = await boot()
    const task = applied<{ id: string }>(await h.act('capture', { title: 'Report' }, h.human(h.owner))).value.id
    expect(h.home(h.human(h.owner))?.away).toBeUndefined()
    applied(await h.act('markAwaySeen', { at: NOW.getTime() - 5 * HOUR }, h.human(h.owner)))
    const run = (id: string, phase: string, ago: number | null, taskPageId = task) => ({
      id, taskPageId, phase, endedAt: ago === null ? null : new Date(NOW.getTime() - ago).toISOString(),
    })
    patchSnapshot(h, () => ({ runs: [
      run('r1', 'submitted', HOUR), run('r2', 'failed', 2 * HOUR), run('r3', 'submitted', 6 * HOUR), run('r4', 'running', null),
      run('r5', 'submitted', HOUR, 'unknown'),
    ] as never }))
    expect(h.home(h.human(h.owner))?.away).toEqual([
      { id: 'r1', title: 'Report', outcome: 'finished', endedAt: NOW.getTime() - HOUR },
      { id: 'r2', title: 'Report', outcome: 'failed', endedAt: NOW.getTime() - 2 * HOUR },
    ])
  })
})

describe('capture', () => {
  it('files a task in the reserved Inbox project and undoes it while unchanged', async () => {
    const h = await boot()
    const result = applied<{ id: string; projectId: string; revision: string }>(await h.act('capture', { title: '  Call the vendor ' }, h.human(h.owner)))
    expect(h.registry.getPage(result.value.id)).toMatchObject({ title: 'Call the vendor', kind: 'task' })
    expect(h.registry.getPage(result.value.projectId)?.title).toBe('Inbox')
    expect(await h.domain.undo(result.id, h.human(h.owner))).toMatchObject({ ok: true })
    expect(h.registry.getPage(result.value.id)?.lifecycle).toBe('trashed')
  })

  it('files in a project for a person or an agent with a due date', async () => {
    const h = await boot()
    const due = '2026-11-20T00:00:00.000Z'
    const toPerson = applied<{ id: string }>(await h.act('capture', { title: 'For Bo', projectId: h.project, assignee: { kind: 'person', id: h.member }, due }, h.human(h.owner)))
    expect(h.registry.getPage(toPerson.value.id)).toMatchObject({ dueAt: due })
    const toAgent = applied<{ id: string }>(await h.act('capture', { title: 'For Scout', projectId: h.project, assignee: { kind: 'agent', id: h.agentId } }, h.human(h.owner)))
    expect(h.registry.getPage(toAgent.value.id)).toMatchObject({ assigneeAgentId: h.agentId })
    const inboxAgent = applied<{ id: string }>(await h.act('capture', { title: 'Inbox agent', assignee: { kind: 'agent', id: h.agentId } }, h.human(h.owner)))
    expect(h.registry.getPage(inboxAgent.value.id)).toMatchObject({ assigneeAgentId: h.agentId })
    const plain = applied<{ id: string }>(await h.act('capture', { title: 'In project', projectId: h.project }, h.human(h.owner)))
    expect(h.registry.getPage(plain.value.id)).toMatchObject({ kind: 'task' })
  })

  it('refuses a bad title, a bad date, and a project the Space does not know', async () => {
    const h = await boot()
    expect(await h.act('capture', { title: '   ' }, h.human(h.owner))).toMatchObject({ ok: false, status: 'invalid' })
    expect(await h.act('capture', { title: 'x'.repeat(121) }, h.human(h.owner))).toMatchObject({ ok: false, status: 'invalid' })
    expect(await h.act('capture', { title: 'Late', due: '2026-11-20' }, h.human(h.owner))).toMatchObject({ ok: false, status: 'invalid' })
    expect(await h.act('capture', { title: 'Lost', projectId: 'missing' }, h.human(h.owner))).toMatchObject({ ok: false, reason: { key: 'home.project-unknown' } })
    expect(await h.act('capture', { title: 'Who', assignee: { kind: 'agent', id: 'missing' } }, h.human(h.owner))).toMatchObject({ ok: false, reason: { key: 'home.assignee-unknown' } })
    expect(await h.act('capture', { title: 'Who', assignee: { kind: 'person', id: 'missing' } }, h.human(h.owner))).toMatchObject({ ok: false, reason: { key: 'home.assignee-unknown' } })
    vi.spyOn(h.registry, 'captureTask').mockRejectedValueOnce(new (await import('@moonweaveai/orsus-space')).SpaceStateError('page/forbidden', 'no'))
    expect(await h.act('capture', { title: 'Denied' }, h.human(h.owner))).toMatchObject({ ok: false, reason: { key: 'home.capture-denied' } })
    vi.spyOn(h.registry, 'captureTask').mockRejectedValueOnce(new Error('disk'))
    await expect(h.act('capture', { title: 'Broken' }, h.human(h.owner))).rejects.toThrow('disk')
    expect(await h.act('capture', { title: 'Away' }, h.human('stranger'))).toMatchObject({ ok: false, reason: { key: 'home.not-a-member' } })
  })

  it('leaves an edited capture in place when undone', async () => {
    const h = await boot()
    const result = applied<{ id: string }>(await h.act('capture', { title: 'Draft' }, h.human(h.owner)))
    await h.registry.updatePage(result.value.id, { title: 'Edited' })
    expect(await h.domain.undo(result.id, h.human(h.owner))).toMatchObject({ ok: false })
    expect(h.registry.getPage(result.value.id)?.lifecycle).toBe('active')
  })

  it('refuses to trash a task that is not in the Space and reports other Space refusals', async () => {
    const h = await boot()
    expect(await h.act('trashCapture', { id: 'missing', revision: 'r' }, h.human(h.owner))).toMatchObject({ ok: false, reason: { key: 'home.task-not-found' } })
    const result = applied<{ id: string; revision: string }>(await h.act('capture', { title: 'Keep' }, h.human(h.owner)))
    vi.spyOn(h.registry, 'trashPage').mockRejectedValueOnce(new (await import('@moonweaveai/orsus-space')).SpaceStateError('page/forbidden', 'no'))
    expect(await h.act('trashCapture', { id: result.value.id, revision: result.value.revision }, h.human(h.owner))).toMatchObject({ ok: false, reason: { key: 'home.capture-denied' } })
    vi.spyOn(h.registry, 'trashPage').mockRejectedValueOnce(new Error('disk'))
    await expect(h.act('trashCapture', { id: result.value.id, revision: result.value.revision }, h.human(h.owner))).rejects.toThrow('disk')
  })
})

describe('inbox reminders', () => {
  it('snoozes a request for six hours and wakes it again on undo', async () => {
    const h = await boot()
    h.inbox.items.push(item('q', h.owner, { kind: 'question' }))
    const result = applied<{ until: number }>(await h.act('remindLater', { id: 'q' }, h.human(h.owner)))
    expect(result.value.until).toBe(NOW.getTime() + 6 * HOUR)
    expect(h.inbox.calls).toEqual([{ op: 'snooze', id: 'q', arg: NOW.getTime() + 6 * HOUR }])
    await h.domain.undo(result.id, h.human(h.owner))
    expect(h.inbox.calls.at(-1)).toEqual({ op: 'setLater', id: 'q', arg: false })
  })

  it('refuses an item that is not addressed to the member', async () => {
    const h = await boot()
    h.inbox.items.push(item('q', h.member, { kind: 'question' }))
    expect(await h.act('remindLater', { id: 'q' }, h.human(h.owner))).toMatchObject({ ok: false, reason: { key: 'home.inbox-not-found' } })
    expect(await h.act('wakeInbox', { id: 'none' }, h.human(h.owner))).toMatchObject({ ok: false, reason: { key: 'home.inbox-not-found' } })
  })
})

describe('layout, onboarding, and visits', () => {
  it('stores a layout, reads it back completed, and undoes it', async () => {
    const h = await boot()
    const defOrder = ['needs', 'working', 'week', 'today', 'projects', 'recent', 'away']
    expect(h.home(h.human(h.owner))?.layout).toEqual({ order: defOrder, hidden: [] })
    const customOrder = ['today', 'needs', 'working', 'week', 'projects', 'recent', 'away']
    const moved = applied(await h.act('setHomeLayout', { order: customOrder, hidden: ['away'] }, h.human(h.owner)))
    expect(h.home(h.human(h.owner))?.layout).toEqual({ order: customOrder, hidden: ['away'] })
    await h.domain.undo(moved.id, h.human(h.owner))
    expect(h.home(h.human(h.owner))?.layout).toEqual({ order: defOrder, hidden: [] })
    applied(await h.act('setHomeLayout', { order: defOrder, hidden: [] }, h.human(h.owner)))
    await h.ctx.get('memberPreferences')?.update(h.owner, { home: { sectionOrder: ['gone', 'away'], hiddenSections: ['gone'] } })
    expect(h.home(h.human(h.owner))?.layout).toEqual({ order: ['away', 'needs', 'working', 'week', 'today', 'projects', 'recent'], hidden: [] })
    await h.ctx.get('memberPreferences')?.update(h.owner, { home: { sectionOrder: ['today', 'working', 'needs', 'projects', 'recent', 'away'], hiddenSections: [] } })
    expect(h.home(h.human(h.owner))?.layout.order).toEqual(['today', 'working', 'week', 'needs', 'projects', 'recent', 'away'])
  })

  it('refuses a layout that repeats or omits a section', async () => {
    const h = await boot()
    expect(await h.act('setHomeLayout', { order: ['needs', 'needs', 'working', 'week', 'today', 'projects', 'away'], hidden: [] }, h.human(h.owner))).toMatchObject({ ok: false, status: 'invalid' })
    expect(await h.act('setHomeLayout', { order: ['needs', 'today'], hidden: [] }, h.human(h.owner))).toMatchObject({ ok: false, status: 'invalid' })
    expect(await h.act('setHomeLayout', { order: ['needs', 'working', 'week', 'today', 'projects', 'recent', 'away'], hidden: ['away', 'away'] }, h.human(h.owner))).toMatchObject({ ok: false, status: 'invalid' })
  })

  it('dismisses and restores the checklist per member', async () => {
    const h = await boot()
    const dismissed = applied(await h.act('dismissOnboarding', { dismissed: true }, h.human(h.owner)))
    expect(h.home(h.human(h.owner))?.onboarding.dismissed).toBe(true)
    expect(h.home(h.human(h.member))?.onboarding.dismissed).toBe(false)
    await h.domain.undo(dismissed.id, h.human(h.owner))
    expect(h.home(h.human(h.owner))?.onboarding.dismissed).toBe(false)
    applied(await h.act('dismissOnboarding', { dismissed: false }, h.human(h.owner)))
  })

  it('marks the away summary seen and restores the previous visit on undo', async () => {
    const h = await boot()
    const first = applied(await h.act('markAwaySeen', { at: 1000 }, h.human(h.owner)))
    expect(first.undo).toBeUndefined()
    const second = applied(await h.act('markAwaySeen', { at: 2000 }, h.human(h.owner)))
    expect(h.ctx.get('memberPreferences')?.get(h.owner as never).home.lastVisitAt).toBe(2000)
    await h.domain.undo(second.id, h.human(h.owner))
    expect(h.ctx.get('memberPreferences')?.get(h.owner as never).home.lastVisitAt).toBe(1000)
  })

  it('reports missing member preferences as an invalid action', async () => {
    const h = await boot({}, { preferences: false })
    expect(h.home(h.human(h.owner))?.layout.order).toEqual(['needs', 'working', 'week', 'today', 'projects', 'recent', 'away'])
    expect(await h.act('setHomeLayout', { order: ['today', 'needs', 'working', 'week', 'projects', 'recent', 'away'], hidden: [] }, h.human(h.owner))).toMatchObject({ ok: false })
    expect(await h.act('markAwaySeen', { at: 1 }, h.human(h.owner))).toMatchObject({ ok: false })
  })
})

describe('host entry and domain edge cases', () => {
  it('mounts and disposes via the host entry and closes checklists when the transaction probe fails', async () => {
    expect(hostEntry.inject).toContain('storageDomain')
    const cfg = hostEntry.Config({})
    const close = vi.fn(async () => undefined)
    const transaction = vi.fn(async (fn: () => void) => { fn() })
    const disposers: (() => unknown)[] = []
    const plugin = vi.fn()
    const ctx = {
      storageDomain: { open: vi.fn(async () => ({ transaction, close })) },
      effect: (fn: () => () => unknown) => { disposers.push(fn()) },
      plugin,
    }
    await hostEntry.apply(ctx as never, cfg)
    expect(plugin).toHaveBeenCalledWith(hostEntry.HomeDomain, expect.objectContaining({ awaitingLimit: cfg.home.awaitingLimit }))
    await disposers[0]!()
    expect(close).toHaveBeenCalledOnce()

    const closeFail = vi.fn(async () => undefined)
    const failCtx = {
      storageDomain: { open: vi.fn(async () => ({ transaction: vi.fn(async () => { throw new Error('boom') }), close: closeFail })) },
      effect: vi.fn(),
      plugin: vi.fn(),
    }
    await expect(hostEntry.apply(failCtx as never, cfg)).rejects.toThrow('boom')
    expect(closeFail).toHaveBeenCalledOnce()
  })

  it('skips malformed rows, returns expired snoozes, and handles a missing inbox kind', async () => {
    const h = await boot({ awaitingLimit: 10 })
    const realQuery = h.domain.query.bind(h.domain)
    vi.spyOn(h.domain, 'query').mockImplementation((kind, filter, actor) => {
      if (kind !== 'inbox') return realQuery(kind, filter, actor)
      return {
        items: [
          { id: 'bad' as never, rev: 1 },
          { id: 'high' as never, rev: 1, kind: 'approval', agent: 'scout', title: 'High', status: 'open', at: NOW.getTime() - 10, risk: { level: 'high' } },
          { id: 'bash' as never, rev: 1, kind: 'approval', agent: 'scout', title: 'Bash', status: 'open', at: NOW.getTime() - 20, toolCall: { toolName: 'bash' } },
          { id: 'write' as never, rev: 1, kind: 'approval', agent: 'scout', title: 'Write', status: 'open', at: NOW.getTime() - 30, toolCall: { toolName: 'write' } },
          { id: 'arr' as never, rev: 1, kind: 'approval', agent: 'scout', title: 'Arr', status: 'open', at: NOW.getTime() - 40, toolCall: [] },
          { id: 'info' as never, rev: 1, kind: 'info', agent: 'scout', title: 'Milestone', status: 'open', at: NOW.getTime() - 50 },
        ],
        nextCursor: null,
      }
    })
    const home = h.home(h.human(h.owner))
    expect(home?.needs.map(need => [need.id, need.risk, need.snoozable])).toEqual([
      ['high', 'high', false], ['bash', 'high', false], ['write', 'medium', false], ['arr', 'medium', false],
    ])
    const listed = waitingItems([
      { id: 'w1', kind: 'question', agent: 'scout', title: 'Expired', status: 'open', at: NOW.getTime(), snoozedUntil: NOW.getTime() - 1000 },
      { id: 'w2', kind: 'question', agent: 'scout', title: 'Future', status: 'open', at: NOW.getTime(), snoozedUntil: NOW.getTime() + 1000 },
    ], NOW.getTime())
    expect(listed.map(i => i.id)).toEqual(['w1'])

    vi.spyOn(h.domain, 'query').mockImplementationOnce(() => { throw new Error('no inbox') })
    expect(h.home(h.human(h.owner))?.needsCount).toBe(0)
  })

  it('handles principal fallback, block without who, verification tasks, done tasks, unknown owners, multi-later/running sort, missing page on capture, revision conflict, and disposal', async () => {
    const h = await boot()
    const todayDay = localDayOf(NOW.getTime())
    const nowHour = NOW.getHours() + NOW.getMinutes() / 60
    h.blocks.push({ id: 'b-no-who', spaceId: h.space.id, title: 'Solo block', day: todayDay, from: nowHour + 1, to: nowHour + 2 })
    const tDone = applied<{ id: string }>(await h.act('capture', { title: 'Done task', due: new Date(NOW.getTime() + HOUR).toISOString() }, h.human(h.owner))).value.id
    const tRun1 = applied<{ id: string }>(await h.act('capture', { title: 'Run 1' }, h.human(h.owner))).value.id
    const tRun2 = applied<{ id: string }>(await h.act('capture', { title: 'Run 2' }, h.human(h.owner))).value.id
    applied(await h.act('capture', { title: 'Later 1', due: new Date(NOW.getTime() + 5 * 24 * HOUR).toISOString() }, h.human(h.owner)))
    applied(await h.act('capture', { title: 'Later 2', due: new Date(NOW.getTime() + 3 * 24 * HOUR).toISOString() }, h.human(h.owner)))
    patchSnapshot(h, real => ({
      directoryAgents: undefined as never,
      taskMeta: [
        ...real.taskMeta.map(m => m.pageId === tRun1 ? { ...m, ownerPrincipalId: 'ghost-human' } : m),
        { pageId: 'verif-page', verificationFor: tDone } as never,
      ],
      pages: real.pages.map(p => (
        p.id === tDone ? { ...p, status: 'done' as const }
          : p.id === tRun1 ? { ...p, status: 'running' as const, dueAt: null, taskKey: 'ORG-7' }
            : p.id === tRun2 ? { ...p, status: 'running' as const, dueAt: null, assigneeAgentId: 'ghost-agent', taskKey: undefined as never }
              : p
      )),
    }))
    const principalSpy = vi.spyOn(h.registry, 'getPrincipal').mockReturnValue(undefined)
    const home = h.home(h.human(h.owner))
    principalSpy.mockRestore()
    expect(home?.viewerName).toBe('')
    expect(home?.today.find(r => r.id === tRun1)?.key).toBe('ORG-7')
    expect(home?.openTitles).toContainEqual({ id: tRun2, title: 'Run 2' })
    expect(home?.openTitles).toContainEqual({ id: tRun1, title: 'Run 1', key: 'ORG-7' })
    expect(home?.later.map(r => r.title)).toEqual(['Later 2', 'Later 1'])
    expect(home?.today.find(r => r.id === tRun1)?.who).toEqual({ id: 'ghost-human', name: '', kind: 'human' })
    expect(home?.today.find(r => r.id === tRun2)?.who).toEqual({ id: 'ghost-agent', name: '', kind: 'agent' })

    // Capture where getPage returns undefined -> no revision, no inverse
    vi.spyOn(h.registry, 'getPage').mockReturnValueOnce(undefined)
    const noRev = applied<{ id: string; revision?: string }>(await h.act('capture', { title: 'NoRev' }, h.human(h.owner)))
    expect(noRev.value.revision).toBeUndefined()
    expect(noRev.undo).toBeUndefined()

    // trashCapture with revision conflict
    const cap = applied<{ id: string; revision: string }>(await h.act('capture', { title: 'Conflict' }, h.human(h.owner)))
    vi.spyOn(h.registry, 'trashPage').mockRejectedValueOnce(new SpaceStateError('page/revision-conflict', 'stale'))
    expect(await h.act('trashCapture', { id: cap.value.id, revision: cap.value.revision }, h.human(h.owner))).toMatchObject({ ok: false, reason: { key: 'home.task-changed' } })

    await h.dispose()
  })
})

describe('workspace-work, workspace-people, and watch integration', () => {
  it('queries task, project, run, session, and person kinds, defaults unknown who to human, wires capture to createTask/createProject, and announces home on upstream changes', async () => {
    const h = await boot()
    const actor = h.human(h.owner)
    const todayDay = localDayOf(NOW.getTime())

    const workProjects: Array<Record<string, unknown>> = [
      { id: 'proj-1', rev: 1, name: 'Launch', status: 'active' },
    ]
    const workTasks: Array<Record<string, unknown>> = [
      { id: 'CAN-1', rev: 1, title: 'Ship v7', status: 'progress', assignee: 'scout', project: 'proj-1', due: todayDay },
      { id: 'CAN-2', rev: 1, title: 'Write docs', status: 'todo', assignee: h.owner, by: 'scout', project: 'proj-1', due: todayDay + 3 },
      { id: 'CAN-3', rev: 1, title: 'Old overdue', status: 'todo', assignee: 'external-human', project: 'proj-1', due: todayDay - 1 },
      { id: 'CAN-4', rev: 1, title: 'Done item', status: 'done', assignee: null, project: 'proj-1', due: todayDay },
      { id: 'CAN-5', rev: 1, title: 'Trashed item', status: 'todo', trashed: true, project: 'proj-1', due: todayDay },
    ]
    const workRuns: Array<Record<string, unknown>> = [
      { id: 'run-live', rev: 1, title: 'Live run', task: 'CAN-1', session: 'ses-1', status: 'running', startedAt: NOW.getTime() - 1000 },
      { id: 'run-done', rev: 1, title: 'Finished run', status: 'done', agent: 'scout', startedAt: NOW.getTime() - HOUR },
      { id: 'run-stop', rev: 1, title: 'Stopped run', status: 'stopped', startedAt: NOW.getTime() - 2 * HOUR },
    ]
    const workSessions: Array<Record<string, unknown>> = [
      { id: 'ses-1', rev: 1, title: 'Linked', status: 'running' },
      { id: 'ses-2', rev: 1, title: 'Standalone', status: 'running' },
    ]
    const workPeople: Array<Record<string, unknown>> = [
      { id: h.owner, rev: 1, kind: 'human', name: 'Ada Lovelace', status: 'active', role: 'admin' },
      { id: h.member, rev: 1, kind: 'human', name: 'Bo', status: 'active', role: 'member' },
      { id: 'scout', rev: 1, kind: 'agent', name: 'Scout', status: 'active' },
    ]

    h.domain.registerKind('project', { list: () => ({ items: workProjects as never, nextCursor: null }), get: () => undefined })
    h.domain.registerKind('task', { list: () => ({ items: workTasks as never, nextCursor: null }), get: () => undefined })
    h.domain.registerKind('run', { list: () => ({ items: workRuns as never, nextCursor: null }), get: () => undefined })
    h.domain.registerKind('session', { list: () => ({ items: workSessions as never, nextCursor: null }), get: () => undefined })
    h.domain.registerKind('person', { list: () => ({ items: workPeople as never, nextCursor: null }), get: () => undefined })

    const createdTasks: unknown[] = []
    const createdProjects: unknown[] = []
    const deletedTasks: unknown[] = []
    const purgedProjects: unknown[] = []
    const { z } = await import('zod')
    h.domain.registerAction('createProject', {
      authority: 'routine',
      input: z.object({ name: z.string() }),
      plan: input => ({
        target: { kind: 'project', id: 'p-new' as never, label: input.name },
        text: { key: 'project.created' },
        apply: async () => {
          const id = `proj-${workProjects.length + 1}`
          workProjects.push({ id, rev: 1, name: input.name, status: 'active' })
          createdProjects.push(input)
          return { value: id, patches: [{ kind: 'project', id: id as never, rev: 1, op: 'put' }] }
        },
      }),
    })
    h.domain.registerAction('purgeProject', {
      authority: 'routine',
      input: z.object({ id: z.string() }),
      plan: input => ({
        target: { kind: 'project', id: input.id as never },
        text: { key: 'project.purged' },
        apply: async () => {
          purgedProjects.push(input.id)
          return { value: null, patches: [{ kind: 'project', id: input.id as never, rev: 2, op: 'drop' }] }
        },
      }),
    })
    h.domain.registerAction('createTask', {
      authority: 'routine',
      input: z.object({ title: z.string(), project: z.string(), assignee: z.string().optional(), due: z.number().optional() }),
      plan: input => ({
        target: { kind: 'task', id: 'CAN-99' as never, label: input.title },
        text: { key: 'task.created' },
        apply: async () => {
          const id = `CAN-${workTasks.length + 1}`
          workTasks.push({ id, rev: 1, title: input.title, status: 'todo', assignee: input.assignee ?? null, project: input.project, due: input.due ?? null })
          createdTasks.push(input)
          return { value: id, patches: [{ kind: 'task', id: id as never, rev: 1, op: 'put' }] }
        },
      }),
    })
    h.domain.registerAction('deleteTask', {
      authority: 'routine',
      input: z.object({ id: z.string() }),
      plan: input => ({
        target: { kind: 'task', id: input.id as never },
        text: { key: 'task.deleted' },
        apply: async () => {
          deletedTasks.push(input.id)
          return { value: null, patches: [{ kind: 'task', id: input.id as never, rev: 2, op: 'put' }] }
        },
      }),
    })

    // Mark away seen so away summary runs against workRuns + activity.
    applied(await h.act('markAwaySeen', { at: NOW.getTime() - 5 * HOUR }, actor))
    const home = h.home(actor)!
    expect(home.viewerName).toBe('Ada Lovelace')
    expect(home.running).toBe(1)
    expect(home.today.find(row => row.id === 'CAN-1')).toMatchObject({ running: true, key: 'CAN-1', who: { id: 'scout', name: 'Scout', kind: 'agent' } })
    expect(home.today.find(row => row.id === 'CAN-3')).toMatchObject({ who: { id: 'external-human', name: '', kind: 'human' } })
    expect(home.later.map(row => row.id)).toEqual(['CAN-2'])
    expect(home.later[0]).toMatchObject({ createdBy: { id: 'scout', name: 'Scout', kind: 'agent' } })
    expect(home.openTitles).toContainEqual({ id: 'CAN-2', title: 'Write docs', key: 'CAN-2' })
    expect(home.away).toEqual([
      { id: 'run-done', title: 'Finished run', outcome: 'finished', endedAt: NOW.getTime() - HOUR, who: { id: 'scout', name: 'Scout', kind: 'agent' } },
      { id: 'run-stop', title: 'Stopped run', outcome: 'failed', endedAt: NOW.getTime() - 2 * HOUR },
    ])
    expect(home.choices.projects).toEqual([{ id: 'proj-1', title: 'Launch' }])
    expect(home.choices.people.map(p => p.name)).toEqual(['Ada Lovelace', 'Bo'])
    expect(home.choices.agents).toEqual([{ id: 'scout', name: 'Scout', role: 'Analyst' }])
    expect(home.onboarding.steps.every(step => step.id === 'folder' ? !step.done : step.done)).toBe(true)

    // A task's due date is a day: the row says which one, so the reader's zone cannot move it.
    expect(home?.today.find(row => row.id === 'CAN-1')).toMatchObject({ dueDay: todayDay })
    expect(home?.later.find(row => row.id === 'CAN-2')).toMatchObject({ dueDay: todayDay + 3 })

    // Watch announces 'home' when upstream kinds change.
    const announced: string[] = []
    const stopWatch = h.domain.watch((change) => {
      for (const patch of change.patches) {
        if (patch.kind === 'home') announced.push(patch.id)
      }
    })
    h.domain.announce(h.space.id, [{ kind: 'task', id: 'CAN-1' as never, rev: 2, op: 'put' }])
    h.domain.announce(h.space.id, [{ kind: 'run', id: 'run-done' as never, rev: 2, op: 'put' }])
    expect(announced).toEqual([])
    await vi.waitFor(() => { expect(announced).toEqual(expect.arrayContaining([h.owner, h.member])) })
    // Two changes in one turn announce each member once, and the same content again is not announced.
    expect(new Set(announced).size).toBe(announced.length)
    const count = announced.length
    h.domain.announce(h.space.id, [{ kind: 'task', id: 'CAN-1' as never, rev: 2, op: 'put' }])
    await new Promise((resolve) => { setImmediate(() => { setImmediate(resolve) }) })
    expect(announced).toHaveLength(count)
    stopWatch()

    // Capture task delegates to createTask (auto-creating Inbox project when missing) and undoes via deleteTask.
    const capTask = applied<{ id: string; source: string; projectId: string }>(await h.act('capture', {
      title: 'Follow up',
      assignee: { kind: 'agent', id: 'scout' },
      due: new Date(NOW.getTime() + HOUR).toISOString(),
    }, actor))
    expect(capTask.value.source).toBe('work')
    expect(createdProjects).toEqual([{ name: 'Inbox' }])
    expect(createdTasks).toHaveLength(1)
    expect((await h.domain.undo(capTask.id, actor)).ok).toBe(true)
    expect(deletedTasks).toEqual([capTask.value.id])

    // Capture with unknown projectId in workspace-work is refused.
    expect(await h.act('capture', { title: 'Bad proj', projectId: 'nope' }, actor)).toMatchObject({ ok: false, reason: { key: 'home.project-unknown' } })

    // Capture project delegates to createProject and undoes via purgeProject.
    const capProj = applied<{ id: string; source: string }>(await h.act('capture', { kind: 'project', title: 'Q4 Plan' }, actor))
    expect(capProj.value.source).toBe('work')
    expect((await h.domain.undo(capProj.id, actor)).ok).toBe(true)
    expect(purgedProjects).toEqual([capProj.value.id])

    // The Inbox project made by the first capture is reused, and a named active project is used as given.
    expect(createdProjects).toHaveLength(2)
    const reused = applied<{ projectId: string }>(await h.act('capture', { title: 'Second' }, actor))
    expect(createdProjects).toHaveLength(2)
    expect(reused.value.projectId).toBe(capTask.value.projectId)
    const named = applied<{ projectId: string }>(await h.act('capture', { title: 'Named', projectId: 'proj-1' }, actor))
    expect(named.value.projectId).toBe('proj-1')

    await h.dispose()
  })

  it('names a created project by the JSON text of a non-string action value, and falls back to the Space registry without the action', async () => {
    const h = await boot()
    const actor = h.human(h.owner)
    const fallback = applied<{ id: string; projectId: string }>(await h.act('capture', { kind: 'project', title: 'Registry plan' }, actor))
    expect(h.registry.getPage(fallback.value.projectId)?.title).toBe('Registry plan')
    const { z } = await import('zod')
    h.domain.registerAction('createProject', {
      authority: 'routine',
      input: z.object({ name: z.string() }),
      plan: input => ({
        target: { kind: 'project', id: 'p-new' as never, label: input.name },
        text: { key: 'project.created' },
        apply: async () => ({ value: { handle: 7 }, patches: [{ kind: 'project', id: 'p-new' as never, rev: 1, op: 'put' }] }),
      }),
    })
    const object = applied<{ id: string }>(await h.act('capture', { kind: 'project', title: 'Object plan' }, actor))
    expect(object.value.id).toBe('{"handle":7}')
    await h.dispose()
  })

  it('populates channelId and targetHref from the channel, the Session, or the item', async () => {
    const h = await boot()
    const actor = h.human(h.owner)
    h.inbox.items.push(
      item('need-ch', h.owner, {
        kind: 'proposal',
        section: 'work-updates',
        title: 'Channel task review',
        basis: { trigger: 'chat:ch-swarm' },
        createdAt: NOW.getTime() - 1000,
      }),
      item('need-ses', h.owner, {
        kind: 'approval',
        section: 'approvals',
        title: 'Approve write_file',
        toolCall: { sessionId: 'ses-cold-1' as never, toolName: 'write_file' },
        createdAt: NOW.getTime() - 2000,
      }),
      item('need-dom', h.owner, {
        kind: 'proposal',
        section: 'work-updates',
        title: 'Task review',
        basis: { trigger: 'task:T-42:1' },
        createdAt: NOW.getTime() - 3000,
      }),
    )
    const home = h.home(actor)
    expect(home?.needsCount).toBe(3)
    expect(home?.needs).toEqual([
      expect.objectContaining({
        id: 'need-ch',
        channelId: 'ch-swarm',
        targetHref: 'orsus://group/ch-swarm#approval=need-ch',
      }),
      expect.objectContaining({
        id: 'need-ses',
        sessionId: 'ses-cold-1',
        targetHref: 'orsus://session/ses-cold-1#approval=need-ses',
      }),
      expect.objectContaining({
        id: 'need-dom',
        targetHref: 'orsus://inbox/need-dom',
      }),
    ])
    await h.dispose()
  })
})

describe('what a listed request carries from the Inbox', () => {
  it('passes on the request, the notice and the links it can read, and drops the rest', async () => {
    const h = await boot({ awaitingLimit: 20 })
    const entity = (id: string, fields: Record<string, unknown>) => ({ ...item(id, h.owner, { kind: 'question' }), entity: fields }) as never
    const notice = { verb: 'taskCreated', actor: 'Scout', title: 'Ship' }
    h.inbox.items.push(
      entity('full', {
        request: {
          action: 'share', text: { key: 'doc.share-ask', params: { who: 'p-1', count: 2, on: true, nested: {} } },
          consequence: { key: 'doc.share-consequence', params: null },
        },
        activity: { ...notice, extra: 1 }, targetHref: ' orsus://page/p-1 ', category: ' task ', basis: ' task:T-1 ',
        section: '  ', channelId: '  ', toolCall: { sessionId: '  ', freshApproval: true }, later: 'no', risk: 'high', dismissed: false,
      }),
      entity('bare', { request: { action: 'share', text: { key: 'doc.share-ask' } }, activity: { verb: 'unheard-of', actor: 'Scout', title: 'x' } }),
      entity('noText', { request: { action: 'share', text: { key: 3 } }, activity: { ...notice, actor: 7 } }),
      entity('noTextKey', { request: { action: 'share' } }),
      entity('noAction', { request: { text: { key: 'k' } }, activity: { ...notice, title: 7 }, toolCall: ['bash'] }),
      entity('keyed', { title: 'workspace.request: share', request: null, activity: 'text' }),
    )
    const needs = new Map(h.home(h.human(h.owner))?.needs.map(need => [need.id, need]))
    expect(needs.get('full')).toMatchObject({
      request: {
        action: 'share', text: { key: 'doc.share-ask', params: { who: 'p-1', count: 2, on: true } },
        consequence: { key: 'doc.share-consequence' },
      },
      activity: notice, targetHref: 'orsus://page/p-1',
    })
    expect(needs.get('full')?.request?.text.params).not.toHaveProperty('nested')
    expect(needs.get('full')).not.toHaveProperty('channelId')
    expect(needs.get('full')).not.toHaveProperty('sessionId')
    expect(needs.get('bare')?.request).toEqual({ action: 'share', text: { key: 'doc.share-ask' } })
    for (const id of ['bare', 'noText', 'noAction']) expect(needs.get(id)).not.toHaveProperty('activity')
    for (const id of ['noText', 'noTextKey', 'noAction']) expect(needs.get(id)).not.toHaveProperty('request')
  })

  it('reads a request title written by the Host, a Work Session author, and tool risks', async () => {
    const h = await boot({ awaitingLimit: 20 })
    h.inbox.items.push(
      item('mirrored', h.owner, { kind: 'approval', from: { kind: 'agent', resident: 'session' } as never }),
      { ...item('asked', h.owner, { kind: 'question' }), entity: { title: 'Approval requested: share' } } as never,
    )
    const needs = new Map(h.home(h.human(h.owner))?.needs.map(need => [need.id, need]))
    expect(needs.get('mirrored')?.from).toEqual({ id: 'session', name: 'session', kind: 'agent' })
    expect(needs.get('asked')?.request).toEqual({ action: '', text: { key: '' } })
  })

  it('names the sandbox mode of a need only when its consequence is the note about that mode', async () => {
    const h = await boot()
    const entity = (id: string, consequence: string) => ({
      ...item(id, h.owner, { kind: 'approval' }), entity: { consequence, risk: { level: 'low', sandboxMode: 'read-only', note: 'Read-only.' } },
    }) as never
    h.inbox.items.push(entity('noted', 'Read-only.'), entity('described', 'Merges review 7'))
    const needs = h.home(h.human(h.owner))?.needs
    expect(needs?.find(need => need.id === 'noted')).toMatchObject({ consequence: 'Read-only.', sandboxMode: 'read-only' })
    expect(needs?.find(need => need.id === 'described')).not.toHaveProperty('sandboxMode')
    await h.dispose()
  })

  it('projects consequence, body, repeatable, structured questions, and connectedAppsCount onto Home', async () => {
    const h = await boot()
    const entity = (id: string, fields: Record<string, unknown>) => ({ ...item(id, h.owner, { kind: 'question' }), entity: fields }) as never
    h.inbox.items.push(entity('q-rich', {
      consequence: 'Starts a release build',
      body: '18 tests passed.',
      repeatable: true,
      questions: [{ id: 'q1', question: 'Deploy now?', options: [{ label: 'Yes' }, { label: 'Later' }] }],
    }))
    h.domain.registerKind('connection', {
      list: () => ({
        items: [
          { id: 'c1' as never, rev: 1, status: 'connected' },
          { id: 'c2' as never, rev: 1, status: 'disconnected' },
        ],
        nextCursor: null,
      }),
      get: () => undefined,
    })
    const home = h.home(h.human(h.owner))
    expect(home?.connectedAppsCount).toBe(1)
    expect(home?.needs.find(n => n.id === 'q-rich')).toMatchObject({
      consequence: 'Starts a release build',
      body: '18 tests passed.',
      repeatable: true,
      questions: [{ id: 'q1', question: 'Deploy now?', options: [{ label: 'Yes' }, { label: 'Later' }] }],
    })
    await h.dispose()
  })
})
