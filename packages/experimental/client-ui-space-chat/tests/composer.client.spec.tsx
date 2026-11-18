// @vitest-environment jsdom
/** Composer: sending keys, mention insertion, and failure handling. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { Composer } from '../src/chat/Composer.tsx'
import type { Notice } from '../src/chat/model.ts'
import { en } from '../src/chat/locales.ts'
import { ANALYST, BUILDER } from './support.client.ts'

afterEach(cleanup)

type Send = (content: string) => Promise<Notice | undefined>

function setup(onSend: Send = () => Promise.resolve(undefined), residents = [ANALYST, BUILDER]) {
  const send = vi.fn(onSend)
  function Host() {
    const [draft, setDraft] = useState('')
    return <Composer residents={residents} t={makeTranslate(en)} draft={draft} onDraft={setDraft} onSend={text => send(text).then((notice) => { if (notice === undefined) setDraft(''); return notice })} />
  }
  render(<Host />)
  const area = screen.getByLabelText(en['composer.label']) as HTMLTextAreaElement
  return { send, area }
}

describe('sending', () => {
  it('sends on Enter, clears the draft after success, and ignores Shift+Enter, composing Enter, and a blank draft', async () => {
    const { send, area } = setup()
    fireEvent.keyDown(area, { key: 'Enter' })
    expect(send).not.toHaveBeenCalled()
    fireEvent.change(area, { target: { value: 'hello' } })
    fireEvent.keyDown(area, { key: 'Enter', shiftKey: true })
    fireEvent.keyDown(area, { key: 'a' })
    fireEvent.keyDown(area, { key: 'Enter', isComposing: true })
    expect(send).not.toHaveBeenCalled()
    fireEvent.keyDown(area, { key: 'Enter' })
    expect(send).toHaveBeenCalledWith('hello')
    await waitFor(() => { expect(area.value).toBe('') })
  })

  it('disables Send for a blank draft and sends from the button', async () => {
    const { send, area } = setup()
    const button = screen.getByRole('button', { name: en['composer.send'] }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    fireEvent.change(area, { target: { value: '  hi  ' } })
    expect(button.disabled).toBe(false)
    fireEvent.click(button)
    expect(send).toHaveBeenCalledWith('  hi  ')
    await waitFor(() => { expect(area.value).toBe('') })
  })

  it('keeps the draft and shows the reason when the post fails, and blocks a second send while one is pending', async () => {
    let settle: (notice: Notice | undefined) => void = () => undefined
    const { send, area } = setup(() => new Promise((resolve) => { settle = resolve }))
    fireEvent.change(area, { target: { value: 'hello' } })
    fireEvent.keyDown(area, { key: 'Enter' })
    expect(area.readOnly).toBe(true)
    expect(area.getAttribute('aria-busy')).toBe('true')
    fireEvent.submit(area.closest('form') as HTMLFormElement)
    expect(send).toHaveBeenCalledTimes(1)
    settle({ key: 'reject.not-member' })
    expect((await screen.findByRole('alert')).textContent).toBe(en['reject.not-member'])
    expect(area.value).toBe('hello')
    expect(area.readOnly).toBe(false)
    fireEvent.keyDown(area, { key: 'Enter' })
    expect(send).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('mentions', () => {
  it('lists resident names, inserts the token at the caret, closes the list, and returns focus to the text', async () => {
    const { area } = setup()
    fireEvent.change(area, { target: { value: 'hello world' } })
    area.setSelectionRange(5, 5)
    fireEvent.blur(area)
    const toggle = screen.getByRole('button', { name: en['composer.mention'] })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const list = screen.getByRole('list', { name: en['composer.mentionList'] })
    expect(Array.from(list.querySelectorAll('button')).map(node => node.lastChild?.textContent)).toEqual(['Analyst', 'Builder'])
    fireEvent.click(screen.getByRole('button', { name: 'Builder' }))
    expect(area.value).toBe('hello @agent:res-builder  world')
    expect(screen.queryByRole('list', { name: en['composer.mentionList'] })).toBeNull()
    await waitFor(() => { expect(document.activeElement).toBe(area) })
  })

  it('filters a typed @ mention and substitutes its token without sending', () => {
    const { area, send } = setup()
    fireEvent.change(area, { target: { value: 'Review @bu' } })
    expect(screen.queryByRole('button', { name: 'Analyst' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Builder' })).toBeTruthy()
    fireEvent.keyDown(area, { key: 'Enter' })
    expect(area.value).toBe('Review @agent:res-builder ')
    expect(send).not.toHaveBeenCalled()
  })

  it('closes the list on Escape and returns focus to the Mention button, ignoring other keys', () => {
    setup()
    const toggle = screen.getByRole('button', { name: en['composer.mention'] })
    fireEvent.click(toggle)
    fireEvent.keyDown(screen.getByRole('button', { name: 'Analyst' }), { key: 'ArrowDown' })
    expect(screen.getByRole('list', { name: en['composer.mentionList'] })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Analyst' }), { key: 'Escape' })
    expect(screen.queryByRole('list', { name: en['composer.mentionList'] })).toBeNull()
    expect(document.activeElement).toBe(toggle)
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    expect(screen.queryByRole('list', { name: en['composer.mentionList'] })).toBeNull()
  })

  it('closes the list on an outside pointer press or when focus leaves it, and keeps it for presses inside', () => {
    setup()
    const toggle = screen.getByRole('button', { name: en['composer.mention'] })
    expect(toggle.getAttribute('aria-haspopup')).toBe('true')
    fireEvent.click(toggle)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Analyst' }))
    expect(screen.getByRole('list', { name: en['composer.mentionList'] })).toBeTruthy()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('list', { name: en['composer.mentionList'] })).toBeNull()
    fireEvent.click(toggle)
    fireEvent.blur(screen.getByRole('button', { name: 'Analyst' }), { relatedTarget: screen.getByLabelText(en['composer.label']) })
    expect(screen.queryByRole('list', { name: en['composer.mentionList'] })).toBeNull()
    fireEvent.click(toggle)
    fireEvent.blur(screen.getByRole('button', { name: 'Analyst' }), { relatedTarget: toggle })
    expect(screen.getByRole('list', { name: en['composer.mentionList'] })).toBeTruthy()
  })

  it('says when the channel has no resident to mention', () => {
    setup(undefined, [])
    fireEvent.click(screen.getByRole('button', { name: en['composer.mention'] }))
    expect(screen.getByText(en['composer.mentionNone'])).toBeTruthy()
  })
})
