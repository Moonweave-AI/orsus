// @vitest-environment jsdom
/** Coverage tests for lab utilities, hooks, simple primitives and decision card. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IconPlusOutlineRegular, lab } from '../src/index.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
})

describe('lab copy, toast, icon, input, menu, avatar and bot', () => {
  it('expands present placeholders, preserves missing ones and translates with params', () => {
    expect(lab.fmt('Hello {name} {missing}', { name: 'Ada' })).toBe('Hello Ada {missing}')
    function Probe() {
      const t = lab.useLabT()
      return <span>{t('needYourInput', { length: 3 })}</span>
    }
    render(<Probe />)
    expect(screen.getByText('3 need your decision')).toBeTruthy()
  })

  it('drops toasts without a provider and forwards them when provided', () => {
    const push = vi.fn()
    function Trigger() {
      const toast = lab.useLabToast()
      return <button type="button" onClick={() => { toast({ v: 'info', title: 'Hi' }) }}>Notify</button>
    }
    const { rerender } = render(<Trigger />)
    fireEvent.click(screen.getByRole('button', { name: 'Notify' }))
    expect(push).not.toHaveBeenCalled()
    rerender(<lab.LabToastContext.Provider value={push}><Trigger /></lab.LabToastContext.Provider>)
    fireEvent.click(screen.getByRole('button', { name: 'Notify' }))
    expect(push).toHaveBeenCalledWith({ v: 'info', title: 'Hi' })
  })

  it('renders Icon and Tooltip with and without shortcut hints', () => {
    const { container } = render(
      <>
        <lab.I icon={IconPlusOutlineRegular} />
        <lab.I icon={IconPlusOutlineRegular} size={20} />
        <lab.Tooltip label="Plain tip"><button type="button">A</button></lab.Tooltip>
        <lab.Tooltip label="Shortcut tip" kbd="⌘K"><button type="button">B</button></lab.Tooltip>
      </>,
    )
    expect(container.querySelectorAll('svg').length).toBeGreaterThanOrEqual(2)
  })

  it('renders Input icon/disabled/size and Select open/placeholder states', () => {
    const onToggle = vi.fn()
    const { rerender } = render(
      <>
        <lab.Input icon={IconPlusOutlineRegular} s="disabled" size="sm" aria-label="inp" />
        <lab.Select placeholder="Choose..." open onToggle={onToggle} label="Picker">
          <lab.MenuItem icon={IconPlusOutlineRegular} sc={['⌘', '1']} s="disabled" danger checked active role="option">
            One
          </lab.MenuItem>
          <lab.MenuItem role="option">Two</lab.MenuItem>
        </lab.Select>
      </>,
    )
    expect(screen.getByLabelText<HTMLInputElement>('inp').disabled).toBe(true)
    expect(screen.getByRole('listbox')).toBeTruthy()
    expect(screen.getByRole('option', { name: /One/ }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('option', { name: /Two/ }).getAttribute('aria-selected')).toBe('false')
    rerender(
      <>
        <lab.Input disabled aria-label="inp" />
        <lab.Select value="One" s="hover" label="Picker" />
      </>,
    )
    expect(screen.getByLabelText<HTMLInputElement>('inp').disabled).toBe(true)
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('renders CJK initials, agent avatars with rings and live Bot updates', () => {
    expect(lab.initials('张三')).toBe('张')
    expect(lab.botLook('UnlistedAgentName', 'dark').color).toMatch(/^#/)

    document.documentElement.setAttribute('data-theme', 'dark')
    function ThemeProbe() { return <span>{lab.useLabTheme()}</span> }
    const { rerender, unmount } = render(
      <>
        <ThemeProbe />
        <lab.Avatar kind="agent" name="Atlas" size={32} state="working" ring="#111" live stateLabel="working" />
        <lab.Avatar kind="agent" name="Scout" size={20} state="online" />
        <lab.Avatar kind="agent" name="Nova" state="none" />
        <lab.AvatarStack people={[{ name: 'Atlas', kind: 'agent' }, { name: 'Ada' }]} />
        <lab.Bot name="Atlas" size={32} live still state="thinking" mood="happy" lookAt={{ x: 1, y: 2 }} />
      </>,
    )
    expect(screen.getByText('dark')).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Atlas (working)' })).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Scout' })).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Nova' })).toBeTruthy()

    rerender(
      <lab.LabThemeContext.Provider value="light">
        <ThemeProbe />
        <lab.Bot name="Atlas" size={32} live state="done" />
      </lab.LabThemeContext.Provider>,
    )
    expect(screen.getByText('light')).toBeTruthy()
    unmount()
  })
})

describe('lab Focus (useRemembered and CollapsedSummary)', () => {
  it('reads existing JSON, falls back on corrupt JSON, supports updaters and ignores storage write failures', () => {
    localStorage.setItem('cantilune.focus.preloaded', JSON.stringify(7))
    localStorage.setItem('cantilune.focus.corrupt', '{bad-json')

    function Probe() {
      const [a, setA] = lab.useRemembered('preloaded', 0)
      const [b, setB] = lab.useRemembered('corrupt', 5)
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
    render(<lab.CollapsedSummary label="Local" defaultOpen><p>details</p></lab.CollapsedSummary>)
    const toggle = screen.getByRole('button', { name: /Local/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
  })
})

describe('lab DecisionCard', () => {
  const items: lab.DecisionItem[] = [
    { id: 'd1', agent: 'Atlas', question: 'Deploy now?', detail: 'Staging passed', options: [{ id: 'o1', label: 'Yes', recommended: true }, { id: 'o2', label: 'No' }] },
    { id: 'd2', agent: 'Scout', question: 'Archive branch?', options: [{ id: 'o3', label: 'Archive' }] },
  ]

  it('navigates with j/k, resolves with number keys and clicks, ignores inputs and supports undo', () => {
    const onResolve = vi.fn()
    const onUndo = vi.fn()
    render(
      <div>
        <lab.DecisionCard items={items} onResolve={onResolve} onUndo={onUndo} />
      </div>,
    )
    const card = screen.getByLabelText(lab.en.decisions)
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
    expect(card.textContent).toContain(lab.en.allCaughtUp)

    // Keydown when no pending item exists is a no-op
    fireEvent.keyDown(card, { key: '1' })

    // Undo first item
    const undoButtons = screen.getAllByRole('button', { name: lab.en.undo })
    fireEvent.click(undoButtons[0] as HTMLElement)
    expect(onUndo).toHaveBeenCalledWith('d1')
  })

  it('uses custom title and ignores keydown originating from an input', () => {
    const onResolve = vi.fn()
    render(
      <lab.DecisionCard
        items={[{ id: 'd1', agent: 'Atlas', question: 'Proceed?', options: [{ id: 'o1', label: 'Go' }] }]}
        title={n => `Custom (${n})`}
        onResolve={onResolve}
      />,
    )
    expect(screen.getByText('Custom (1)')).toBeTruthy()
    const card = screen.getByLabelText(lab.en.decisions)
    const input = document.createElement('input')
    card.appendChild(input)
    fireEvent.keyDown(input, { key: '1' })
    expect(onResolve).not.toHaveBeenCalled()
  })
})

describe('lab Layout preferences', () => {
  it('manages per-page overrides, global default, menu entry and storage errors', () => {
    function Probe({ pageId }: { pageId?: string }) {
      const { full, override, setFull } = lab.usePageFullWidth(pageId)
      const [def, setDef] = lab.useDefaultFullWidth()
      const entry = lab.fullWidthEntry('page-menu', full, 'Full width')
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
    const mod1 = await import('../src/lab/shared/Layout.tsx')
    function Probe1() { return <span>{String(mod1.usePageFullWidth('p1').full)}</span> }
    render(<Probe1 />)
    expect(screen.getByText('false')).toBeTruthy()
    cleanup()

    localStorage.setItem('lab.pagelayout.v1', '{invalid')
    vi.resetModules()
    const mod2 = await import('../src/lab/shared/Layout.tsx')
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
      const ref = lab.useFlip<HTMLDivElement>(items.join(','))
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
      const lift = lab.useDragLift(withHandlers ? onStart : undefined, withHandlers ? onEnd : undefined)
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
      const ref = lab.useIndicator<HTMLDivElement>('[aria-selected="true"]', `${active}:${attach}`)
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
})

describe('lab helpers (deriveSource, memberPage, mapStoreOutcome)', () => {
  it('memoizes derived snapshots until upstream reference changes', () => {
    let snap = { count: 1 }
    const listeners = new Set<() => void>()
    const upstream: lab.LabSource<{ count: number }> = {
      getSnapshot: () => snap,
      subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l) } },
    }
    const project = vi.fn((s: { count: number }) => ({ doubled: s.count * 2 }))
    const derived = lab.deriveSource(upstream, project)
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
    let snap: lab.MemberAccessSnapshot = { revision: 1, signal: undefined }
    const listeners = new Set<() => void>()
    const access: lab.LabSource<lab.MemberAccessSnapshot> = {
      getSnapshot: () => snap,
      subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l) } },
    }
    function Inner({ title }: { title: string }) {
      const [n] = useState(() => snap.revision)
      return <div>{`${title}:${n}`}</div>
    }
    const Guarded = lab.memberPage(access, Inner, () => 'Please sign in')
    render(<Guarded title="Panel" />)
    expect(screen.getByRole('status').textContent).toBe('Please sign in')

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
    expect(screen.getByRole('status').textContent).toBe('Please sign in')
  })

  it('maps every StoreResultLike variant including undo and custom in-use handler', async () => {
    const reasonKey = (r: string) => `reason.${r}`
    expect(lab.mapStoreOutcome({ ok: true, value: 42 }, reasonKey)).toEqual({ ok: true, value: 42 })

    const withUndo = lab.mapStoreOutcome(
      { ok: true, value: 'v', undo: { undo: async () => ({ ok: true, value: 'undone' }) } },
      reasonKey,
    )
    expect(withUndo.ok).toBe(true)
    if (withUndo.ok && withUndo.undo) {
      expect(await withUndo.undo()).toEqual({ ok: true, value: 'undone' })
    }

    expect(lab.mapStoreOutcome({ ok: false, status: 'pending' }, reasonKey)).toEqual({ ok: false, key: 'reason.pending' })
    expect(lab.mapStoreOutcome({ ok: false, status: 'unavailable' }, reasonKey)).toEqual({ ok: false, key: 'reason.unavailable' })
    expect(lab.mapStoreOutcome({ ok: false, status: 'in-use', bindings: ['b1'] }, reasonKey)).toEqual({ ok: false, key: 'reason.in-use' })
    expect(
      lab.mapStoreOutcome(
        { ok: false, status: 'in-use', bindings: ['b1'] },
        reasonKey,
        bindings => ({ ok: false as const, bindings }),
      ),
    ).toEqual({ ok: false, bindings: ['b1'] })
    expect(lab.mapStoreOutcome({ ok: false, status: 'refused', reason: 'denied' }, reasonKey)).toEqual({ ok: false, key: 'reason.denied' })
  })
})

describe('lab helpers (knownReasonKey, relativeAgeText)', () => {
  it('maps known Host reasons to dictionary keys and the rest to the generic key', () => {
    const reasonKey = lab.knownReasonKey<string>(new Set(['doc.not-found']), 'reason.generic')
    expect(reasonKey({ key: 'doc.not-found' })).toBe('reason.doc.not-found')
    expect(reasonKey({ key: 'other' })).toBe('reason.generic')
  })

  it('reports minutes, hours and days of age', () => {
    const t = (key: string, params?: { readonly count: number }): string => `${key}:${params?.count ?? ''}`
    const minute = 60_000
    expect(lab.relativeAgeText(t, 0, 30_000)).toBe('ago.now:')
    expect(lab.relativeAgeText(t, 0, 5 * minute)).toBe('ago.minutes:5')
    expect(lab.relativeAgeText(t, 0, 180 * minute)).toBe('ago.hours:3')
    expect(lab.relativeAgeText(t, 0, 3 * 24 * 60 * minute)).toBe('ago.days:3')
  })
})
