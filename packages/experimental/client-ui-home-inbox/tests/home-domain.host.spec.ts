/** Host tests for the `home` kind: the per-member aggregate, its count rules, and the Home actions. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { waitingItems } from '../src/home/domain.ts'
import { applied, boot, item, NOW, patchSnapshot } from './home-domain.support.host.ts'

afterEach(() => { vi.useRealTimers() })

const HOUR = 3_600_000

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
    h.inbox.items.push(item('a', h.owner))
    expect(h.home(h.human(h.owner))?.rev).toBeGreaterThan(first?.rev ?? 0)
  })

  it('counts waiting requests by the lab rule and lists the ones to decide', async () => {
    const h = await boot()
    h.inbox.items.push(
      item('old', h.owner, { createdAt: NOW.getTime() - 5000 }),
      item('new', h.owner, { kind: 'question', createdAt: NOW.getTime() - 1000 }),
      item('note', h.owner, { kind: 'mention' }),
      item('brief', h.owner, { kind: 'brief' }),
      item('later', h.owner, { kind: 'draft', snoozedFor: [{ principal: h.owner, until: NOW.getTime() + HOUR }] }),
      item('theirs', h.member),
    )
    const home = h.home(h.human(h.owner))
    expect(home?.needsCount).toBe(4)
    expect(home?.needs.map(row => row.id)).toEqual(['new', 'old'])
    expect(home?.needs[0]).toMatchObject({ kind: 'question', from: { kind: 'agent', name: 'Scout' }, snoozable: true })
    expect(home?.needs[1]).toMatchObject({ kind: 'approval', risk: 'medium', snoozable: false })
  })

  it('names a human requester and an unknown agent by id', async () => {
    const h = await boot()
    h.inbox.items.push(
      item('person', h.owner, { kind: 'question', from: { kind: 'human', principal: h.member } as never }),
      item('ghost', h.owner, { kind: 'question', from: { kind: 'agent', resident: 'ghost' } as never }),
    )
    const names = h.home(h.human(h.owner))?.needs.map(row => row.from.name).toSorted()
    expect(names).toEqual(['Bo', 'ghost'])
  })

  it('limits the listed requests and reads the inbox page by page', async () => {
    const h = await boot({ awaitingLimit: 2 })
    for (let index = 0; index < 205; index++) h.inbox.items.push(item(`i${index}`, h.owner, { kind: 'question' }))
    const home = h.home(h.human(h.owner))
    expect(home?.needsCount).toBe(205)
    expect(home?.needs).toHaveLength(2)
  })

  it('counts and lists requests under the pure rule', () => {
    const rows = [
      { id: 'a', kind: 'approval', agent: 'scout', title: 'A', status: 'open', at: NOW.getTime() - 1000 },
      { id: 'b', kind: 'mention', agent: 'scout', title: 'B', status: 'open', at: NOW.getTime() - 500 },
      { id: 'c', kind: 'approval', agent: 'scout', title: 'C', status: 'allowed', at: NOW.getTime() },
      { id: 'd', kind: 'info', agent: 'scout', title: 'D', status: 'open', at: NOW.getTime() },
    ]
    const { counted, listed } = waitingItems(rows, NOW.getTime())
    expect(counted.map(row => row.id)).toEqual(['a', 'b'])
    expect(listed.map(row => row.id)).toEqual(['a'])
  })

  it('builds Today and Later from calendar blocks and tasks', async () => {
    const h = await boot()
    const start = new Date(NOW)
    start.setHours(9, 0, 0, 0)
    const block = (id: string, from: Date, hours: number, principal = h.owner, spaceId = h.space.id) =>
      h.blocks.transaction((tx) =>{  tx.table('blocks').put(id, {
        id, spaceId, principalId: principal, title: `Block ${id}`, kind: 'focus', start: from.toISOString(),
        end: new Date(from.getTime() + hours * HOUR).toISOString(), revision: 1,
      } as never) })
    const running = new Date(NOW.getTime() - HOUR)
    const tomorrow = new Date(start.getTime() + 24 * HOUR)
    await block('00000000-0000-4000-8000-000000000001', start, 1)
    await block('00000000-0000-4000-8000-000000000002', running, 3)
    await block('00000000-0000-4000-8000-000000000003', tomorrow, 1)
    await block('00000000-0000-4000-8000-000000000004', start, 1, h.member)
    await block('00000000-0000-4000-8000-000000000005', start, 1, h.owner, 'other-space')
    const dueToday = applied<{ id: string }>(await h.act('capture', { title: 'Due today', due: new Date(NOW.getTime() + HOUR).toISOString() }, h.human(h.owner))).value.id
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

  it('marks an ended block done and a running task as running', async () => {
    const h = await boot()
    const ended = new Date(NOW.getTime() - 3 * HOUR)
    await h.blocks.transaction((tx) =>{  tx.table('blocks').put('00000000-0000-4000-8000-000000000009', {
      id: '00000000-0000-4000-8000-000000000009', spaceId: h.space.id, principalId: h.owner, title: 'Done', kind: 'focus',
      start: ended.toISOString(), end: new Date(ended.getTime() + HOUR).toISOString(), revision: 1,
    } as never) })
    const task = applied<{ id: string }>(await h.act('capture', { title: 'Agent job', assignee: { kind: 'agent', id: h.agentId } }, h.human(h.owner))).value.id
    patchSnapshot(h, real => ({ pages: real.pages.map(page => page.id === task ? { ...page, status: 'running' as const } : page) }))
    const home = h.home(h.human(h.owner))
    expect(home?.running).toBe(1)
    expect(home?.today.find(row => row.id === task)).toMatchObject({ running: true, who: { id: h.agentId, name: 'Scout', kind: 'agent' } })
    expect(home?.today.find(row => row.title === 'Done')?.done).toBe(true)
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
    vi.spyOn(h.registry, 'captureTask').mockRejectedValueOnce(new (await import('@moonweaveai/dsh-space')).SpaceStateError('page/forbidden', 'no'))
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
    vi.spyOn(h.registry, 'trashPage').mockRejectedValueOnce(new (await import('@moonweaveai/dsh-space')).SpaceStateError('page/forbidden', 'no'))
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
    expect(h.home(h.human(h.owner))?.layout).toEqual({ order: ['needs', 'today', 'away'], hidden: [] })
    const moved = applied(await h.act('setHomeLayout', { order: ['today', 'needs', 'away'], hidden: ['away'] }, h.human(h.owner)))
    expect(h.home(h.human(h.owner))?.layout).toEqual({ order: ['today', 'needs', 'away'], hidden: ['away'] })
    await h.domain.undo(moved.id, h.human(h.owner))
    expect(h.home(h.human(h.owner))?.layout).toEqual({ order: ['needs', 'today', 'away'], hidden: [] })
    applied(await h.act('setHomeLayout', { order: ['needs', 'today', 'away'], hidden: [] }, h.human(h.owner)))
    await h.ctx.get('memberPreferences')?.update(h.owner, { home: { sectionOrder: ['gone', 'away'], hiddenSections: ['gone'] } })
    expect(h.home(h.human(h.owner))?.layout).toEqual({ order: ['away', 'needs', 'today'], hidden: [] })
  })

  it('refuses a layout that repeats or omits a section', async () => {
    const h = await boot()
    expect(await h.act('setHomeLayout', { order: ['needs', 'needs', 'away'], hidden: [] }, h.human(h.owner))).toMatchObject({ ok: false, status: 'invalid' })
    expect(await h.act('setHomeLayout', { order: ['needs', 'today'], hidden: [] }, h.human(h.owner))).toMatchObject({ ok: false, status: 'invalid' })
    expect(await h.act('setHomeLayout', { order: ['needs', 'today', 'away'], hidden: ['away', 'away'] }, h.human(h.owner))).toMatchObject({ ok: false, status: 'invalid' })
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
    expect(h.home(h.human(h.owner))?.layout.order).toEqual(['needs', 'today', 'away'])
    expect(await h.act('setHomeLayout', { order: ['today', 'needs', 'away'], hidden: [] }, h.human(h.owner))).toMatchObject({ ok: false })
    expect(await h.act('markAwaySeen', { at: 1 }, h.human(h.owner))).toMatchObject({ ok: false })
  })
})
