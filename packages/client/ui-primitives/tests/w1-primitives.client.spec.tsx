// @vitest-environment jsdom
/**
 * Focused regression tests for Wave 1 shared primitives:
 * - EntityRichText (including interactive={false} inside HoverCard/Embed shells)
 * - Streaming MarkdownText preserving entitySurface & renderInlineText
 * - InlineText rich entity display and click-to-edit behavior
 * - PersonAvatar, AvatarStack, localized InlineProperty, and PersonPicker
 * - Popover & MenuList portal click isolation
 * - BlockEditor orsus:// atomic chips, scrollbar blur guard, scrollTop & pointer-gated hover
 * - Full-width body sync and .setCard nested [role="group"] CSS
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  EntityEmbedShell,
  EntityHoverFrame,
  EntityRichText,
  EntitySurfaceContext,
  MarkdownText,
  kit,
  type EntityChipProps,
  type EntitySurfaceHost,
} from '../src/index.ts'

afterEach(() => {
  cleanup()
  localStorage.clear()
  document.body.removeAttribute('data-layout-full-width')
  vi.restoreAllMocks()
})

const MARKDOWN_LABELS = {
  code: {
    copyLabel: 'Copy',
    copiedLabel: 'Copied',
  },
  footnotes: 'Footnotes',
} as const

function createMockSurface(onOpen?: (id: string) => void): {
  readonly surface: EntitySurfaceHost
  readonly renderedChips: EntityChipProps[]
} {
  const renderedChips: EntityChipProps[] = []
  const surface: EntitySurfaceHost = {
    renderChip(props) {
      renderedChips.push(props)
      if (props.interactive === false) {
        return (
          <span
            data-entity-chip={`${props.kind}:${props.id}`}
            data-interactive="false"
            data-size={props.size ?? 'md'}
          >
            {props.label ?? props.id}
          </span>
        )
      }
      return (
        <button
          type="button"
          data-entity-chip={`${props.kind}:${props.id}`}
          data-interactive="true"
          data-size={props.size ?? 'md'}
          onClick={(event) => {
            event.stopPropagation()
            onOpen?.(props.id)
          }}
        >
          {props.label ?? props.id}
        </button>
      )
    },
    renderEmbed(props) {
      return <div data-entity-embed={`${props.kind}:${props.id}`}>{props.label ?? props.id}</div>
    },
    open(ref) {
      onOpen?.(ref.id)
    },
  }
  return { surface, renderedChips }
}

describe('P1-01: EntityRichText, streaming MarkdownText, and InlineText', () => {
  it('renders [label](orsus://...) and bare orsus:// refs via EntityChip and respects interactive={false}', () => {
    const onOpen = vi.fn()
    const { surface, renderedChips } = createMockSurface(onOpen)
    render(
      <EntitySurfaceContext.Provider value={surface}>
        <EntityRichText
          text="Review [Auth fix](orsus://task/T-42) and orsus://doc/D-9 now"
          interactive={false}
        />
      </EntitySurfaceContext.Provider>,
    )
    expect(screen.queryByText(/orsus:\/\//)).toBeNull()
    const taskChip = document.querySelector<HTMLButtonElement>('[data-entity-chip="task:T-42"]')
    const docChip = document.querySelector<HTMLButtonElement>('[data-entity-chip="doc:D-9"]')
    expect(taskChip?.textContent).toBe('Auth fix')
    expect(taskChip?.getAttribute('data-size')).toBe('sm')
    expect(taskChip?.getAttribute('data-interactive')).toBe('false')
    expect(docChip?.getAttribute('data-interactive')).toBe('false')
    expect(renderedChips.every(chip => chip.interactive === false)).toBe(true)
    fireEvent.click(taskChip!)
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('renders EntityHoverFrame and EntityEmbedShell excerpts through non-interactive EntityRichText', () => {
    const { surface } = createMockSurface()
    render(
      <EntitySurfaceContext.Provider value={surface}>
        <EntityHoverFrame kind="task" title="Task 1" subtitle="Blocked by orsus://task/T-2">
          {'Depends on [API spec](orsus://doc/D-7)'}
        </EntityHoverFrame>
        <EntityEmbedShell kind="doc" title="Doc 1" subtitle="Owner orsus://person/U-1">
          {'Linked to [Release](orsus://goal/G-3)'}
        </EntityEmbedShell>
      </EntitySurfaceContext.Provider>,
    )
    expect(document.body.textContent).not.toContain('orsus://')
    expect(document.querySelector('[data-entity-chip="task:T-2"]')?.getAttribute('data-interactive')).toBe('false')
    expect(document.querySelector('[data-entity-chip="doc:D-7"]')?.getAttribute('data-interactive')).toBe('false')
    expect(document.querySelector('[data-entity-chip="person:U-1"]')?.getAttribute('data-interactive')).toBe('false')
    expect(document.querySelector('[data-entity-chip="goal:G-3"]')?.getAttribute('data-interactive')).toBe('false')
  })

  it('preserves entitySurface and renderInlineText in StreamingRenderer when streaming=true and intelligentUi=false', () => {
    const { surface } = createMockSurface()
    const renderInlineText = vi.fn((text: string) => <span data-inline-custom="">{text}</span>)
    const { rerender } = render(
      <EntitySurfaceContext.Provider value={surface}>
        <MarkdownText
          text={'First paragraph with [Spec](orsus://doc/D-1).\n\nSecond streaming paragraph with orsus://task/T-5'}
          streaming
          intelligentUi={false}
          labels={MARKDOWN_LABELS}
          renderInlineText={renderInlineText}
        />
      </EntitySurfaceContext.Provider>,
    )
    expect(document.querySelector('[data-entity-chip="doc:D-1"]')?.textContent).toBe('Spec')
    expect(document.querySelector('[data-entity-chip="task:T-5"]')).not.toBeNull()
    expect(document.querySelectorAll('[data-inline-custom]').length).toBeGreaterThan(0)

    rerender(
      <EntitySurfaceContext.Provider value={surface}>
        <MarkdownText
          text={'First paragraph with [Spec](orsus://doc/D-1).\n\nSecond streaming paragraph with orsus://task/T-5 and [Goal](orsus://goal/G-2)'}
          streaming
          intelligentUi={false}
          labels={MARKDOWN_LABELS}
          renderInlineText={renderInlineText}
        />
      </EntitySurfaceContext.Provider>,
    )
    expect(document.querySelector('[data-entity-chip="goal:G-2"]')?.textContent).toBe('Goal')
  })

  it('renders rich entity chips in unfocused InlineText and enters editing when non-chip text is clicked', () => {
    const onOpen = vi.fn()
    const onCommit = vi.fn()
    const { surface } = createMockSurface(onOpen)
    render(
      <EntitySurfaceContext.Provider value={surface}>
        <kit.InlineText
          value="Track [Spec](orsus://doc/D-11) here"
          onCommit={onCommit}
          ariaLabel="Summary"
        />
      </EntitySurfaceContext.Provider>,
    )
    const chip = document.querySelector<HTMLButtonElement>('[data-entity-chip="doc:D-11"]')
    expect(chip?.textContent).toBe('Spec')
    expect(document.querySelector('[data-rich-display]')).not.toBeNull()

    fireEvent.click(chip!)
    expect(onOpen).toHaveBeenCalledWith('D-11')
    expect(document.querySelector('[data-rich-display]')).not.toBeNull()

    fireEvent.click(screen.getByText(/Track/))
    expect(document.querySelector('[data-rich-display]')).toBeNull()
    const editable = screen.getByRole('textbox', { name: 'Summary' })
    // Atomic chip-preserving editor keeps entity chip rendered while preserving canonical markdown raw attribute.
    expect(editable.querySelector('[data-inline-raw="[Spec](orsus://doc/D-11)"]')).not.toBeNull()
    expect(editable.textContent).not.toContain('orsus://doc/D-11')
    fireEvent.blur(editable)
    expect(onCommit).toHaveBeenCalledWith('Track [Spec](orsus://doc/D-11) here')
  })
})

describe('P1-16: PersonAvatar, AvatarStack, localized InlineProperty, and PersonPicker', () => {
  it('renders PersonAvatar and AvatarStack for humans and agents using explicit avatar or lookStore', () => {
    kit.setAgentLook('ag-1', 'crown:coral')
    const { container } = render(
      <>
        <kit.PersonAvatar id="u-1" name="Ada Lovelace" kind="human" online size={24} />
        <kit.PersonAvatar id="ag-1" name="Atlas" kind="agent" online size={24} />
        <kit.PersonAvatar id="ag-2" name="Nova" kind="agent" avatar="orb:teal" size={20} />
        <kit.AvatarStack
          people={[
            { id: 'u-1', name: 'Ada Lovelace', kind: 'human' },
            { id: 'ag-1', name: 'Atlas', kind: 'agent' },
          ]}
          size={20}
        />
      </>,
    )
    expect(container.querySelectorAll('[data-k="agent"]').length).toBeGreaterThanOrEqual(3)
    expect(container.querySelector('[data-k="agent"][data-online="true"]')).not.toBeNull()
    expect(container.querySelector('[data-k="human"]')).not.toBeNull()
  })

  it('draws the presence dot for an online human given by flag or state, and for no one else', () => {
    const { container } = render(
      <>
        <kit.PersonAvatar id="u-1" name="Ada" kind="human" online />
        <kit.Avatar kind="human" name="Bo" state="online" />
        <kit.PersonAvatar id="u-3" name="Cy" kind="human" />
        <kit.Avatar kind="human" name="Di" state="none" />
      </>,
    )
    const dotOf = (name: string): string | null | undefined =>
      container.querySelector(`[aria-label="${name}"] [data-status]`)?.getAttribute('data-status')
    expect(['Ada', 'Bo', 'Cy', 'Di'].map(dotOf)).toEqual(['online', 'online', undefined, undefined])
  })

  it('shows the idle dot of an agent only where the caller asks for it', () => {
    const { container } = render(
      <>
        <div id="plain"><kit.PersonAvatar id="ag-1" name="Atlas" kind="agent" /></div>
        <div id="dot"><kit.PersonAvatar id="ag-1" name="Atlas" kind="agent" presence /></div>
        <div id="off"><kit.PersonAvatar id="ag-1" name="Atlas" kind="agent" online presence={false} /></div>
      </>,
    )
    const dots = (id: string): number => container.querySelectorAll(`#${id} [data-act][data-ring]`).length
    expect([dots('plain'), dots('dot'), dots('off')]).toEqual([0, 1, 0])
  })

  it('keeps the agents of a stack beside the overlapping people when their dots are shown', () => {
    const people = [
      { id: 'u-1', name: 'Ada', kind: 'human' as const },
      { id: 'ag-1', name: 'Atlas', kind: 'agent' as const },
      { name: 'Nova', kind: 'agent' as const },
    ]
    const { container, rerender } = render(<kit.AvatarStack people={people} />)
    const dots = (): number => container.querySelectorAll('[data-act][data-ring]').length
    expect(dots()).toBe(0)
    rerender(<kit.AvatarStack people={people} presence />)
    expect(dots()).toBe(2)
    expect(screen.getByRole('group').getAttribute('aria-label')).toBe('Ada, Atlas, Nova')
  })

  it('uses personKind rather than English sub string in InlineProperty under zh-CN', () => {
    render(
      <kit.LabCopyContext.Provider value={kit.zh}>
        <kit.InlineProperty
          kind="person"
          label="负责人"
          value={['ag-1']}
          options={[
            { id: 'u-1', label: '林夏', sub: '成员', personKind: 'human' },
            { id: 'ag-1', label: '领航', sub: '智能体', personKind: 'agent', avatar: 'visor:sky' },
          ]}
          onChange={() => undefined}
        />
      </kit.LabCopyContext.Provider>,
    )
    expect(document.querySelector('[data-k="agent"]')).not.toBeNull()
    expect(screen.getByRole('button', { name: '负责人 · 领航' })).toBeTruthy()
  })

  it('passes the idle dot of agents to the picked person', () => {
    const people: kit.PersonPickerItem[] = [{ id: 'ag-1', name: 'Atlas', kind: 'agent' }]
    const { container, rerender } = render(<kit.PersonPicker ariaLabel="Owner" people={people} value="ag-1" onChange={() => {}} />)
    const dots = (): number => container.querySelectorAll('[data-act][data-ring]').length
    expect(dots()).toBe(0)
    rerender(<kit.PersonPicker ariaLabel="Owner" people={people} value="ag-1" onChange={() => {}} presence />)
    expect(dots()).toBe(1)
  })

  it('supports single-select and multi-select PersonPicker with grouping, search, Unassigned, and Agent badges', () => {
    const people: kit.PersonPickerItem[] = [
      { id: 'u-1', name: 'Ada Lovelace', kind: 'human', subtitle: 'Engineering', online: true },
      { id: 'ag-1', name: 'Atlas', kind: 'agent', subtitle: 'Code reviewer', avatar: 'crown:violet', online: true },
    ]
    const onSingle = vi.fn()
    const { unmount } = render(
      <kit.PersonPicker
        people={people}
        value="u-1"
        onChange={onSingle}
        allowUnassigned
        ariaLabel="Assignee"
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Assignee' }))
    const portal = document.querySelector('[data-popover-portal]')
    expect(portal?.getAttribute('role')).toBe('presentation')
    expect(portal?.getAttribute('aria-label')).toBeNull()
    expect(screen.getByRole('listbox', { name: 'Assignee' })).toBeTruthy()
    expect(screen.getByText('People')).toBeTruthy()
    expect(screen.getByText('Agents')).toBeTruthy()
    expect(screen.getByText('Agent')).toBeTruthy()
    expect(screen.getByRole('option', { name: /Unassigned/ })).toBeTruthy()

    const search = screen.getByRole('textbox', { name: 'Search people…' })
    fireEvent.change(search, { target: { value: 'Atlas' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onSingle).toHaveBeenCalledWith('ag-1')
    unmount()

    const onMulti = vi.fn()
    render(
      <kit.PersonPicker
        multiple
        people={people}
        value={['u-1']}
        onChange={onMulti}
        ariaLabel="Assignees"
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Assignees' }))
    fireEvent.click(screen.getByRole('option', { name: /Atlas/ }))
    expect(onMulti).toHaveBeenCalledWith(['u-1', 'ag-1'])
    fireEvent.click(screen.getByRole('button', { name: /Clear/ }))
    expect(onMulti).toHaveBeenLastCalledWith([])
  })
})

describe('PersonPicker search keys', () => {
  it('picks nobody while an input method confirms a candidate, then picks on Enter', () => {
    const onChange = vi.fn()
    render(<kit.PersonPicker people={[{ id: 'u-1', name: 'Ada', kind: 'human' }]} value={null} onChange={onChange} ariaLabel="Owner" />)
    fireEvent.click(screen.getByRole('button', { name: 'Owner' }))
    const search = screen.getByRole('textbox', { name: 'Search people…' })
    fireEvent.change(search, { target: { value: 'Ad' } })

    fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(search, { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(search, { key: 'a' })
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByRole('listbox', { name: 'Owner' })).toBeTruthy()

    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledExactlyOnceWith('u-1')
    expect(screen.queryByRole('listbox')).toBeNull()
  })
})

describe('P1-06: Portal click event isolation', () => {
  it('prevents clicks inside Popover and MenuList portals from bubbling to parent row click handlers', () => {
    const onRowClick = vi.fn()
    const onAction = vi.fn()
    render(
      <div data-testid="parent-row" onClick={onRowClick}>
        <kit.Menu
          label="Row actions"
          trigger={props => <button type="button" {...props}>Row actions</button>}
          items={[{ id: 'rename', label: 'Rename', onSelect: onAction }]}
        />
      </div>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Row actions' }))
    onRowClick.mockClear()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    expect(onAction).toHaveBeenCalledOnce()
    expect(onRowClick).not.toHaveBeenCalled()
  })
})

describe('P1-24: BlockEditor orsus:// chips, keyboard/mouse trigger menu, and scrollTop', () => {
  it('parses [label](orsus://...) and bare orsus:// tokens as atomic entity chips and round-trips markdown', () => {
    const { surface } = createMockSurface()
    const onChange = vi.fn()
    render(
      <EntitySurfaceContext.Provider value={surface}>
        <kit.BlockEditor
          value={[
            { id: 'b1', type: 'p', text: 'See [Build spec](orsus://doc/D-8) and orsus://task/T-12' },
          ]}
          onChange={onChange}
        />
      </EntitySurfaceContext.Provider>,
    )
    const rawTokens = [...document.querySelectorAll<HTMLElement>('[data-inline-raw]')]
    expect(rawTokens.map(el => el.getAttribute('data-inline-raw'))).toEqual([
      '[Build spec](orsus://doc/D-8)',
      'orsus://task/T-12',
    ])
    expect(rawTokens.every(el => el.getAttribute('contenteditable') === 'false')).toBe(true)
    expect(document.querySelector('[data-entity-chip="doc:D-8"]')?.textContent).toBe('Build spec')
    expect(document.querySelector('[data-entity-chip="task:T-12"]')).not.toBeNull()
  })

  it('prevents blur on popup mouseDown, ignores stationary mouseMove after arrows, and updates container scrollTop', () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 1 })
    function SlashHost() {
      const [blocks, setBlocks] = useState<kit.Block[]>([{ id: 'b1', type: 'p', text: 'First' }])
      return <kit.BlockEditor value={blocks} onChange={setBlocks} initialSlashOpen />
    }
    render(<SlashHost />)
    const editor = screen.getByRole('textbox', { name: kit.en.document })
    const listbox = screen.getByRole('listbox')
    const opts = within(listbox).getAllByRole('option')
    expect(opts.length).toBeGreaterThan(3)
    expect(opts[0]?.getAttribute('data-active')).toBe('true')

    // mouseDown on popup container prevents default so scrollbar drag never blurs contentEditable.
    const downEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    listbox.dispatchEvent(downEvent)
    expect(downEvent.defaultPrevented).toBe(true)

    // Keyboard ArrowDown moves active selection and locks hover against stationary mouseMove.
    fireEvent.keyDown(editor, { key: 'ArrowDown' })
    expect(opts[1]?.getAttribute('data-active')).toBe('true')
    fireEvent.mouseMove(opts[3]!, { clientX: 0, clientY: 0 })
    expect(opts[1]?.getAttribute('data-active')).toBe('true')

    // Real pointer movement with changed coordinates unlocks hover selection.
    fireEvent.mouseMove(opts[3]!, { clientX: 48, clientY: 96 })
    fireEvent.mouseMove(opts[3]!, { clientX: 52, clientY: 100 })
    expect(opts[3]?.getAttribute('data-active')).toBe('true')

    // Outer scroll repositions the open slash popover instead of dismissing it.
    fireEvent.scroll(window)
    expect(screen.getByRole('listbox')).toBeTruthy()

    // Programmatic container scrollTop keeps the active row inside the scrollable popup.
    Object.defineProperty(listbox, 'clientHeight', { configurable: true, value: 80 })
    Object.defineProperty(opts[4]!, 'offsetTop', { configurable: true, value: 140 })
    Object.defineProperty(opts[4]!, 'offsetHeight', { configurable: true, value: 30 })
    listbox.scrollTop = 0
    fireEvent.keyDown(editor, { key: 'ArrowDown' })
    expect(opts[4]?.getAttribute('data-active')).toBe('true')
    expect(listbox.scrollTop).toBeGreaterThan(0)
  })
})

describe('P1-35 & P1-37: Full-width body sync and .setCard nested group CSS', () => {
  it('syncs document.body[data-layout-full-width] from useDefaultFullWidth and preserves per-page opt-out', () => {
    function Harness() {
      const [full, setFull] = kit.useDefaultFullWidth()
      const page = kit.usePageFullWidth('doc-1')
      return (
        <div>
          <button type="button" onClick={() => { setFull(!full) }}>toggle-full</button>
          <button type="button" onClick={() => { page.setFull(false) }}>opt-out</button>
          <kit.PageFrame pageId="doc-1" fullWidthToggle width="read"><span>DocBody</span></kit.PageFrame>
        </div>
      )
    }
    render(<Harness />)
    expect(document.body.getAttribute('data-layout-full-width')).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: 'toggle-full' }))
    expect(document.body.getAttribute('data-layout-full-width')).toBe('true')
    expect(screen.getByText('DocBody').parentElement?.getAttribute('data-w')).toBe('full')

    fireEvent.click(screen.getByRole('button', { name: 'opt-out' }))
    expect(screen.getByText('DocBody').parentElement?.getAttribute('data-w')).toBe('read')
    expect(screen.getByText('DocBody').parentElement?.getAttribute('data-full-override')).toBe('off')

    act(() => { fireEvent.click(screen.getByRole('button', { name: 'toggle-full' })) })
    expect(document.body.getAttribute('data-layout-full-width')).toBe('false')
  })

  it('declares descendant .setCard .srow[data-click] rules, full-width page rules, and hover-free trigger lists', () => {
    const labCss = readFileSync(join(import.meta.dirname, '../src/kit/kit.module.css'), 'utf8')
    const pageFrameCss = readFileSync(join(import.meta.dirname, '../src/ds/PageFrame.module.css'), 'utf8')
    expect(labCss).toContain('.setCard .srow[data-click]')
    expect(labCss).toContain(".setCard [role='group'] > * + *")
    expect(labCss).toContain('.beSlash .menuItem:hover { background: transparent; }')
    // The block gutter follows the editor column's width, not the window's.
    expect(labCss).toContain('@container text-editor (max-width: 760px)')
    expect(labCss).not.toContain('.beGutter { display: none; }')
    expect(labCss).toContain(":global(body[data-layout-full-width='true']) .pframe[data-w='read']")
    expect(pageFrameCss).toContain(":global(body[data-layout-full-width='true']) .content")
  })
})
