// @vitest-environment jsdom
/** Regression tests for S2 client-ui-goals-dashboards fixes: Check-In @/[[ entity picker, KRCard avatar, and safe excerpts. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { EntityAdapter } from '@moonweaveai/orsus-client-ui-entity-surface/client'
import { registerGoalEntityAdapter } from '../src/client/entity-adapter.tsx'
import { GoalCheckInComposer } from '../src/goals/GoalCheckIns.tsx'
import { GoalPeek } from '../src/goals/GoalPeek.tsx'
import { NewGoalDialog } from '../src/goals/NewGoalDialog.tsx'
import type { GoalRow, GoalsAux } from '../src/goals/Goals.tsx'
import { en } from '../src/goals/locales.ts'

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
    { id: 'proj-1', name: 'Orsus', active: true, lead: 'yuki', done: 3, total: 5, state: 'running' },
  ],
  approvals: [],
}

describe('S2 client-ui-goals-dashboards fixes', () => {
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
      progress: 0.5,
      krs: [
        { id: 'kr1', name: 'Complete milestones', start: 0, current: 5, target: 10, progress: 0.5, unit: '', weight: 2, updatedAt: NOW, updatedBy: 'atlas' },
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
    const nextVal = `${curVal}[[Ors`
    fireEvent.change(noteBox, { target: { value: nextVal, selectionStart: nextVal.length } })
    fireEvent.mouseDown(screen.getByRole('option', { name: /Orsus/ }))
    expect((noteBox as HTMLTextAreaElement).value).toContain('[Orsus](orsus://project/proj-1)')
  })
})

describe('check-in text and repeated submissions', () => {
  const t = makeTranslate(en)
  const composer = (goalId: string, health: 'on' | 'risk', onPost: () => Promise<boolean>) => (
    <GoalCheckInComposer
      t={t} goalId={goalId} defaultHealth={health} people={[]} projects={[]} composerRef={{ current: null }} onPost={onPost}
    />
  )
  const field = () => screen.getByLabelText<HTMLTextAreaElement>(en['checkIn.write'])
  const press = (name: string) => { fireEvent.click(screen.getByRole('button', { name })) }

  it('keeps the text when only the confidence changes, and clears it for another goal', () => {
    const onPost = vi.fn(async () => true)
    const view = render(composer('g1', 'on', onPost))
    fireEvent.change(field(), { target: { value: 'Half written' } })
    view.rerender(composer('g1', 'risk', onPost))
    expect(field().value).toBe('Half written')
    expect(screen.getByRole('button', { name: en['health.risk'] }).getAttribute('aria-pressed')).toBe('true')
    view.rerender(composer('g2', 'risk', onPost))
    expect(field().value).toBe('')
  })

  it.each(['checkIn.post', 'checkIn.saveDraft'] as const)('keeps the text of a refused %s and waits while it runs', async (key) => {
    let settle: (ok: boolean) => void = () => undefined
    const onPost = vi.fn(() => new Promise<boolean>((resolve) => { settle = resolve }))
    render(composer('g1', 'on', onPost))
    fireEvent.change(field(), { target: { value: 'Steady' } })
    press(en[key])
    for (const name of [en['checkIn.post'], en['checkIn.saveDraft']]) {
      expect(screen.getByRole('button', { name }).getAttribute('aria-busy')).toBe('true')
    }
    press(en[key])
    expect(onPost).toHaveBeenCalledOnce()
    await act(async () => { settle(false); await Promise.resolve() })
    expect(field().value).toBe('Steady')
    press(en[key])
    await act(async () => { settle(true); await Promise.resolve() })
    expect(field().value).toBe('')
  })

  it('creates a goal once when Create and Cmd+Enter are repeated', async () => {
    let settle: (ok: boolean) => void = () => undefined
    const onCreate = vi.fn(() => new Promise<boolean>((resolve) => { settle = resolve }))
    render(<NewGoalDialog t={t} people={[]} defaultOwner={null} existingTitles={[]} now={NOW} onClose={vi.fn()} onCreate={onCreate} />)
    const title = screen.getByLabelText(en.goalTitle)
    fireEvent.change(title, { target: { value: 'Double WAU' } })
    const create = screen.getByRole('button', { name: new RegExp(en.create) })
    fireEvent.click(create)
    fireEvent.click(create)
    fireEvent.keyDown(title, { key: 'Enter', metaKey: true })
    expect(onCreate).toHaveBeenCalledOnce()
    expect(create.hasAttribute('disabled')).toBe(true)
    await act(async () => { settle(false); await Promise.resolve() })
    expect(create.hasAttribute('disabled')).toBe(false)
  })
})
