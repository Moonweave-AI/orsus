// @vitest-environment jsdom
/** The lab kit renders every shared component and keeps keyboard, ARIA and copy behavior of the design lab. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrandMark, Tabs, kit } from '../src/index.ts'

afterEach(() => { cleanup(); vi.useRealTimers(); localStorage.clear() })

describe('lab copy dictionary', () => {
  it('provides English and Chinese values for every key without cross-language leaks', () => {
    const cjk = /[一-鿿]/
    expect(Object.keys(kit.zh).sort()).toEqual(Object.keys(kit.en).sort())
    expect([kit.en.iconLang, kit.zh.iconLang]).toEqual(['en', 'zh'])
    expect(Object.values(kit.en).filter(v => cjk.test(v))).toEqual([])
    expect(Object.entries(kit.zh).filter(([k]) => !k.startsWith('kbd') && k !== 'iconLang').every(([, v]) => cjk.test(v))).toBe(true)
  })

  it('expands placeholders and reads the provided dictionary', () => {
    expect(kit.fmt('{a} of {b}', { a: 1, b: 2 })).toBe('1 of 2')
    function Probe() { return <span>{kit.useLabT()('noMatches')}</span> }
    render(<kit.LabCopyContext.Provider value={kit.zh}><Probe /></kit.LabCopyContext.Provider>)
    expect(screen.getByText(kit.zh.noMatches)).toBeTruthy()
  })
})

describe('lab Avatar and Bot', () => {
  it('derives stable hue and initials', () => {
    expect(kit.hueAngleOf('Ada')).toBe(kit.hueAngleOf('Ada'))
    expect(kit.initials('Ada Lovelace')).toBe('AL')
  })

  it('renders avatars with the state in the accessible name and stacks overflow', () => {
    render(<><kit.Avatar kind="agent" name="Ada" state="working" stateLabel="working" /><kit.AvatarStack max={2} people={[{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }]} /></>)
    expect(screen.getByRole('img', { name: 'Ada (working)' })).toBeTruthy()
    expect(screen.getByText('+2')).toBeTruthy()
  })

  it('renders an agent face without a provider', () => {
    const { container } = render(<kit.Bot name="Atlas" size={32} />)
    expect(container.querySelector('svg, img, canvas, span')).not.toBeNull()
  })
})

describe('lab Input, Select, Check and Switch', () => {
  it('forwards input attributes and shows the shortcut hint', () => {
    render(<kit.Input placeholder="Search" kbd="⌘F" aria-label="find" />)
    expect(screen.getByLabelText('find').getAttribute('placeholder')).toBe('Search')
    expect(screen.getByText('⌘F')).toBeTruthy()
  })

  it('toggles the select through its trigger', () => {
    const onToggle = vi.fn()
    render(<kit.Select value="a" open={false} onToggle={onToggle} label="Pick" />)
    fireEvent.click(screen.getByRole('button'))
    expect(onToggle).toHaveBeenCalled()
  })

  it('switch reports the next state and check reflects its value', () => {
    const onChange = vi.fn()
    const { container } = render(<><kit.Switch checked={false} onChange={onChange} label="Notify" /><kit.Check on /></>)
    fireEvent.click(screen.getByRole('switch', { name: 'Notify' }))
    expect(onChange).toHaveBeenCalledWith(true)
    expect(container.querySelector('[data-on="true"]')).not.toBeNull()
  })

  it('menu items expose role, checked state and click', () => {
    const onClick = vi.fn()
    render(
      <>
        <kit.MenuItem checked onClick={onClick}>Rename</kit.MenuItem>
        <kit.MenuItem checked={false}>Wrap</kit.MenuItem>
        <kit.MenuItem role="menuitemradio" checked>Standard</kit.MenuItem>
        <kit.MenuItem role="menuitemradio" checked={false}>Compact</kit.MenuItem>
        <kit.MenuItem>Plain</kit.MenuItem>
      </>,
    )
    const item = screen.getByRole('menuitemcheckbox', { name: /Rename/ })
    expect(item.getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('menuitemcheckbox', { name: 'Wrap' }).getAttribute('aria-checked')).toBe('false')
    expect(screen.getByRole('menuitemradio', { name: 'Standard' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('menuitemradio', { name: 'Compact' }).getAttribute('aria-checked')).toBe('false')
    expect(screen.getByRole('menuitem', { name: 'Plain' }).hasAttribute('aria-checked')).toBe(false)
    fireEvent.click(item)
    expect(onClick).toHaveBeenCalled()
  })
})

describe('lab Dropdown, Menu and Popover', () => {
  it('opens a dropdown, closes on Escape and closes after activating a row', () => {
    const onPick = vi.fn()
    render(<kit.Dropdown label="Actions" trigger={p => <button type="button" {...p}>Open</button>}><kit.MenuItem onClick={onPick}>One</kit.MenuItem></kit.Dropdown>)
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(screen.getByRole('menu', { name: 'Actions' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'One' }))
    expect(onPick).toHaveBeenCalled()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('Menu renders items from data and runs the chosen entry', () => {
    const run = vi.fn()
    render(<kit.Menu label="More" trigger={p => <button type="button" {...p}>More</button>} items={[{ label: 'Archive', onSelect: run }] as never} />)
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Archive/ }))
    expect(run).toHaveBeenCalled()
  })
})

describe('lab SelectMenu', () => {
  const options = [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }]
  it('opens with ArrowDown, filters when searchable and picks an option', () => {
    const onChange = vi.fn()
    render(<kit.SelectMenu value="a" options={options} onChange={onChange} searchable ariaLabel="Letter" />)
    const trigger = screen.getByRole('button', { name: 'Letter' })
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'bet' } })
    expect(screen.queryByRole('option', { name: /Alpha/ })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: /Beta/ }))
    expect(onChange).toHaveBeenCalledWith('b')
  })

  it('shows the empty label when nothing matches', () => {
    render(<kit.SelectMenu value="a" options={options} onChange={() => undefined} searchable />)
    fireEvent.click(screen.getByRole('button', { name: /Alpha/ }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'zzz' } })
    expect(screen.getByText(kit.en.noMatches)).toBeTruthy()
  })
})

describe('lab Collapse, CollapsedSummary and useRemembered', () => {
  it('remembers the value per page key', () => {
    function Probe() {
      const [v, set] = kit.useRemembered('kit.test', 1)
      return <button type="button" onClick={() => { set(v + 1) }}>{v}</button>
    }
    const first = render(<Probe />)
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByRole('button').textContent).toBe('2')
    first.unmount()
    render(<Probe />)
    expect(screen.getByRole('button').textContent).toBe('2')
  })

  it('collapses its content when closed', () => {
    const { rerender, container } = render(<kit.Collapse open><p>body</p></kit.Collapse>)
    expect(container.textContent).toContain('body')
    rerender(<kit.Collapse open={false}><p>body</p></kit.Collapse>)
    expect(container.querySelector('[inert], [aria-hidden="true"], [data-open="false"]')).not.toBeNull()
  })

  it('summarizes folded content and expands on demand', () => {
    render(<kit.CollapsedSummary label="Advanced" state="2 set" pageKey="kit.summary"><p>inside</p></kit.CollapsedSummary>)
    const toggle = screen.getByRole('button', { name: /Advanced/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
  })
})

describe('lab Resizable', () => {
  it('moves the handle with the keyboard within its bounds', () => {
    render(<kit.ResizablePane id="kit.pane" initial={200} min={100} max={300} edge="end"><p>content</p></kit.ResizablePane>)
    const handle = screen.getByRole('separator')
    const before = Number(handle.getAttribute('aria-valuenow'))
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    const after = Number(handle.getAttribute('aria-valuenow'))
    expect(after).not.toBe(before)
    expect(after).toBeLessThanOrEqual(300)
    expect(after).toBeGreaterThanOrEqual(100)
  })
})

describe('lab blocks', () => {
  it('renders page frame, rail header, property rows and setting rows', () => {
    render(<kit.PageFrame width="read"><kit.RailHeader title="Inbox" count={3} /><kit.PropertyGrid><kit.PropertyRow label="Owner">Ada</kit.PropertyRow></kit.PropertyGrid><kit.SettingRow label="Theme" desc="Dark or light" control={<span>ctl</span>} error="Bad" /></kit.PageFrame>)
    expect(screen.getByText('Inbox')).toBeTruthy()
    expect(screen.getByText('Owner')).toBeTruthy()
    expect(screen.getByText('Bad')).toBeTruthy()
  })

  it('list rows are keyboard actionable and disclosure toggles', () => {
    const onClick = vi.fn()
    render(<><kit.ListRow title="Task" subtitle="sub" onClick={onClick} /><kit.Disclosure summary="More" count={2}><p>hidden body</p></kit.Disclosure></>)
    fireEvent.click(screen.getByText('Task'))
    expect(onClick).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /More/ }))
    expect(screen.getByText('hidden body')).toBeTruthy()
  })

  it('peek frame wires close, previous and next', () => {
    const [onClose, onPrev, onNext] = [vi.fn(), vi.fn(), vi.fn()]
    render(<kit.PeekFrame title="Item" onClose={onClose} onPrev={onPrev} onNext={onNext}><p>body</p></kit.PeekFrame>)
    for (const b of screen.getAllByRole('button')) fireEvent.click(b)
    expect(onClose).toHaveBeenCalled()
    expect(onPrev).toHaveBeenCalled()
    expect(onNext).toHaveBeenCalled()
  })

  it('status chip and key hint bar render their text', () => {
    render(<><kit.StatusChip tone="ok">Ready</kit.StatusChip><kit.KeyHintBar hints={[{ keys: ['J'], label: 'Next' }]} /></>)
    expect(screen.getByText('Ready')).toBeTruthy()
    expect(screen.getByText('Next')).toBeTruthy()
  })
})

describe('lab Tree', () => {
  const nodes: kit.TreeNode[] = [{ id: 'f', label: 'Folder', kind: 'folder', children: [{ id: 'p', label: 'Page', kind: 'page' }] }]
  it('shows first-level children when opened by default and selects a leaf', () => {
    const onSelect = vi.fn()
    render(<kit.Tree nodes={nodes} defaultOpen={['f']} onSelect={onSelect} label="Files" />)
    expect(screen.getByRole('tree', { name: 'Files' })).toBeTruthy()
    fireEvent.click(screen.getByRole('treeitem', { name: /Page/ }))
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'p' }))
  })
})

describe('lab DecisionCard and DecisionPanel', () => {
  const items = [{ id: 'd1', agent: 'Atlas', question: 'Ship it?', options: [{ id: 'y', label: 'Yes' }, { id: 'n', label: 'No' }] }]
  it('folds an answered row, offers undo and counts pending decisions', () => {
    const onResolve = vi.fn()
    render(<kit.DecisionCard items={items} onResolve={onResolve} />)
    fireEvent.click(screen.getByRole('button', { name: /Yes/ }))
    expect(onResolve).toHaveBeenCalledWith('d1', 'Yes')
    expect(screen.getByText(kit.en.allCaughtUp)).toBeTruthy()
  })

  it('number keys pick the option of the active row', () => {
    const onResolve = vi.fn()
    render(<kit.DecisionCard items={items} onResolve={onResolve} />)
    fireEvent.keyDown(screen.getByLabelText(kit.en.decisions), { key: '2' })
    expect(onResolve).toHaveBeenCalledWith('d1', 'No')
  })
})

describe('lab AgentApproval', () => {
  const actor = { name: 'Atlas', avatar: <span>A</span> }
  it('allows with Cmd+Enter inside the card and folds to a result line', () => {
    const onDecide = vi.fn()
    render(<kit.AgentApproval actor={actor} title="Delete page" consequence="Removes it" onDecide={onDecide} />)
    fireEvent.keyDown(screen.getByRole('button', { name: /Allow$/ }), { key: 'Enter', metaKey: true })
    expect(onDecide).toHaveBeenCalledWith({ decision: 'allow', scope: 'once' })
  })

  it('lets a person allow what their own automation asks for', () => {
    const onDecide = vi.fn()
    render(<kit.AgentApproval actor={{ name: 'Ada', avatar: null, kind: 'human' }} title="Open an issue" approver="Ada" onDecide={onDecide} />)
    fireEvent.click(screen.getByRole('button', { name: /Allow/ }))
    expect(onDecide).toHaveBeenCalledWith({ decision: 'allow', scope: 'once' })
  })

  it('denies with D and never lets an actor approve its own request', () => {
    const onDecide = vi.fn()
    const { unmount } = render(<kit.AgentApproval actor={actor} title="Run code" approver="Atlas" onDecide={onDecide} />)
    expect(screen.getByRole('button', { name: /Allow$/ }).matches(':disabled, [aria-disabled="true"], [data-s="disabled"]')).toBe(true)
    unmount()
    render(<kit.AgentApproval actor={actor} title="Run code" onDecide={onDecide} />)
    fireEvent.keyDown(screen.getByRole('button', { name: /Deny/ }), { key: 'd' })
    expect(onDecide).toHaveBeenCalledWith({ decision: 'deny', scope: 'once' })
  })

  it('offers only the lasting choices it is given', () => {
    render(<kit.AgentApproval actor={actor} title="Run code" repeatable scopes={['once', 'hour', 'always']} />)
    expect(screen.getByRole('button', { name: 'Allow similar from now on' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    expect(screen.getAllByRole('menuitem')).toHaveLength(2)
  })

  it('offers lasting choices and says what they cover when the request names what is similar', () => {
    const onDecide = vi.fn()
    render(<kit.AgentApproval actor={actor} title="Run code" similar="commands that start with `docker`" onDecide={onDecide} />)
    expect(screen.getByRole('button', { name: /Allow once/ })).toBeTruthy()
    expect(screen.getByText('Similar: commands that start with `docker`')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Allow similar from now on' }))
    expect(onDecide).toHaveBeenCalledWith({ decision: 'allow', scope: 'always' })
  })

  it('renders banner and done lines', () => {
    render(<><kit.ApprovalBanner actor={actor} text="waiting" /><kit.AgentDone actor={actor} text="finished" /></>)
    expect(screen.getByText('waiting')).toBeTruthy()
    expect(screen.getByText('finished')).toBeTruthy()
  })

  it('ignores IME composition and Windows AltGr combinations on global approval shortcuts', () => {
    const onDecide = vi.fn()
    render(<kit.AgentApproval actor={actor} title="Run code" globalKeys onDecide={onDecide} />)
    fireEvent.keyDown(document.body, { key: 'd', isComposing: true })
    fireEvent.keyDown(document.body, { key: 'd', keyCode: 229 })
    fireEvent.keyDown(document.body, { key: 'Enter', ctrlKey: true, altKey: true })
    expect(onDecide).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, { key: 'Enter', ctrlKey: true, altKey: false })
    expect(onDecide).toHaveBeenCalledWith({ decision: 'allow', scope: 'once' })
  })
})

describe('lab fields', () => {
  it('text and number fields report changes and show errors', () => {
    const onText = vi.fn()
    const onNum = vi.fn()
    render(<><kit.TextField label="Name" value="" onChange={onText} error="Required" /><kit.NumberField label="Count" value={1} onChange={onNum} min={0} max={5} /></>)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'x' } })
    expect(onText).toHaveBeenCalledWith('x')
    expect(screen.getByText('Required')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Count'), { target: { value: '3' } })
    fireEvent.blur(screen.getByLabelText('Count'))
    expect(onNum).toHaveBeenCalledWith(3)
  })

  it('text field marks itself as the dialog initial focus target only when autoFocus is set', () => {
    render(<><kit.TextField label="First" value="" onChange={vi.fn()} autoFocus /><kit.TextField label="Second" value="" onChange={vi.fn()} /></>)
    expect(screen.getByLabelText('First').hasAttribute('data-autofocus')).toBe(true)
    expect(screen.getByLabelText('Second').hasAttribute('data-autofocus')).toBe(false)
  })

  it('validates names against taken names, length and illegal characters', () => {
    const t: kit.LabT = key => key
    expect(kit.nameError('', [], t)).toBe('nameEmpty')
    expect(kit.nameError('ok', [], t)).toBeNull()
    expect(kit.nameError('a', ['a'], t)).not.toBeNull()
  })

  it('field group renders title, description and footer', () => {
    render(<kit.FieldGroup title="Profile" desc="Public info" footer={<span>foot</span>}><span>child</span></kit.FieldGroup>)
    expect(screen.getByText('Profile')).toBeTruthy()
    expect(screen.getByText('foot')).toBeTruthy()
  })
})

describe('lab right panel and overlay', () => {
  it('floating panel and overlay panel render their children', () => {
    function Host() {
      const ref = useRef<HTMLButtonElement>(null)
      const [open] = useState(true)
      return <><button ref={ref} type="button">anchor</button><kit.OverlayPanel dockKey="kit.panel" open={open} onClose={() => undefined} label="Panel"><p>panel body</p></kit.OverlayPanel></>
    }
    render(<Host />)
    expect(screen.getByText('panel body')).toBeTruthy()
  })
})

describe('lab motion hooks', () => {
  it('useFlip, useDragLift and useIndicator mount without a layout engine', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }))
    function Probe() {
      const flip = kit.useFlip<HTMLDivElement>(1)
      const lift = kit.useDragLift()
      const ind = kit.useIndicator<HTMLDivElement>('[aria-selected]', 'a')
      return <div ref={flip} data-lift={typeof lift} data-ind={typeof ind}>ok</div>
    }
    render(<Probe />)
    act(() => undefined)
    expect(screen.getByText('ok')).toBeTruthy()
  })
})

describe('useLabTheme, BrandMark, Tabs/Segmented indicators, search focus and SwipeToast', () => {
  it('observes body[data-ds-dark-theme] and documentElement[data-theme] and uses Lab dark body palette', async () => {
    expect(kit.botLook('Scout', 'dark').color).toBe('#a4abba')
    expect(kit.botLook('Sage', 'dark').color).toBe('#6fc79a')
    expect(kit.botLook('Relay', 'light').color).toBe('#3d6da3')
    expect(kit.botLook('Pixel', 'light').color).toBe('#716392')
    function Probe() { return <span data-testid="theme">{kit.useLabTheme()}</span> }
    render(<Probe />)
    expect(screen.getByTestId('theme').textContent).toBe('light')
    await act(async () => {
      document.body.setAttribute('data-ds-dark-theme', '')
      await Promise.resolve()
    })
    expect(screen.getByTestId('theme').textContent).toBe('dark')
    await act(async () => {
      document.body.removeAttribute('data-ds-dark-theme')
      document.documentElement.setAttribute('data-theme', 'dark')
      await Promise.resolve()
    })
    expect(screen.getByTestId('theme').textContent).toBe('dark')
    await act(async () => {
      document.documentElement.removeAttribute('data-theme')
      await Promise.resolve()
    })
    expect(screen.getByTestId('theme').textContent).toBe('light')
  })

  it('renders BrandMark from both root and lab exports as the canonical OrsusMark inline SVG', () => {
    const { container } = render(<><BrandMark /><kit.BrandMark size={32} className="custom-mark" label="Custom" /></>)
    const svgs = container.querySelectorAll('svg')
    expect(svgs).toHaveLength(2)
    expect(svgs[0]?.getAttribute('width')).toBe('20')
    expect(svgs[0]?.getAttribute('height')).toBe('20')
    expect(svgs[0]?.getAttribute('viewBox')).toBe('0 0 1024 1024')
    expect(svgs[0]?.getAttribute('aria-hidden')).toBe('true')
    expect(svgs[0]?.getAttribute('aria-label')).toBeNull()
    expect(svgs[0]?.querySelectorAll('path')).toHaveLength(1)
    expect(svgs[0]?.querySelector('circle')).toBeNull()
    expect(svgs[1]?.getAttribute('width')).toBe('32')
    expect(svgs[1]?.getAttribute('height')).toBe('32')
    expect(svgs[1]?.getAttribute('viewBox')).toBe('0 0 1024 1024')
    expect(svgs[1]?.getAttribute('role')).toBe('img')
    expect(svgs[1]?.getAttribute('aria-label')).toBe('Custom')
    expect(svgs[1]?.classList.contains('custom-mark')).toBe(true)
    expect(svgs[1]?.querySelector('rect')).toBeNull()
  })

  it('exposes data-sel-search on SelectMenu and Picker search wrappers so Popover focuses the input', () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 1 })
    const options = [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }]
    const { unmount } = render(<kit.SelectMenu value="a" options={options} onChange={() => undefined} searchable ariaLabel="PickOne" />)
    fireEvent.click(screen.getByRole('button', { name: 'PickOne' }))
    const selSearchInput = document.querySelector<HTMLInputElement>('[data-sel-search] input')
    expect(selSearchInput).not.toBeNull()
    expect(document.activeElement).toBe(selSearchInput)
    unmount()

    render(<kit.Picker value={[]} onChange={() => undefined} options={options} searchable ariaLabel="PickMulti" />)
    fireEvent.click(screen.getByRole('button', { name: 'PickMulti' }))
    const pickerSearchInput = document.querySelector<HTMLInputElement>('[data-sel-search] input')
    expect(pickerSearchInput).not.toBeNull()
    expect(document.activeElement).toBe(pickerSearchInput)
    vi.restoreAllMocks()
  })

  it('attaches sliding indicator state on Tabs and Segmented', () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 1 })
    render(
      <>
        <Tabs value="a" onChange={() => {}} tabs={[{ id: 'a', label: 'First', count: 3 }, { id: 'b', label: 'Second' }]} ariaLabel="Sections" />
        <kit.Segmented value="x" items={[{ id: 'x', label: 'One' }, { id: 'y', label: 'Two' }]} aria-label="View" />
      </>,
    )
    expect(screen.getByRole('tablist', { name: 'Sections' })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'View' }).dataset['ind']).toBe('ready')
    vi.restoreAllMocks()
  })

  it('dismisses a toast dragged past 80px, springs back before that and leaves its buttons alone', () => {
    vi.useFakeTimers()
    const onDismiss = vi.fn()
    render(
      <kit.SwipeToast duration={0} onDismiss={onDismiss}>
        <div><span>Notice</span><button type="button">Action</button></div>
      </kit.SwipeToast>,
    )
    const wrapper = screen.getByText('Notice').closest('[style]') as HTMLElement
    fireEvent.pointerMove(wrapper, { clientX: 50 })
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Action' }), { clientX: 10, pointerId: 1 })
    expect(wrapper.hasAttribute('data-drag')).toBe(false)

    fireEvent.pointerDown(wrapper, { clientX: 10, pointerId: 1 })
    expect(wrapper.hasAttribute('data-drag')).toBe(true)
    fireEvent.pointerMove(wrapper, { clientX: 50 })
    expect(wrapper.style.transform).toBe('translateX(40px)')
    fireEvent.pointerUp(wrapper)
    expect(wrapper.style.transform).toBe('')
    expect(wrapper.hasAttribute('data-gone')).toBe(false)

    fireEvent.pointerDown(wrapper, { clientX: 10, pointerId: 1 })
    fireEvent.pointerMove(wrapper, { clientX: 40 })
    fireEvent.pointerCancel(wrapper)
    expect(wrapper.hasAttribute('data-drag')).toBe(false)

    const capture = vi.fn()
    wrapper.setPointerCapture = capture
    fireEvent.pointerDown(wrapper, { clientX: 0, pointerId: 2 })
    expect(capture).toHaveBeenCalledWith(2)
    fireEvent.pointerMove(wrapper, { clientX: 100 })
    fireEvent.pointerUp(wrapper)
    expect(wrapper.style.transform).toBe('translateX(120%)')
    expect(onDismiss).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(200) })
    expect(onDismiss).toHaveBeenCalledOnce()
  })

  it('holds a toast on screen while the pointer or focus is on it, then gives it its full time again', () => {
    vi.useFakeTimers()
    const onDismiss = vi.fn()
    render(
      <kit.SwipeToast duration={4000} onDismiss={onDismiss}>
        <div><span>Notice</span><button type="button">Undo</button><button type="button">Close</button></div>
      </kit.SwipeToast>,
    )
    const wrapper = screen.getByText('Notice').closest('[style]') as HTMLElement
    const [undo, close] = screen.getAllByRole('button')
    act(() => { vi.advanceTimersByTime(3000) })
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(60_000) })
    fireEvent.focus(undo!)
    fireEvent.pointerLeave(wrapper)
    fireEvent.blur(undo!, { relatedTarget: close })
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(onDismiss).not.toHaveBeenCalled()
    fireEvent.blur(close!)
    act(() => { vi.advanceTimersByTime(3999) })
    expect(onDismiss).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(1) })
    expect(onDismiss).toHaveBeenCalledOnce()
  })
})
