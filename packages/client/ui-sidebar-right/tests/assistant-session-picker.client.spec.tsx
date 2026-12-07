// @vitest-environment jsdom
/** Existing conversation choices remain explicit and searchable in the assistant. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { TranslateNS } from '@moonweaveai/orsus-client-locale/client'
import { AssistantSessionPicker, assistantSessionChoices } from '../src/client/assistant-session-picker.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
const A = 'session-a' as SessionId
const B = 'session-b' as SessionId
const choices = [{ id: A, title: 'Source comparison' }, { id: B, title: 'Replication review' }]
const dictionary: Readonly<Record<string, string>> = en
const t: TranslateNS<'sidebarRight'> = key => dictionary[key] ?? key

it('excludes inaccessible managed conversations and withholds choices during authorization lookup or failure', () => {
  const catalog = { ids: [A, B], byId: {
    [A]: { id: A, displayTitle: 'Source comparison', running: false, blank: false, retainedBy: {}, updatedAt: 1 },
    [B]: { id: B, displayTitle: 'Restricted review', running: false, blank: false, retainedBy: {}, updatedAt: 2 },
  } }
  const hierarchy = { pending: false, error: null, hidden: new Set([B]) }
  expect(assistantSessionChoices(catalog, hierarchy)).toEqual([choices[0]])
  expect(assistantSessionChoices(catalog, { ...hierarchy, pending: true })).toEqual([])
  expect(assistantSessionChoices(catalog, { ...hierarchy, error: 'Authorization lookup failed' })).toEqual([])
})

it('searches and switches existing conversation A to B and back without inventing another choice', async () => {
  const onSelect = vi.fn(async () => {})
  const props = { choices, pending: false, failed: false, onSelect, t }
  const view = render(<AssistantSessionPicker {...props} sessionId={A} />)
  fireEvent.click(screen.getByRole('button', { name: en['assistant.choose'] }))
  fireEvent.change(screen.getByRole('textbox', { name: en['assistant.search'] }), { target: { value: 'Replication' } })
  expect(screen.queryByRole('menuitem', { name: 'Source comparison' })).toBeNull()
  fireEvent.click(screen.getByRole('menuitem', { name: 'Replication review' }))
  await waitFor(() => { expect(onSelect).toHaveBeenCalledExactlyOnceWith(B) })
  view.rerender(<AssistantSessionPicker {...props} sessionId={B} />)
  fireEvent.click(screen.getByRole('button', { name: en['assistant.choose'] }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Source comparison' }))
  await waitFor(() => { expect(onSelect).toHaveBeenLastCalledWith(A) })
  expect(onSelect).toHaveBeenCalledTimes(2)
})

it('shows a loading state and a searchable empty state without offering creation', () => {
  const props = { sessionId: A, choices: [], failed: false, onSelect: vi.fn(async () => {}), t }
  const view = render(<AssistantSessionPicker {...props} pending />)
  fireEvent.click(screen.getByRole('button', { name: en['assistant.choose'] }))
  expect(screen.getByRole('status').textContent).toBe(en['assistant.loading'])
  expect(screen.queryByRole('menuitem')).toBeNull()
  view.rerender(<AssistantSessionPicker {...props} pending={false} />)
  expect(screen.getByRole('status').textContent).toBe(en['assistant.noMatches'])
})

it('filters resident-*, subagents, non-current blanks, and foreign Space sessions, sanitizes opaque titles, and indents children', () => {
  const residentId = 'resident-550e8400-e29b-41d4-a716-446655440000' as SessionId
  const subagentId = 'sub-1' as SessionId
  const blankOtherId = 'blank-other' as SessionId
  const blankCurrentId = 'blank-current' as SessionId
  const childId = 'child-a' as SessionId
  const opaqueUuidId = '550e8400-e29b-41d4-a716-446655440000' as SessionId
  const foreignId = 'foreign-space' as SessionId
  const catalog = {
    ids: [A, childId, residentId, subagentId, blankOtherId, blankCurrentId, opaqueUuidId, foreignId],
    byId: {
      [A]: { id: A, displayTitle: 'Parent plan', running: false, blank: false, retainedBy: {}, updatedAt: 10 },
      [childId]: { id: childId, displayTitle: 'Forked branch', parentId: A, running: false, blank: false, retainedBy: {}, updatedAt: 9 },
      [residentId]: { id: residentId, displayTitle: residentId, running: false, blank: false, retainedBy: {}, updatedAt: 8 },
      [subagentId]: { id: subagentId, displayTitle: 'Worker', origin: 'subagent' as const, parentId: A, running: false, blank: false, retainedBy: {}, updatedAt: 7 },
      [blankOtherId]: { id: blankOtherId, displayTitle: '', running: false, blank: true, retainedBy: {}, updatedAt: 6 },
      [blankCurrentId]: { id: blankCurrentId, displayTitle: '', running: false, blank: true, retainedBy: {}, updatedAt: 5 },
      [opaqueUuidId]: { id: opaqueUuidId, displayTitle: 'default-workspace', title: opaqueUuidId, running: false, blank: false, retainedBy: {}, updatedAt: 4 },
      [foreignId]: { id: foreignId, displayTitle: 'Space B secret', running: false, blank: false, retainedBy: {}, updatedAt: 12 },
    },
  }
  const hierarchy = { pending: false, error: null, hidden: new Set<SessionId>() }
  const result = assistantSessionChoices(catalog, hierarchy, {
    currentSessionId: blankCurrentId,
    isAdmitted: id => id !== foreignId,
  })
  expect(result).toEqual([
    { id: A, title: 'Parent plan' },
    { id: childId, title: 'Forked branch', depth: 1 },
    { id: blankCurrentId, title: '', blank: true },
    { id: opaqueUuidId, title: '' },
  ])

  render(
    <AssistantSessionPicker
      sessionId={blankCurrentId}
      choices={result}
      pending={false}
      failed={false}
      onSelect={vi.fn(async () => {})}
      t={t}
    />,
  )
  expect(screen.getByRole('button', { name: en['assistant.choose'] }).textContent).toContain(en['assistant.new'])
  fireEvent.click(screen.getByRole('button', { name: en['assistant.choose'] }))
  expect(screen.getByRole('menuitem', { name: en['assistant.untitled'] })).toBeTruthy()
  expect(screen.queryByText(/default-workspace|resident-|550e8400/)).toBeNull()
  const childSpan = screen.getByText('Forked branch')
  expect(childSpan.getAttribute('data-depth')).toBe('1')
})
