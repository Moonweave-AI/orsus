// @vitest-environment jsdom
/** Coverage tests for lab Menu, ContextMenu, Picker, RightPanelHost and FloatingPanel. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IconPlusOutlineRegular, lab } from '../src/index.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('lab Menu and ContextMenu', () => {
  it('renders sections, icons, checked items, shortcuts, danger/disabled and submenus via hover and keyboard', () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 1 })
    const onSub = vi.fn()
    const onItem = vi.fn()

    const entries: lab.MenuEntry[] = [
      { type: 'label', label: 'Edit' },
      { id: 'copy', label: 'Copy', icon: IconPlusOutlineRegular, shortcut: '⌘C', onSelect: onItem },
      { id: 'chk1', label: 'Checked', checked: true },
      { id: 'chk0', label: 'Unchecked', checked: false },
      { type: 'sep' },
      {
        type: 'submenu', id: 'more', label: 'More', icon: IconPlusOutlineRegular,
        items: [{ id: 'sub1', label: 'Deep', onSelect: onSub }],
      },
      { type: 'submenu', id: 'dis-sub', label: 'DisabledSub', disabled: true, items: [] },
      { id: 'del', label: 'Delete', danger: true, disabled: true },
    ]

    render(<lab.Menu label="Actions" align="end" numberKeys items={entries} trigger={p => <button type="button" {...p}>OpenMenu</button>} />)
    fireEvent.click(screen.getByRole('button', { name: 'OpenMenu' }))
    expect(screen.getByText('Edit')).toBeTruthy()
    expect(screen.getByRole('separator')).toBeTruthy()

    // Hover opens submenu, leave closes it
    const subBtn = screen.getByRole('menuitem', { name: 'More' })
    const subWrap = subBtn.parentElement as HTMLElement
    fireEvent.mouseEnter(subWrap)
    expect(screen.getByRole('menuitem', { name: 'Deep' })).toBeTruthy()
    fireEvent.mouseLeave(subWrap)
    expect(screen.queryByRole('menuitem', { name: 'Deep' })).toBeNull()

    // Click opens submenu; ArrowLeft closes it; ArrowRight reopens + rAF focuses child; other key ignored
    fireEvent.click(subBtn)
    expect(screen.getByRole('menuitem', { name: 'Deep' })).toBeTruthy()
    fireEvent.keyDown(subWrap, { key: 'x' })
    fireEvent.keyDown(subWrap, { key: 'ArrowLeft' })
    expect(screen.queryByRole('menuitem', { name: 'Deep' })).toBeNull()
    fireEvent.keyDown(subWrap, { key: 'ArrowRight' })
    fireEvent.click(screen.getByRole('menuitem', { name: 'Deep' }))
    expect(onSub).toHaveBeenCalledOnce()

    // Reopen and close via Escape
    fireEvent.click(screen.getByRole('button', { name: 'OpenMenu' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('opens ContextMenu on right-click, ContextMenu key and Shift+F10 with static and lazy items', () => {
    const onRun = vi.fn()
    render(
      <>
        <lab.ContextMenu items={[{ id: 'a', label: 'StaticAct', onSelect: onRun }]}>
          <div data-testid="ctx-static">StaticArea</div>
        </lab.ContextMenu>
        <lab.ContextMenu items={el => [{ id: 'b', label: `Lazy:${el.textContent}`, onSelect: onRun }]}>
          <div data-testid="ctx-lazy">LazyArea</div>
        </lab.ContextMenu>
      </>,
    )

    fireEvent.contextMenu(screen.getByTestId('ctx-static'), { clientX: 50, clientY: 60 })
    fireEvent.click(screen.getByRole('menuitem', { name: 'StaticAct' }))
    expect(onRun).toHaveBeenCalledTimes(1)

    const lazy = screen.getByTestId('ctx-lazy')
    fireEvent.keyDown(lazy, { key: 'a' })
    fireEvent.keyDown(lazy, { key: 'ContextMenu' })
    expect(screen.getByRole('menuitem', { name: 'Lazy:LazyArea' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })

    fireEvent.keyDown(lazy, { key: 'F10', shiftKey: true })
    fireEvent.click(screen.getByRole('menuitem', { name: 'Lazy:LazyArea' }))
    expect(onRun).toHaveBeenCalledTimes(2)
  })
})

describe('lab Picker', () => {
  const options: lab.Opt<string>[] = [
    { id: 'a', label: 'Alpha', group: 'G1', icon: IconPlusOutlineRegular, sub: 'First', hint: '1', mono: true },
    { id: 'b', label: 'Beta', group: 'G1', art: <span>B</span>, disabled: true, disabledReason: 'Unavailable' },
    { id: 'c', label: 'Gamma', group: 'G2' },
    { id: 'd', label: 'Delta' },
  ]

  it('supports single/multi mode, default trigger summaries, filtering, createSlot, clear and footer', () => {
    const onQuery = vi.fn()
    const onCreate = vi.fn()

    function MultiHost({ useSummary }: { useSummary?: boolean }) {
      const [val, setVal] = useState<string[]>([])
      return (
        <lab.Picker
          value={val}
          onChange={setVal}
          options={options}
          multiple
          searchable
          placeholder="Select tags"
          searchPlaceholder="Filter tags"
          ariaLabel="Tags"
          emptyLabel="Zero"
          clearLabel="Reset"
          onQuery={onQuery}
          summary={useSummary ? sel => `Sum:${sel.length}` : undefined}
          createSlot={(q, close) => <button type="button" onClick={() => { onCreate(q); close() }}>{`Create ${q}`}</button>}
          footer={<span>Footer</span>}
        />
      )
    }

    const { rerender } = render(<MultiHost />)
    const trigger = screen.getByRole('button', { name: 'Tags' })
    fireEvent.click(trigger)
    // Click again closes
    fireEvent.click(trigger)
    expect(screen.queryByRole('listbox')).toBeNull()

    fireEvent.click(trigger)
    // Disabled option ignored
    fireEvent.click(screen.getByRole('option', { name: /Beta/ }))
    // Pick Alpha and Gamma -> "2 selected"
    fireEvent.click(screen.getByRole('option', { name: /Alpha/ }))
    fireEvent.click(screen.getByRole('option', { name: /Gamma/ }))
    expect(trigger.textContent).toContain('2 selected')

    // Toggle Alpha off -> "Gamma"
    fireEvent.click(screen.getByRole('option', { name: /Alpha/ }))
    expect(trigger.textContent).toContain('Gamma')

    // Search + createSlot + empty state
    const inp = screen.getByPlaceholderText('Filter tags')
    fireEvent.change(inp, { target: { value: 'zzz' } })
    expect(onQuery).toHaveBeenCalledWith('zzz')
    expect(screen.getByText('Zero')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Create zzz' }))
    expect(onCreate).toHaveBeenCalledWith('zzz')

    // Custom summary + clear button
    rerender(<MultiHost useSummary />)
    expect(trigger.textContent).toContain('Sum:1')
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('button', { name: /Reset/ }))
    expect(trigger.textContent).toContain('Select tags')
  })

  it('preserves Chip styling inside Picker footer without clobbering descendant buttons', () => {
    const onKind = vi.fn()
    render(
      <lab.Picker
        value={['a']}
        onChange={vi.fn()}
        options={options}
        multiple
        ariaLabel="LinkPicker"
        clearLabel="Clear"
        footer={(
          <span role="group" aria-label="Relation">
            <lab.Chip on onClick={() => { onKind('blockedBy') }}>Blocked by</lab.Chip>
            <lab.Chip on={false} onClick={() => { onKind('relates') }}>Related</lab.Chip>
          </span>
        )}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'LinkPicker' }))
    const blockedChip = screen.getByRole('button', { name: 'Blocked by' })
    const clearBtn = screen.getByRole('button', { name: /Clear/ })
    expect(blockedChip.getAttribute('data-on')).toBe('true')
    expect(blockedChip.className).toContain('chip')
    expect(blockedChip.className).not.toContain('selClear')
    expect(clearBtn.className).toContain('selClear')
    fireEvent.click(screen.getByRole('button', { name: 'Related' }))
    expect(onKind).toHaveBeenCalledWith('relates')
  })

  it('supports async loadOptions with debounce, rejection, stale cancellation and custom disabled trigger', async () => {
    vi.useFakeTimers()
    let rejectNext = false
    let resolvePending: ((v: lab.Opt<string>[]) => void) | undefined
    const loadOptions = vi.fn((q: string) => new Promise<lab.Opt<string>[]>((resolve, reject) => {
      if (rejectNext) { reject(new Error('fail')); return }
      if (q === 'stale') { resolvePending = resolve; return }
      resolve(q === '' ? [] : [{ id: 'r1', label: `Res:${q}` }])
    }))

    const onChange = vi.fn()
    const { rerender } = render(
      <lab.Picker
        value={[]}
        onChange={onChange}
        options={[]}
        loadOptions={loadOptions}
        trigger={p => <button ref={p.ref} type="button" onClick={p.onClick}>AsyncTrig</button>}
      />,
    )

    // Open -> empty initial load -> typeToSearch
    fireEvent.click(screen.getByRole('button', { name: 'AsyncTrig' }))
    await act(async () => { vi.advanceTimersByTime(10) })
    expect(screen.getByText(lab.en.typeToSearch)).toBeTruthy()

    // Type 'stale', then quickly change to 'ok' before 'stale' resolves
    const search = screen.getByPlaceholderText(lab.en.search)
    fireEvent.change(search, { target: { value: 'stale' } })
    await act(async () => { vi.advanceTimersByTime(250) })
    fireEvent.change(search, { target: { value: 'ok' } })
    // Resolve stale promise after cleanup -> ignored
    await act(async () => { resolvePending?.([{ id: 'old', label: 'Old' }]) })
    await act(async () => { vi.advanceTimersByTime(250) })
    expect(screen.getByRole('option', { name: 'Res:ok' })).toBeTruthy()
    fireEvent.click(screen.getByRole('option', { name: 'Res:ok' }))
    expect(onChange).toHaveBeenCalledWith(['r1'])

    // Rejection path + stale rejection
    let rejectPending: ((err: Error) => void) | undefined
    loadOptions.mockImplementationOnce(() => new Promise<lab.Opt<string>[]>((_res, rej) => { rejectPending = rej }))
    fireEvent.click(screen.getByRole('button', { name: 'AsyncTrig' }))
    // Before resolve, remote is null so list uses (remote ?? [])
    await act(async () => { vi.advanceTimersByTime(10) })
    // Change query while first request is still pending, then reject stale request
    fireEvent.change(screen.getByPlaceholderText(lab.en.search), { target: { value: 'x' } })
    await act(async () => { rejectPending?.(new Error('stale-fail')) })

    rejectNext = true
    await act(async () => { vi.advanceTimersByTime(250) })
    expect(screen.getByText(lab.en.noMatches)).toBeTruthy()

    // Click open trigger closes; disabled custom trigger does not open
    fireEvent.click(screen.getByRole('button', { name: 'AsyncTrig' }))
    rerender(
      <lab.Picker
        value={[]}
        onChange={onChange}
        options={[]}
        disabled
        trigger={p => <button ref={p.ref} type="button" onClick={p.onClick}>DisTrig</button>}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'DisTrig' }))
    expect(screen.queryByRole('listbox')).toBeNull()

    // Fresh Picker with loadOptions before first resolution covers (remote ?? [])
    cleanup()
    render(
      <lab.Picker<string>
        value={[]}
        onChange={onChange}
        options={[]}
        loadOptions={() => new Promise<lab.Opt<string>[]>(() => undefined)}
        trigger={p => <button ref={p.ref} type="button" onClick={p.onClick}>PendingTrig</button>}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'PendingTrig' }))
    expect(screen.getByRole('listbox')).toBeTruthy()
  })
})

describe('lab RightPanelHost and useRightPanel', () => {
  it('manages tabs, persistence, global/tab shortcuts, drag reorder, launcher, dock and empty state', () => {
    vi.stubGlobal('ResizeObserver', class { observe() { /* noop */ } disconnect() { /* noop */ } })
    const rafs: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { rafs.push(cb); return rafs.length })
    const onCollapse = vi.fn()

    localStorage.setItem('rp.persisted', JSON.stringify([{ id: 'changes-0', kind: 'changes', title: 'CustomDiff' }]))
    localStorage.setItem('rp.corrupt', '{bad')

    function Host({ storeKey, initial }: { storeKey: string; initial?: lab.ToolKind[] }) {
      const panel = lab.useRightPanel(storeKey, initial)
      return (
        <div>
          <button type="button" onClick={() => { panel.move('missing-id', 0) }}>move-missing</button>
          <lab.OverlayPanel open onClose={() => undefined} dockKey={`ov.${storeKey}`} defaultDocked={false} label="RP">
            <lab.RightPanelHost
              panel={panel}
              onCollapse={onCollapse}
              render={tab => <div data-testid="pane">{tab.id}</div>}
            />
          </lab.OverlayPanel>
        </div>
      )
    }

    const { unmount } = render(<Host storeKey="persisted" />)
    expect(screen.getByRole('tab', { name: 'CustomDiff' })).toBeTruthy()

    // Opening single-instance 'changes' again re-activates without adding duplicate
    fireEvent.keyDown(window, { code: 'Digit1', metaKey: true, altKey: true })
    expect(screen.getAllByRole('tab')).toHaveLength(1)

    // Opening multi-instance 'terminal' via launcher + Cmd+Alt+4 adds two terminal tabs
    fireEvent.click(screen.getByRole('button', { name: lab.en.addTool }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Terminal/ }))
    fireEvent.keyDown(window, { code: 'Digit4', ctrlKey: true, altKey: true })
    expect(screen.getAllByRole('tab')).toHaveLength(3)

    // Global shortcuts: BracketRight, BracketLeft, unhandled code, no-modifier ignored
    fireEvent.keyDown(window, { code: 'BracketRight', metaKey: true, altKey: true })
    fireEvent.keyDown(window, { code: 'BracketLeft', metaKey: true, altKey: true })
    fireEvent.keyDown(window, { code: 'KeyZ', metaKey: true, altKey: true })
    fireEvent.keyDown(window, { code: 'KeyW' })

    // Tab keyboard: ArrowRight, ArrowLeft, Alt+Shift+ArrowRight/Left, Enter, Space, Delete, Backspace, unhandled
    const tabs = screen.getAllByRole('tab')
    fireEvent.keyDown(tabs[0] as HTMLElement, { key: 'ArrowRight' })
    fireEvent.keyDown(tabs[1] as HTMLElement, { key: 'ArrowLeft' })
    fireEvent.keyDown(tabs[0] as HTMLElement, { key: 'ArrowRight', altKey: true, shiftKey: true })
    fireEvent.keyDown(tabs[1] as HTMLElement, { key: 'ArrowLeft', altKey: true, shiftKey: true })
    act(() => { rafs.forEach((cb) => { cb(0) }) })
    fireEvent.keyDown(tabs[0] as HTMLElement, { key: 'Enter' })
    fireEvent.keyDown(tabs[1] as HTMLElement, { key: ' ' })
    fireEvent.keyDown(tabs[1] as HTMLElement, { key: 'x' })
    fireEvent.click(tabs[0] as HTMLElement)

    // Drag and drop reorder + dragOver without drag + drop on self + move missing id
    const dt = { effectAllowed: '' }
    fireEvent.dragOver(tabs[1] as HTMLElement)
    fireEvent.dragStart(tabs[0] as HTMLElement, { dataTransfer: dt })
    fireEvent.dragOver(tabs[1] as HTMLElement)
    fireEvent.drop(tabs[1] as HTMLElement)
    fireEvent.dragStart(tabs[0] as HTMLElement, { dataTransfer: dt })
    fireEvent.drop(tabs[0] as HTMLElement)
    fireEvent.dragEnd(tabs[0] as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'move-missing' }))

    // No Pin button in RightPanelHost header; collapse still works.
    expect(screen.queryByRole('button', { name: lab.en.pinBesidePage })).toBeNull()
    expect(screen.queryByRole('button', { name: lab.en.unpinFloatOverPage })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: lab.en.collapsePanel }))
    expect(onCollapse).toHaveBeenCalledOnce()

    // Close inactive tab via X button, active tab via Cmd+Alt+W, last tab via Delete -> empty state
    const closeBtns = screen.getAllByRole('button', { name: lab.en.closeTab })
    fireEvent.click(closeBtns[2] as HTMLElement)
    fireEvent.keyDown(window, { code: 'KeyW', metaKey: true, altKey: true })
    const remaining = screen.getAllByRole('tab')
    fireEvent.keyDown(remaining[0] as HTMLElement, { key: 'Delete' })
    expect(screen.getByText(lab.en.useToAddATool)).toBeTruthy()

    // Open launcher and close via Escape
    fireEvent.click(screen.getByRole('button', { name: lab.en.addTool }))
    fireEvent.keyDown(document, { key: 'Escape' })
    unmount()

    // Corrupt localStorage + fresh key without storage + setItem error + initial tools
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    render(<><Host storeKey="corrupt" initial={['files']} /><Host storeKey="fresh-rp" /></>)
    expect(screen.getByRole('tab', { name: lab.en.kFiles })).toBeTruthy()
  })
})

describe('lab FloatingPanel and FloatLayer', () => {
  it('drags, snaps to corners or stays free, cycles corners with keyboard, collapses and handles storage errors', () => {
    const onClose = vi.fn()
    localStorage.setItem('fp.saved', JSON.stringify({ corner: null, x: 20, y: 30, collapsed: false }))
    localStorage.setItem('fp.corrupt', '{bad')

    render(
      <lab.FloatLayer>
        <lab.FloatingPanel id="saved" title="Plan" onClose={onClose} actions={<span>Act</span>}>
          <div>PlanBody</div>
        </lab.FloatingPanel>
        <lab.FloatingPanel id="corrupt" title="Output">
          <div>OutBody</div>
        </lab.FloatingPanel>
        <lab.FloatingPanel id="fresh-fp" title="Fresh">
          <div>FreshBody</div>
        </lab.FloatingPanel>
      </lab.FloatLayer>,
    )

    const plan = screen.getByRole('dialog', { name: 'Plan' })
    const parent = plan.parentElement as HTMLElement
    Object.defineProperty(plan, 'offsetParent', { value: parent, configurable: true })
    parent.getBoundingClientRect = () => ({
      left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}),
    })
    plan.getBoundingClientRect = () => ({
      left: 20, top: 30, right: 340, bottom: 310, width: 320, height: 280, x: 20, y: 30, toJSON: () => ({}),
    })

    // PointerDown on button inside header is ignored
    const collapseBtn = screen.getByRole('button', { name: lab.en.collapse })
    fireEvent.pointerDown(collapseBtn)

    // Drag header to middle (no corner snap)
    const header = screen.getByText('Plan').parentElement as HTMLElement
    fireEvent.pointerDown(header, { clientX: 50, clientY: 50 })
    fireEvent(window, new MouseEvent('pointermove', { clientX: 250, clientY: 200 }))
    fireEvent(window, new MouseEvent('pointerup', { clientX: 250, clientY: 200 }))

    // Cycle corner from null via Alt+Shift+ArrowRight (null -> bl -> tl -> tr -> br) + ignored key
    fireEvent.keyDown(plan, { key: 'a' })
    fireEvent.keyDown(plan, { key: 'ArrowRight', altKey: true, shiftKey: true })
    fireEvent.keyDown(plan, { key: 'ArrowRight', altKey: true, shiftKey: true })
    fireEvent.keyDown(plan, { key: 'ArrowRight', altKey: true, shiftKey: true })

    // Drag to top-left corner (< SNAP) and bottom-right corner (< SNAP)
    fireEvent.pointerDown(header, { clientX: 20, clientY: 30 })
    fireEvent(window, new MouseEvent('pointerup', { clientX: 10, clientY: 10 }))
    fireEvent.pointerDown(header, { clientX: 20, clientY: 30 })
    fireEvent(window, new MouseEvent('pointerup', { clientX: 700, clientY: 500 }))

    // Double-click header collapses; expand button re-expands; close calls onClose
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    fireEvent.doubleClick(header)
    expect(screen.queryByText('PlanBody')).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: lab.en.expand })[0] as HTMLElement)
    expect(screen.getByText('PlanBody')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: lab.en.close }))
    expect(onClose).toHaveBeenCalledOnce()
  })
})
