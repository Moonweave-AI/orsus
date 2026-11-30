/** Behavior of the `goal` workspace kind and its actions over the real objectives engine. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/dsh-experimental-workspace-domain'
import { applied, boot, stubTasks } from './goals-domain.support.host.ts'

const hosts: Awaited<ReturnType<typeof boot>>[] = []
async function fixture(options?: Parameters<typeof boot>[0]) {
  const host = await boot(options)
  hosts.push(host)
  return host
}

afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
})

const newGoal = async (h: Awaited<ReturnType<typeof boot>>, input: Record<string, unknown> = {}) =>
  applied<{ id: string }>(await h.act('createGoal', { title: 'Grow', ...input }, h.human(h.owner))).value.id

describe('goal kind reads', () => {
  it('lists and gets goals for members of the bound Space only, with paging and the trash filter', async () => {
    const h = await fixture()
    const first = await newGoal(h)
    const second = await newGoal(h, { title: 'Ship' })
    await h.act('deleteGoal', { id: second }, h.human(h.owner))
    const all = h.domain.query('goal', {}, h.human(h.owner))
    expect(all.items.map(item => item['title'])).toEqual(['Grow', 'Ship'])
    expect(h.domain.query('goal', { where: { trashed: true } }, h.human(h.owner)).items.map(item => item['title'])).toEqual(['Ship'])
    expect(h.domain.query('goal', { where: { trashed: false } }, h.human(h.owner)).items.map(item => item['title'])).toEqual(['Grow'])
    const page = h.domain.query('goal', { limit: 1 }, h.human(h.owner))
    expect(page.nextCursor).toBe(first)
    expect(h.domain.query('goal', { limit: 1, cursor: first }, h.human(h.owner))).toMatchObject({ items: [{ title: 'Ship' }], nextCursor: null })
    expect(h.domain.query('goal', {}, h.human(h.stranger, h.other.id)).items).toEqual([])
    expect(h.goal(first, h.human(h.stranger, h.other.id))).toBeUndefined()
    expect(h.goal('missing')).toBeUndefined()
  })

  it('serves nothing and refuses actions when the Space is not the bound one', async () => {
    const h = await fixture({ bind: false })
    expect(h.domain.query('goal', {}, h.human(h.owner)).items).toEqual([])
    expect(await h.act('createGoal', { title: 'x' }, h.human(h.owner))).toMatchObject({ status: 'invalid', reason: { key: 'goal.space-unbound' } })
  })

  it('numbers revisions by content and keeps them above stored timestamps', async () => {
    const h = await fixture()
    const id = await newGoal(h)
    const created = h.goal(id)!
    expect(h.goal(id)!.rev).toBe(created.rev)
    await h.act('updateGoal', { id, patch: { title: 'Grow more' } }, h.human(h.owner))
    expect(h.goal(id)!.rev).toBeGreaterThan(created.rev)
    expect(created.rev).toBeGreaterThanOrEqual(Date.now() - 1000)
  })
})

describe('goal actions', () => {
  it('creates a goal with defaults, and with owner, people, projects, description, and end date', async () => {
    const h = await fixture()
    const plain = await newGoal(h)
    expect(h.goal(plain)).toMatchObject({ title: 'Grow', owner: h.owner, people: [], projects: [], krs: [], checkins: [], state: 'active', by: h.owner })
    const rich = await newGoal(h, { title: 'Rich', desc: 'why', owner: h.member, people: [h.owner, 'scout'], projects: [h.atlas], end: '2027-01-31' })
    const entity = h.goal(rich)!
    expect(entity).toMatchObject({ owner: h.member, people: [h.owner, 'scout'], projects: [h.atlas], desc: 'why' })
    expect(entity.endsAt).toBe(Date.parse('2027-01-31T23:59:59.999Z'))
    const blank = await newGoal(h, { desc: '  ' })
    expect(h.goal(blank)).not.toHaveProperty('desc')
  })

  it('refuses invalid goal input as an invalid result', async () => {
    const h = await fixture()
    const refusal = async (name: string, input: unknown, key: string): Promise<void> => {
      expect(await h.act(name, input, h.human(h.owner))).toMatchObject({ ok: false, status: 'invalid', reason: { key } })
    }
    await refusal('createGoal', { title: '' }, 'act.invalid-input')
    await refusal('createGoal', { title: 'x'.repeat(121) }, 'act.invalid-input')
    await refusal('createGoal', { title: 'x', owner: 'nobody' }, 'goal.person-unknown')
    await refusal('createGoal', { title: 'x', owner: 'gone' }, 'goal.person-unknown')
    await refusal('createGoal', { title: 'x', owner: 'abroad' }, 'goal.person-unknown')
    await refusal('createGoal', { title: 'x', projects: [h.foreign] }, 'goal.project-unknown')
    await refusal('createGoal', { title: 'x', projects: ['missing'] }, 'goal.project-unknown')
    await refusal('createGoal', { title: 'x', end: '2027-13-45' }, 'goal.date-invalid')
    await refusal('updateGoal', { id: 'missing', patch: { title: 'x' } }, 'goal.not-found')
    await refusal('updateGoal', { id: 'missing', patch: {} }, 'act.invalid-input')
  })

  it('updates every goal field and undoes the update', async () => {
    const h = await fixture()
    const id = await newGoal(h, { desc: 'old', people: [h.member], end: '2027-01-01' })
    const done = applied(await h.act('updateGoal', {
      id, patch: { title: 'New', desc: '', owner: h.member, people: [h.owner], end: '2027-02-02', done: true },
    }, h.human(h.owner)))
    expect(h.goal(id)).toMatchObject({ title: 'New', owner: h.member, people: [h.owner], state: 'achieved' })
    expect(h.goal(id)).not.toHaveProperty('desc')
    expect(h.goal(id)!.endsAt).toBe(Date.parse('2027-02-02T23:59:59.999Z'))
    expect((await h.domain.undo(done.undo!.id, h.human(h.owner))).ok).toBe(true)
    expect(h.goal(id)).toMatchObject({ title: 'Grow', owner: h.owner, people: [h.member], state: 'active', desc: 'old' })
    expect(h.goal(id)).not.toHaveProperty('confidence')
    expect(h.goal(id)!.endsAt).toBe(Date.parse('2027-01-01T23:59:59.999Z'))
  })

  it('keeps a participant who left while the list is edited and does not undo a first confidence', async () => {
    const h = await fixture()
    const id = await newGoal(h, { people: ['scout'] })
    h.resident('scout', 'archived')
    expect(applied(await h.act('updateGoal', { id, patch: { people: ['scout'] } }, h.human(h.owner)))).toBeDefined()
    const withConfidence = applied(await h.act('updateGoal', { id, patch: { confidence: 'off' } }, h.human(h.owner)))
    expect(withConfidence.undo).toBeUndefined()
  })

  it('archives, restores, trashes, restores from the trash, and purges with their undo', async () => {
    const h = await fixture()
    const id = await newGoal(h)
    const archived = applied(await h.act('archiveGoal', { id }, h.human(h.owner)))
    expect(h.goal(id)!.archived).toBe(true)
    await h.domain.undo(archived.undo!.id, h.human(h.owner))
    expect(h.goal(id)).not.toHaveProperty('archived')
    await h.act('archiveGoal', { id, archived: true }, h.human(h.owner))
    await h.act('archiveGoal', { id, archived: false }, h.human(h.owner))
    const trashed = applied(await h.act('deleteGoal', { id }, h.human(h.owner)))
    expect(h.goal(id)!.trashedAt).toBeDefined()
    expect(await h.act('updateGoal', { id, patch: { title: 'x' } }, h.human(h.owner))).toMatchObject({ reason: { key: 'goal.trashed' } })
    await h.domain.undo(trashed.undo!.id, h.human(h.owner))
    expect(h.goal(id)).not.toHaveProperty('trashedAt')
    expect(await h.act('restoreGoal', { id }, h.human(h.owner))).toMatchObject({ reason: { key: 'goal.not-trashed' } })
    await h.act('deleteGoal', { id }, h.human(h.owner))
    const restored = applied(await h.act('restoreGoal', { id }, h.human(h.owner)))
    await h.domain.undo(restored.undo!.id, h.human(h.owner))
    expect(h.goal(id)!.trashedAt).toBeDefined()
    expect(await h.act('purgeGoal', { id: 'missing' }, h.human(h.owner))).toMatchObject({ reason: { key: 'goal.not-found' } })
    const purged = applied(await h.act('purgeGoal', { id }, h.human(h.owner)))
    expect(purged.undo).toBeUndefined()
    expect(h.goal(id)).toBeUndefined()
  })

  it('purges a goal with key results and refuses one that has sub-goals', async () => {
    const h = await fixture()
    const id = await newGoal(h)
    await h.act('createKeyResult', { goal: id, name: 'Users', start: 0, target: 10 }, h.human(h.owner))
    await h.act('deleteGoal', { id }, h.human(h.owner))
    const child = await h.ctx.objectives.createObjective({
      title: 'child', owner: { kind: 'human', principal: h.owner }, parent: id as never, period: { startsAt: 1, endsAt: 2 },
    })
    expect(await h.act('purgeGoal', { id }, h.human(h.owner))).toMatchObject({ status: 'invalid', reason: { key: 'goal.rejected' } })
    await h.ctx.objectives.removeObjective(child.id)
    applied(await h.act('purgeGoal', { id }, h.human(h.owner)))
    expect(h.ctx.objectives.objective(id as never)).toBeUndefined()
  })

  it('undoes a create by purging the new goal', async () => {
    const h = await fixture()
    const created = applied<{ id: string }>(await h.act('createGoal', { title: 'Temp' }, h.human(h.owner)))
    await h.domain.undo(created.undo!.id, h.human(h.owner))
    expect(h.goal(created.value.id)).toBeUndefined()
  })

  it('links and unlinks projects and undoes the link', async () => {
    const h = await fixture()
    const id = await newGoal(h)
    const linked = applied(await h.act('linkProject', { goal: id, project: h.atlas }, h.human(h.owner)))
    await h.act('linkProject', { goal: id, project: h.beacon }, h.human(h.owner))
    expect(h.goal(id)!.projects).toEqual([h.atlas, h.beacon])
    await h.act('linkProject', { goal: id, project: h.atlas, unlink: true }, h.human(h.owner))
    expect(h.goal(id)!.projects).toEqual([h.beacon])
    expect((await h.domain.undo(linked.undo!.id, h.human(h.owner))).ok).toBe(false)
    expect(await h.act('linkProject', { goal: id, project: 'missing' }, h.human(h.owner))).toMatchObject({ reason: { key: 'goal.project-unknown' } })
  })

  it('refuses a goal change past the configured limits as a goal.limit result', async () => {
    const h = await fixture()
    const id = await newGoal(h)
    vi.spyOn(h.ctx.objectives, 'createKeyResult').mockRejectedValueOnce(new (await import('@moonweaveai/dsh-experimental-objectives')).ObjectivesLimitExceeded('key results', 1))
    expect(await h.act('createKeyResult', { goal: id, name: 'A', start: 0, target: 1 }, h.human(h.owner))).toMatchObject({ reason: { key: 'goal.limit' } })
  })
})

describe('stored goals the actions did not make', () => {
  it('serves a circle-owned goal without a creator and purges a goal that was never read', async () => {
    const h = await fixture()
    const made = await h.ctx.objectives.createObjective({
      title: 'Circle goal', owner: { kind: 'circle', circle: 'ops' as never }, period: { startsAt: 1, endsAt: 2 }, state: 'active',
    })
    expect(h.goal(made.id)).toMatchObject({ owner: null, ownerCircle: 'ops' })
    expect(h.goal(made.id)).not.toHaveProperty('by')
    const quiet = await h.ctx.objectives.createObjective({ title: 'Quiet', owner: { kind: 'human', principal: h.owner }, period: { startsAt: 1, endsAt: 2 } })
    await h.ctx.objectives.updateObjective(quiet.id, { trashed: true })
    const purged = await h.act('purgeGoal', { id: quiet.id }, h.human(h.owner))
    expect(purged).toMatchObject({ ok: true, patches: [{ op: 'drop', rev: 1 }] })
  })

  it('keeps the previous confidence in the undo of a confidence change', async () => {
    const h = await fixture()
    const id = await newGoal(h)
    await h.act('checkIn', { goal: id, health: 'on', text: 'start' }, h.human(h.owner))
    const changed = applied(await h.act('updateGoal', { id, patch: { confidence: 'off' } }, h.human(h.owner)))
    await h.domain.undo(changed.undo!.id, h.human(h.owner))
    expect(h.goal(id)).toMatchObject({ confidence: 'on' })
  })
})

describe('key results', () => {
  it('creates, edits, reorders, and deletes key results with undo', async () => {
    const h = await fixture()
    const id = await newGoal(h)
    const first = applied<{ id: string }>(await h.act('createKeyResult', { goal: id, name: 'Users', start: 0, target: 100, unit: '%' }, h.human(h.owner)))
    const second = applied<{ id: string }>(await h.act('createKeyResult', { goal: id, name: 'Revenue', start: 10, target: 20, current: 12 }, h.human(h.owner)))
    expect(h.goal(id)!.krs).toMatchObject([
      { name: 'Users', unit: '%', start: 0, current: 0, target: 100, updatedBy: h.owner },
      { name: 'Revenue', unit: '', start: 10, current: 12, target: 20 },
    ])
    expect(await h.act('createKeyResult', { goal: id, name: 'Same', start: 3, target: 3 }, h.human(h.owner))).toMatchObject({ reason: { key: 'goal.start-equals-target' } })
    expect(await h.act('updateKeyResult', { goal: id, kr: first.value.id, patch: { current: 3 } }, h.human(h.owner))).toMatchObject({ ok: true })
    const edit = applied(await h.act('updateKeyResult', { goal: id, kr: first.value.id, patch: { name: 'Active users', current: 40, target: 80 } }, h.human(h.owner)))
    expect(h.goal(id)!.krs[0]).toMatchObject({ name: 'Active users', current: 40, target: 80 })
    await h.domain.undo(edit.undo!.id, h.human(h.owner))
    expect(h.goal(id)!.krs[0]).toMatchObject({ name: 'Users', current: 3, target: 100 })
    expect(await h.act('updateKeyResult', { goal: id, kr: first.value.id, patch: { target: 0 } }, h.human(h.owner))).toMatchObject({ reason: { key: 'goal.start-equals-target' } })
    expect(await h.act('updateKeyResult', { goal: id, kr: 'missing', patch: { current: 1 } }, h.human(h.owner))).toMatchObject({ reason: { key: 'goal.key-result-not-found' } })
    const moved = applied(await h.act('moveKeyResult', { goal: id, kr: second.value.id, by: -1 }, h.human(h.owner)))
    expect(h.goal(id)!.krs.map(kr => kr.name)).toEqual(['Revenue', 'Users'])
    await h.domain.undo(moved.undo!.id, h.human(h.owner))
    expect(h.goal(id)!.krs.map(kr => kr.name)).toEqual(['Users', 'Revenue'])
    expect(await h.act('moveKeyResult', { goal: id, kr: first.value.id, by: -1 }, h.human(h.owner))).toMatchObject({ reason: { key: 'goal.at-edge' } })
    expect(await h.act('moveKeyResult', { goal: id, kr: 'missing', by: 1 }, h.human(h.owner))).toMatchObject({ reason: { key: 'goal.key-result-not-found' } })
    const removed = applied(await h.act('deleteKeyResult', { goal: id, kr: second.value.id }, h.human(h.owner)))
    expect(h.goal(id)!.krs).toHaveLength(1)
    await h.domain.undo(removed.undo!.id, h.human(h.owner))
    expect(h.goal(id)!.krs.at(-1)).toMatchObject({ name: 'Revenue', current: 12, start: 10, target: 20 })
    const withUnit = applied(await h.act('deleteKeyResult', { goal: id, kr: first.value.id }, h.human(h.owner)))
    await h.domain.undo(withUnit.undo!.id, h.human(h.owner))
    expect(h.goal(id)!.krs.find(kr => kr.name === 'Users')).toMatchObject({ unit: '%', target: 100 })
    const made = await h.act('createKeyResult', { goal: id, name: 'Temp', start: 0, target: 1 }, h.human(h.owner))
    await h.domain.undo(applied(made).undo!.id, h.human(h.owner))
    expect(h.goal(id)!.krs).toHaveLength(2)
  })

  it('shows bound and non-number key results read-only and refuses value changes on them', async () => {
    const h = await fixture()
    const id = await newGoal(h)
    const human = { kind: 'human' as const, principal: h.owner }
    const bound = await h.ctx.objectives.createKeyResult({ objectiveId: id as never, title: 'Rate', target: { kind: 'task-rate' }, binding: { kind: 'task-rate', scope: { kind: 'space-shared-tasks', id: h.space.id } } }, human)
    const money = await h.ctx.objectives.createKeyResult({ objectiveId: id as never, title: 'Money', target: { kind: 'currency', start: 0, goal: 10, currency: 'USD' } }, human)
    const flag = await h.ctx.objectives.createKeyResult({ objectiveId: id as never, title: 'Flag', target: { kind: 'boolean' } }, human)
    const byName = (name: string) => h.goal(id)!.krs.find(kr => kr.name === name)
    expect(byName('Rate')).toMatchObject({ auto: true, unit: '%', start: 0, target: 1 })
    expect(byName('Money')).toMatchObject({ unit: 'USD', start: 0, target: 10 })
    expect(byName('Flag')).toMatchObject({ unit: '', start: 0, target: 1 })
    expect(await h.act('updateKeyResult', { goal: id, kr: bound.id, patch: { current: 1 } }, h.human(h.owner))).toMatchObject({ reason: { key: 'goal.key-result-bound' } })
    expect(await h.act('updateKeyResult', { goal: id, kr: money.id, patch: { target: 5 } }, h.human(h.owner))).toMatchObject({ reason: { key: 'goal.key-result-target' } })
    expect(await h.act('updateKeyResult', { goal: id, kr: flag.id, patch: { name: 'Flagged' } }, h.human(h.owner))).toMatchObject({ ok: true })
    stubTasks(h)
    await h.ctx.objectives.refresh(bound.id)
    expect(byName('Rate')).toMatchObject({ current: 0.5 })
    expect(byName('Rate')).not.toHaveProperty('updatedBy')
    vi.spyOn(h.ctx.objectives, 'recordValue').mockRejectedValueOnce(new (await import('@moonweaveai/dsh-experimental-objectives')).KeyResultBound(bound.id))
    const plain = applied<{ id: string }>(await h.act('createKeyResult', { goal: id, name: 'Plain', start: 0, target: 4 }, h.human(h.owner))).value.id
    expect(await h.act('updateKeyResult', { goal: id, kr: plain, patch: { current: 1 } }, h.human(h.owner))).toMatchObject({ reason: { key: 'goal.key-result-bound' } })
    expect(applied(await h.act('deleteKeyResult', { goal: id, kr: flag.id }, h.human(h.owner))).undo).toBeUndefined()
    expect(applied(await h.act('deleteKeyResult', { goal: id, kr: bound.id }, h.human(h.owner))).undo).toBeUndefined()
  })

  it('asks a member before an agent changes a target a person set, and applies it after approval', async () => {
    const h = await fixture()
    const id = await newGoal(h)
    const kr = applied<{ id: string }>(await h.act('createKeyResult', { goal: id, name: 'Users', start: 0, target: 100 }, h.human(h.owner))).value.id
    expect(await h.act('updateKeyResult', { goal: id, kr, patch: { current: 5, name: 'Active' } }, h.agent('scout'))).toMatchObject({ ok: true })
    const pending = await h.act('updateKeyResult', { goal: id, kr, patch: { target: 50 } }, h.agent('scout'))
    expect(pending).toMatchObject({ ok: false, status: 'pending' })
    expect(h.goal(id)!.krs[0]!.target).toBe(100)
    const full = await h.act('updateKeyResult', { goal: id, kr, patch: { target: 60 } }, h.agent('full'))
    expect(full).toMatchObject({ ok: true })
    expect(h.goal(id)!.krs[0]).toMatchObject({ target: 60, current: 5, name: 'Active' })
  })
})

describe('check-ins', () => {
  it('posts a check-in that sets confidence, and undoes it back to the previous confidence', async () => {
    const h = await fixture()
    const id = await newGoal(h)
    applied(await h.act('updateGoal', { id, patch: { confidence: 'on' } }, h.human(h.owner)))
    const posted = applied<{ id: string }>(await h.act('checkIn', { goal: id, health: 'risk', text: 'Slipping' }, h.human(h.owner)))
    expect(h.goal(id)).toMatchObject({ confidence: 'risk', checkins: [{ id: posted.value.id, who: h.owner, health: 'risk', text: 'Slipping' }] })
    await h.domain.undo(posted.undo!.id, h.human(h.owner))
    expect(h.goal(id)).toMatchObject({ confidence: 'on', checkins: [] })
  })

  it('stores a draft that changes nothing until a member publishes it, and an agent cannot publish its own', async () => {
    const h = await fixture()
    const id = await newGoal(h)
    const draft = applied<{ id: string }>(await h.act('checkIn', { goal: id, health: 'off', text: 'Behind', draft: true }, h.agent('scout'))).value.id
    expect(h.goal(id)).not.toHaveProperty('confidence')
    expect(h.goal(id)!.checkins[0]).toMatchObject({ draft: true, who: 'scout' })
    expect(await h.act('publishCheckIn', { goal: id, checkin: draft }, h.agent('scout'))).toMatchObject({ status: 'forbidden', reason: { key: 'act.never' } })
    expect(await h.act('publishCheckIn', { goal: id, checkin: 'missing' }, h.human(h.owner))).toMatchObject({ reason: { key: 'goal.check-in-not-found' } })
    applied(await h.act('publishCheckIn', { goal: id, checkin: draft }, h.human(h.owner)))
    expect(h.goal(id)).toMatchObject({ confidence: 'off' })
    expect(h.goal(id)!.checkins[0]).not.toHaveProperty('draft')
    expect(await h.act('publishCheckIn', { goal: id, checkin: draft }, h.human(h.owner))).toMatchObject({ reason: { key: 'goal.check-in-not-draft' } })
    expect(await h.act('discardCheckIn', { goal: id, checkin: draft }, h.human(h.owner))).toMatchObject({ reason: { key: 'goal.check-in-not-draft' } })
  })

  it('discards a draft and deletes a published check-in, and refuses an agent deleting a person check-in only through the author rule', async () => {
    const h = await fixture()
    const id = await newGoal(h)
    const draft = applied<{ id: string }>(await h.act('checkIn', { goal: id, health: 'on', text: 'd', draft: true }, h.human(h.owner))).value.id
    applied(await h.act('discardCheckIn', { goal: id, checkin: draft }, h.human(h.owner)))
    const posted = applied<{ id: string }>(await h.act('checkIn', { goal: id, health: 'on', text: 'p' }, h.human(h.owner))).value.id
    applied(await h.act('deleteCheckIn', { goal: id, checkin: posted }, h.human(h.owner)))
    expect(h.goal(id)!.checkins).toEqual([])
    const other = applied<{ id: string }>(await h.act('checkIn', { goal: id, health: 'on', text: 'q' }, h.human(h.owner))).value.id
    expect(await h.act('deleteCheckIn', { goal: id, checkin: other }, h.agent('scout'))).toMatchObject({ reason: { key: 'goal.human-set' } })
    expect(await h.act('deleteCheckIn', { goal: 'missing', checkin: other }, h.human(h.owner))).toMatchObject({ reason: { key: 'goal.not-found' } })
  })
})

describe('authority', () => {
  it('lets an agent trash its own goal at once but asks for one it does not own, and refuses guests', async () => {
    const h = await fixture()
    const own = applied<{ id: string }>(await h.act('createGoal', { title: 'Mine' }, h.agent('scout'))).value.id
    expect(await h.act('deleteGoal', { id: own }, h.agent('scout'))).toMatchObject({ ok: true })
    const foreign = await newGoal(h)
    expect(await h.act('deleteGoal', { id: foreign }, h.agent('scout'))).toMatchObject({ ok: false, status: 'pending' })
    expect(h.goal(foreign)).not.toHaveProperty('trashedAt')
    expect(await h.act('deleteGoal', { id: foreign }, h.agent('full'))).toMatchObject({ ok: true })
    expect(await h.act('createGoal', { title: 'x' }, h.human(h.guest))).toMatchObject({ status: 'forbidden', reason: { key: 'act.viewer' } })
    await h.act('deleteGoal', { id: foreign }, h.human(h.owner))
    expect(await h.act('purgeGoal', { id: foreign }, h.agent('scout'))).toMatchObject({ status: 'pending' })
    expect(EntityId(foreign)).toBe(foreign)
  })
})

describe('shared task rate', () => {
  it('resolves the share of done tasks that every member can read, and nothing for another scope', async () => {
    const h = await fixture()
    const resolver = (binding: unknown) => (h.ctx.objectives as unknown as { resolvers: Map<string, { resolve(b: unknown, c: { signal: AbortSignal }): Promise<unknown> }> }).resolvers.get('task-rate')!.resolve(binding, { signal: new AbortController().signal })
    const scope = { kind: 'task-rate', scope: { kind: 'space-shared-tasks', id: h.space.id } }
    expect(await resolver(scope)).toEqual({ denominator: 0 })
    expect(await resolver({ kind: 'task-rate', scope: { kind: 'space-shared-tasks', id: 'elsewhere' } })).toEqual({ missing: true })
    expect(await resolver({ kind: 'record-aggregate' })).toEqual({ missing: true })
    const readable = stubTasks(h)
    expect(await resolver(scope)).toMatchObject({ value: 0.5 })
    readable.mockReturnValue(undefined)
    expect(await resolver(scope)).toEqual({ denominator: 0 })
    vi.spyOn(h.registry, 'listMembers').mockReturnValue([])
    expect(await resolver(scope)).toEqual({ denominator: 0 })
  })
})
