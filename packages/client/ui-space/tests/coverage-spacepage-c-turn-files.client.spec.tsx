// @vitest-environment jsdom
/** Files cited in an assistant turn, their line diffs, and task settings rendered without a loaded snapshot. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SpaceTaskAdvanced, TurnFiles } from '../src/client/SpacePage.tsx'
import type { SpaceScreen } from '../src/client/store-types.ts'
import { disposeFixtures, fixture, t } from './coverage-spacepage-c-fixture.tsx'

afterEach(async () => { cleanup(); await disposeFixtures() })

const citation = (id: string, pageId: string | null, revisionId: string | null, seq: number | null, extra: object = {}) =>
  ({ id, sessionId: 's1', pageId, revisionId, sessionSeq: seq, includedInPrompt: true, purpose: 'p', ...extra })

it('chips each cited page once with its diff against the predecessor revision', async () => {
  const f = await fixture()
  const base = f.store.getSnapshot()
  const open = vi.fn()
  const snapshot = (value: object): SpaceScreen => ({ ...base, snapshot: { ...base.snapshot, ...value } as never })
  const pages = [{ id: 'p1', title: 'Alpha' }, { id: 'p2', title: 'Beta' }, { id: 'p3', title: 'Gamma' }]
  const revisions = [{ id: 'r0', predecessorId: null, text: 'one\ntwo\n' }, { id: 'r1', predecessorId: 'r0', text: 'one\nthree\nfour\n' },
    { id: 'r2', predecessorId: 'missing', text: 'solo\n' }, { id: 'r3', predecessorId: null, text: 'fresh\n' }]
  const screenValue = snapshot({ pages, revisions, citations: [
    citation('c1', 'p1', 'r1', 5), citation('c1b', 'p1', 'r1', 6), citation('c2', 'p2', 'r2', 6), citation('c3', 'p3', 'rx', 7),
    citation('c4', null, null, 5), citation('c5', 'gone', 'r3', 5), citation('c6', 'p1', 'r3', 99), citation('c7', 'p1', 'r3', null),
    citation('c8', 'p1', 'r3', 5, { includedInPrompt: false }), citation('c9', 'p1', 'r3', 5, { sessionId: 'other' }),
  ] })
  const render1 = (turn: object, value: SpaceScreen) => {
    const props: Parameters<typeof TurnFiles>[0] = { sessionId: 's1', turn, openPage: open, useSpace: (select: (screen: SpaceScreen) => unknown) => select(value) } as never
    return render(<TurnFiles {...props} />)
  }
  const view = render1({ start: { seq: 5 }, end: { seq: 7 } }, screenValue)
  const chips = view.container.querySelectorAll('button')
  expect([...chips].map(chip => chip.textContent)).toEqual(['Alpha +2 -1', 'Beta +1 -0', 'Gamma +0 -0'])
  fireEvent.click(chips[0]!)
  expect(open).toHaveBeenCalledWith('p1')
  cleanup()
  expect(render1({ start: { seq: 5 } }, screenValue).container.querySelectorAll('button').length).toBe(3)
  cleanup()
  expect(render1({}, screenValue).container.firstChild).toBeNull()
  cleanup()
  expect(render1({ start: { seq: 5 } }, { ...base, snapshot: null }).container.firstChild).toBeNull()
})

it('renders task settings and the plan editor with no snapshot loaded', async () => {
  const f = await fixture()
  const empty: SpaceScreen = { ...f.store.getSnapshot(), snapshot: null }
  render(<SpaceTaskAdvanced taskId="task" screen={empty} actions={f.actions} t={t} showBrief />)
  fireEvent.click(screen.getByText(t('task.details')))
  const priority = screen.getByRole<HTMLInputElement>('spinbutton', { name: t('task.priority') })
  const save = vi.spyOn(f.actions, 'saveAgreement').mockResolvedValue(undefined)
  fireEvent.focus(priority)
  fireEvent.change(priority, { target: { value: '2' } })
  fireEvent.blur(priority)
  fireEvent.click(screen.getByRole('button', { name: t('task.decreasePriority') }))
  expect(save).toHaveBeenCalledWith({ priority: 2 }, 1, 'task')
  expect(save).toHaveBeenCalledWith({ priority: -1 }, undefined, 'task')
  fireEvent.click(screen.getByRole('button', { name: t('task.currency') }))
  fireEvent.click(screen.getByRole('menuitem', { name: /^USD/u }))
  expect(save).toHaveBeenCalledWith({ budget: { currency: 'USD', amount: 0 } }, undefined, 'task')
  const amount = screen.getByRole<HTMLInputElement>('spinbutton', { name: t('task.amount') })
  expect(amount.disabled).toBe(true)
  fireEvent.focus(amount)
  fireEvent.blur(amount)
  expect(screen.queryByText(t('task.checks'))).toBeNull()
})
