// @vitest-environment jsdom
/** Coverage tests for lab utilities, hooks, simple primitives and decision card. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IconPlusOutlineRegular, kit } from '../src/index.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
})

describe('lab copy, toast, icon, input, menu, avatar and bot', () => {
  it('expands present placeholders, preserves missing ones and translates with params', () => {
    expect(kit.fmt('Hello {name} {missing}', { name: 'Ada' })).toBe('Hello Ada {missing}')
    // An English noun after 1 is written in the singular; other numbers and other words stay.
    expect(kit.fmt('{count} tasks', { count: 1 })).toBe('1 task')
    expect(kit.fmt('{count} tasks', { count: 21 })).toBe('21 tasks')
    expect(kit.fmt('In {n} open projects, {m} replies', { n: 1, m: '1' })).toBe('In 1 open project, 1 reply')
    expect(kit.fmt('{count} people are here', { count: 1 })).toBe('1 person is here')
    expect(kit.fmt('{done} of {count} steps', { done: 1, count: 1 })).toBe('1 of 1 step')
    expect(kit.fmt('{count} is less', { count: 1 })).toBe('1 is less')
    expect(kit.fmt('{count} 个任务', { count: 1 })).toBe('1 个任务')
    function Probe() {
      const t = kit.useLabT()
      return <span>{t('needYourInput', { length: 3 })}</span>
    }
    render(<Probe />)
    expect(screen.getByText('3 need your decision')).toBeTruthy()
  })

  it('drops toasts without a provider and forwards them when provided', () => {
    const push = vi.fn()
    function Trigger() {
      const toast = kit.useLabToast()
      return <button type="button" onClick={() => { toast({ v: 'info', title: 'Hi' }) }}>Notify</button>
    }
    const { rerender } = render(<Trigger />)
    fireEvent.click(screen.getByRole('button', { name: 'Notify' }))
    expect(push).not.toHaveBeenCalled()
    rerender(<kit.LabToastContext.Provider value={push}><Trigger /></kit.LabToastContext.Provider>)
    fireEvent.click(screen.getByRole('button', { name: 'Notify' }))
    expect(push).toHaveBeenCalledWith({ v: 'info', title: 'Hi' })
  })

  it('renders Icon and Tooltip with and without shortcut hints', () => {
    const { container } = render(
      <>
        <kit.I icon={IconPlusOutlineRegular} />
        <kit.I icon={IconPlusOutlineRegular} size={20} />
        <kit.Tooltip label="Plain tip"><button type="button">A</button></kit.Tooltip>
        <kit.Tooltip label="Shortcut tip" kbd="⌘K"><button type="button">B</button></kit.Tooltip>
      </>,
    )
    expect(container.querySelectorAll('svg').length).toBeGreaterThanOrEqual(2)
  })

  it('renders Input icon/disabled/size and Select open/placeholder states', () => {
    const onToggle = vi.fn()
    const { rerender } = render(
      <>
        <kit.Input icon={IconPlusOutlineRegular} s="disabled" size="sm" aria-label="inp" />
        <kit.Select placeholder="Choose..." open onToggle={onToggle} label="Picker">
          <kit.MenuItem icon={IconPlusOutlineRegular} sc={['⌘', '1']} s="disabled" danger checked active role="option">
            One
          </kit.MenuItem>
          <kit.MenuItem role="option">Two</kit.MenuItem>
        </kit.Select>
      </>,
    )
    expect(screen.getByLabelText<HTMLInputElement>('inp').disabled).toBe(true)
    expect(screen.getByRole('listbox')).toBeTruthy()
    expect(screen.getByRole('option', { name: /One/ }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('option', { name: /Two/ }).getAttribute('aria-selected')).toBe('false')
    rerender(
      <>
        <kit.Input disabled aria-label="inp" />
        <kit.Select value="One" s="hover" label="Picker" />
      </>,
    )
    expect(screen.getByLabelText<HTMLInputElement>('inp').disabled).toBe(true)
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('renders CJK initials, agent avatars with rings and live Bot updates', () => {
    expect(kit.initials('张三')).toBe('张')
    expect(kit.botLook('UnlistedAgentName', 'dark').color).toMatch(/^#/)

    document.documentElement.setAttribute('data-theme', 'dark')
    function ThemeProbe() { return <span>{kit.useLabTheme()}</span> }
    const { rerender, unmount } = render(
      <>
        <ThemeProbe />
        <kit.Avatar kind="agent" name="Atlas" size={32} state="working" ring="#111" live stateLabel="working" />
        <kit.Avatar kind="agent" name="Scout" size={20} state="online" />
        <kit.Avatar kind="agent" name="Nova" state="none" />
        <kit.AvatarStack people={[{ name: 'Atlas', kind: 'agent' }, { name: 'Ada' }]} />
        <kit.Bot name="Atlas" size={32} live still state="thinking" mood="happy" lookAt={{ x: 1, y: 2 }} />
      </>,
    )
    expect(screen.getByText('dark')).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Atlas (working)' })).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Scout' })).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Nova' })).toBeTruthy()

    rerender(
      <kit.LabThemeContext.Provider value="light">
        <ThemeProbe />
        <kit.Bot name="Atlas" size={32} live state="done" />
      </kit.LabThemeContext.Provider>,
    )
    expect(screen.getByText('light')).toBeTruthy()
    unmount()
  })
})

describe('lab Focus (useRemembered and CollapsedSummary)', () => {
  it('reads existing JSON, falls back on corrupt JSON, supports updaters and ignores storage write failures', () => {
    localStorage.setItem('orsus.focus.preloaded', JSON.stringify(7))
    localStorage.setItem('orsus.focus.corrupt', '{bad-json')

    function Probe() {
      const [a, setA] = kit.useRemembered('preloaded', 0)
      const [b, setB] = kit.useRemembered('corrupt', 5)
      return (
        <>
          <button type="button" onClick={() => { setA(prev => prev + 1) }}>a:{a}</button>
          <button type="button" onClick={() => { setB(9) }}>b:{b}</button>
        </>
      )
    }

    render(<Probe />)
    expect(screen.getByRole('button', { name: 'a:7' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'b:5' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'a:7' }))
    expect(screen.getByRole('button', { name: 'a:8' })).toBeTruthy()

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    fireEvent.click(screen.getByRole('button', { name: 'b:5' }))
    expect(screen.getByRole('button', { name: 'b:9' })).toBeTruthy()
  })

  it('toggles CollapsedSummary with local state when pageKey is omitted', () => {
    render(<kit.CollapsedSummary label="Local" defaultOpen><p>details</p></kit.CollapsedSummary>)
    const toggle = screen.getByRole('button', { name: /Local/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
  })
})

describe('lab DecisionCard', () => {
  const items: kit.DecisionItem[] = [
    { id: 'd1', agent: 'Atlas', question: 'Deploy now?', detail: 'Staging passed', options: [{ id: 'o1', label: 'Yes', recommended: true }, { id: 'o2', label: 'No' }] },
    { id: 'd2', agent: 'Scout', question: 'Archive branch?', options: [{ id: 'o3', label: 'Archive' }] },
  ]

  it('navigates with j/k, resolves with number keys and clicks, ignores inputs and supports undo', () => {
    const onResolve = vi.fn()
    const onUndo = vi.fn()
    render(
      <div>
        <kit.DecisionCard items={items} onResolve={onResolve} onUndo={onUndo} />
      </div>,
    )
    const card = screen.getByLabelText(kit.en.decisions)
    expect(card.textContent).toContain('2 need your decision')

    // Move active down with j and back up with k, plus ignored out-of-range key
    fireEvent.keyDown(card, { key: 'j' })
    fireEvent.keyDown(card, { key: 'k' })
    fireEvent.keyDown(card, { key: '9' })

    // Resolve first via number key 1
    fireEvent.keyDown(card, { key: '1' })
    expect(onResolve).toHaveBeenCalledWith('d1', 'Yes')

    // Resolve second via button click
    fireEvent.click(screen.getByRole('button', { name: /Archive/ }))
    expect(onResolve).toHaveBeenCalledWith('d2', 'Archive')
    expect(card.textContent).toContain(kit.en.allCaughtUp)

    // Keydown when no pending item exists is a no-op
    fireEvent.keyDown(card, { key: '1' })

    // Undo first item
    const undoButtons = screen.getAllByRole('button', { name: kit.en.undo })
    fireEvent.click(undoButtons[0] as HTMLElement)
    expect(onUndo).toHaveBeenCalledWith('d1')
  })

  it('uses custom title and ignores keydown originating from an input', () => {
    const onResolve = vi.fn()
    render(
      <kit.DecisionCard
        items={[{ id: 'd1', agent: 'Atlas', question: 'Proceed?', options: [{ id: 'o1', label: 'Go' }] }]}
        title={n => `Custom (${n})`}
        onResolve={onResolve}
      />,
    )
    expect(screen.getByText('Custom (1)')).toBeTruthy()
    const card = screen.getByLabelText(kit.en.decisions)
    const input = document.createElement('input')
    card.appendChild(input)
    fireEvent.keyDown(input, { key: '1' })
    expect(onResolve).not.toHaveBeenCalled()
  })
})

describe('lab Layout preferences', () => {
  it('manages per-page overrides, global default, menu entry and storage errors', () => {
    function Probe({ pageId }: { pageId?: string }) {
      const { full, override, setFull } = kit.usePageFullWidth(pageId)
      const [def, setDef] = kit.useDefaultFullWidth()
      const entry = kit.fullWidthEntry('page-menu', full, 'Full width')
      return (
        <div>
          <span data-testid="state">{`${full}:${String(override)}:${def}`}</span>
          <button type="button" onClick={() => { setFull(true) }}>set-true</button>
          <button type="button" onClick={() => { setFull(null) }}>clear</button>
          <button type="button" onClick={() => { setDef(!def) }}>toggle-def</button>
          <button type="button" onClick={() => { if ('onSelect' in entry) entry.onSelect?.() }}>menu</button>
        </div>
      )
    }

    const { rerender } = render(<Probe />)
    expect(screen.getByTestId('state').textContent).toBe('false:undefined:false')
    fireEvent.click(screen.getByRole('button', { name: 'set-true' }))
    expect(screen.getByTestId('state').textContent).toBe('false:undefined:false')

    rerender(<Probe pageId="doc-1" />)
    fireEvent.click(screen.getByRole('button', { name: 'set-true' }))
    expect(screen.getByTestId('state').textContent).toBe('true:true:false')
    fireEvent.click(screen.getByRole('button', { name: 'clear' }))
    expect(screen.getByTestId('state').textContent).toBe('false:undefined:false')
    fireEvent.click(screen.getByRole('button', { name: 'toggle-def' }))
    expect(screen.getByTestId('state').textContent).toBe('true:undefined:true')

    // Menu entry toggles twice (unset -> set -> toggled)
    fireEvent.click(screen.getByRole('button', { name: 'menu' }))
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    fireEvent.click(screen.getByRole('button', { name: 'menu' }))
  })

  it('loads persisted prefs and handles corrupt JSON at module init', async () => {
    localStorage.setItem('lab.pagelayout.v1', JSON.stringify({ defaultFull: true, pages: { p1: false } }))
    vi.resetModules()
    const mod1 = await import('../src/kit/shared/Layout.tsx')
    function Probe1() { return <span>{String(mod1.usePageFullWidth('p1').full)}</span> }
    render(<Probe1 />)
    expect(screen.getByText('false')).toBeTruthy()
    cleanup()

    localStorage.setItem('lab.pagelayout.v1', '{invalid')
    vi.resetModules()
    const mod2 = await import('../src/kit/shared/Layout.tsx')
    function Probe2() { return <span>{String(mod2.useDefaultFullWidth()[0])}</span> }
    render(<Probe2 />)
    expect(screen.getByText('false')).toBeTruthy()
  })
})

describe('lab motion hooks', () => {
  it('animates moved FLIP items, skips stationary/reduced-motion items and handles detached refs', () => {
    let reduced = false
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: reduced })))
    const animate = vi.fn()
    let offset = 0

    function FlipList({ items, attach }: { items: string[]; attach: boolean }) {
      const ref = kit.useFlip<HTMLDivElement>(items.join(','))
      return (
        <div ref={attach ? ref : undefined}>
          {items.map(k => (
            <div
              key={k || 'empty'}
              data-flip-key={k}
              ref={(el) => {
                if (!el) return
                el.animate = animate
                el.getBoundingClientRect = () => ({ left: k === 'a' ? offset : 0, top: 0, right: 10, bottom: 10, width: 10, height: 10, x: 0, y: 0, toJSON: () => ({}) })
                if (k === '') Object.defineProperty(el, 'dataset', { value: {}, configurable: true })
              }}
            >
              {k}
            </div>
          ))}
        </div>
      )
    }

    const { rerender } = render(<FlipList items={['a', '']} attach={false} />)
    rerender(<FlipList items={['a', '']} attach />)
    expect(animate).not.toHaveBeenCalled()

    // Same position -> skipped
    rerender(<FlipList items={['a', '', 'b']} attach />)
    expect(animate).not.toHaveBeenCalled()

    // Moved position -> animated
    offset = 40
    rerender(<FlipList items={['a', 'b']} attach />)
    expect(animate).toHaveBeenCalledOnce()

    // Reduced motion -> skipped
    reduced = true
    offset = 80
    rerender(<FlipList items={['a']} attach />)
    expect(animate).toHaveBeenCalledOnce()
    vi.unstubAllGlobals()
  })

  it('tracks drag lift state and forwards drag callbacks', () => {
    const onStart = vi.fn()
    const onEnd = vi.fn()
    function DragBox({ withHandlers }: { withHandlers: boolean }) {
      const lift = kit.useDragLift(withHandlers ? onStart : undefined, withHandlers ? onEnd : undefined)
      return <div data-testid="box" {...lift}>Drag</div>
    }
    const { rerender } = render(<DragBox withHandlers />)
    const box = screen.getByTestId('box')
    const dataTransfer = { effectAllowed: '' }
    fireEvent.dragStart(box, { dataTransfer })
    expect(box.getAttribute('data-dragging')).toBe('true')
    expect(dataTransfer.effectAllowed).toBe('move')
    expect(onStart).toHaveBeenCalledOnce()
    fireEvent.dragEnd(box)
    expect(box.getAttribute('data-dragging')).toBe('false')
    expect(onEnd).toHaveBeenCalledOnce()

    rerender(<DragBox withHandlers={false} />)
    fireEvent.dragStart(box, { dataTransfer })
    fireEvent.dragEnd(box)
  })

  it('measures sliding indicator, transitions to ready on rAF and clears when missing', () => {
    const rafCallbacks: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { rafCallbacks.push(cb); return rafCallbacks.length })
    let roCallback: ResizeObserverCallback | undefined
    const disconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: ResizeObserverCallback) { roCallback = cb }
      observe() { /* noop */ }
      disconnect() { disconnect() }
    })

    function IndProbe({ active, attach }: { active: boolean; attach: boolean }) {
      const ref = kit.useIndicator<HTMLDivElement>('[aria-selected="true"]', `${active}:${attach}`)
      return (
        <div ref={attach ? ref : undefined} data-testid="ind">
          {active && <button type="button" aria-selected="true">Tab</button>}
        </div>
      )
    }

    const { rerender, unmount } = render(<IndProbe active attach={false} />)
    rerender(<IndProbe active attach />)
    const el = screen.getByTestId('ind')
    expect(el.dataset['ind']).toBe('set')
    act(() => { rafCallbacks.forEach((cb) => { cb(0) }) })
    expect(el.dataset['ind']).toBe('ready')

    // Resize re-measure when data-ind is already set
    act(() => { roCallback?.([], {} as ResizeObserver) })
    expect(el.dataset['ind']).toBe('ready')

    // Missing active child clears data-ind
    rerender(<IndProbe active={false} attach />)
    expect(el.hasAttribute('data-ind')).toBe(false)
    unmount()
    expect(disconnect).toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('moves the indicator when a tab arrives or grows after the strip is on screen', async () => {
    let resized: ResizeObserverCallback | undefined
    const observed: Element[] = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: ResizeObserverCallback) { resized = cb }
      observe(target: Element) { observed.push(target) }
      disconnect() { /* nothing to release */ }
    })
    function Strip({ early }: { early: boolean }) {
      const ref = kit.useIndicator<HTMLDivElement>('[aria-selected="true"]', 'same')
      return <div ref={ref} data-testid="strip">{early && <button type="button">First</button>}<button type="button" aria-selected="true">Tab</button></div>
    }
    const { rerender } = render(<Strip early={false} />)
    const strip = screen.getByTestId('strip')
    const selected = screen.getByRole('button', { name: 'Tab' })
    Object.defineProperty(selected, 'offsetLeft', { value: 40, configurable: true })
    Object.defineProperty(selected, 'offsetWidth', { value: 60, configurable: true })
    rerender(<Strip early />)
    await waitFor(() => { expect(strip.style.getPropertyValue('--ix')).toBe('40px') })
    expect(observed).toContain(screen.getByRole('button', { name: 'First' }))
    expect(observed.filter(target => target === selected)).toHaveLength(1)
    Object.defineProperty(selected, 'offsetWidth', { value: 75, configurable: true })
    act(() => { resized?.([], {} as ResizeObserver) })
    expect(strip.style.getPropertyValue('--iw')).toBe('75px')
    vi.unstubAllGlobals()
  })
})

describe('lab helpers (deriveSource, memberPage, mapStoreOutcome)', () => {
  it('memoizes derived snapshots until upstream reference changes', () => {
    let snap = { count: 1 }
    const listeners = new Set<() => void>()
    const upstream: kit.LabSource<{ count: number }> = {
      getSnapshot: () => snap,
      subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l) } },
    }
    const project = vi.fn((s: { count: number }) => ({ doubled: s.count * 2 }))
    const derived = kit.deriveSource(upstream, project)
    const first = derived.getSnapshot()
    expect(derived.getSnapshot()).toBe(first)
    expect(project).toHaveBeenCalledTimes(1)

    const unsub = derived.subscribe(() => undefined)
    snap = { count: 2 }
    expect(derived.getSnapshot()).toEqual({ doubled: 4 })
    expect(project).toHaveBeenCalledTimes(2)
    unsub()
  })

  it('mounts memberPage per revision and shows sign-in status when absent or aborted', () => {
    const controller = new AbortController()
    let snap: kit.MemberAccessSnapshot = { revision: 1, signal: undefined }
    const listeners = new Set<() => void>()
    const access: kit.LabSource<kit.MemberAccessSnapshot> = {
      getSnapshot: () => snap,
      subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l) } },
    }
    function Inner({ title }: { title: string }) {
      const [n] = useState(() => snap.revision)
      return <div>{`${title}:${n}`}</div>
    }
    const Guarded = kit.memberPage(access, Inner, () => 'Not open')
    render(<Guarded title="Panel" />)
    expect(screen.getByRole('status').textContent).toBe('Not open')

    act(() => {
      snap = { revision: 2, signal: controller.signal }
      listeners.forEach((l) => { l() })
    })
    expect(screen.getByText('Panel:2')).toBeTruthy()

    act(() => {
      controller.abort()
      snap = { revision: 3, signal: controller.signal }
      listeners.forEach((l) => { l() })
    })
    expect(screen.getByRole('status').textContent).toBe('Not open')
  })

  it('shows a busy surface in the active language while memberPage is pending, then the notice or the page', () => {
    let snap: kit.MemberAccessSnapshot = { revision: 1, signal: undefined, pending: true }
    const listeners = new Set<() => void>()
    const access: kit.LabSource<kit.MemberAccessSnapshot> = {
      getSnapshot: () => snap,
      subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l) } },
    }
    const next = (value: kit.MemberAccessSnapshot) => { act(() => { snap = value; listeners.forEach((l) => { l() }) }) }
    const Guarded = kit.memberPage(access, () => <div>Page body</div>, () => 'Not open')
    render(<kit.LabCopyContext.Provider value={kit.zh}><Guarded /></kit.LabCopyContext.Provider>)
    expect(screen.getByLabelText(kit.zh.pageLoading).getAttribute('aria-busy')).toBe('true')
    expect(screen.getByRole('status').textContent).toBe('')
    next({ revision: 2, signal: undefined })
    expect(screen.queryByLabelText(kit.zh.pageLoading)).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('Not open')
    next({ revision: 3, signal: new AbortController().signal })
    expect(screen.getByText('Page body')).toBeTruthy()
  })

  it('offers the retry and the description that memberPage and its notice are given', () => {
    const snap: kit.MemberAccessSnapshot = { revision: 1, signal: undefined }
    const access: kit.LabSource<kit.MemberAccessSnapshot> = { getSnapshot: () => snap, subscribe: () => () => {} }
    const onRetry = vi.fn()
    const Guarded = kit.memberPage(access, () => null, () => 'Not open', { onRetry, desc: () => 'Why not' })
    render(<Guarded />)
    expect(screen.getByText('Why not')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: kit.en.memberPageRetry }))
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it('invites to create a Space instead of another try while the window has none', () => {
    const snap: kit.MemberAccessSnapshot = { revision: 1, signal: undefined }
    const access: kit.LabSource<kit.MemberAccessSnapshot> = { getSnapshot: () => snap, subscribe: () => () => {} }
    let directory: { noSpace: false | kit.NoSpaceReason } = { noSpace: false }
    const listeners = new Set<() => void>()
    const setup = vi.fn()
    const members = {
      getSnapshot: () => directory, retry: vi.fn(),
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    }
    const help = kit.memberPageHelp(name => name === 'uiSpaceMembers' ? members : setup)
    const Guarded = kit.memberPage(access, () => null, () => 'Not open', help)
    render(<Guarded />)
    const next = (value: typeof directory) => { act(() => { directory = value; for (const listener of listeners) listener() }) }
    // A list that is still loading or could not be read does not claim that there is no Space.
    expect(screen.getByRole('status').textContent).toBe('Not open')
    next({ noSpace: 'none' })
    expect(screen.getByRole('status').textContent).toBe(kit.en.memberPageNoSpace)
    expect(screen.queryByRole('button', { name: kit.en.memberPageRetry })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: kit.en.memberPageCreate }))
    expect(setup).toHaveBeenCalledExactlyOnceWith('home')
    next({ noSpace: 'archived' })
    expect(screen.getByRole('status').textContent).toBe(kit.en.memberPageArchived)
    fireEvent.click(screen.getByRole('button', { name: kit.en.memberPageArchivedOpen }))
    expect(setup).toHaveBeenCalledTimes(2)
    next({ noSpace: false })
    expect(screen.getByRole('status').textContent).toBe('Not open')
    fireEvent.click(screen.getByRole('button', { name: kit.en.memberPageRetry }))
    expect(members.retry).toHaveBeenCalledOnce()
  })

  it('keeps the local owner on the same page instance through a lost connection and a permission change', () => {
    let snap: kit.MemberAccessSnapshot = { revision: 1, signal: new AbortController().signal, presentationRevision: 1 }
    const listeners = new Set<() => void>()
    const access: kit.LabSource<kit.MemberAccessSnapshot> = {
      getSnapshot: () => snap,
      subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l) } },
    }
    const next = (value: kit.MemberAccessSnapshot) => { act(() => { snap = value; listeners.forEach((l) => { l() }) }) }
    const Page = () => <input aria-label="Draft" defaultValue="" />
    const Guarded = kit.memberPage(access, Page, () => 'Not open')
    render(<Guarded />)
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Draft' })
    field.value = 'unsaved'
    next({ revision: 2, signal: undefined, presentationRevision: 1 })
    expect(kit.mayPresent(access)).toBe(true)
    next({ revision: 3, signal: new AbortController().signal, presentationRevision: 1 })
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Draft' }).value).toBe('unsaved')
    next({ revision: 4, signal: new AbortController().signal, presentationRevision: 2 })
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Draft' }).value).toBe('')
    next({ revision: 5, signal: undefined })
    expect(kit.mayPresent(access)).toBe(false)
    expect(screen.getByRole('status').textContent).toBe('Not open')
  })

  it('maps every StoreResultLike variant including undo and custom in-use handler', async () => {
    const reasonKey = (r: string) => `reason.${r}`
    expect(kit.mapStoreOutcome({ ok: true, value: 42 }, reasonKey)).toEqual({ ok: true, value: 42 })

    const withUndo = kit.mapStoreOutcome(
      { ok: true, value: 'v', undo: { undo: async () => ({ ok: true, value: 'undone' }) } },
      reasonKey,
    )
    expect(withUndo.ok).toBe(true)
    if (withUndo.ok && withUndo.undo) {
      expect(await withUndo.undo()).toEqual({ ok: true, value: 'undone' })
    }

    expect(kit.mapStoreOutcome({ ok: false, status: 'pending' }, reasonKey)).toEqual({ ok: false, key: 'reason.pending' })
    expect(kit.mapStoreOutcome({ ok: false, status: 'unavailable' }, reasonKey)).toEqual({ ok: false, key: 'reason.unavailable' })
    expect(kit.mapStoreOutcome({ ok: false, status: 'in-use', bindings: ['b1'] }, reasonKey)).toEqual({ ok: false, key: 'reason.in-use' })
    expect(
      kit.mapStoreOutcome(
        { ok: false, status: 'in-use', bindings: ['b1'] },
        reasonKey,
        bindings => ({ ok: false as const, bindings }),
      ),
    ).toEqual({ ok: false, bindings: ['b1'] })
    expect(kit.mapStoreOutcome({ ok: false, status: 'refused', reason: 'denied' }, reasonKey)).toEqual({ ok: false, key: 'reason.denied' })
  })
})

describe('lab helpers (knownReasonKey, relativeAgeText)', () => {
  it('maps known Host reasons to dictionary keys and the rest to the generic key', () => {
    const reasonKey = kit.knownReasonKey<string>(new Set(['doc.not-found']), 'reason.generic')
    expect(reasonKey({ key: 'doc.not-found' })).toBe('reason.doc.not-found')
    expect(reasonKey({ key: 'other' })).toBe('reason.generic')
  })

  it('reports minutes, hours and days of age', () => {
    const t = (key: string, params?: { readonly count: number }): string => `${key}:${params?.count ?? ''}`
    const minute = 60_000
    expect(kit.relativeAgeText(t, 0, 30_000)).toBe('ago.now:')
    expect(kit.relativeAgeText(t, 0, 5 * minute)).toBe('ago.minutes:5')
    expect(kit.relativeAgeText(t, 0, 180 * minute)).toBe('ago.hours:3')
    expect(kit.relativeAgeText(t, 0, 3 * 24 * 60 * minute)).toBe('ago.days:3')
  })
})
