// @vitest-environment jsdom
/** Frame interactions with a real store and explicitly driven browser measurements. */
import type { GlobalStandardProps, RenderOpts } from '@moonweaveai/orsus-client-ui-slots'
import { allowAllAccess, bindSnapshotSelector } from '@moonweaveai/orsus-client-test-runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { StrictMode, useState, type ReactNode } from 'react'
import { Sheet, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { AppFrame } from '../src/client/AppFrame.tsx'
import type { AppFrameProps } from '../src/client/AppFrame.tsx'
import type { MainPanelId, RightbarOwnerProps, SidebarOwnerProps } from '../src/client/index.ts'
import { createLayoutStore } from '../src/client/stores.ts'
import { NavigationTrail } from '../src/client/navigation-trail.ts'
import { BreadcrumbRegistry, type Crumb } from '../src/client/breadcrumbs.ts'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { brandString } from '@moonweaveai/orsus-brand'
import { RightPanelCoordinator } from '../src/client/right-panel.ts'
import { SidePeekController, type PeekId, type PeekKind, type PeekTarget } from '../src/client/side-peek.ts'
import type { WorkspaceSnapshot } from '@moonweaveai/orsus-api-workspace-controller/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'

const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined })) as GlobalStandardProps['useResource']
let selectedSession: SessionId | undefined
let selectedSessionTitle: string | undefined
let workspacesReady = true
let connection: Parameters<Parameters<AppFrameProps['useConnectionState']>[0]>[0]
type AttentionSnapshot = Parameters<Parameters<AppFrameProps['useSessionStatus']>[0]>[0]
const noAttention: AttentionSnapshot = new Map()
const useSessionStatus: AppFrameProps['useSessionStatus'] = selector => selector(noAttention)

let observers: ResizeObserverStub[]
class ResizeObserverStub {
  disconnected = false
  constructor(private callback: ResizeObserverCallback) { observers.push(this) }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void { this.disconnected = true }
  fire(): void { this.callback([], this) }
}

let frameWidth: number
let animationFrames: Map<number, FrameRequestCallback>
let nextFrame: number
let originalTitle: string
const restoreProperties: (() => void)[] = []

function replaceProperty<T extends object, K extends keyof T>(target: T, key: K, value: T[K]): void {
  const descriptor = Object.getOwnPropertyDescriptor(target, key)
  restoreProperties.push(() => {
    if (descriptor === undefined) Reflect.deleteProperty(target, key)
    else Object.defineProperty(target, key, descriptor)
  })
  Object.defineProperty(target, key, { configurable: true, writable: true, value })
}

/** Flush one browser frame without depending on the worker's timer cadence. */
function flushFrames(): void {
  for (const [id, callback] of [...animationFrames]) {
    if (!animationFrames.delete(id)) continue
    callback(0)
  }
}

function resize(width: number): void {
  frameWidth = width
  act(() => {
    for (const observer of observers) if (!observer.disconnected) observer.fire()
    flushFrames()
  })
}

function mountFrame(windowWidth = frameWidth, trail = new NavigationTrail(), main?: ReactNode,
  peekBody: (target: PeekTarget) => ReactNode = () => null) {
  vi.stubGlobal('innerWidth', windowWidth)
  const instance = createLayoutStore().create()
  const slotCalls: { key: string; props: object; options: RenderOpts | undefined }[] = []
  const renderSlot: AppFrameProps['renderSlot'] = (key, owner, options) => {
    slotCalls.push({ key, props: owner, options })
    if (key === 'main' && main !== undefined) return main
    if (key === 'rightbar') return <div data-testid="rightbar-content" data-sidebar-right-open><button type="button" data-sidebar-right-mode="push" /></div>
    if (key === 'shell.peek') {
      const peekOwner: object = owner
      return peekBody({ kind: brandString<PeekKind>(String(options?.entryKey)), id: (peekOwner as { id: PeekId }).id })
    }
    if (key === 'sidebar' || key === 'shell.leading') {
      return <div data-testid={`${key}-content`}><button type="button" data-sidebar-toggle>{`${key}-toggle`}</button></div>
    }
    return <div data-testid={`${key}-content`} data-entry-key={options?.entryKey} />
  }
  const useSessions: AppFrameProps['useSessions'] = sel => sel({
    ids: selectedSession === undefined ? [] : [selectedSession],
    byId: selectedSession === undefined ? {} : {
      [selectedSession]: {
        id: selectedSession, displayTitle: 'Test', running: false, retainedBy: { mainView: 1 }, blank: false, updatedAt: 1,
        ...(selectedSessionTitle === undefined ? {} : { title: selectedSessionTitle }),
      },
    },
    phase: 'ready',
    projectionsBySession: {},
  })
  const workspaceState: WorkspaceSnapshot = {
    items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
    ...(workspacesReady ? {} : { state: 'loading' as const, phase: 'pending' as const }),
  }
  const useStore = bindSnapshotSelector(instance)
  const usePanelInfo = bindSnapshotSelector({
    getSnapshot: () => instance.getSnapshot().panelInfo,
    subscribe: listener => instance.subscribe(listener),
  })
  const useTrail = bindSnapshotSelector(trail)
  const useDialogTrail = bindSnapshotSelector(trail.dialogTrail)
  const dialogCommands = { register: trail.registerDialog.bind(trail), rename: trail.renameDialog.bind(trail) }
  const reconnectHost = vi.fn()
  const panelInfoSource = {
    getSnapshot: () => instance.getSnapshot().panelInfo,
    subscribe: (listener: () => void) => instance.subscribe(listener),
  }
  const breadcrumbs = new BreadcrumbRegistry(panelInfoSource)
  const rightPanel = new RightPanelCoordinator()
  const sidePeek = new SidePeekController(rightPanel, () => true)
  const useBreadcrumbs = bindSnapshotSelector(breadcrumbs.current)
  const useSidePeek = bindSnapshotSelector(sidePeek.view)
  const localeStore = createSnapshotStore<{ active: 'en' | 'zh' }>({ active: 'en' })
  const useLocale = bindSnapshotSelector(localeStore)
  const rightPanelHost = {
    occupied: () => rightPanel.holder() !== undefined,
    claim: (requestClose: () => boolean) => rightPanel.claim('sheet', requestClose),
  }
  const element = () => (
    <AppFrame
      useStore={useStore}
      useConnectionState={selector => selector(connection)}
      reconnectHost={reconnectHost}
      actions={instance.actions}
      renderSlot={renderSlot}
      useSessions={useSessions}
      usePanelInfo={usePanelInfo}
      useSessionStatus={useSessionStatus}
      useSessionRetainInfo={() => undefined}
      useResource={useResource}
      useWorkspaces={sel => sel(workspaceState)}
      useTrail={useTrail}
      returnTo={id => trail.returnTo(id)}
      useDialogTrail={useDialogTrail}
      returnFromDialog={target => trail.returnFromDialog(target)}
      dialogCommands={dialogCommands}
      getPanelTrailLabel={() => undefined}
      useBreadcrumbs={useBreadcrumbs}
      useSidePeek={useSidePeek}
      useLocale={useLocale}
      backPeek={() => sidePeek.back()}
      closePeek={() => sidePeek.close()}
      expandPeek={() => sidePeek.expand()}
      guardPeek={requestClose => sidePeek.guard(requestClose)}
      rightPanelHost={rightPanelHost}
      trailText={key => key}
      {...allowAllAccess}
      t={key => key === 'brand.localBuild' ? 'Orsus' : key}
    />
  )
  const utils = render(element())
  const frame = utils.container.firstElementChild as HTMLElement
  return {
    ...utils, instance, frame, slotCalls, reconnectHost, breadcrumbs, rightPanel, sidePeek, localeStore,
    rerenderFrame: () => { utils.rerender(element()) },
    rightOwner: () => slotCalls.findLast(c => c.key === 'rightbar')!.props as RightbarOwnerProps,
    sidebarOwner: () => slotCalls.findLast(c => c.key === 'sidebar')!.props as SidebarOwnerProps,
  }
}

it('retains the panel during Host loss and clears the banner when the connection returns', () => {
  connection = 'disconnected'
  const frame = mountFrame(frameWidth, undefined, <p>Previously loaded panel</p>)
  expect(frame.getByRole('status').textContent).toBe('connection.offline')
  expect(frame.getByText('Previously loaded panel')).toBeTruthy()
  fireEvent.click(frame.getByRole('button', { name: 'connection.retry' }))
  expect(frame.reconnectHost).toHaveBeenCalledOnce()
  connection = 'connecting'
  frame.rerenderFrame()
  expect(frame.getByRole('status').textContent).toBe('connection.reconnecting')
  connection = 'connected'
  frame.rerenderFrame()
  expect(frame.queryByRole('status')).toBeNull()
})

it('lets the person close the connection bar and shows it again at the next outage', () => {
  connection = 'disconnected'
  const frame = mountFrame(frameWidth, undefined, <p>Panel</p>)
  fireEvent.click(frame.getByRole('button', { name: 'connection.close' }))
  expect(frame.queryByText('connection.offline')).toBeNull()
  connection = 'connected'
  frame.rerenderFrame()
  connection = 'disconnected'
  frame.rerenderFrame()
  expect(frame.getByText('connection.offline')).toBeTruthy()
})

it('presents a contextual ancestor above the main panel and returns to it from the breadcrumb', async () => {
  const trail = new NavigationTrail()
  const restore = vi.fn()
  trail.visit({ id: 'panel:work', label: 'Work', restore })
  trail.visit({ id: 'project:review', label: 'Review', restore: vi.fn() })
  const mounted = mountFrame(frameWidth, trail)
  const nav = mounted.getByRole('navigation', { name: 'trail.label' })
  expect(nav.querySelector('[aria-current="page"]')?.textContent).toBe('Review')
  await act(async () => { fireEvent.click(mounted.getByRole('button', { name: 'Work' })) })
  expect(restore).toHaveBeenCalledOnce()
  expect(mounted.queryByRole('navigation', { name: 'trail.label' })).toBeNull()
})

function NestedSheets({ initiallyBlocked = false }: { readonly initiallyBlocked?: boolean }) {
  const [parent, setParent] = useState(true)
  const [child, setChild] = useState(true)
  const [blocked, setBlocked] = useState(initiallyBlocked)
  return <Sheet open={parent} title="Parent sheet" onClose={() => { if (!blocked) setParent(false) }} closeLabel="Close parent">
    <button type="button" onClick={() => { setChild(true) }}>Open child</button>
    <button type="button" onClick={() => { setBlocked(false) }}>Allow closing</button>
    <Sheet open={child} title="Child sheet" onClose={() => { setChild(false) }} closeLabel="Close child" />
  </Sheet>
}

it('orders simultaneously committed native Sheets by nesting and cleans up their native closes', async () => {
  const trail = new NavigationTrail()
  const mounted = mountFrame(frameWidth, trail, <StrictMode><NestedSheets /></StrictMode>)
  const child = within(mounted.getByRole('dialog', { name: 'Child sheet' }))
  const nav = child.getByRole('navigation', { name: 'trail.label' })
  expect(within(nav).getByRole('button', { name: 'Test' })).toBeDefined()
  expect(within(nav).getByRole('button', { name: 'Parent sheet' })).toBeDefined()
  expect(child.getAllByText('Child sheet')).toHaveLength(1)
  expect(within(nav).getByRole('heading', { name: 'Child sheet' })).toBeDefined()
  expect(nav.querySelector('[aria-current="page"]')?.textContent).toBe('Child sheet')

  await act(async () => { fireEvent.click(child.getByRole('button', { name: 'trail.back' })) })
  expect(mounted.queryByRole('dialog', { name: 'Child sheet' })).toBeNull()
  const parent = within(mounted.getByRole('dialog', { name: 'Parent sheet' }))
  expect(parent.queryByRole('button', { name: 'Child sheet' })).toBeNull()
  expect(parent.queryByRole('navigation')).toBeNull()
  expect(parent.getByRole('heading', { name: 'Parent sheet' })).toBeDefined()
  fireEvent.click(parent.getByRole('button', { name: 'Open child' }))
  fireEvent.click(within(mounted.getByRole('dialog', { name: 'Child sheet' })).getByRole('button', { name: 'Close child' }))
  fireEvent.click(parent.getByRole('button', { name: 'Close parent' }))
  expect(trail.dialogTrail.getSnapshot()).toEqual({ entries: [], blocked: false })
  expect(trail.getSnapshot()).toEqual([])
})

it('keeps a refusing Sheet and its source page until cross-page return can dismiss it', async () => {
  const trail = new NavigationTrail()
  const restoreAncestor = vi.fn()
  const restoreSource = vi.fn()
  trail.visit({ id: 'ancestor', label: 'Work', restore: restoreAncestor })
  trail.visit({ id: 'source', label: 'Project review', restore: restoreSource })
  const mounted = mountFrame(frameWidth, trail, <NestedSheets initiallyBlocked />)
  const child = within(mounted.getByRole('dialog', { name: 'Child sheet' }))
  await act(async () => { fireEvent.click(child.getByRole('button', { name: 'Work' })) })
  expect(mounted.queryByRole('dialog', { name: 'Child sheet' })).toBeNull()
  const parent = within(mounted.getByRole('dialog', { name: 'Parent sheet' }))
  expect(within(parent.getByRole('navigation')).getByRole('alert').textContent).toBe('trail.unavailable')
  expect(restoreAncestor).not.toHaveBeenCalled()
  expect(trail.getSnapshot().at(-1)?.id).toBe('source')

  fireEvent.click(parent.getByRole('button', { name: 'Allow closing' }))
  await act(async () => { fireEvent.click(parent.getByRole('button', { name: 'Work' })) })
  expect(mounted.queryByRole('dialog', { name: 'Parent sheet' })).toBeNull()
  expect(restoreAncestor).toHaveBeenCalledOnce()
  expect(restoreSource).not.toHaveBeenCalled()
  expect(trail.getSnapshot().at(-1)?.id).toBe('ancestor')
})

it('replaces the history trail with the selected panel hierarchy while it has crumbs', () => {
  const trail = new NavigationTrail()
  trail.visit({ id: 'panel:work', label: 'History', restore: vi.fn() })
  trail.visit({ id: 'project:review', label: 'Review', restore: vi.fn() })
  const mounted = mountFrame(frameWidth, trail)
  const path = createSnapshotStore<readonly Crumb[]>([])
  act(() => { mounted.breadcrumbs.register(null, path) })
  expect(mounted.getByRole('navigation', { name: 'trail.label' })).toBeTruthy()
  act(() => { path.set([{ id: 'group', label: 'Work sessions' }, { id: 'session', label: 'Plan' }]) })
  // The Conversation keeps its history trail and never shows breadcrumbs.
  expect(mounted.getByRole('navigation', { name: 'trail.label' })).toBeTruthy()
  expect(mounted.queryByRole('navigation', { name: 'breadcrumbs.label' })).toBeNull()
  act(() => { mounted.instance.actions.selectPanel('work' as MainPanelId) })
  const workPath = createSnapshotStore<readonly Crumb[]>([{ id: 'group', label: 'Work sessions' }, { id: 'session', label: 'Plan' }])
  act(() => { mounted.breadcrumbs.register('work' as MainPanelId, workPath) })
  expect(mounted.queryByRole('navigation', { name: 'trail.label' })).toBeNull()
  expect(mounted.getByRole('navigation', { name: 'breadcrumbs.label' }).textContent).toBe('Plan')
})

it('names the Space in the page header only while the sidebar is out of view', () => {
  const mounted = mountFrame()
  const path = createSnapshotStore<readonly Crumb[]>([{ id: 'memory', label: 'Memory' }])
  act(() => {
    mounted.instance.actions.selectPanel('memory' as MainPanelId)
    mounted.breadcrumbs.register('memory' as MainPanelId, path)
  })
  expect(mounted.queryByTestId('shell.topbar.root-content')).toBeNull()
  act(() => { mounted.instance.actions.toggleSidebar() })
  expect(mounted.getByTestId('shell.topbar.root-content')).toBeTruthy()
})

it('renders the peek body through the keyed slot and closes it for a new top-level sheet', async () => {
  const kind = 'task' as PeekKind
  function Opener() {
    const [open, setOpen] = useState(false)
    return <>
      <button type="button" onClick={() => { setOpen(true) }}>Open sheet</button>
      <Sheet open={open} title="Page sheet" closeLabel="Close sheet" onClose={() => { setOpen(false) }} />
    </>
  }
  const mounted = mountFrame(frameWidth, undefined, <Opener />, shownTarget => <p>Peeked {shownTarget.id}</p>)
  mounted.sidePeek.register(kind, { crumbs: () => createSnapshotStore<readonly Crumb[]>([]), expand: () => {} })
  act(() => { mounted.sidePeek.open({ kind, id: 'one' as PeekId }) })
  expect(mounted.getByText('Peeked one')).toBeTruthy()
  expect(mounted.slotCalls.findLast(call => call.key === 'shell.peek'))
    .toEqual({ key: 'shell.peek', props: { id: 'one' }, options: { entryKey: 'task' } })
  await act(async () => { fireEvent.click(mounted.getByRole('button', { name: 'Open sheet', hidden: true })) })
  expect(mounted.queryByText('Peeked one')).toBeNull()
  expect(mounted.getByRole('dialog', { name: 'Page sheet' })).toBeTruthy()
  expect(mounted.rightPanel.holder()).toBe('sheet')
})

/* The template delegates the squeeze to the grid (jsdom does no layout, so
   specs read the specified tracks): [sidebar px, right panel growth limit
   without the frame inset beside it]. The centre's protected minimum, plus its
   leading inset when there is no left track, must accompany an open right track. */
function tracks(frame: HTMLElement): number[] {
  const match = /^([\d.]+)px minmax\((0|388|396)px, 1fr\) minmax\(0px, ([\d.]+)px\)$/.exec(frame.style.gridTemplateColumns)
  if (match === null) throw new Error(`unexpected template: ${frame.style.gridTemplateColumns}`)
  const sidebar = Number(match[1])
  const track = Number(match[3])
  if (Number(match[2]) !== (track === 0 ? 0 : sidebar === 0 ? 396 : 388)) throw new Error(`centre minimum out of step: ${frame.style.gridTemplateColumns}`)
  return [sidebar, track === 0 ? 0 : track - 8]
}

function handleFor(frame: HTMLElement, side: 'sidebar' | 'rightbar'): HTMLElement {
  const handle = frame.querySelector<HTMLElement>(`[data-side="${side}"]`)
  if (handle === null) throw new Error(`missing ${side} resize handle`)
  return handle
}

function pointer(handle: Element, type: string, clientX: number, pointerId = 1, button = 0): void {
  act(() => { handle.dispatchEvent(new PointerEvent(type, { pointerId, clientX, button, bubbles: true })) })
}

function drag(handle: Element, fromX: number, toX: number): void {
  pointer(handle, 'pointerdown', fromX)
  pointer(handle, 'pointermove', toX)
  act(flushFrames)
  pointer(handle, 'pointerup', toX)
}

beforeEach(() => {
  originalTitle = document.title
  frameWidth = 1920
  selectedSession = 's-test' as SessionId
  selectedSessionTitle = undefined
  workspacesReady = true
  observers = []
  animationFrames = new Map()
  nextFrame = 1
  vi.stubEnv('ORSUS_CLIENT_TITLE', undefined)
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextFrame++
    animationFrames.set(id, callback)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { animationFrames.delete(id) })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({
    width: frameWidth, height: 1080, top: 0, left: 0, right: frameWidth, bottom: 1080,
    x: 0, y: 0, toJSON: () => ({}),
  }))
  // jsdom has no pointer capture. Each element retains the actual pointer id,
  // and teardown restores absent methods as well as existing descriptors.
  const captured = new WeakMap<Element, number>()
  replaceProperty(Element.prototype, 'setPointerCapture', function (this: Element, id: number) { captured.set(this, id) })
  replaceProperty(Element.prototype, 'releasePointerCapture', function (this: Element) { captured.delete(this) })
  replaceProperty(Element.prototype, 'hasPointerCapture', function (this: Element, id: number) { return captured.get(this) === id })
})

afterEach(() => {
  try {
    cleanup()
  } finally {
    delete document.documentElement.dataset.platform
    for (const restore of restoreProperties.splice(0).reverse()) restore()
    document.title = originalTitle
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  }
})

describe('AppFrame', () => {
  it('localizes the product title without a configured build title', () => {
    mountFrame()
    expect(document.title).toBe('Orsus')
  })

  it('follows the selected durable Session title', () => {
    vi.stubEnv('ORSUS_CLIENT_TITLE', 'Product')
    selectedSessionTitle = 'First'
    const { rerenderFrame } = mountFrame()
    expect(document.title).toBe('First — Product')
    selectedSessionTitle = 'Revised'
    rerenderFrame()
    expect(document.title).toBe('Revised — Product')
    selectedSession = undefined
    rerenderFrame()
    expect(document.title).toBe('Product')
  })

  it('renders owner props for the default sidebar and prospective right panel', () => {
    const { frame, rightOwner, sidebarOwner, slotCalls } = mountFrame()
    expect(tracks(frame)).toEqual([284, 0])
    expect(sidebarOwner()).toEqual({ collapsed: false, width: 284 })
    expect(rightOwner()).toEqual({ width: 823, below: false })
    expect(slotCalls.find(c => c.key === 'main')).toEqual({ key: 'main', props: {}, options: { entryKey: 'conversation' } })
  })

  it('renders the column and bottom outlets without a current Session', () => {
    selectedSession = undefined
    const { frame, getByTestId } = mountFrame()
    expect(getByTestId('main-content').getAttribute('data-entry-key')).toBe('conversation')
    expect(getByTestId('sidebar-content')).toBeTruthy()
    expect(getByTestId('rightbar-content')).toBeTruthy()
    expect(getByTestId('shell.bottom-content').parentElement?.hasAttribute('data-shell-bottom')).toBe(true)
    expect(tracks(frame)).toEqual([284, 0])
  })

  it('renders both occupants before workspace baselines settle', () => {
    workspacesReady = false
    const { getByTestId } = mountFrame()
    expect(getByTestId('main-content').getAttribute('data-entry-key')).toBe('conversation')
    expect(getByTestId('rightbar-content')).toBeTruthy()
  })

  it('keeps Windows caption controls mounted with a zero-width collapsed column', () => {
    document.documentElement.setAttribute('data-windows-titlebar', '')
    try {
      const { frame, instance, sidebarOwner, getByTestId, queryByTestId } = mountFrame()
      act(() => { instance.actions.toggleSidebar() })
      expect(tracks(frame)[0]).toBe(0)
      expect(sidebarOwner()).toMatchObject({ collapsed: true, width: 0 })
      expect(getByTestId('sidebar-content')).toBeTruthy()
      // The caption row keeps the reopen controls; the darwin-only
      // shell.leading seat must not mount a duplicate set.
      expect(queryByTestId('shell.leading-content')).toBeNull()
      // The title bar menu reads the collapse from the root element.
      expect(document.documentElement.hasAttribute('data-frame-sidebar-collapsed')).toBe(true)
      act(() => { instance.actions.toggleSidebar() })
      expect(document.documentElement.hasAttribute('data-frame-sidebar-collapsed')).toBe(false)
    } finally {
      document.documentElement.removeAttribute('data-windows-titlebar')
    }
  })

  it('hides a closed wide Web sidebar, keeps it mounted and seats the reopen control', () => {
    const { frame, instance, sidebarOwner, getByTestId, queryByTestId } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([0, 0])
    expect(sidebarOwner()).toEqual({ collapsed: true, width: 0 })
    expect(getByTestId('sidebar-content')).toBeTruthy()
    expect(frame.querySelector('[data-side="sidebar"]')).toBeNull()
    expect(frame.dataset.sidebarHidden).toBe('true')
    expect(queryByTestId('shell.leading-content')).toBeTruthy()
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.dataset.sidebarHidden).toBeUndefined()
    expect(queryByTestId('shell.leading-content')).toBeNull()
  })

  it('moves focus between the sidebar toggle and the reopen control', () => {
    const { instance, getByRole } = mountFrame()
    const toggle = getByRole('button', { name: 'sidebar-toggle' })
    toggle.focus()
    act(() => { instance.actions.toggleSidebar() })
    expect(document.activeElement).toBe(getByRole('button', { name: 'shell.leading-toggle' }))
    // jsdom focuses inert elements; a browser refuses them.
    const blocked: boolean[] = []
    toggle.addEventListener('focus', () => {
      for (let node: HTMLElement | null = toggle; node !== null; node = node.parentElement) blocked.push(node.inert)
    })
    act(() => { instance.actions.toggleSidebar() })
    expect(document.activeElement).toBe(toggle)
    expect(blocked.length).toBeGreaterThan(0)
    expect(blocked).not.toContain(true)
  })

  it('mounts the shell.leading seat only while the darwin collapse hides the column', () => {
    document.documentElement.dataset.platform = 'darwin'
    const { frame, instance, sidebarOwner, queryByTestId } = mountFrame()
    // The frame declares no window drag of its own: every chrome row owns its
    // run (ui-sidebar, ui-dockkit, ui-conversation, ui-plugin-manager).
    expect(frame.querySelector('[data-shell-leading-band]')).toBeNull()
    expect(queryByTestId('shell.leading-content')).toBeNull()
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([0, 0])
    expect(sidebarOwner()).toEqual({ collapsed: true, width: 0 })
    expect(frame.querySelector('[data-shell-leading]')).not.toBeNull()
    expect(queryByTestId('shell.leading-content')).toBeTruthy()
    act(() => { instance.actions.toggleSidebar() })
    expect(queryByTestId('shell.leading-content')).toBeNull()
  })

  it('switches only the keyed main outlet when the active panel changes', () => {
    selectedSessionTitle = 'Session title'
    const { instance, frame, slotCalls, getByTestId } = mountFrame()
    const sessionId = selectedSession
    const layoutInfo = instance.getSnapshot().layoutInfo
    for (const panelId of ['panel-a' as MainPanelId, 'panel-b' as MainPanelId, null]) {
      slotCalls.length = 0
      act(() => { instance.actions.selectPanel(panelId) })
      expect(slotCalls).toEqual([{ key: 'main', props: {}, options: { entryKey: panelId ?? 'conversation' } }])
      expect(getByTestId('main-content').getAttribute('data-entry-key')).toBe(panelId ?? 'conversation')
      expect(instance.getSnapshot().panelInfo).toEqual({ activePanelId: panelId })
      expect(instance.getSnapshot().layoutInfo).toBe(layoutInfo)
      expect(tracks(frame)).toEqual([284, 0])
      expect(selectedSession).toBe(sessionId)
      expect(document.title).toBe(panelId === null ? 'Session title — Orsus' : 'Orsus')
    }
  })
})

describe('AppFrame normal width concessions', () => {
  it('opens at 3/7 of the viewport when no custom width is set', () => {
    frameWidth = 1440
    const { frame, instance, rightOwner } = mountFrame(1920)
    expect(instance.getSnapshot().layoutInfo.viewportWidth).toBe(1440)
    expect(rightOwner()).toEqual({ width: 617, below: false })
    act(() => { instance.actions.openRightbar(false) })
    expect(tracks(frame)).toEqual([284, 617])
    expect(instance.getSnapshot().layoutInfo.rightbar).toBeNull()
    resize(1000)
    expect(rightOwner().width).toBe(429)
    resize(1920)
    expect(rightOwner().width).toBe(823)
  })

  it('uses both window edges when the macOS sidebar is closed', () => {
    document.documentElement.dataset.platform = 'darwin'
    frameWidth = 1100
    const { instance, rightOwner } = mountFrame()
    act(() => { instance.actions.setRightbar(720); instance.actions.toggleSidebar() })
    expect(rightOwner().width).toBe(712)
  })

  it('shrinks the right panel to 320px, then docks it below before squeezing the center', () => {
    const { frame, instance, rightOwner } = mountFrame()
    act(() => { instance.actions.setSidebar(420); instance.actions.setRightbar(720); instance.actions.openRightbar(false) })
    resize(1200)
    // The template carries the preference; the panel (rightOwner width) reports the resolved squeeze.
    expect(tracks(frame)).toEqual([420, 720])
    expect(rightOwner()).toEqual({ width: 384, below: false })
    expect(frame.hasAttribute('data-rightbar-beside')).toBe(true)
    resize(1136)
    expect(rightOwner()).toEqual({ width: 320, below: false })
    resize(1135)
    expect(tracks(frame)).toEqual([420, 0])
    expect(rightOwner()).toEqual({ width: 0, below: true })
    expect(frame.hasAttribute('data-rightbar-beside')).toBe(false)
    expect(frame.hasAttribute('data-rightbar-below')).toBe(true)
    expect(frame.querySelector('[data-side="rightbar"]')).toBeNull()
    expect(instance.getSnapshot().layoutInfo).toMatchObject({ rightbarShown: true, rightbar: 720 })
    act(() => { instance.actions.closeRightbar() })
    resize(455)
    expect(tracks(frame)).toEqual([0, 0])
    expect(frame.dataset.drawer).toBe('true')
    expect(frame.dataset.mobile).toBeUndefined()
    resize(1920)
    expect(tracks(frame)).toEqual([420, 0])
  })

  it('opens a right panel over the narrow landscape without reserving a left track', () => {
    frameWidth = 800
    const { frame, instance, rightOwner } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)).toEqual([0, 0])
    expect(rightOwner()).toEqual({ width: 343, below: false })
    act(() => { instance.actions.openRightbar(false) })
    expect(tracks(frame)).toEqual([0, 343])
    expect(instance.getSnapshot().layoutInfo).toMatchObject({ narrowExpanded: false, rightbar: null })
  })

  it.each([[800, 343], [724, 320], [723, 0], [390, 0]] as const)('docks an open panel under the Session column below 724px at %ipx', (width, panel) => {
    frameWidth = width
    const { frame, instance, rightOwner } = mountFrame()
    const below = panel === 0
    act(() => { instance.actions.toggleSidebar() })
    expect(rightOwner()).toEqual({ width: panel, below })
    act(() => { instance.actions.openRightbar(false) })
    expect(frame.hasAttribute('data-rightbar-below')).toBe(below)
    expect(frame.hasAttribute('data-rightbar-fullscreen')).toBe(false)
    expect((tracks(frame)[1] ?? 0) > 0).toBe(!below)
    act(() => { instance.actions.openRightbar(true) })
    expect(frame.hasAttribute('data-rightbar-fullscreen')).toBe(true)
    expect(rightOwner().below).toBe(false)
    act(() => { instance.actions.closeRightbar() })
    expect(frame.hasAttribute('data-rightbar-below')).toBe(false)
  })

  it('keeps the 56px rail on Web 860–1023px and shows a drawer from 859px down while retaining the wide preference', () => {
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.setSidebar(400) })
    resize(1024)
    expect(tracks(frame)[0]).toBe(400)
    resize(1023)
    expect(tracks(frame)[0]).toBe(56)
    expect(frame.dataset.rail).toBe('true')
    expect(frame.dataset.drawer).toBeUndefined()
    resize(859)
    expect(tracks(frame)[0]).toBe(0)
    expect(frame.dataset.drawer).toBe('true')
    expect(frame.dataset.drawerOpen).toBeUndefined()
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)[0]).toBe(0)
    expect(frame.dataset.drawerOpen).toBe('true')
    resize(800)
    expect(frame.dataset.drawerOpen).toBe('true')
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.dataset.drawerOpen).toBeUndefined()
    resize(1920)
    expect(tracks(frame)[0]).toBe(400)
  })

  it('expands the Web rail as a drawer over the content and returns to the rail when it closes', () => {
    frameWidth = 1000
    const { frame, instance, sidebarOwner, queryByRole, getByRole } = mountFrame()
    expect(tracks(frame)[0]).toBe(56)
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)[0]).toBe(0)
    expect(frame.dataset.drawer).toBe('true')
    expect(frame.dataset.drawerOpen).toBe('true')
    expect(frame.dataset.rail).toBeUndefined()
    expect(sidebarOwner()).toMatchObject({ collapsed: false, drawer: true, width: 320 })
    expect(getByRole('dialog', { name: 'drawer.label' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(queryByRole('dialog', { name: 'drawer.label' })).toBeNull()
    expect(tracks(frame)[0]).toBe(56)
    expect(frame.dataset.rail).toBe('true')
    expect(frame.dataset.drawer).toBeUndefined()
  })

  it('leaves 40px of the viewport beside the drawer on a small phone', () => {
    frameWidth = 340
    const { instance, sidebarOwner } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    expect(sidebarOwner()).toMatchObject({ width: 300 })
  })

  it('restores the wide-closed preference after opening a fixed-width drawer', () => {
    const { frame, instance, sidebarOwner } = mountFrame()
    act(() => { instance.actions.toggleSidebar() })
    resize(800)
    act(() => { instance.actions.toggleSidebar() })
    expect(tracks(frame)[0]).toBe(0)
    expect(sidebarOwner()).toMatchObject({ collapsed: false, width: 320 })
    expect(instance.getSnapshot().layoutInfo.sidebar).toBe(0)
  })

  it('mounts the leading seat while the narrow drawer is closed and removes it while open', () => {
    frameWidth = 390
    const { frame, instance, queryByTestId } = mountFrame()
    expect(frame.dataset.drawer).toBe('true')
    expect(frame.dataset.mobile).toBeUndefined()
    expect(queryByTestId('shell.leading-content')).toBeTruthy()
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.dataset.drawerOpen).toBe('true')
    expect(queryByTestId('shell.leading-content')).toBeNull()
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.dataset.drawerOpen).toBeUndefined()
    expect(queryByTestId('shell.leading-content')).toBeTruthy()
  })

  it('tells the sidebar it renders as the drawer and closes the drawer on Escape or panel navigation', () => {
    frameWidth = 390
    const { instance, sidebarOwner, queryByRole, getByRole } = mountFrame()
    expect(sidebarOwner().drawer).toBe(true)
    expect(sidebarOwner().onNavigate).toBeTypeOf('function')
    act(() => { instance.actions.toggleSidebar() })
    expect(getByRole('dialog', { name: 'drawer.label' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(queryByRole('dialog', { name: 'drawer.label' })).toBeNull()
    act(() => { instance.actions.toggleSidebar() })
    act(() => { instance.actions.selectPanel('home' as MainPanelId) })
    expect(queryByRole('dialog', { name: 'drawer.label' })).toBeNull()
    act(() => { instance.actions.toggleSidebar() })
    act(() => { sidebarOwner().onNavigate?.() })
    expect(queryByRole('dialog', { name: 'drawer.label' })).toBeNull()
  })

  it('keeps a drawer opened during startup while the addressed page and the first Session arrive', () => {
    frameWidth = 390
    const chosen = selectedSession
    selectedSession = undefined
    window.history.replaceState(null, '', '#/messages')
    try {
      const { instance, queryByRole, getByRole, rerenderFrame } = mountFrame()
      const drawer = (): HTMLElement | null => queryByRole('dialog', { name: 'drawer.label' })
      act(() => { instance.actions.toggleSidebar() })
      act(() => { instance.actions.selectPanel('comms-messages' as MainPanelId) })
      expect(getByRole('dialog', { name: 'drawer.label' })).toBeTruthy()
      selectedSession = 'first' as SessionId
      act(() => { rerenderFrame() })
      expect(drawer()).toBeTruthy()

      window.history.replaceState(null, '', '#/session')
      act(() => { instance.actions.selectPanel(null) })
      expect(drawer()).toBeNull()
      act(() => { instance.actions.toggleSidebar() })
      selectedSession = 'second' as SessionId
      act(() => { rerenderFrame() })
      expect(drawer()).toBeNull()
    } finally {
      selectedSession = chosen
      window.history.replaceState(null, '', window.location.pathname)
    }
  })

  it('does not mark a wide sidebar as the drawer', () => {
    const { frame, sidebarOwner } = mountFrame()
    expect(frame.dataset.drawer).toBeUndefined()
    expect(sidebarOwner().drawer).not.toBe(true)
  })

  it('keeps native chrome and the leading seat in the narrow macOS drawer', () => {
    document.documentElement.dataset.platform = 'darwin'
    frameWidth = 700
    const { frame, instance, sidebarOwner, queryByTestId } = mountFrame()
    expect(frame.querySelector('[data-window-drag]')).toBeNull()
    expect(queryByTestId('shell.leading-content')).toBeTruthy()
    expect(sidebarOwner().drawer).toBe(true)
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.dataset.drawerOpen).toBe('true')
    expect(tracks(frame)[0]).toBe(0)
    expect(queryByTestId('shell.leading-content')).toBeNull()
  })
})

describe('AppFrame right panel presentation', () => {
  it('covers the conversation and navigation without resizing or remounting their contents', () => {
    const { frame, instance, rightOwner } = mountFrame()
    act(() => { instance.actions.openRightbar(false) })
    expect(tracks(frame)).toEqual([284, 823])
    expect(handleFor(frame, 'rightbar').style.left).toBe('1089px')
    act(() => { instance.actions.openRightbar(true) })
    expect(frame.dataset.rightbarFullscreen).toBe('true')
    expect(rightOwner()).toEqual({ width: 1920, below: false })
    expect(frame.querySelector<HTMLElement>('main')?.inert).toBe(true)
    expect(frame.querySelector('[data-side="sidebar"]')).toBeNull()
    expect(frame.querySelector('[data-side="rightbar"]')).toBeNull()
    act(() => { instance.actions.openRightbar(false) })
    expect(tracks(frame)).toEqual([284, 823])
    expect(rightOwner().width).toBe(823)
    expect(handleFor(frame, 'rightbar').style.left).toBe('1089px')
    act(() => { instance.actions.closeRightbar() })
    expect(tracks(frame)).toEqual([284, 0])
    expect(frame.querySelector('[data-side="rightbar"]')).toBeNull()
  })

  it('hides the leading controls when expanded with a collapsed sidebar', () => {
    const { frame, instance, rightOwner } = mountFrame()
    act(() => { instance.actions.toggleSidebar(); instance.actions.openRightbar(true) })
    expect(frame.querySelector('[data-shell-leading]')).toBeNull()
    expect(rightOwner().width).toBe(1920)
  })

  it('preserves a draft, scroll offsets and both preferred widths through a narrow fullscreen resize', () => {
    const { frame, instance, getByTestId, rightOwner } = mountFrame(1920, new NavigationTrail(), <textarea data-testid="draft" />)
    act(() => { instance.actions.setSidebar(360); instance.actions.setRightbar(613); instance.actions.openRightbar(false) })
    const draft = getByTestId('draft') as HTMLTextAreaElement
    const tool = getByTestId('rightbar-content')
    draft.value = 'pending'
    draft.scrollTop = 97
    draft.focus()
    act(() => { instance.actions.openRightbar(true) })
    expect(document.activeElement).toBe(tool.querySelector('button'))
    resize(480)
    expect(rightOwner()).toEqual({ width: 480, below: false })
    expect(frame.hasAttribute('data-rightbar-fullscreen')).toBe(true)
    resize(1920)
    act(() => { instance.actions.openRightbar(false) })
    expect(frame.querySelector<HTMLElement>('main')?.inert).toBe(false)
    expect(getByTestId('draft')).toBe(draft)
    expect(draft.value).toBe('pending')
    expect(draft.scrollTop).toBe(97)
    expect(getByTestId('rightbar-content')).toBe(tool)
    expect(tracks(frame)).toEqual([360, 613])
  })

  it('eases tracks only across a discrete toggle, never for viewport updates', () => {
    const { frame, instance } = mountFrame()
    expect(frame.dataset.animating).toBeUndefined()
    // Window-driven track updates follow the frame edge instantly.
    resize(1600)
    expect(frame.dataset.animating).toBeUndefined()
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.dataset.animating).toBe('true')
    // Foreign transition ends (e.g. the handle's left) do not settle it...
    act(() => {
      frame.dispatchEvent(Object.assign(new Event('transitionend'), { propertyName: 'left' }))
    })
    expect(frame.dataset.animating).toBe('true')
    // ...the track transition's own end does.
    act(() => {
      frame.dispatchEvent(Object.assign(new Event('transitionend'), { propertyName: 'grid-template-columns' }))
    })
    expect(frame.dataset.animating).toBeUndefined()
  })

  it('lands the responsive auto-collapse instantly, keeping user toggles eased', () => {
    const { frame, instance } = mountFrame()
    // Shrinking across the breakpoint flips the collapse in the same update as
    // the viewport change: no easing, the tracks land with the window edge.
    resize(900)
    expect(frame.dataset.sidebarCollapsed).toBe('true')
    expect(frame.dataset.animating).toBeUndefined()
    // A user toggle at the now-stable viewport still eases.
    act(() => { instance.actions.toggleSidebar() })
    expect(frame.dataset.animating).toBe('true')
  })

  it('settles a toggle by timeout without a transition end', () => {
    vi.useFakeTimers()
    try {
      const { frame, instance } = mountFrame()
      act(() => { instance.actions.toggleSidebar() })
      expect(frame.dataset.animating).toBe('true')
      // Covered or reduced-motion frames fire no transitionend; the timeout settles.
      act(() => { vi.advanceTimersByTime(600) })
      expect(frame.dataset.animating).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('takes and releases the right track at once', () => {
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.openRightbar(false) })
    expect(frame.dataset.animating).toBeUndefined()
    act(() => { instance.actions.openRightbar(true) })
    expect(frame.dataset.animating).toBeUndefined()
    act(() => { instance.actions.closeRightbar() })
    expect(frame.dataset.animating).toBeUndefined()
  })
})

describe('AppFrame pointer resizing', () => {
  it('resizes the right sidebar from the keyboard and restores its default', () => {
    const { frame, instance } = mountFrame()
    act(() => { instance.actions.setRightbar(400); instance.actions.openRightbar(false) })
    const handle = handleFor(frame, 'rightbar')
    expect(handle.getAttribute('role')).toBe('separator')
    fireEvent.keyDown(handle, { key: 'ArrowLeft' })
    expect(instance.getSnapshot().layoutInfo.rightbar).toBe(416)
    fireEvent.keyDown(handleFor(frame, 'rightbar'), { key: 'Home' })
    expect(instance.getSnapshot().layoutInfo.rightbar).toBe(320)
    fireEvent.keyDown(handleFor(frame, 'rightbar'), { key: 'End' })
    expect(instance.getSnapshot().layoutInfo.rightbar).toBe(1200)
    fireEvent.keyDown(handleFor(frame, 'rightbar'), { key: 'Enter' })
    expect(instance.getSnapshot().layoutInfo.rightbar).toBeNull()
  })

  it('resizes the left sidebar from the keyboard within its limits and restores its default', () => {
    const { frame, instance } = mountFrame()
    const handle = handleFor(frame, 'sidebar')
    expect(handle.getAttribute('role')).toBe('separator')
    expect(handle.getAttribute('aria-valuenow')).toBe('284')
    const press = (key: string, shiftKey = false): number => {
      fireEvent.keyDown(handleFor(frame, 'sidebar'), { key, shiftKey })
      return instance.getSnapshot().layoutInfo.sidebar
    }
    expect(press('ArrowRight')).toBe(300)
    expect(press('ArrowLeft', true)).toBe(248)
    expect(press('End')).toBe(420)
    expect(press('Tab')).toBe(420)
    expect(press('Home')).toBe(248)
    expect(press('Enter')).toBe(284)
    act(() => { instance.actions.setSidebar(360) })
    fireEvent.doubleClick(handleFor(frame, 'sidebar'))
    expect(instance.getSnapshot().layoutInfo.sidebar).toBe(284)
  })

  it('updates columns during the gesture and freezes the drag-start width', () => {
    const { frame, instance } = mountFrame()
    const handle = handleFor(frame, 'sidebar')
    pointer(handle, 'pointerdown', 284)
    expect(frame.dataset.dragging).toBe('true')
    pointer(handle, 'pointermove', 356)
    pointer(handle, 'pointermove', 376)
    expect(animationFrames.size).toBe(1)
    act(flushFrames)
    expect(tracks(frame)[0]).toBe(376)
    pointer(handle, 'pointermove', 396)
    act(flushFrames)
    expect(tracks(frame)[0]).toBe(396)
    pointer(handle, 'pointerup', 396)
    expect(instance.getSnapshot().layoutInfo.sidebar).toBe(396)
    expect(frame.dataset.dragging).toBeUndefined()
    expect(handle.hasPointerCapture(1)).toBe(false)
  })

  it('starts a conceded right drag at its actual width, shared by panel and track', () => {
    const { frame, instance, rightOwner } = mountFrame()
    act(() => { instance.actions.setRightbar(720); instance.actions.openRightbar(false) })
    resize(1100)
    const handle = handleFor(frame, 'rightbar')
    expect(rightOwner().width).toBe(420)
    expect(tracks(frame)[1]).toBe(720)
    expect(handle.style.left).toBe('672px')
    drag(handle, 672, 682)
    expect(instance.getSnapshot().layoutInfo.rightbar).toBe(410)
    expect(rightOwner().width).toBe(410)
    expect(tracks(frame)[1]).toBe(410)
    expect(handle.style.left).toBe('682px')
  })

  it('widens to rightbarMax and shrinks to 320px through pointer input', () => {
    frameWidth = 3000
    const { frame, instance, rightOwner } = mountFrame()
    act(() => { instance.actions.toggleSidebar(); instance.actions.openRightbar(false) })
    drag(handleFor(frame, 'rightbar'), 1706, 0)
    expect(rightOwner().width).toBe(1800)
    expect(tracks(frame)[1]).toBe(1800)
    drag(handleFor(frame, 'rightbar'), 1192, 3000)
    expect(rightOwner().width).toBe(320)
    expect(tracks(frame)[1]).toBe(320)
  })

  it('commits the pointerup coordinate and cancels its pending animation frame', () => {
    const { frame, instance } = mountFrame()
    const handle = handleFor(frame, 'sidebar')
    pointer(handle, 'pointerdown', 284)
    pointer(handle, 'pointermove', 356)
    pointer(handle, 'pointerup', 396)
    expect(instance.getSnapshot().layoutInfo.sidebar).toBe(396)
    expect(animationFrames.size).toBe(0)
    act(flushFrames)
    expect(instance.getSnapshot().layoutInfo.sidebar).toBe(396)
  })

  it('ignores uncaptured motion, secondary buttons, and a second pointer', () => {
    const { frame, instance } = mountFrame()
    const handle = handleFor(frame, 'sidebar')
    pointer(handle, 'pointermove', 500, 9)
    pointer(handle, 'pointerup', 500, 9)
    pointer(handle, 'pointercancel', 500, 9)
    pointer(handle, 'pointerdown', 500, 9, 2)
    expect(frame.dataset.dragging).toBeUndefined()
    pointer(handle, 'pointerdown', 284)
    pointer(handle, 'pointerdown', 500, 9)
    pointer(handle, 'pointermove', 500, 9)
    pointer(handle, 'pointerup', 500, 9)
    expect(animationFrames.size).toBe(0)
    expect(instance.getSnapshot().layoutInfo.sidebar).toBe(284)
    pointer(handle, 'pointerup', 300)
    expect(instance.getSnapshot().layoutInfo.sidebar).toBe(300)
  })

  it.each(['pointercancel', 'lostpointercapture'])('ends %s without committing queued motion', (event) => {
    const { frame, instance } = mountFrame()
    const handle = handleFor(frame, 'sidebar')
    pointer(handle, 'pointerdown', 284)
    pointer(handle, 'pointermove', 340)
    if (event === 'lostpointercapture') handle.releasePointerCapture(1)
    pointer(handle, event, 340)
    act(flushFrames)
    expect(instance.getSnapshot().layoutInfo.sidebar).toBe(284)
    expect(animationFrames.size).toBe(0)
    expect(frame.dataset.dragging).toBeUndefined()
    expect(handle.hasPointerCapture(1)).toBe(false)
  })

  it.each(['expand', 'close', 'unmount'])('cancels a pending drag on %s', (change) => {
    const { frame, instance, unmount } = mountFrame()
    act(() => { instance.actions.openRightbar(false) })
    const handle = handleFor(frame, 'rightbar')
    pointer(handle, 'pointerdown', 1089)
    pointer(handle, 'pointermove', 1033)
    act(() => {
      if (change === 'expand') instance.actions.openRightbar(true)
      else if (change === 'close') instance.actions.closeRightbar()
      else unmount()
    })
    const settled = instance.getSnapshot()
    act(flushFrames)
    expect(instance.getSnapshot()).toBe(settled)
    expect(instance.getSnapshot().layoutInfo.rightbar).toBeNull()
    expect(animationFrames.size).toBe(0)
    expect(handle.hasPointerCapture(1)).toBe(false)
    if (change !== 'unmount') expect(frame.dataset.dragging).toBeUndefined()
  })
})

describe('AppFrame frame measurement lifecycle', () => {
  it('leaves chrome geometry untouched while a page updates its rows', async () => {
    const { frame } = mountFrame(undefined, undefined, <>
      <div data-sidebar-right-chrome="" />
      <div data-row-stream="" />
    </>)
    const chrome = frame.querySelector<HTMLElement>('[data-sidebar-right-chrome]')!
    const rows = frame.querySelector<HTMLElement>('[data-row-stream]')!
    const rect = chrome.getBoundingClientRect()
    const measure = vi.fn(() => rect)
    replaceProperty(chrome, 'getBoundingClientRect', measure)
    for (let batch = 0; batch < 100; batch += 1) {
      await act(async () => { rows.append(document.createElement('div')) })
      act(flushFrames)
    }
    expect(rows.childElementCount).toBe(100)
    expect(measure).not.toHaveBeenCalled()
    expect(animationFrames.size).toBe(0)
  })

  it('measures inserted chrome once per frame and releases removed chrome', async () => {
    const { frame, unmount } = mountFrame()
    const host = frame.querySelector<HTMLElement>('[data-testid="main-content"]')!
    const chrome = document.createElement('div')
    chrome.dataset.sidebarRightChrome = ''
    const rect = chrome.getBoundingClientRect()
    const measure = vi.fn(() => rect)
    replaceProperty(chrome, 'getBoundingClientRect', measure)
    await act(async () => { host.append(chrome) })
    expect(measure).not.toHaveBeenCalled()
    expect(animationFrames.size).toBe(1)
    act(flushFrames)
    expect(measure).toHaveBeenCalledTimes(1)
    expect(frame.style.getPropertyValue('--dsw-right-chrome-measured')).toBe('1920px')
    await act(async () => { chrome.remove() })
    act(flushFrames)
    expect(frame.style.getPropertyValue('--dsw-right-chrome-measured')).toBe('')
    await act(async () => { host.append(chrome) })
    expect(animationFrames.size).toBe(1)
    unmount()
    expect(animationFrames.size).toBe(0)
  })

  it('publishes the height of the notices, so that controls over the page bar move down with it', () => {
    connection = 'disconnected'
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
      .mockImplementation(function (this: HTMLElement) { return this.querySelector('[role="status"]') === null ? 0 : 30 })
    const { frame, rerenderFrame } = mountFrame()
    expect(frame.style.getPropertyValue('--dsw-frame-notice-height')).toBe('30px')
    connection = 'connected'
    rerenderFrame()
    act(() => { observers.at(-1)!.fire() })
    act(flushFrames)
    expect(frame.style.getPropertyValue('--dsw-frame-notice-height')).toBe('')
    height.mockRestore()
  })

  it('coalesces observer reports and publishes the latest frame measurement', () => {
    const { instance } = mountFrame()
    const observer = observers.at(-1)!
    act(() => {
      frameWidth = 900
      observer.fire()
      frameWidth = 1200
      observer.fire()
    })
    expect(animationFrames.size).toBe(1)
    expect(instance.getSnapshot().layoutInfo.viewportWidth).toBe(1920)
    act(flushFrames)
    expect(instance.getSnapshot().layoutInfo.viewportWidth).toBe(1200)
    expect(instance.getSnapshot().layoutInfo.rightbar).toBeNull()
  })

  it('retains the last positive measurement while the frame is hidden', () => {
    const { instance } = mountFrame()
    resize(0)
    expect(instance.getSnapshot().layoutInfo.viewportWidth).toBe(1920)
  })

  it('disconnects the observer and prevents queued or late reports after unmount', () => {
    const { instance, unmount } = mountFrame()
    const observer = observers.at(-1)!
    frameWidth = 800
    act(() => { observer.fire() })
    expect(animationFrames.size).toBe(1)
    unmount()
    expect(observer.disconnected).toBe(true)
    expect(animationFrames.size).toBe(0)
    act(() => { observer.fire(); flushFrames() })
    expect(instance.getSnapshot().layoutInfo.viewportWidth).toBe(1920)
    expect(animationFrames.size).toBe(0)
  })
})

it('seats the top-bar actions in the breadcrumb row, and in an empty top bar for a page without a path', () => {
  const mounted = mountFrame()
  // Conversation owns its own Row-1 header so no empty top bar renders above it.
  expect(mounted.container.querySelector('[data-shell-trail-actions]')).toBeNull()
  act(() => { mounted.instance.actions.selectPanel('work' as MainPanelId) })
  const empty = mounted.container.querySelector('[data-shell-trail-actions]')
  expect(empty?.parentElement?.tagName).toBe('DIV')
  expect(empty?.querySelector('[data-testid="shell.topbar-content"]')).toBeTruthy()
  const path = createSnapshotStore<readonly Crumb[]>([{ id: 'work', label: 'Projects' }])
  act(() => { mounted.breadcrumbs.register('work' as MainPanelId, path) })
  const bar = mounted.getByRole('navigation', { name: 'breadcrumbs.label' })
  expect(bar.querySelector('[data-shell-trail-actions]')).toBeTruthy()
})

it('keeps the top-bar actions beside a history trail', () => {
  const trail = new NavigationTrail()
  trail.visit({ id: 'panel:work', label: 'History', restore: vi.fn() })
  trail.visit({ id: 'project:review', label: 'Review', restore: vi.fn() })
  const mounted = mountFrame(frameWidth, trail)
  act(() => { mounted.instance.actions.selectPanel('work' as MainPanelId) })
  expect(mounted.getByRole('navigation', { name: 'trail.label' }).querySelector('[data-shell-trail-actions]')).toBeTruthy()
})

it('syncs LabCopyContext to the active locale and hosts the shared Lab toast stack', () => {
  vi.useFakeTimers()
  try {
    const onUndo = vi.fn()
    function LabConsumer() {
      const copy = kit.useLabCopy()
      const push = kit.useLabToast()
      return (
        <div>
          <span data-testid="lab-close-copy">{copy.close}</span>
          <button type="button" onClick={() => { push({ v: 'success', title: 'Saved item', desc: 'Details', action: 'Undo', onAction: onUndo }) }}>Push success</button>
          <button type="button" onClick={() => { push({ v: 'error', title: 'Failed item' }) }}>Push error</button>
          <button type="button" onClick={() => { push({ v: 'warning', title: 'Warn item' }) }}>Push warning</button>
          <button type="button" onClick={() => { push({ v: 'info', title: 'Info item' }) }}>Push info</button>
          <button type="button" onClick={() => { push({ v: 'loading', title: 'Loading item' }) }}>Push loading</button>
        </div>
      )
    }
    const mounted = mountFrame(frameWidth, undefined, <LabConsumer />)
    expect(mounted.getByTestId('lab-close-copy').textContent).toBe(kit.en.close)
    act(() => { mounted.localeStore.set({ active: 'zh' }) })
    expect(mounted.getByTestId('lab-close-copy').textContent).toBe(kit.zh.close)
    act(() => { mounted.localeStore.set({ active: 'en' }) })

    fireEvent.click(mounted.getByRole('button', { name: 'Push success' }))
    expect(mounted.getByRole('status').textContent).toContain('Saved item')
    expect(mounted.getByRole('status').textContent).toContain('Details')
    fireEvent.click(mounted.getByRole('button', { name: 'Undo' }))
    expect(onUndo).toHaveBeenCalledOnce()
    expect(mounted.queryByRole('status')).toBeNull()

    fireEvent.click(mounted.getByRole('button', { name: 'Push warning' }))
    expect(mounted.getByRole('status').textContent).toContain('Warn item')
    act(() => { vi.advanceTimersByTime(4000) })
    expect(mounted.queryByRole('status')).toBeNull()

    fireEvent.click(mounted.getByRole('button', { name: 'Push info' }))
    fireEvent.click(mounted.getByRole('button', { name: 'Push loading' }))
    fireEvent.click(mounted.getByRole('button', { name: 'Push error' }))
    expect(mounted.getByRole('alert').textContent).toContain('Failed item')
    const closeButtons = mounted.getAllByRole('button', { name: kit.en.dismissToast })
    fireEvent.click(closeButtons.at(-1)!)
    expect(mounted.queryByRole('alert')).toBeNull()

    const swipeWrapper = mounted.getAllByRole('status').at(-1)!.parentElement!
    fireEvent.pointerDown(swipeWrapper, { pointerId: 1, clientX: 0 })
    fireEvent.pointerMove(swipeWrapper, { pointerId: 1, clientX: 120 })
    fireEvent.pointerUp(swipeWrapper, { pointerId: 1, clientX: 120 })
    act(() => { vi.advanceTimersByTime(200) })
    expect(mounted.getAllByRole('status')).toHaveLength(1)

    mounted.unmount()
  } finally {
    vi.useRealTimers()
  }
})

it('renders the shell.ambient chrome slot inside the center column and keeps it stable across panel switches', () => {
  const mounted = mountFrame()
  const ambientSeat = mounted.container.querySelector('[data-shell-ambient]')
  expect(ambientSeat).not.toBeNull()
  expect(within(ambientSeat as HTMLElement).getByTestId('shell.ambient-content')).toBeTruthy()
  const initialCalls = mounted.slotCalls.filter(call => call.key === 'shell.ambient').length
  expect(initialCalls).toBeGreaterThan(0)

  act(() => { mounted.instance.actions.selectPanel('home' as MainPanelId) })
  act(() => { mounted.instance.actions.selectPanel('comms-inbox' as MainPanelId) })
  const callsAfterSwitch = mounted.slotCalls.filter(call => call.key === 'shell.ambient').length
  expect(callsAfterSwitch).toBe(initialCalls)
  mounted.unmount()
})

it('suppresses HierarchyBar on ownHeader panels and mounts shell.topbar inside barControls', () => {
  const mounted = mountFrame()
  act(() => { mounted.instance.actions.selectPanel('home' as MainPanelId) })
  expect(mounted.container.querySelector('[data-shell-bar-controls]')).toBeNull()
  act(() => { mounted.instance.actions.selectPanel('comms-inbox' as MainPanelId) })
  expect(mounted.container.querySelector('[data-shell-bar-controls]')).not.toBeNull()
  expect(mounted.container.querySelector('[aria-label="breadcrumbs.label"]')).toBeNull()
  mounted.unmount()
})
