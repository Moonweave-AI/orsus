// @vitest-environment jsdom
/** The header title: its rename affordance and the editor it opens. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { SessionHeaderTitle } from '../src/client/session-actions/RenameSession.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

/** Workspace snapshot hook with the named archived Sessions. */
const workspaces = (archivedSessionIds: readonly string[]) => <T,>(select: (state: { archivedSessionIds: readonly string[] }) => T): T =>
  select({ archivedSessionIds })
const active = workspaces([])

describe('SessionHeaderTitle', () => {
  it('shows the rename pencil with the title and opens the editor from either', () => {
    const props = {
      sessionId: 's1', displayTitle: 'Fix login timeout', useWorkspaces: active, renameSession: vi.fn(), t: makeTranslate(zh),
    } as never as Parameters<typeof SessionHeaderTitle>[0]
    const view = render(<SessionHeaderTitle {...props} />)
    const pencil = view.container.querySelector('[data-title-pencil]')!
    expect(pencil.querySelector('svg')).not.toBeNull()
    fireEvent.click(pencil)
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('Fix login timeout')
  })

  it('leaves keys to an input method, discards on Escape, and saves on Enter', async () => {
    const renameSession = vi.fn(async () => {})
    const props = {
      sessionId: 's1', displayTitle: 'Fix login timeout', useWorkspaces: active, renameSession, t: makeTranslate(zh),
    } as never as Parameters<typeof SessionHeaderTitle>[0]
    const view = render(<SessionHeaderTitle {...props} />)
    const open = (text: string): HTMLInputElement => {
      fireEvent.click(view.container.querySelector('[data-title-pencil]')!)
      const input = screen.getByRole<HTMLInputElement>('textbox')
      input.focus()
      fireEvent.change(input, { target: { value: text } })
      return input
    }

    const first = open('登录超时')
    for (const key of ['Enter', 'Escape']) {
      fireEvent.keyDown(first, { key, isComposing: true })
      fireEvent.keyDown(first, { key, keyCode: 229 })
    }
    fireEvent.keyDown(first, { key: 'a' })
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('登录超时')
    expect(document.activeElement).toBe(first)
    expect(renameSession).not.toHaveBeenCalled()

    await act(async () => { fireEvent.keyDown(first, { key: 'Escape' }) })
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(renameSession).not.toHaveBeenCalled()

    const second = open('登录超时')
    await act(async () => { fireEvent.keyDown(second, { key: 'Enter' }) })
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(renameSession).toHaveBeenCalledExactlyOnceWith('s1', '登录超时')
  })

  it('names an untitled Session on its title button', () => {
    const props = {
      sessionId: 's1', displayTitle: '', useWorkspaces: active, renameSession: vi.fn(), t: makeTranslate(zh),
    } as never as Parameters<typeof SessionHeaderTitle>[0]
    render(<SessionHeaderTitle {...props} />)
    expect(screen.getByRole('button').textContent).toBe(zh['session.untitled'])
  })

  it('shows an archived Session under its plain name', () => {
    const props = {
      sessionId: 's1', displayTitle: 'Fix login timeout', useWorkspaces: workspaces(['s1']), renameSession: vi.fn(), t: makeTranslate(zh),
    } as never as Parameters<typeof SessionHeaderTitle>[0]
    const view = render(<SessionHeaderTitle {...props} />)
    expect(view.container.textContent).toBe('Fix login timeout')
    expect(screen.queryByRole('button')).toBeNull()
    view.rerender(<SessionHeaderTitle {...props} displayTitle="" />)
    expect(view.container.textContent).toBe(zh['session.untitled'])
  })

  it('shows a localized actionable error without leaking raw failure text when rename fails', async () => {
    const renameSession = vi.fn(async () => { throw new Error('SQLITE_READONLY') })
    const props = {
      sessionId: 's1', displayTitle: 'Fix login timeout', useWorkspaces: active, renameSession, t: makeTranslate(zh),
    } as never as Parameters<typeof SessionHeaderTitle>[0]
    const view = render(<SessionHeaderTitle {...props} />)
    fireEvent.click(view.container.querySelector('[data-title-pencil]')!)
    const input = screen.getByRole<HTMLInputElement>('textbox')
    fireEvent.change(input, { target: { value: 'New title' } })
    await act(async () => { fireEvent.blur(input) })
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(zh['rename.session.failed'])
    expect(alert.textContent).not.toContain('SQLITE_READONLY')
  })
})
