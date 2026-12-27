// @vitest-environment jsdom
/** Coverage tests for lab SelectMenu, PermissionSelect, OverlayPanel, Tree, Fields, Popover and Resizable. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef, useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IconPlusOutlineRegular, kit, PagePanelSeatContext } from '../src/index.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('lab SelectMenu and PermissionSelect', () => {
  it('supports groups, sub-lines, disabled reasons, art, icons, creatable and quiet/error states', () => {
    const onChange = vi.fn()
    const onCreate = vi.fn()
    const options: kit.Opt<'a' | 'b' | 'c'>[] = [
      { id: 'a', label: 'Alpha', group: 'First', icon: IconPlusOutlineRegular, hint: 'H1', sub: 'Sub A', mono: true },
      { id: 'b', label: 'Beta', group: 'First', art: <span data-testid="art-b">B</span>, disabled: true, disabledReason: 'Locked' },
      { id: 'c', label: 'Gamma', group: 'Second' },
    ]

    const { rerender } = render(
      <kit.SelectMenu
        value={undefined}
        options={options}
        onChange={onChange}
        placeholder="Pick one"
        error
        quiet
        searchable
        searchPlaceholder="Find..."
        emptyLabel="Nothing"
        creatable={{ label: q => `Add ${q}`, onCreate }}
        ariaLabel="Selector"
      />,
    )

    const trigger = screen.getByRole('button', { name: 'Selector' })
    expect(trigger.getAttribute('data-s')).toBe('error')
    fireEvent.keyDown(trigger, { key: 'Enter' })
    fireEvent.click(trigger)
    // Click trigger again while open closes it
    fireEvent.click(trigger)
    expect(screen.queryByRole('listbox')).toBeNull()

    fireEvent.click(trigger)
    expect(screen.getByText('First')).toBeTruthy()
    expect(screen.getByText('Locked')).toBeTruthy()
    // Clicking disabled option does nothing
    fireEvent.click(screen.getByRole('option', { name: /Beta/ }))
    expect(onChange).not.toHaveBeenCalled()

    // Filter by sub-line and create a new entry
    const search = screen.getByPlaceholderText('Find...')
    fireEvent.change(search, { target: { value: 'Delta' } })
    fireEvent.click(screen.getByRole('option', { name: /Add Delta/ }))
    expect(onCreate).toHaveBeenCalledWith('Delta')

    // Default creatable label and selected option art/mono/icon
    rerender(
      <kit.SelectMenu
        value="a"
        options={options}
        onChange={onChange}
        searchable
        creatable={{ onCreate }}
        ariaLabel="Selector"
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Selector' }))
    fireEvent.change(screen.getByPlaceholderText(kit.en.search), { target: { value: 'NewOne' } })
    fireEvent.click(screen.getByRole('option', { name: /Create "NewOne"/ }))
    expect(onCreate).toHaveBeenCalledWith('NewOne')

    // Selected option with art and emptyLabel when not creatable + numberKeys
    rerender(
      <kit.SelectMenu
        value="b"
        options={options}
        onChange={onChange}
        searchable
        numberKeys
        emptyLabel="Custom empty"
        ariaLabel="Selector"
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Selector' }))
    fireEvent.change(screen.getByPlaceholderText(kit.en.search), { target: { value: 'zzz' } })
    expect(screen.getByText('Custom empty')).toBeTruthy()
  })

  it('renders PermissionSelect in policy, allowOff, inherit and standard modes', () => {
    const onPolicy = vi.fn()
    const onOff = vi.fn()
    const onStd = vi.fn()
    render(
      <>
        <kit.PermissionSelect policy inherit inheritLabel="Workspace: Ask" value="inherit" onChange={onPolicy} ariaLabel="Pol" />
        <kit.PermissionSelect allowOff value="off" onChange={onOff} ariaLabel="Off" />
        <kit.PermissionSelect value="read" onChange={onStd} ariaLabel="Std" />
      </>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Pol' }))
    fireEvent.click(screen.getByRole('option', { name: /Allow/ }))
    expect(onPolicy).toHaveBeenCalledWith('allow')

    fireEvent.click(screen.getByRole('button', { name: 'Off' }))
    fireEvent.click(screen.getByRole('option', { name: /Write/ }))
    expect(onOff).toHaveBeenCalledWith('write')
  })
})

describe('lab OverlayPanel', () => {
  it('resolves defaultDockedFor, handles overlay dismiss, dock toggle, refs and exit animation', () => {
    vi.useFakeTimers()
    expect(kit.defaultDockedFor('peek.session')).toBe(true)
    expect(kit.defaultDockedFor('messages.main')).toBe(true)
    expect(kit.defaultDockedFor('tasks.list')).toBe(false)

    const onClose = vi.fn()
    const cbRef = vi.fn()
    const objRef = createRef<HTMLDivElement>()

    function DockProbe() {
      const dock = kit.usePanelDock()
      return (
        <div>
          <span data-testid="docked">{String(dock?.docked)}</span>
          <button type="button" onClick={() => { dock?.toggle() }}>Toggle dock</button>
          <input aria-label="inside-input" />
        </div>
      )
    }

    const { rerender } = render(
      <div data-page-scroll>
        <div data-testid="empty-bg">bg</div>
        <button type="button">Interactive</button>
        <kit.OverlayPanel open={false} onClose={onClose} dockKey="ov.test" defaultDocked={false} innerRef={cbRef} label="Side">
          <DockProbe />
        </kit.OverlayPanel>
      </div>,
    )
    expect(screen.queryByRole('complementary')).toBeNull()

    rerender(
      <div data-page-scroll>
        <div data-testid="empty-bg">bg</div>
        <button type="button">Interactive</button>
        <kit.OverlayPanel open onClose={onClose} dockKey="ov.test" defaultDocked={false} innerRef={cbRef} label="Side">
          <DockProbe />
        </kit.OverlayPanel>
      </div>,
    )
    expect(cbRef).toHaveBeenCalled()
    expect(screen.getByTestId('docked').textContent).toBe('false')

    // Escape inside input does not close; defaultPrevented does not close
    fireEvent.keyDown(screen.getByLabelText('inside-input'), { key: 'Escape' })
    const prevented = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true })
    prevented.preventDefault()
    document.dispatchEvent(prevented)
    expect(onClose).not.toHaveBeenCalled()

    // Escape on document closes
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)

    // PointerDown inside panel or on interactive element or outside data-page-scroll does not close
    fireEvent.pointerDown(screen.getByTestId('docked'))
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Interactive' }))
    fireEvent.pointerDown(document.body)
    expect(onClose).toHaveBeenCalledTimes(1)

    // PointerDown on empty data-page-scroll closes
    fireEvent.pointerDown(screen.getByTestId('empty-bg'))
    expect(onClose).toHaveBeenCalledTimes(2)

    // Closing a floating panel plays its exit before it leaves
    rerender(
      <div data-page-scroll>
        <div data-testid="empty-bg">bg</div>
        <button type="button">Interactive</button>
        <kit.OverlayPanel open={false} onClose={onClose} dockKey="ov.test" defaultDocked={false} innerRef={objRef} label="Side">
          <DockProbe />
        </kit.OverlayPanel>
      </div>,
    )
    expect(screen.getByRole('complementary').getAttribute('data-state')).toBe('out')
    expect(objRef.current).not.toBeNull()
    act(() => { vi.advanceTimersByTime(300) })
    expect(screen.queryByRole('complementary')).toBeNull()

    rerender(
      <div data-page-scroll>
        <div data-testid="empty-bg">bg</div>
        <button type="button">Interactive</button>
        <kit.OverlayPanel open onClose={onClose} dockKey="ov.test" defaultDocked={false} innerRef={objRef} label="Side">
          <DockProbe />
        </kit.OverlayPanel>
      </div>,
    )

    // Docked: only Escape from inside the panel closes, and a press on the page does not
    fireEvent.click(screen.getByRole('button', { name: 'Toggle dock' }))
    expect(screen.getByTestId('docked').textContent).toBe('true')
    fireEvent.keyDown(document.body, { key: 'Escape' })
    fireEvent.pointerDown(screen.getByTestId('empty-bg'))
    expect(onClose).toHaveBeenCalledTimes(2)
    fireEvent.keyDown(screen.getByRole('button', { name: 'Toggle dock' }), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('remembers the dock choice for each page and shares it with later panels', () => {
    function Dock() {
      const dock = kit.usePanelDock()
      return <button type="button" onClick={() => { dock?.toggle() }}>{dock?.docked === true ? 'float' : 'pin'}</button>
    }
    const panel = <kit.OverlayPanel open onClose={() => undefined} dockKey="peek.remembered" label="Side"><Dock /></kit.OverlayPanel>
    const first = render(panel)
    fireEvent.click(screen.getByRole('button', { name: 'float' }))
    first.unmount()
    render(panel)
    expect(screen.getByRole('complementary').getAttribute('data-docked')).toBe('false')
    expect(screen.getByRole('button', { name: 'pin' })).toBeTruthy()
  })

  it('stands beside the page bar in the seat its frame offers, when asked to', () => {
    const seat = document.createElement('div')
    document.body.append(seat)
    const panel = (besideBar: boolean) => (
      <PagePanelSeatContext.Provider value={seat}>
        <kit.OverlayPanel open onClose={() => undefined} dockKey="peek.seat" label="Side" besideBar={besideBar}>Body</kit.OverlayPanel>
      </PagePanelSeatContext.Provider>
    )
    const view = render(panel(true))
    expect(seat.contains(screen.getByRole('complementary'))).toBe(true)
    view.rerender(panel(false))
    expect(seat.childElementCount).toBe(0)
    expect(view.container.contains(screen.getByRole('complementary'))).toBe(true)
    seat.remove()
  })

  it('stands below a narrow page without a dock toggle and returns beside it when the page widens', () => {
    let width = 600
    let resized: () => void = () => undefined
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resized = callback }
      observe() { return undefined }
      disconnect() { return undefined }
    })
    function Dock() { return <span>{kit.usePanelDock() === null ? 'fixed' : 'dockable'}</span> }
    const onClose = vi.fn()
    const at = (open: boolean) => <div data-page-scroll><p>page</p><div style={{ display: 'contents' }}>
      <kit.OverlayPanel open={open} onClose={onClose} dockKey="inbox" width={560} label="Reading"><Dock /></kit.OverlayPanel>
    </div></div>
    const view = render(at(true))
    const panel = () => screen.getByRole('complementary', { name: 'Reading' })
    expect(panel().getAttribute('data-compact')).toBe('true')
    const parent = panel().parentElement as HTMLElement
    expect(parent.hasAttribute('data-ovp-stacked')).toBe(true)
    expect(panel().style.width).toBe('100%')
    expect(screen.getByText('fixed')).toBeTruthy()
    fireEvent.pointerDown(screen.getByText('page'))
    expect(onClose).not.toHaveBeenCalled()
    width = 1000
    act(() => { resized() })
    expect(panel().getAttribute('data-compact')).toBeNull()
    expect(parent.hasAttribute('data-ovp-stacked')).toBe(false)
    expect(panel().getAttribute('data-docked')).toBe('true')
    expect(panel().style.width).toBe('560px')
    expect(screen.getByText('dockable')).toBeTruthy()
    width = 0
    act(() => { resized() })
    expect(panel().getAttribute('data-docked')).toBe('true')
    view.rerender(at(false))
    expect(screen.queryByRole('complementary')).toBeNull()
  })
})

describe('lab Tree and TreeRow', () => {
  const nodes: kit.TreeNode[] = [
    {
      id: 'f1', label: 'Folder', kind: 'folder',
      children: [
        { id: 'p1', label: 'Doc', kind: 'page', dot: 'info' },
        { id: 'x1', label: 'File', kind: 'file', dot: 'warning' },
      ],
    },
    { id: 'f2', label: 'PlainFile', kind: 'file' },
  ]

  it('expands/collapses folders, handles keyboard navigation and supports TreeRow onAdd', () => {
    const onSelect = vi.fn()
    const onAdd = vi.fn()
    const onToggle = vi.fn()
    render(
      <>
        <kit.Tree nodes={nodes} selected="p1" onSelect={onSelect} defaultOpen={['f1']} label="Nav" />
        <kit.TreeRow node={{ id: 's', label: 'Standalone', kind: 'folder' }} depth={0} open={false} onToggle={onToggle} onAdd={onAdd} />
      </>,
    )

    const items = screen.getAllByRole('treeitem')
    const folder = items[0] as HTMLElement
    const doc = items[1] as HTMLElement

    // ArrowDown moves focus from folder to doc; ArrowUp moves back
    fireEvent.keyDown(folder, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(doc)
    fireEvent.keyDown(doc, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(folder)

    // ArrowLeft collapses open folder; ArrowRight expands closed folder; Enter selects
    fireEvent.keyDown(folder, { key: 'ArrowLeft' })
    expect(folder.getAttribute('aria-expanded')).toBe('false')
    fireEvent.keyDown(folder, { key: 'ArrowRight' })
    expect(folder.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(folder, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalled()

    // Click chevron toggles without bubbling to row select
    const chevrons = screen.getAllByRole('button', { name: kit.en.toggleTree })
    fireEvent.click(chevrons[0] as HTMLElement)
    // Click leaf node (no children) selects without toggling
    fireEvent.click(screen.getByText('PlainFile'))

    // Standalone TreeRow outside [role=tree] + onAdd + unhandled key
    const standalone = screen.getByText('Standalone').closest('[role="treeitem"]') as HTMLElement
    fireEvent.keyDown(standalone, { key: 'ArrowDown' })
    fireEvent.keyDown(standalone, { key: 'ArrowRight' })
    fireEvent.keyDown(standalone, { key: 'x' })
    expect(onToggle).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: kit.en.addTree }))
    expect(onAdd).toHaveBeenCalled()
  })
})

describe('lab Fields (TextField, NumberField, FieldGroup, nameError)', () => {
  it('renders TextField in single-line and multiline modes with optional, hint, error and maxLength', () => {
    const onChange = vi.fn()
    const onBlur = vi.fn()
    const { rerender } = render(
      <kit.FieldGroup title="General" desc="Basics" actions={<button type="button">Reset</button>} cols={2} footer={<span>Foot</span>}>
        <kit.TextField
          id="custom-id"
          label="Title"
          value="abc"
          onChange={onChange}
          hint="Short"
          optional
          icon={IconPlusOutlineRegular}
          suffix={<span>px</span>}
          mono
          maxLength={10}
          onBlur={onBlur}
        />
      </kit.FieldGroup>,
    )
    const inp = screen.getByLabelText(/Title/)
    fireEvent.change(inp, { target: { value: 'abcd' } })
    fireEvent.blur(inp)
    expect(onChange).toHaveBeenCalledWith('abcd')
    expect(onBlur).toHaveBeenCalled()

    rerender(
      <kit.FieldGroup>
        <kit.TextField label="Notes" value="hi" onChange={onChange} multiline error="Bad" disabled maxLength={5} />
        <kit.TextField label="Plain" value="" onChange={onChange} />
      </kit.FieldGroup>,
    )
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'hello' } })
    expect(onChange).toHaveBeenCalledWith('hello')
    // Forms size a multiline box by its row count without asking about the textarea.
    expect(screen.getByLabelText('Notes').parentElement?.getAttribute('data-rows')).toBe('3')
    expect(screen.getByLabelText('Plain').parentElement?.hasAttribute('data-rows')).toBe(false)
  })

  it('validates, steps and clamps NumberField on blur, Enter, arrows and stepper clicks', () => {
    function Controlled({ optional, unit }: { optional?: boolean; unit?: string }) {
      const [val, setVal] = useState<number | null>(null)
      return (
        <kit.NumberField
          label="Budget"
          value={val}
          onChange={setVal}
          min={0}
          max={100}
          step={2}
          unit={unit}
          optional={optional}
          width={160}
          hint="Amount"
        />
      )
    }

    const { rerender } = render(<Controlled unit="USD" />)
    const inp = screen.getByLabelText<HTMLInputElement>('Budget')

    // Empty required -> enterNumber
    fireEvent.blur(inp)
    expect(screen.getByText(kit.en.enterNumber)).toBeTruthy()

    // Non-numeric -> numbersOnly
    fireEvent.change(inp, { target: { value: 'abc' } })
    fireEvent.keyDown(inp, { key: 'Enter' })
    expect(screen.getByText(kit.en.numbersOnly)).toBeTruthy()

    // Below min -> atLeast (with unit)
    fireEvent.change(inp, { target: { value: '-5' } })
    fireEvent.blur(inp)
    expect(screen.getByText('Must be at least 0 USD')).toBeTruthy()

    // Above max -> atMost (with unit)
    fireEvent.change(inp, { target: { value: '200' } })
    fireEvent.blur(inp)
    expect(screen.getByText('Must be at most 100 USD')).toBeTruthy()

    // ArrowUp / Shift+ArrowUp / ArrowDown / Shift+ArrowDown / Stepper buttons
    fireEvent.change(inp, { target: { value: '10' } })
    fireEvent.blur(inp)
    fireEvent.keyDown(inp, { key: 'ArrowUp' })
    expect(inp.value).toBe('12')
    fireEvent.keyDown(inp, { key: 'ArrowUp', shiftKey: true })
    expect(inp.value).toBe('32')
    fireEvent.keyDown(inp, { key: 'ArrowDown' })
    expect(inp.value).toBe('30')
    fireEvent.keyDown(inp, { key: 'ArrowDown', shiftKey: true })
    expect(inp.value).toBe('10')
    fireEvent.click(screen.getByRole('button', { name: kit.en.increase }))
    expect(inp.value).toBe('12')
    fireEvent.click(screen.getByRole('button', { name: kit.en.decrease }))
    expect(inp.value).toBe('10')

    // Optional without unit, empty value clears error, atLeast/atMost without unit, unhandled key, null bump with min and without min/max
    rerender(<Controlled optional />)
    fireEvent.change(inp, { target: { value: '-2' } })
    fireEvent.blur(inp)
    fireEvent.change(inp, { target: { value: '150' } })
    fireEvent.blur(inp)
    fireEvent.keyDown(inp, { key: 'x' })
    fireEvent.change(inp, { target: { value: '' } })
    fireEvent.blur(inp)
    expect(screen.queryByText(kit.en.enterNumber)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: kit.en.increase }))

    const onUnbounded = vi.fn()
    rerender(<kit.NumberField label="Unbounded" value={null} onChange={onUnbounded} />)
    fireEvent.click(screen.getByRole('button', { name: kit.en.increase }))
    expect(onUnbounded).toHaveBeenCalledWith(1)

    rerender(<kit.NumberField label="Disabled" value={5} onChange={() => undefined} disabled stepper={false} error="Override" />)
    expect(screen.getByText('Override')).toBeTruthy()
  })

  it('validates names with nameError across empty, length, illegal, taken and valid cases', () => {
    const t: kit.LabT = (k, p) => (p ? kit.fmt(kit.en[k], p) : kit.en[k])
    expect(kit.nameError('   ', [], t)).toBe(kit.en.nameEmpty)
    expect(kit.nameError('abcd', [], t, { max: 3 })).toContain('3')
    expect(kit.nameError('a/b', [], t)).toContain('/')
    expect(kit.nameError('a!b', [], t, { illegal: /!/ })).toContain('!')
    expect(kit.nameError(' Alpha ', ['alpha'], t)).toBe(kit.en.nameTaken)
    expect(kit.nameError('Valid', ['alpha'], t)).toBeNull()
  })
})

describe('lab Popover and Dropdown', () => {
  it('positions, flips, handles keyboard navigation, numberKeys, outside click and function children', () => {
    const rafs: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { rafs.push(cb); return rafs.length })
    const onPick = vi.fn()
    const onClose = vi.fn()

    function PopHost({ align, matchWidth, width }: { align?: 'start' | 'end'; matchWidth?: boolean; width?: number }) {
      const anchor = useRef<HTMLButtonElement>(null)
      const [open, setOpen] = useState(true)
      return (
        <div>
          <button
            ref={(el) => {
              (anchor as { current: HTMLButtonElement | null }).current = el
              if (el) {
                el.getBoundingClientRect = () => ({
                  top: 700, bottom: 730, left: 100, right: 200, width: 100, height: 30, x: 100, y: 700, toJSON: () => ({}),
                })
              }
            }}
            type="button"
            onClick={() => { setOpen(o => !o) }}
          >
            Anchor
          </button>
          <kit.Popover anchor={anchor} open={open} onClose={() => { setOpen(false); onClose() }} align={align} matchWidth={matchWidth} width={width} numberKeys label="Pop">
            <div data-sel-search><input aria-label="pop-search" /></div>
            {Array.from({ length: 10 }, (_, i) => (
              <button key={i} type="button" role="menuitem" onClick={() => { onPick(i + 1) }}>{`Item ${i + 1}`}</button>
            ))}
          </kit.Popover>
        </div>
      )
    }

    Object.defineProperty(window, 'innerHeight', { value: 760, configurable: true })
    Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true })

    const { rerender } = render(<PopHost align="end" matchWidth />)
    const menu = screen.getByRole('menu', { name: 'Pop' })
    menu.getBoundingClientRect = () => ({
      top: 0, bottom: 100, left: 0, right: 120, width: 120, height: 100, x: 0, y: 0, toJSON: () => ({}),
    })
    fireEvent(window, new Event('resize'))
    act(() => { rafs.forEach((cb) => { cb(0) }) })

    // Number key inside input is ignored; on menu activates item 1; with ctrlKey is ignored
    fireEvent.keyDown(screen.getByLabelText('pop-search'), { key: '1' })
    expect(onPick).not.toHaveBeenCalled()
    fireEvent.keyDown(menu, { key: '1', ctrlKey: true })
    expect(onPick).not.toHaveBeenCalled()
    fireEvent.keyDown(menu, { key: '1' })
    expect(onPick).toHaveBeenCalledWith(1)

    // ArrowUp from unfocused, ArrowDown, Home, End, non-handled key
    fireEvent.keyDown(menu, { key: 'ArrowUp' })
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    fireEvent.keyDown(menu, { key: 'Home' })
    fireEvent.keyDown(menu, { key: 'End' })
    fireEvent.keyDown(menu, { key: 'ArrowUp' })
    fireEvent.keyDown(menu, { key: 'x' })

    // PointerDown inside menu or anchor does not close; outside closes
    fireEvent.pointerDown(menu)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Anchor' }))
    expect(onClose).not.toHaveBeenCalled()
    // Tab closes
    fireEvent.keyDown(menu, { key: 'Tab' })
    expect(onClose).toHaveBeenCalledTimes(1)

    // Reopen without matchWidth/width, test outside pointerdown and non-Escape keydown
    rerender(<PopHost align="start" />)
    fireEvent.click(screen.getByRole('button', { name: 'Anchor' }))
    fireEvent.keyDown(document, { key: 'a' })
    fireEvent.pointerDown(document.body)
    expect(onClose).toHaveBeenCalledTimes(2)

    // Popover with <9 items (numberKeys miss), without search input, without numberKeys, and resize after anchor cleared
    const smallAnchor = createRef<HTMLButtonElement>()
    const { rerender: rerenderSmall } = render(
      <div>
        <button ref={smallAnchor} type="button">S</button>
        <kit.Popover anchor={smallAnchor} open onClose={() => undefined} numberKeys>
          <button type="button" role="menuitem">OnlyOne</button>
        </kit.Popover>
      </div>,
    )
    act(() => { rafs.forEach((cb) => { cb(0) }) })
    fireEvent.keyDown(screen.getByRole('menu'), { key: '9' })
    ;(smallAnchor as { current: HTMLButtonElement | null }).current = null
    fireEvent(window, new Event('resize'))
    rerenderSmall(
      <div>
        <button ref={smallAnchor} type="button">S</button>
        <kit.Popover anchor={smallAnchor} open onClose={() => undefined}>
          <button type="button" role="menuitem">OnlyOne</button>
        </kit.Popover>
      </div>,
    )
    act(() => { rafs.forEach((cb) => { cb(0) }) })
  })

  it('opens above an anchor without room below, and is placed again when its size changes', () => {
    let height = 100
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => height)
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(760)
    const observed: Element[] = []
    let resized = () => {}
    const disconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      constructor(place: () => void) { resized = place }
      observe(element: Element) { observed.push(element) }
      disconnect = disconnect
    })
    const anchor = createRef<HTMLButtonElement>()
    const popover = (open: boolean) => (
      <>
        <button ref={anchor} type="button">Anchor</button>
        <kit.Popover anchor={anchor} open={open} onClose={() => undefined} label="Pop"><button type="button" role="menuitem">One</button></kit.Popover>
      </>
    )
    const view = render(popover(false))
    anchor.current!.getBoundingClientRect = () => new DOMRect(100, 700, 100, 30)
    view.rerender(popover(true))
    const menu = screen.getByRole('menu', { name: 'Pop' })
    expect(menu.style.top).toBe('596px')
    expect(observed).toContain(anchor.current)
    height = 20
    act(() => { resized() })
    expect(menu.style.top).toBe('676px')
    view.unmount()
    expect(disconnect).toHaveBeenCalledOnce()
  })

  it('is placed under its anchor in a browser that cannot observe size changes', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(760)
    const anchor = document.body.appendChild(document.createElement('button'))
    anchor.getBoundingClientRect = () => new DOMRect(100, 100, 100, 30)
    render(<kit.Popover anchor={{ current: anchor }} open onClose={() => undefined} label="Pop">
      <button type="button" role="menuitem">One</button>
    </kit.Popover>)

    const menu = screen.getByRole('menu', { name: 'Pop' })
    expect([menu.style.top, menu.style.left]).toEqual(['134px', '100px'])
    anchor.remove()
  })

  it('leaves arrow keys to an input method while it composes a candidate', () => {
    const anchor = document.body.appendChild(document.createElement('button'))
    render(<kit.Popover anchor={{ current: anchor }} open onClose={() => undefined} label="Pop">
      <button type="button" role="menuitem">One</button>
      <button type="button" role="menuitem">Two</button>
    </kit.Popover>)
    const one = screen.getByRole('menuitem', { name: 'One' })
    one.focus()

    expect(fireEvent.keyDown(one, { key: 'ArrowDown', isComposing: true })).toBe(true)
    expect(fireEvent.keyDown(one, { key: 'ArrowDown', keyCode: 229 })).toBe(true)
    expect(document.activeElement).toBe(one)

    fireEvent.keyDown(one, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Two' }))
    anchor.remove()
  })

  it('supports Dropdown function children and ignores clicks outside menuitem', () => {
    render(
      <>
        <kit.Dropdown align="end" width={200} numberKeys label="FnMenu" trigger={p => <button type="button" {...p}>Trig</button>}>
          {close => (
            <div>
              <span data-testid="header">Header</span>
              <button type="button" role="menuitem" onClick={close}>CloseMe</button>
            </div>
          )}
        </kit.Dropdown>
        <kit.Dropdown trigger={p => <button type="button" {...p}>NoLabel</button>}>
          <button type="button" role="menuitem">Row</button>
        </kit.Dropdown>
      </>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Trig' }))
    fireEvent.click(screen.getByTestId('header'))
    expect(screen.getByRole('menu', { name: 'FnMenu' })).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: 'CloseMe' }))
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('excludes submenu back rows from numberKeys, preserves Escape for inline inputs and foreground layers, and keeps Tab inside presentation popovers', () => {
    const onSubItem = vi.fn()
    const onBack = vi.fn()
    const onOuterClose = vi.fn()
    const onInnerClose = vi.fn()

    function PopoverStackHost() {
      const triggerRef = useRef<HTMLButtonElement>(null)
      const innerRef = useRef<HTMLButtonElement>(null)
      const [subOpen, setSubOpen] = useState(true)
      const [formOpen, setFormOpen] = useState(false)
      const [innerOpen, setInnerOpen] = useState(false)
      return (
        <div>
          <button ref={triggerRef} type="button">SubTrigger</button>
          <kit.Popover anchor={triggerRef} open={subOpen} onClose={() => { setSubOpen(false) }} numberKeys role="menu" label="Submenu">
            <button type="button" role="menuitem" data-menu-back="" onClick={onBack}>Back</button>
            <button type="button" role="menuitem" onClick={onSubItem}>First real item</button>
          </kit.Popover>
          <button ref={innerRef} type="button" onClick={() => { setFormOpen(true) }}>OpenForm</button>
          <kit.Popover anchor={innerRef} open={formOpen} onClose={() => { onOuterClose(); setFormOpen(false) }} role="presentation" label="Form">
            <input aria-label="Inline editor" />
            <div ref={(node) => { node?.setAttribute('contenteditable', 'plaintext-only') }} tabIndex={0} aria-label="Plain text editor" />
            <button type="button" onClick={() => { setInnerOpen(true) }}>OpenInner</button>
          </kit.Popover>
          <kit.Popover anchor={innerRef} open={innerOpen} onClose={() => { onInnerClose(); setInnerOpen(false) }} role="menu" label="Inner">
            <button type="button" role="menuitem">Inner row</button>
          </kit.Popover>
        </div>
      )
    }

    render(<PopoverStackHost />)
    const menu = screen.getByRole('menu', { name: 'Submenu' })
    fireEvent.keyDown(menu, { key: '1' })
    expect(onSubItem).toHaveBeenCalledOnce()
    expect(onBack).not.toHaveBeenCalled()

    // Open presentation popover with editable input: Tab and Escape inside the input must not close it.
    fireEvent.click(screen.getByRole('button', { name: 'OpenForm' }))
    const input = screen.getByLabelText('Inline editor')
    input.focus()
    fireEvent.keyDown(input, { key: 'Tab' })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onOuterClose).not.toHaveBeenCalled()
    screen.getByLabelText('Plain text editor').focus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onOuterClose).not.toHaveBeenCalled()

    // With a nested popover above the form popover, Escape closes only the topmost layer.
    const openInner = screen.getByRole('button', { name: 'OpenInner' })
    fireEvent.click(openInner)
    openInner.blur()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onInnerClose).toHaveBeenCalledOnce()
    expect(onOuterClose).not.toHaveBeenCalled()
  })
})

describe('lab Resizable (useResizable, ResizablePane, SplitView)', () => {
  it('drags with pointer, moves with keyboard, resets and handles storage failures', () => {
    localStorage.setItem('orsus.size.start-pane', '300')
    function StartHost() {
      const rz = kit.useResizable({ id: 'start-pane', initial: 240, min: 150, max: 400, edge: 'start' })
      return (
        <div ref={(el) => { if (el) Object.defineProperty(el, 'clientWidth', { value: 600, configurable: true }) }}>
          <div ref={rz.pane} data-testid="pane" style={{ width: rz.size }}>
            <kit.ResizeHandle edge="start" dragging={rz.dragging} {...rz.handleProps} />
            <button type="button" onClick={rz.reset}>Reset</button>
          </div>
        </div>
      )
    }
    render(<StartHost />)
    const sep = screen.getByRole('separator')
    expect(sep.getAttribute('aria-valuenow')).toBe('300')

    // Keyboard: ArrowLeft grows, ArrowRight shrinks, Shift=64, Home, End, Enter, other
    fireEvent.keyDown(sep, { key: 'ArrowLeft' })
    expect(sep.getAttribute('aria-valuenow')).toBe('316')
    fireEvent.keyDown(sep, { key: 'ArrowRight', shiftKey: true })
    expect(sep.getAttribute('aria-valuenow')).toBe('252')
    fireEvent.keyDown(sep, { key: 'Home' })
    expect(sep.getAttribute('aria-valuenow')).toBe('150')
    fireEvent.keyDown(sep, { key: 'End' })
    expect(sep.getAttribute('aria-valuenow')).toBe('360') // 600 * 0.6
    fireEvent.keyDown(sep, { key: 'Enter' })
    expect(sep.getAttribute('aria-valuenow')).toBe('240')
    fireEvent.keyDown(sep, { key: 'x' })

    // Pointer drag on start edge
    sep.setPointerCapture = vi.fn()
    fireEvent.pointerDown(sep, { clientX: 200, pointerId: 1 })
    fireEvent(window, new MouseEvent('pointermove', { clientX: 160 }))
    fireEvent(window, new MouseEvent('pointerup'))
    expect(sep.getAttribute('aria-valuenow')).toBe('280')

    // Double click and reset() with storage write throwing
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    fireEvent.doubleClick(sep)
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
    expect(sep.getAttribute('aria-valuenow')).toBe('240')
  })

  it('handles storage read error, end-edge ResizablePane drag and SplitView stacked mode', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    render(<kit.ResizablePane id="end-pane" initial={200} min={100} max={400} edge="end"><span>Body</span></kit.ResizablePane>)
    const sep = screen.getByRole('separator')
    sep.setPointerCapture = vi.fn()
    fireEvent.pointerDown(sep, { clientX: 100, pointerId: 2 })
    fireEvent(window, new MouseEvent('pointermove', { clientX: 150 }))
    fireEvent(window, new MouseEvent('pointerup'))
    expect(sep.getAttribute('aria-valuenow')).toBe('250')
    cleanup()

    let roCb: ResizeObserverCallback | undefined
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: ResizeObserverCallback) { roCb = cb }
      observe() { /* noop */ }
      disconnect() { /* noop */ }
    })

    const onBack = vi.fn()
    const { rerender } = render(<kit.SplitView id="sv" list={<div>ListPane</div>} reading={<div>ReadPane</div>} readingOpen={false} onBack={onBack} />)
    expect(screen.getByText('ListPane')).toBeTruthy()
    expect(screen.getByText('ReadPane')).toBeTruthy()

    // Empty entries ignored; narrow width stacks
    act(() => { roCb?.([], {} as ResizeObserver) })
    act(() => { roCb?.([{ contentRect: { width: 500 } } as ResizeObserverEntry], {} as ResizeObserver) })
    expect(screen.getByText('ListPane')).toBeTruthy()
    expect(screen.queryByText('ReadPane')).toBeNull()

    rerender(<kit.SplitView id="sv" list={<div>ListPane</div>} reading={<div>ReadPane</div>} readingOpen onBack={onBack} />)
    expect(screen.getByText('ReadPane')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: kit.en.backToList }))
    expect(onBack).toHaveBeenCalledOnce()

    rerender(<kit.SplitView id="sv" list={<div>ListPane</div>} reading={<div>ReadPane</div>} readingOpen />)
    expect(screen.queryByRole('button', { name: kit.en.backToList })).toBeNull()
  })
})
