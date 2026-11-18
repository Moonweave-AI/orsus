// @vitest-environment jsdom
/** Sidebar pane resizing through keyboard and captured pointer gestures. */
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { SidebarDivider } from '../src/client/SidebarDivider.tsx'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

function Split() {
  const [share, setShare] = useState(35)
  return <div><SidebarDivider label="Resize navigation" value={share} onChange={setShare} /></div>
}

function mount() {
  render(<Split />)
  const separator = screen.getByRole('separator', { name: 'Resize navigation' })
  return { separator, value: () => Number(separator.getAttribute('aria-valuenow')) }
}

describe('sidebar pane divider', () => {
  it('adjusts by keyboard, clamps both panes, and restores the default split', () => {
    const { separator, value } = mount()
    expect(value()).toBe(35)
    fireEvent.keyDown(separator, { key: 'ArrowDown' })
    expect(value()).toBe(40)
    fireEvent.keyDown(separator, { key: 'ArrowUp' })
    expect(value()).toBe(35)
    fireEvent.keyDown(separator, { key: 'Home' })
    fireEvent.keyDown(separator, { key: 'ArrowUp' })
    expect(value()).toBe(20)
    fireEvent.keyDown(separator, { key: 'End' })
    fireEvent.keyDown(separator, { key: 'ArrowDown' })
    expect(value()).toBe(60)
    fireEvent.keyDown(separator, { key: 'Enter' })
    expect(value()).toBe(35)
    fireEvent.keyDown(separator, { key: 'End' })
    fireEvent.doubleClick(separator)
    expect(value()).toBe(35)
    fireEvent.keyDown(separator, { key: 'Tab' })
    expect(value()).toBe(35)
  })

  it('tracks the captured pointer and restores the original share when cancelled', () => {
    const { separator, value } = mount()
    Object.defineProperty(separator.parentElement, 'clientHeight', { value: 509 })
    Object.defineProperty(separator, 'offsetHeight', { value: 9 })
    separator.setPointerCapture = vi.fn()
    separator.releasePointerCapture = vi.fn()
    const pointer = (type: string, y: number, id = 1): void => {
      const event = new MouseEvent(type, { bubbles: true, button: 0, clientY: y })
      Object.defineProperty(event, 'pointerId', { value: id })
      fireEvent(separator, event)
    }
    pointer('pointerdown', 100)
    expect(document.activeElement).toBe(separator)
    pointer('pointermove', 200, 2)
    expect(value()).toBe(35)
    pointer('pointermove', 200)
    expect(value()).toBe(55)
    pointer('pointercancel', 200)
    expect(value()).toBe(35)
    pointer('pointerdown', 100)
    pointer('pointermove', 500)
    expect(value()).toBe(60)
    pointer('pointerup', 500)
    expect(separator.releasePointerCapture).toHaveBeenCalledWith(1)
    pointer('pointermove', 0)
    expect(value()).toBe(60)
  })
})
