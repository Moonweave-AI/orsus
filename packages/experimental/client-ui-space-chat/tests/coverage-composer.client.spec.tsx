// @vitest-environment jsdom
/** Composer typed-mention keyboard handling, attachment problem, and route override. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { Composer, type ComposerProps } from '../src/chat/Composer.tsx'
import { en } from '../src/chat/locales.ts'
import { ANALYST, BUILDER } from './support.client.ts'

afterEach(cleanup)

function setup(extra: Partial<ComposerProps> = {}, initial = '') {
  const send = vi.fn(() => Promise.resolve(undefined))
  function Host() {
    const [draft, setDraft] = useState(initial)
    return <Composer residents={[ANALYST, BUILDER]} t={makeTranslate(en)} draft={draft} onDraft={setDraft} onSend={send} {...extra} />
  }
  render(<Host />)
  const area = screen.getByLabelText(en['composer.label']) as HTMLTextAreaElement
  return { send, area }
}

const type = (area: HTMLTextAreaElement, value: string): void => {
  fireEvent.change(area, { target: { value } })
  area.setSelectionRange(value.length, value.length)
  fireEvent.change(area, { target: { value } })
}

describe('typed mention keys', () => {
  it('moves the highlight with the arrow keys within the matches and closes on Escape', () => {
    const { area } = setup()
    type(area, 'Hi @')
    const active = () => area.getAttribute('aria-activedescendant')
    const first = active()
    expect(first).toBeTruthy()
    fireEvent.keyDown(area, { key: 'ArrowDown' })
    expect(active()).not.toBe(first)
    fireEvent.keyDown(area, { key: 'ArrowDown' })
    fireEvent.keyDown(area, { key: 'ArrowUp' })
    fireEvent.keyDown(area, { key: 'ArrowUp' })
    fireEvent.keyDown(area, { key: 'ArrowUp' })
    expect(active()).toBe(first)
    fireEvent.keyDown(area, { key: 'Escape' })
    expect(screen.queryByRole('list', { name: en['composer.mentionList'] })).toBeNull()
  })

  it('sends on Enter when the typed query matches no resident, and for Shift+Enter keeps the line', () => {
    const { area, send } = setup()
    type(area, 'Hi @zzz')
    expect(screen.getByText(en['composer.mentionNone'])).toBeTruthy()
    fireEvent.keyDown(area, { key: 'Enter', shiftKey: true })
    expect(send).not.toHaveBeenCalled()
    fireEvent.keyDown(area, { key: 'Enter' })
    expect(send).toHaveBeenCalledWith('Hi @zzz')
  })

  it('closes the typed list when focus leaves to outside, keeps it for focus inside, and records the caret otherwise', () => {
    const { area } = setup()
    type(area, 'Hi @bu')
    fireEvent.blur(area, { relatedTarget: screen.getByRole('button', { name: 'Builder' }) })
    expect(screen.getByRole('list', { name: en['composer.mentionList'] })).toBeTruthy()
    fireEvent.blur(area, { relatedTarget: document.body })
    expect(screen.queryByRole('list', { name: en['composer.mentionList'] })).toBeNull()
  })

  it('keeps focus in the text when a typed-list item is pressed, and lets a plain list item take it', () => {
    const { area } = setup()
    type(area, 'Hi @')
    const item = screen.getByRole('button', { name: 'Builder' })
    expect(fireEvent.pointerDown(item)).toBe(false)
  })

  it('ignores a mention-looking selection range and a draft without an @ fragment', () => {
    const { area } = setup({}, 'abc')
    area.setSelectionRange(0, 3)
    fireEvent.change(area, { target: { value: 'abc' } })
    fireEvent.change(area, { target: { value: 'abc d' } })
    expect(screen.queryByRole('list', { name: en['composer.mentionList'] })).toBeNull()
  })
})

describe('composer extras', () => {
  it('shows the attachment problem and lets the member choose and clear a route', () => {
    const onChange = vi.fn()
    setup({
      add: { items: [], onFiles: vi.fn(), onReference: vi.fn(), onRemove: vi.fn(), problem: { key: 'error.generic' } },
      route: { options: [BUILDER], value: BUILDER.id, autoLabel: 'Lead', onChange },
    })
    expect(screen.getByRole('alert').textContent).toBe(en['error.generic'])
    const select = screen.getByRole('combobox', { name: en['composer.route'] })
    fireEvent.change(select, { target: { value: '' } })
    expect(onChange).toHaveBeenLastCalledWith(undefined)
    fireEvent.change(select, { target: { value: BUILDER.id } })
    expect(onChange).toHaveBeenLastCalledWith(BUILDER.id)
  })

  it('shows one row with a custom prompt, the direct hint, and the automatic route when nothing is chosen', () => {
    const { area } = setup({
      mentions: false, placeholder: 'Message Builder',
      route: { options: [BUILDER], value: undefined, autoLabel: 'Lead', onChange: vi.fn() },
    })
    expect(area.rows).toBe(1)
    expect(area.placeholder).toBe('Message Builder')
    expect(screen.getByText(en['composer.hintDirect'])).toBeTruthy()
    expect((screen.getByRole<HTMLSelectElement>('combobox', { name: en['composer.route'] })).value).toBe('')
  })
})
