// @vitest-environment jsdom
/**
 * Unit tests for Domain 1A ui-primitives upgrades: HoverCard min-width floor,
 * rich-widget entity chips, tabs content, portal key isolation, Overlay pin removal,
 * DatePicker weekStart, and BlockEditor features.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  EntitySurfaceContext,
  HoverCard,
  IntelligentMarkdown,
  kit,
  type EntitySurfaceHost,
} from '../src/index.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  delete document.documentElement.dataset['weekStart']
  delete document.body.dataset['weekStart']
  localStorage.clear()
})

function mockEntityHost(): EntitySurfaceHost {
  return {
    renderChip: props => (
      <button type="button" data-entity-chip={`${props.kind}:${props.id}`}>
        {props.label ?? props.id}
      </button>
    ),
    renderEmbed: props => <div data-entity-embed={`${props.kind}:${props.id}`}>{props.label ?? props.id}</div>,
  }
}

describe('Domain 1A ui-primitives upgrades', () => {
  it('enforces HoverCard preview minimum width floor of 300px on narrow anchors', () => {
    vi.useFakeTimers()
    window.innerWidth = 1024
    render(<HoverCard variant="preview" anchor={<span>narrow</span>} content={<div>preview body</div>} />)
    const wrapper = screen.getByText('narrow').parentElement as HTMLElement
    wrapper.getBoundingClientRect = () => DOMRect.fromRect({ x: 80, y: 500, width: 320, height: 28 })
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })
    const card = screen.getByText('preview body').parentElement as HTMLElement
    expect(card.style.width).toBe('300px')
  })

  it('renders EntityChip pills inside callout, data-table, timeline, and tabs markdown content', () => {
    const md = [
      '```ui',
      JSON.stringify({
        type: 'callout',
        variant: 'info',
        title: 'References',
        body: 'Inspect [Spec](cantilune://workspace/doc/uuid-1) and [Task](orsus://workspace/task/CAN-9).',
      }),
      '```',
      '',
      '```ui',
      JSON.stringify({
        type: 'data-table',
        columns: ['Item', 'Link'],
        rows: [['Row 1', '[Arch](orsus://workspace/doc/uuid-2)']],
      }),
      '```',
      '',
      '```ui',
      JSON.stringify({
        type: 'tabs',
        tabs: [
          {
            id: 't1',
            label: 'Overview',
            content: '### Notes\n\nLinked to [Roadmap](orsus://doc/doc-5).',
          },
          {
            id: 't2',
            label: 'Cards',
            items: [{ id: 'c1', title: 'Alpha', summary: 'Owned by [Ada](orsus://member/u-1)' }],
          },
        ],
      }),
      '```',
    ].join('\n')

    render(
      <EntitySurfaceContext.Provider value={mockEntityHost()}>
        <IntelligentMarkdown text={md} />
      </EntitySurfaceContext.Provider>,
    )

    expect(document.querySelector('[data-entity-chip="doc:uuid-1"]')?.textContent).toBe('Spec')
    expect(document.querySelector('[data-entity-chip="task:CAN-9"]')?.textContent).toBe('Task')
    expect(document.querySelector('[data-entity-chip="doc:uuid-2"]')?.textContent).toBe('Arch')
    expect(document.querySelector('[data-entity-chip="doc:doc-5"]')?.textContent).toBe('Roadmap')
    expect(document.body.textContent).not.toContain('cantilune://')

    fireEvent.click(screen.getByRole('tab', { name: 'Cards' }))
    expect(document.querySelector('[data-entity-chip="person:u-1"]')?.textContent).toBe('Ada')
  })

  it('stops keydown and trigger click propagation on Popover / Menu so parent rows are unaffected', () => {
    const onRowKeyDown = vi.fn()
    const onRowClick = vi.fn()
    render(
      <div onKeyDown={onRowKeyDown} onClick={onRowClick}>
        <kit.Menu
          label="Actions"
          trigger={props => <button type="button" {...props}>Open menu</button>}
          items={[
            { id: 'one', label: 'First' },
            { id: 'two', label: 'Second' },
          ]}
        />
      </div>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    expect(onRowClick).not.toHaveBeenCalled()
    const menu = screen.getByRole('menu', { name: 'Actions' })
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    fireEvent.keyDown(menu, { key: 'Enter' })
    fireEvent.keyDown(menu, { key: ' ' })
    expect(onRowKeyDown).not.toHaveBeenCalled()
  })

  it('does not trap OverlayPanel docked from stale localStorage dock.* entries', () => {
    localStorage.setItem('orsus.dock.tasks.peek', 'true')
    render(
      <kit.OverlayPanel open onClose={() => undefined} dockKey="tasks.peek" label="Peek">
        <div>Peek body</div>
      </kit.OverlayPanel>,
    )
    expect(screen.getByRole('complementary', { name: 'Peek' }).getAttribute('data-docked')).toBe('false')
  })

  it('updates DatePicker weekday columns from data-week-start', () => {
    document.documentElement.dataset['weekStart'] = 'sunday'
    const onPick = vi.fn()
    render(<kit.DatePicker value="2026-01-15" onPick={onPick} locale="en-US" />)
    const grid = screen.getByRole('grid')
    expect(grid.getAttribute('data-week-start')).toBe('sunday')
    const weekdaySpans = grid.querySelectorAll('span')
    // Index 0 is the month title span; spans 1..7 are the weekday narrow headers.
    expect(weekdaySpans[1]?.textContent).toBe('S')
    expect(weekdaySpans[2]?.textContent).toBe('M')
  })

  it('supports Tab/Shift+Tab list indentation, :emoji: picker, and onPasteUrl popover in BlockEditor', () => {
    const onPasteUrl = vi.fn()
    function Host() {
      const [blocks, setBlocks] = useState<kit.Block[]>([
        { id: 'b0', type: 'bullet', text: 'Parent' },
        { id: 'b1', type: 'bullet', text: 'Item' },
        { id: 'b2', type: 'p', text: 'Hello ' },
      ])
      return <kit.BlockEditor value={blocks} onChange={setBlocks} onPasteUrl={onPasteUrl} />
    }
    render(<Host />)
    const editor = screen.getByRole('textbox', { name: kit.en.document })
    const b1Text = document.querySelector<HTMLElement>('[data-be-row][data-id="b1"] [data-be-text]')!
    const r = document.createRange()
    r.setStart(b1Text.firstChild!, 4)
    r.collapse(true)
    getSelection()?.removeAllRanges()
    getSelection()?.addRange(r)

    // Tab indents bullet; Shift+Tab outdents.
    fireEvent.keyDown(editor, { key: 'Tab' })
    expect(document.querySelector('[data-be-row][data-id="b1"]')?.getAttribute('data-indent')).toBe('1')
    fireEvent.keyDown(editor, { key: 'Tab', shiftKey: true })
    expect(document.querySelector('[data-be-row][data-id="b1"]')?.getAttribute('data-indent')).toBeNull()

    // :emoji: inline colon trigger opens searchable emoji popover and inserts emoji on Enter.
    const b2Text = document.querySelector<HTMLElement>('[data-be-row][data-id="b2"] [data-be-text]')!
    b2Text.textContent = 'Hello :rock'
    const r2 = document.createRange()
    r2.setStart(b2Text.firstChild!, b2Text.textContent.length)
    r2.collapse(true)
    getSelection()?.removeAllRanges()
    getSelection()?.addRange(r2)
    fireEvent.input(editor)
    expect(document.querySelector('[data-emoji-picker]')).not.toBeNull()
    fireEvent.keyDown(editor, { key: 'Enter' })
    expect(b2Text.textContent).toContain('🚀')

    // Pasting a standalone URL opens the paste-mode menu and forwards choice to onPasteUrl.
    const beforeInput = new Event('beforeinput', { bubbles: true, cancelable: true })
    Object.defineProperty(beforeInput, 'inputType', { value: 'insertFromPaste' })
    Object.defineProperty(beforeInput, 'dataTransfer', { value: { getData: () => 'https://example.com/spec' } })
    act(() => { editor.dispatchEvent(beforeInput) })
    const pasteMenu = document.querySelector('[data-paste-url-menu]')
    expect(pasteMenu).not.toBeNull()
    fireEvent.mouseDown(screen.getByRole('menuitem', { name: kit.en.pasteAsBookmark }))
    expect(onPasteUrl).toHaveBeenCalledWith({
      url: 'https://example.com/spec',
      blockId: 'b2',
      mode: 'bookmark',
    })
  })
})
