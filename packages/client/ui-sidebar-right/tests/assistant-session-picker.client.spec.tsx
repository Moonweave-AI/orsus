// @vitest-environment jsdom
/** Existing conversation choices remain explicit and searchable in the assistant. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type { TranslateNS } from '@moonweaveai/cantilune-client-locale/client'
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
