// @vitest-environment jsdom
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { InlineEditor, isComposingKey, kit } from '../src/index.ts'

afterEach(cleanup)

describe('isComposingKey', () => {
  it('reads both composition signals of a DOM event', () => {
    expect(isComposingKey(new KeyboardEvent('keydown', { key: 'Enter' }))).toBe(false)
    expect(isComposingKey(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }))).toBe(true)
    const confirming = new KeyboardEvent('keydown', { key: 'Enter' })
    Object.defineProperty(confirming, 'keyCode', { value: 229 })
    expect(isComposingKey(confirming)).toBe(true)
  })

  it('reads the native event behind a React event', () => {
    const seen: boolean[] = []
    render(createElement('input', { 'aria-label': 'field', onKeyDown: (event) => { seen.push(isComposingKey(event)) } }))
    const field = screen.getByRole('textbox')
    fireEvent.keyDown(field, { key: 'Enter' })
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 })
    expect(seen).toEqual([false, true, true])
  })
})

describe('InlineEditor under an input method', () => {
  it('keeps the draft open for the Enter and Escape that only close a candidate', () => {
    const onSave = vi.fn()
    const onCancel = vi.fn()
    render(createElement(InlineEditor, { value: 'ni', onChange: vi.fn(), onSave, onCancel, label: 'Name' }))
    const field = screen.getByRole('textbox')
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(field, { key: 'Escape', keyCode: 229 })
    expect(onSave).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
  })
})

describe('kit menu', () => {
  it('shows entries that arrive while it is open', () => {
    const menu = (items: kit.MenuEntry[]) => createElement(kit.Menu, {
      label: 'Row', items, trigger: props => createElement('button', { ref: props.ref, onClick: props.onClick }, 'open'),
    })
    const view = render(menu([{ id: 'open', label: 'Open page', onSelect: () => undefined }]))
    fireEvent.click(screen.getByRole('button', { name: 'open' }))
    view.rerender(menu([{ id: 'open', label: 'Open page', onSelect: () => undefined }, { id: 'del', label: 'Delete row', onSelect: () => undefined }]))
    expect(screen.getByRole('menuitem', { name: 'Delete row' })).toBeTruthy()
  })
})
