// @vitest-environment jsdom
/** Typed text reaching its owner when the field leaves the page without a blur. */
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { kit, useUnmountSave } from '../src/index.ts'

afterEach(cleanup)

describe('useUnmountSave', () => {
  it('runs the last held save once on unmount, and nothing that was dropped', () => {
    const first = vi.fn()
    const last = vi.fn()
    const held = renderHook(() => useUnmountSave())
    held.result.current.hold(first)
    held.result.current.hold(last)
    held.unmount()
    expect(first).not.toHaveBeenCalled()
    expect(last).toHaveBeenCalledTimes(1)
    const dropped = renderHook(() => useUnmountSave())
    dropped.result.current.hold(first)
    dropped.result.current.drop()
    dropped.unmount()
    expect(first).not.toHaveBeenCalled()
  })
})

describe('kit text fields closed without a blur', () => {
  const type = (text: string): HTMLElement => {
    const field = screen.getByRole('textbox')
    field.textContent = text
    fireEvent.input(field)
    return field
  }

  it('commits what InlineText holds, once', () => {
    const onCommit = vi.fn()
    const view = render(<kit.InlineText value="Old" onCommit={onCommit} placeholder="Title" />)
    type('New')
    view.unmount()
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith('New')
  })

  it('commits nothing more after a blur or an Escape', () => {
    const onCommit = vi.fn()
    const blurred = render(<kit.InlineText value="Old" onCommit={onCommit} placeholder="Title" />)
    fireEvent.blur(type('New'))
    blurred.unmount()
    expect(onCommit).toHaveBeenCalledTimes(1)
    onCommit.mockClear()
    const escaped = render(<kit.InlineText value="Old" onCommit={onCommit} placeholder="Title" />)
    fireEvent.keyDown(type('New'), { key: 'Escape' })
    escaped.unmount()
    expect(onCommit).not.toHaveBeenCalledWith('New')
  })

  it('commits the number NumberField holds', () => {
    const onChange = vi.fn()
    const view = render(<kit.NumberField label="Count" value={1} onChange={onChange} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '7' } })
    view.unmount()
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(7)
  })

  it('owes no number after an Escape, an input-method Enter alone, or a newer value from outside', () => {
    const onChange = vi.fn()
    const escaped = render(<kit.NumberField label="Count" value={1} onChange={onChange} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '7' } })
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
    escaped.unmount()
    const replaced = render(<kit.NumberField label="Count" value={1} onChange={onChange} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '7' } })
    replaced.rerender(<kit.NumberField label="Count" value={3} onChange={onChange} />)
    replaced.unmount()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('owes nothing for text typed back to what the field started with', () => {
    const onCommit = vi.fn()
    const view = render(<kit.InlineText value="Old" onCommit={onCommit} placeholder="Title" />)
    type('New')
    type('Old')
    view.unmount()
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('commits a picked mention of a field its owner follows as it is typed', () => {
    const onCommit = vi.fn()
    function Owner() {
      const [value, setValue] = useState('')
      return <kit.InlineText value={value} onChange={setValue} onCommit={onCommit} placeholder="Title" mentionItems={[{ id: 'ana', name: 'Ana', kind: 'human' }]} />
    }
    const view = render(<Owner />)
    type('@')
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
    view.unmount()
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit.mock.calls[0]?.[0]).toContain('orsus://person/ana')
  })

  it.each([
    ['on blur', (field: HTMLElement) => { fireEvent.blur(field) }],
    ['when the field closes', (_field: HTMLElement, close: () => void) => { close() }],
  ])('shows and commits a picked mention of a field that reports its text only at the commit, %s', (_name, finish) => {
    const onCommit = vi.fn()
    const view = render(<kit.InlineText value="" onCommit={onCommit} placeholder="Owner" mentionItems={[{ id: 'ana', name: 'Ana', kind: 'human' }]} />)
    type('For @an')
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
    const field = screen.getByRole('textbox')
    expect(field.textContent).not.toContain('@an')
    expect(field.textContent).toContain('Ana')
    finish(field, view.unmount)
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit.mock.calls[0]?.[0]).toBe('For [Ana](orsus://person/ana) ')
  })
})
