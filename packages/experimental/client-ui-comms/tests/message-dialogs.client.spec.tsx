// @vitest-environment jsdom
/** The forward and task dialogs opened from one message. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { ForwardDialog, TaskDialog } from '../src/messages/MessageDialogs.tsx'
import { en } from '../src/messages/locales.ts'

afterEach(cleanup)

const t = makeTranslate(en)

describe('ForwardDialog', () => {
  it('forwards to the conversations checked', () => {
    const onForward = vi.fn()
    render(<ForwardDialog t={t} targets={[{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }]} onForward={onForward} onClose={vi.fn()} />)
    const submit = () => screen.getByRole('button', { name: /^Forward/ })
    expect(submit().hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Alpha' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Beta' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Beta' }))
    fireEvent.click(submit())
    expect(onForward).toHaveBeenCalledWith(['a'])
  })

  it('says when there is nowhere to forward to', () => {
    render(<ForwardDialog t={t} targets={[]} onForward={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText(en.noOtherWritableConversations)).toBeTruthy()
  })
})

describe('TaskDialog', () => {
  it('selects the first project once the projects load behind the open dialog', () => {
    const onCreate = vi.fn()
    const dialog = (projects: readonly { id: string; name: string }[]) => (
      <TaskDialog t={t} text="Ship it" projects={projects} onCreate={onCreate} onClose={vi.fn()} />
    )
    render(dialog([])).rerender(dialog([{ id: 'p1', name: 'Launch' }]))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.createTask) }))
    expect(onCreate).toHaveBeenCalledWith({ title: 'Ship it', desc: 'Ship it', project: 'p1' })
  })

  it('starts from the message and needs a title', () => {
    const onCreate = vi.fn()
    render(<TaskDialog t={t} text={'Ship it\nby Friday'} projects={[{ id: 'p1', name: 'Launch' }]} onCreate={onCreate} onClose={vi.fn()} />)
    const title = screen.getByRole('textbox', { name: en.taskTitle })
    fireEvent.change(title, { target: { value: '  ' } })
    expect(screen.getByRole('button', { name: new RegExp(en.createTask) }).hasAttribute('disabled')).toBe(true)
    fireEvent.change(title, { target: { value: ' Ship ' } })
    fireEvent.change(screen.getByRole('textbox', { name: en.taskDescription }), { target: { value: 'Details' } })
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.createTask) }))
    expect(onCreate).toHaveBeenCalledWith({ title: 'Ship', desc: 'Details', project: 'p1' })
  })
})
