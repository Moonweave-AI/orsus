// @vitest-environment jsdom
/** Regression tests for S2 client-ui-goals-dashboards fixes: KR weight, Check-In @/[[ entity picker, KRCard avatar, and safe excerpts. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { EntityAdapter } from '@moonweaveai/orsus-client-ui-entity-surface/client'
import { registerGoalEntityAdapter } from '../src/client/entity-adapter.tsx'
import { GoalPeek } from '../src/goals/GoalPeek.tsx'
import type { GoalRow, GoalsAux } from '../src/goals/Goals.tsx'
import { en } from '../src/goals/locales.ts'
import { goalProgress } from '../src/goals/model.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const t = makeTranslate(en)
const NOW = Date.UTC(2026, 10, 15, 12, 0)
const DAY = 86_400_000

const aux: GoalsAux = {
  people: [
    { id: 'yuki', name: 'Yuki Lin', kind: 'human' },
    { id: 'atlas', name: 'Atlas', kind: 'agent' },
  ],
  projects: [
    { id: 'proj-1', name: 'Cantilune', active: true, lead: 'yuki', done: 3, total: 5, state: 'running' },
  ],
  approvals: [],
}

describe('S2 client-ui-goals-dashboards fixes', () => {
  it('computes goalProgress using KR weights', () => {
    const weightedGoal = {
      state: 'active' as const,
      krs: [
        { id: 'kr1', name: 'Heavy', start: 0, current: 100, target: 100, unit: '%', weight: 3, updatedAt: NOW, updatedBy: 'yuki' },
        { id: 'kr2', name: 'Light', start: 0, current: 0, target: 100, unit: '%', weight: 1, updatedAt: NOW, updatedBy: 'yuki' },
      ],
      projects: ['proj-1'],
    }
    // (1.0 * 3 + 0.0 * 1) / 4 = 0.75
    expect(goalProgress(weightedGoal).fraction).toBeCloseTo(0.75, 5)
  })

  it('inserts canonical entity links via @ and [[ pickers in Check-In composer and never splits markdown links in goal excerpts', () => {
    const longDesc = `${'A'.repeat(150)} [Atlas](orsus://person/atlas) trailing text`
    const sampleGoal: GoalRow = {
      id: 'g1',
      title: 'Ship S2',
      desc: longDesc,
      owner: 'yuki',
      people: ['yuki', 'atlas'],
      startsAt: NOW - 10 * DAY,
      endsAt: NOW + 20 * DAY,
      state: 'active',
      confidence: 'on',
      krs: [
        { id: 'kr1', name: 'Complete milestones', start: 0, current: 5, target: 10, unit: '', weight: 2, updatedAt: NOW, updatedBy: 'atlas' },
      ],
      projects: ['proj-1'],
      checkins: [],
    }

    // Safe excerpt truncation via registered goal entity adapter does not leave broken markdown link syntax
    let capturedAdapter: EntityAdapter | undefined
    const goalEntity = {
      id: 'g1' as never,
      rev: 1,
      title: sampleGoal.title,
      desc: longDesc,
      owner: sampleGoal.owner,
      state: 'active' as const,
      confidence: 'on' as const,
      startsAt: sampleGoal.startsAt,
      endsAt: sampleGoal.endsAt,
      krs: [],
      projects: [],
      checkins: [],
    }
    const store = {
      getSnapshot: () => ({ link: 'live', kinds: { goal: { status: 'ready', items: [goalEntity], byId: new Map([['g1', goalEntity]]) } } }),
      view: () => ({ status: 'ready', items: [goalEntity], byId: new Map([['g1', goalEntity]]) }),
      subscribe: () => () => {},
      load: vi.fn(),
    }
    registerGoalEntityAdapter(
      { register: (adapter: EntityAdapter) => { capturedAdapter = adapter; return () => {} } } as never,
      { store: store as never, t, openGoalsPanel: vi.fn() },
    )
    expect(typeof capturedAdapter?.peek).toBe('function')
    const snapshot = capturedAdapter?.peek?.('g1')
    expect(snapshot?.excerpt).toBeDefined()
    expect(snapshot?.excerpt).not.toMatch(/\[[^\]]*\]\(orsus:\/\/[^)]*$/u)

    render(
      <GoalPeek
        t={t}
        goal={sampleGoal}
        people={aux.people}
        projects={aux.projects}
        approvals={[]}
        activity={[]}
        personOf={id => aux.people.find(p => p.id === id)}
        nameOf={id => aux.people.find(p => p.id === id)?.name ?? id}
        now={NOW}
        ops={{
          update: vi.fn(async () => true),
          checkIn: vi.fn(async () => true),
          addKr: vi.fn(async () => true),
          updateKr: vi.fn(async () => true),
          removeKr: vi.fn(async () => true),
          link: vi.fn(async () => true),
          archive: vi.fn(async () => true),
          restore: vi.fn(async () => true),
          remove: vi.fn(async () => true),
        } as never}
      />,
    )

    const noteBox = screen.getByPlaceholderText(t('checkIn.text'))
    fireEvent.change(noteBox, { target: { value: 'Review with @At', selectionStart: 15 } })
    fireEvent.mouseDown(screen.getByRole('option', { name: /Atlas/ }))
    expect((noteBox as HTMLTextAreaElement).value).toContain('[Atlas](orsus://person/atlas)')

    // [[ picker inserts project link
    const curVal = (noteBox as HTMLTextAreaElement).value
    const nextVal = `${curVal}[[Can`
    fireEvent.change(noteBox, { target: { value: nextVal, selectionStart: nextVal.length } })
    fireEvent.mouseDown(screen.getByRole('option', { name: /Cantilune/ }))
    expect((noteBox as HTMLTextAreaElement).value).toContain('[Cantilune](orsus://project/proj-1)')
  })
})
