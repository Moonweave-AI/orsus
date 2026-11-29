/** Goals controller validation, authorization rechecks inside writes, error mapping, and projection details. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KeyResultView, Objective, ObjectiveBindingResolver } from '@moonweaveai/dsh-experimental-objectives'
import {
  CheckInNotFound, KeyResultBound, KeyResultNotFound, ObjectiveNotFound, ObjectivesAuthorityDenied, ObjectivesInvalid,
  ObjectivesLimitExceeded,
} from '@moonweaveai/dsh-experimental-objectives'
import { disposeFixtures, fixture } from './goals-controller.support.host.ts'
import { hostNode } from './support.host.ts'

afterEach(disposeFixtures)

const signal = (): AbortSignal => new AbortController().signal
const ada = { kind: 'human', principal: 'ada' } as const

type Fixture = ReturnType<typeof fixture>
type WriteCheck = (row: Objective) => void

function ownedObjective(extra: Partial<Objective> = {}): Objective {
  return { ...hostNode().objective, owner: ada, state: 'active', ...extra }
}

/** Own an objective and run the write check the controller hands to the service against `current`. */
function runChecks(f: Fixture, current: Objective = ownedObjective(), before: () => void = () => {}): void {
  f.objective.mockReturnValue(current)
  f.updateObjective.mockImplementation((async (id: string, _patch: unknown, authorize: WriteCheck) => {
    before()
    authorize(current)
    return { id }
  }) as never)
}

describe('updateObjective input checks', () => {
  const id = hostNode().objective.id
  it.each([
    { title: ' ' }, { state: 'bogus' }, { confidence: 'bogus' }, { startsAt: 1 }, { endsAt: 9 }, { startsAt: 5, endsAt: 5 },
    { startsAt: Number.NaN, endsAt: 5 }, { description: 'x'.repeat(100_000) }, { ownerId: ' ' },
  ])('refuses %j', async (patch) => {
    const f = fixture()
    runChecks(f)
    await expect(f.controller.updateObjective({ objectiveId: id, ...patch } as never, signal()))
      .rejects.toMatchObject({ code: 'goals/invalid' })
    expect(f.updateObjective).not.toHaveBeenCalled()
  })

  it('saves period, owner, confidence and description together', async () => {
    const f = fixture()
    runChecks(f)
    await expect(f.controller.updateObjective({
      objectiveId: id, startsAt: 2, endsAt: 8, ownerId: 'ada', confidence: 'at-risk', description: 'Why', state: 'active',
    }, signal())).resolves.toEqual({ id })
    expect(f.updateObjective).toHaveBeenCalledWith(id, {
      description: 'Why', state: 'active', period: { startsAt: 2, endsAt: 8 }, owner: ada, confidence: 'at-risk',
    }, expect.any(Function))
  })

  it('refuses an owner who is not offered to the member', async () => {
    const f = fixture()
    runChecks(f)
    await expect(f.controller.updateObjective({ objectiveId: id, ownerId: 'bo' }, signal()))
      .rejects.toMatchObject({ code: 'goals/forbidden' })
  })

  it('keeps stored links when the replacement list omits them', async () => {
    const f = fixture()
    runChecks(f, ownedObjective())
    await f.controller.updateObjective({ objectiveId: id, projectIds: ['beta'] }, signal())
    expect(f.updateObjective).toHaveBeenCalledWith(id, { projects: ['beta'] }, expect.any(Function))
  })
})

describe('write rechecks inside the objective service', () => {
  const id = hostNode().objective.id
  const run = (f: Fixture) => f.controller.updateObjective({ objectiveId: id, title: 'T' }, signal())

  it('refuses when the member changed, lost write access, or no longer owns an open goal', async () => {
    const swapped = fixture()
    runChecks(swapped, ownedObjective(), () => swapped.verifiedSpaceMember.mockReturnValue({ spaceId: 'space', principalId: 'bo' }))
    await expect(run(swapped)).rejects.toMatchObject({ code: 'goals/forbidden' })

    const demoted = fixture()
    runChecks(demoted, ownedObjective(), () => Object.assign(demoted.ctx.spaceRegistry, { listMembers: () => [] }))
    await expect(run(demoted)).rejects.toMatchObject({ code: 'goals/forbidden' })

    for (const current of [
      ownedObjective({ archived: true }), ownedObjective({ state: 'achieved' }), ownedObjective({ owner: { kind: 'circle', circle: 'c' } as never }),
      ownedObjective({ owner: { kind: 'human', principal: 'bo' } }),
    ]) {
      const f = fixture()
      runChecks(f, current)
      f.objective.mockReturnValueOnce(ownedObjective())
      await expect(run(f)).rejects.toMatchObject({ code: 'goals/forbidden' })
    }
  })

  it('refuses to start when the goal is missing and stops when the request is canceled in the write', async () => {
    const f = fixture()
    f.objective.mockReturnValue(undefined)
    await expect(run(f)).rejects.toMatchObject({ code: 'goals/forbidden' })
    const aborted = new AbortController()
    const g = fixture()
    g.objective.mockReturnValue(ownedObjective())
    g.updateObjective.mockImplementation((async (_id: string, _patch: unknown, authorize: WriteCheck) => {
      aborted.abort()
      authorize(ownedObjective())
      return { id }
    }) as never)
    await expect(g.controller.updateObjective({ objectiveId: id, title: 'T' }, aborted.signal)).rejects.toBeDefined()
  })

  it('rechecks the new owner and the new projects against the active member', async () => {
    const f = fixture()
    runChecks(f, ownedObjective(), () => {
      Object.assign(f.ctx.spaceRegistry, { listMembers: () => [{ principalId: 'ada', status: 'active', role: 'member' }] })
    })
    await expect(f.controller.updateObjective({ objectiveId: id, ownerId: 'ada', projectIds: ['beta'] }, signal()))
      .resolves.toEqual({ id })
  })
})

describe('service failures map to Remote codes', () => {
  const id = hostNode().objective.id
  it.each([
    [new ObjectivesInvalid('x'), 'goals/invalid'],
    [new KeyResultBound('kr' as never), 'goals/forbidden'],
    [new KeyResultNotFound('kr' as never), 'goals/forbidden'],
    [new ObjectiveNotFound(id), 'goals/forbidden'],
    [new CheckInNotFound('c' as never), 'goals/forbidden'],
    [new ObjectivesAuthorityDenied('owner', 'x'), 'goals/forbidden'],
    [new ObjectivesLimitExceeded('goals', 5), 'goals/limit'],
  ])('maps %s', async (failure, code) => {
    const f = fixture()
    runChecks(f)
    f.updateObjective.mockRejectedValueOnce(failure)
    await expect(f.controller.updateObjective({ objectiveId: id, title: 'T' }, signal())).rejects.toMatchObject({ code })
  })

  it('rethrows an unknown failure', async () => {
    const f = fixture()
    runChecks(f)
    f.updateObjective.mockRejectedValueOnce(new Error('disk'))
    await expect(f.controller.updateObjective({ objectiveId: id, title: 'T' }, signal())).rejects.toThrow('disk')
  })
})

describe('removeObjective failures', () => {
  const id = hostNode().objective.id
  it('maps a service rejection and rethrows anything else', async () => {
    const f = fixture()
    f.objective.mockReturnValue(ownedObjective())
    f.removeObjective.mockRejectedValueOnce(new ObjectivesInvalid('x'))
    await expect(f.controller.removeObjective({ objectiveId: id }, signal())).rejects.toMatchObject({ code: 'goals/invalid' })
    f.removeObjective.mockRejectedValueOnce(new Error('disk'))
    await expect(f.controller.removeObjective({ objectiveId: id }, signal())).rejects.toThrow('disk')
    await expect(f.controller.removeObjective(undefined as never, signal())).rejects.toMatchObject({ code: 'goals/invalid' })
  })
})

describe('setArchived', () => {
  const id = hostNode().objective.id
  const archive = (f: Fixture, request: unknown = { objectiveId: id, archived: true }) =>
    f.controller.setArchived(request as never, signal())

  it('archives and restores through a write check of the active owner', async () => {
    const f = fixture()
    runChecks(f)
    await expect(archive(f)).resolves.toEqual({ id })
    expect(f.updateObjective).toHaveBeenCalledWith(id, { archived: true }, expect.any(Function))
    await expect(archive(f, { objectiveId: id, archived: false })).resolves.toEqual({ id })
  })

  it.each([null, { objectiveId: ' ', archived: true }, { objectiveId: 'x', archived: 'yes' }])('refuses %j', async (request) => {
    const f = fixture()
    await expect(archive(f, request)).rejects.toMatchObject({ code: 'goals/invalid' })
  })

  it('refuses a member who changed, lost write access, or is not the human owner', async () => {
    const swapped = fixture()
    runChecks(swapped, ownedObjective(), () => swapped.verifiedSpaceMember.mockReturnValue({ spaceId: 'space', principalId: 'bo' }))
    await expect(archive(swapped)).rejects.toMatchObject({ code: 'goals/forbidden' })
    const demoted = fixture()
    runChecks(demoted, ownedObjective(), () => Object.assign(demoted.ctx.spaceRegistry, { listMembers: () => [] }))
    await expect(archive(demoted)).rejects.toMatchObject({ code: 'goals/forbidden' })
    for (const owner of [{ kind: 'circle', circle: 'c' }, { kind: 'human', principal: 'bo' }]) {
      const f = fixture()
      runChecks(f, ownedObjective({ owner: owner as never }))
      await expect(archive(f)).rejects.toMatchObject({ code: 'goals/forbidden' })
    }
  })

  it('stops a canceled request before the write', async () => {
    const f = fixture()
    const aborted = new AbortController()
    f.updateObjective.mockImplementation((async (_id: string, _patch: unknown, authorize: WriteCheck) => {
      aborted.abort()
      authorize(ownedObjective())
      return { id }
    }) as never)
    await expect(f.controller.setArchived({ objectiveId: id, archived: true }, aborted.signal)).rejects.toBeDefined()
  })
})

describe('createObjective with owner and confidence', () => {
  const request = { title: 'Goal', startsAt: 1, endsAt: 10 }
  it('stores a chosen owner and confidence, and refuses bad ones', async () => {
    const f = fixture()
    await f.controller.createObjective({ ...request, ownerId: 'ada', confidence: 'on-track', description: ' Why ' }, signal())
    expect(f.createObjective).toHaveBeenCalledWith(expect.objectContaining({ owner: ada, confidence: 'on-track', description: 'Why' }))
    await expect(f.controller.createObjective({ ...request, confidence: 'bogus' as never }, signal()))
      .rejects.toMatchObject({ code: 'goals/invalid' })
    await expect(f.controller.createObjective({ ...request, description: 'x'.repeat(100_000) }, signal()))
      .rejects.toMatchObject({ code: 'goals/invalid' })
    await expect(f.controller.createObjective({ ...request, ownerId: 'bo' }, signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
  })
})

describe('key result writes', () => {
  const root = hostNode()
  const result = (patch: Partial<KeyResultView> = {}): KeyResultView => ({ ...root.keyResults[0]!, setBy: ada, ...patch })
  const owned = (f: Fixture, row: KeyResultView = result()) => {
    f.objective.mockReturnValue(ownedObjective())
    f.keyResult.mockReturnValue(row)
  }

  it('refuses an add-result request without an objective', async () => {
    const f = fixture()
    await expect(f.controller.addKeyResult(undefined as never, signal())).rejects.toMatchObject({ code: 'goals/invalid' })
    await expect(f.controller.addKeyResult({ objectiveId: ' ', title: 'T', start: 0, goal: 1 }, signal()))
      .rejects.toMatchObject({ code: 'goals/invalid' })
  })

  it('records a trimmed note and refuses malformed check-ins', async () => {
    const f = fixture()
    owned(f)
    await f.controller.checkIn({ resultId: 'kr', value: 4, note: '  hi  ' }, signal())
    expect(f.recordValue).toHaveBeenLastCalledWith('kr', 4, ada, { authorize: expect.any(Function) as () => void, note: 'hi' })
    await f.controller.checkIn({ resultId: 'kr', value: 4, note: '   ' }, signal())
    expect(f.recordValue).toHaveBeenLastCalledWith('kr', 4, ada, { authorize: expect.any(Function) as () => void })
    for (const bad of [undefined, { resultId: ' ', value: 1 }, { resultId: 'kr', value: Number.NaN }, { resultId: 'kr', value: 1, note: 3 },
      { resultId: 'kr', value: 1, note: 'x'.repeat(5000) }]) {
      await expect(f.controller.checkIn(bad as never, signal())).rejects.toMatchObject({ code: 'goals/invalid' })
    }
    f.keyResult.mockReturnValue(undefined)
    await expect(f.controller.checkIn({ resultId: 'kr', value: 1 }, signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    f.keyResult.mockReturnValue(result({ binding: { kind: 'task-rate', scope: { kind: 'space-shared-tasks', id: 'space' } } as never }))
    await expect(f.controller.checkIn({ resultId: 'kr', value: 1 }, signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
  })

  it('removes a result the member set on their own goal', async () => {
    const f = fixture()
    owned(f)
    const removeKeyResult = vi.fn(async () => undefined)
    Object.assign(f.ctx.objectives, { removeKeyResult })
    await expect(f.controller.removeKeyResult({ resultId: 'kr' }, signal())).resolves.toEqual({ id: 'kr' })
    expect(removeKeyResult).toHaveBeenCalledWith('kr', ada, expect.any(Function))
    removeKeyResult.mockRejectedValueOnce(new KeyResultNotFound('kr' as never))
    await expect(f.controller.removeKeyResult({ resultId: 'kr' }, signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    removeKeyResult.mockRejectedValueOnce(new Error('disk'))
    await expect(f.controller.removeKeyResult({ resultId: 'kr' }, signal())).rejects.toThrow('disk')
  })

  it('refuses to remove a result that is missing, set by someone else, or on another member goal', async () => {
    const f = fixture()
    await expect(f.controller.removeKeyResult(undefined as never, signal())).rejects.toMatchObject({ code: 'goals/invalid' })
    await expect(f.controller.removeKeyResult({ resultId: ' ' }, signal())).rejects.toMatchObject({ code: 'goals/invalid' })
    f.keyResult.mockReturnValue(undefined)
    await expect(f.controller.removeKeyResult({ resultId: 'kr' }, signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    for (const setBy of [{ kind: 'agent', resident: 'scout' }, { kind: 'human', principal: 'bo' }]) {
      f.keyResult.mockReturnValue(result({ setBy: setBy as never }))
      await expect(f.controller.removeKeyResult({ resultId: 'kr' }, signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    }
    owned(f)
    f.objective.mockReturnValue(ownedObjective({ owner: { kind: 'human', principal: 'bo' } }))
    await expect(f.controller.removeKeyResult({ resultId: 'kr' }, signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
  })

  it('refuses to move without a request', async () => {
    const f = fixture()
    await expect(f.controller.moveKeyResult(undefined as never, signal())).rejects.toMatchObject({ code: 'goals/invalid' })
  })
})

describe('check-in input checks', () => {
  it('refuses requests without an identifier', async () => {
    const f = fixture()
    await expect(f.controller.publishCheckIn(undefined as never, signal())).rejects.toMatchObject({ code: 'goals/invalid' })
    await expect(f.controller.removeCheckIn(undefined as never, signal())).rejects.toMatchObject({ code: 'goals/invalid' })
    await expect(f.controller.postCheckIn(undefined as never, signal())).rejects.toMatchObject({ code: 'goals/invalid' })
  })
})

describe('projection details', () => {
  const root = hostNode()

  it('names a project lead and omits the summary when the workstream is unreadable', async () => {
    const node = { ...root, objective: { ...root.objective, projects: ['beta'] as never } }
    const f = fixture({ roots: [node] })
    Object.assign(f.ctx.spaceRegistry, { getPrincipal: () => ({ kind: 'account', displayName: 'Ada L' }) })
    expect((await f.controller.getTree(signal())).roots[0]?.projects?.[0]?.summary).toMatchObject({ leadName: 'Ada L' })

    Object.assign(f.ctx.spaceRegistry, {
      projectOverview: () => { throw Object.assign(new Error('closed'), { name: 'SpaceStateError' }) },
    })
    const bare = (await f.controller.getTree(signal())).roots[0]?.projects?.[0]
    expect(bare).toEqual({ id: 'beta', title: 'Beta' })

    Object.assign(f.ctx.spaceRegistry, { projectOverview: () => { throw new Error('registry down') } })
    await expect(f.controller.getTree(signal())).rejects.toThrow('registry down')
  })

  it('treats a non-human principal as unable to write', async () => {
    const f = fixture()
    Object.assign(f.ctx.spaceRegistry, { getPrincipal: () => ({ kind: 'service' }) })
    await expect(f.controller.createObjective({ title: 'T', startsAt: 1, endsAt: 2 }, signal()))
      .rejects.toMatchObject({ code: 'goals/forbidden' })
  })

  it('shows a project with no lead', async () => {
    const f = fixture({ roots: [{ ...root, objective: { ...root.objective, projects: ['alpha'] as never } }] })
    expect((await f.controller.getTree(signal())).roots[0]?.projects?.[0]?.summary).toEqual({ done: 0, total: 0, status: 'archived' })
  })

  it('offers every active teammate to an administrator and only themselves to a member', async () => {
    const people: Record<string, unknown> = {
      ada: { kind: 'account', displayName: 'Ada' }, bo: { kind: 'local-user', displayName: 'Bo' }, svc: { kind: 'service', displayName: 'Svc' },
    }
    const members = [
      { principalId: 'ada', status: 'active', role: 'admin' }, { principalId: 'bo', status: 'active', role: 'member' },
      { principalId: 'gu', status: 'active', role: 'guest' }, { principalId: 'svc', status: 'active', role: 'member' },
      { principalId: 'gone', status: 'removed', role: 'member' },
    ]
    const f = fixture()
    Object.assign(f.ctx.spaceRegistry, { getPrincipal: (id: string) => people[id], listMembers: () => members })
    expect((await f.controller.getTree(signal())).ownerChoices).toEqual([{ id: 'ada', name: 'Ada' }, { id: 'bo', name: 'Bo' }])
    runChecks(f)
    await expect(f.controller.updateObjective({ objectiveId: root.objective.id, ownerId: 'bo' }, signal()))
      .resolves.toEqual({ id: root.objective.id })
    Object.assign(f.ctx.spaceRegistry, { listMembers: () => [{ ...members[0]!, role: 'member' }, members[1]!] })
    expect((await f.controller.getTree(signal())).ownerChoices).toEqual([{ id: 'ada', name: 'Ada' }])
  })

  it('marks an owned draft goal with its description, confidence, removable results and history notes', async () => {
    const own = { ...root, objective: { ...root.objective, owner: ada, state: 'draft' as const, description: 'Why', confidence: 'on-track' as const },
      keyResults: [
        { ...root.keyResults[0]!, setBy: ada, history: [{ at: 1, value: 3, state: 'ok' as const, by: 'binding' as const, note: 'noted' }] },
        { ...root.keyResults[0]!, id: 'rate' as never, setBy: { kind: 'agent' as const, resident: 'scout' as never },
          binding: { kind: 'task-rate' as const, scope: { kind: 'space-shared-tasks' as const, id: 'space' } },
          lastChange: { at: 3, by: ada } },
      ] }
    const f = fixture({ roots: [own] })
    const [node] = (await f.controller.getTree(signal())).roots
    expect(node).toMatchObject({ description: 'Why', confidence: 'on-track', canCheckIn: true })
    expect(node?.keyResults[0]).toMatchObject({ removable: true, checkIn: true, movable: true, measurementSource: 'manual' })
    expect(node?.keyResults[0]?.history[0]).toMatchObject({ note: 'noted' })
    expect(node?.keyResults[1]).toMatchObject({ measurementSource: 'resolver', movable: true })
    expect(node?.keyResults[1]).not.toHaveProperty('removable')
    expect(node?.keyResults[1]).not.toHaveProperty('checkIn')
  })
})

describe('shared task completion rate', () => {
  const binding = { kind: 'task-rate', scope: { kind: 'space-shared-tasks', id: 'space' } } as const
  const resolver = (f: Fixture): ObjectiveBindingResolver => f.registerResolver.mock.calls[0]![1]
  const task = (extra: Record<string, unknown>) => ({
    id: 't', kind: 'task', lifecycle: 'active', status: 'done', parentId: null, aclMode: 'inherit', spaceId: 'space', headRevisionId: 'h', ...extra,
  })

  it('reads nothing for another binding kind and nothing measurable without members or tasks', async () => {
    const f = fixture()
    await expect(resolver(f).resolve({ kind: 'other' } as never, { signal: signal() })).resolves.toEqual({ missing: true })
    Object.assign(f.ctx.spaceRegistry, { listMembers: () => [] })
    await expect(resolver(f).resolve(binding, { signal: signal() })).resolves.toEqual({ denominator: 0 })
    Object.assign(f.ctx.spaceRegistry, {
      listMembers: () => [{ principalId: 'ada', status: 'active', role: 'member' }, { principalId: 'svc', status: 'active', role: 'member' }],
      getPrincipal: (id: string) => ({ kind: id === 'svc' ? 'service' : 'account' }),
      listPages: () => [task({ status: null }), task({ kind: 'note' }), task({ lifecycle: 'trashed' })],
    })
    await expect(resolver(f).resolve(binding, { signal: signal() })).resolves.toEqual({ denominator: 0 })
  })

  it('counts only tasks every active human member can read and stops when canceled', async () => {
    const f = fixture()
    Object.assign(f.ctx.spaceRegistry, {
      listPages: () => [task({ id: 'a' }), task({ id: 'b', status: 'open' }), task({ id: 'hidden' })],
      getSpace: () => ({ settings: { memberCanReadInherited: true } }),
      getPage: () => ({ spaceId: 'space', lifecycle: 'active', aclMode: 'inherit', parentId: null }),
      pageAudience: () => 'space',
      resolveReadableRevision: (id: string) => id === 'hidden' ? undefined : { id: 'h' },
    })
    await expect(resolver(f).resolve(binding, { signal: signal() })).resolves.toMatchObject({ value: 0.5 })
    const aborted = new AbortController()
    aborted.abort()
    await expect(resolver(f).resolve(binding, { signal: aborted.signal })).rejects.toBeDefined()
  })
})
