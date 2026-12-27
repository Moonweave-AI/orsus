// @vitest-environment jsdom
/** The inline message editor: keyboard commands, blocked states, and a resend that fails. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { EditTurn } from '../src/client/chat/EditTurn.tsx'
import { zh } from '../src/client/locale.ts'
import { failureMessage } from '../src/client/chat/failure-message.ts'

afterEach(cleanup)
const t = makeTranslate(zh) as never as Parameters<typeof EditTurn>[0]['t']

describe('EditTurn', () => {
  it('cancels on Escape, ignores composing keys and blank text, and resends the trimmed text once', async () => {
    const onCancel = vi.fn()
    const onResend = vi.fn(async () => true)
    render(<EditTurn text="hello" onCancel={onCancel} onResend={onResend} t={t} />)
    const box = screen.getByRole('textbox')
    fireEvent.keyDown(box, { key: 'Escape', isComposing: true })
    fireEvent.keyDown(box, { key: 'Escape', keyCode: 229 })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(onCancel).not.toHaveBeenCalled()
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)
    fireEvent.change(box, { target: { value: '   ' } })
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true })
    expect(onResend).not.toHaveBeenCalled()
    fireEvent.change(box, { target: { value: ' again ' } })
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Enter', metaKey: true })
      fireEvent.keyDown(box, { key: 'Enter', metaKey: true })
    })
    expect(onResend).toHaveBeenCalledExactlyOnceWith('again')
    expect(onCancel).toHaveBeenCalledTimes(2)
  })

  it('stays open with an alert when no branch could be made', async () => {
    const onCancel = vi.fn()
    render(<EditTurn text="hello" onCancel={onCancel} onResend={async () => false} t={t} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: zh['edit.resend'] })) })
    expect(screen.getByRole('alert').textContent).toBe(zh['edit.failed'])
    expect(onCancel).not.toHaveBeenCalled()
  })
})

describe('failureMessage', () => {
  it('words the known codes and keeps the recorded message otherwise', () => {
    for (const code of ['ACCOUNT_SIGNED_OUT', 'INTERRUPTED', 'ACCOUNT_SIGN_IN_REQUIRED', 'QUOTA', 'ACCOUNT_QUOTA', 'AUTH']) {
      expect(failureMessage('raw', code, t)).not.toBe('raw')
    }
    expect(failureMessage('raw', 'OTHER', t)).toBe('raw')
    expect(failureMessage('400 {"type":"error","error":{"type":"x","message":"Insufficient Balance"}}', 'OTHER', t)).toBe('Insufficient Balance (400)')
    expect(failureMessage('{"message":"Try later"}', 'OTHER', t)).toBe('Try later')
    expect(failureMessage('Bad value {x', 'OTHER', t)).toBe('Bad value {x')
    expect(failureMessage('Answer {"a":1}', 'OTHER', t)).toBe('Answer {"a":1}')
  })
})
