// @vitest-environment jsdom
/** Sidebar presentation and tab subscriptions through the production slot renderer. */
import type { Context } from '@moonweaveai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent } from '@testing-library/react'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { SlotTestRuntime, type SlotView } from '@moonweaveai/orsus-client-test-runtime'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { ShortcutCatalogEntry, ShortcutCommandId } from '@moonweaveai/orsus-client-shortcuts/client'
import type { PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import { RightPanelCoordinator } from '@moonweaveai/orsus-client-ui-layout/src/client/right-panel.ts'
import { Menu } from '@moonweaveai/orsus-client-ui-primitives'
import type { PaneId, SplitId, TabId } from '@moonweaveai/orsus-client-ui-dockkit'
import { dockPaneIds, getPane } from '@moonweaveai/orsus-client-ui-dockkit'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { apply, inject } from '../src/client/index.ts'
import { intentsFor } from '../src/client/shell/SidebarRight.tsx'
import { registerSidebarShortcuts } from '../src/client/shortcuts.ts'
import { ShortcutRegistry } from '@moonweaveai/orsus-client-shortcuts/src/client/registry.ts'
import type { SidebarRightTabInfo, SidebarRightTabMenuOwnerProps } from '../src/client/contract/slots.ts'
import type { createSidebarRightStore } from '../src/client/stores.ts'

declare module '../src/client/contract/params.ts' {
  interface SidebarRightResourceParamsMap {
    test: { line?: number; x?: number }
  }
}

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface SlotMap {
    /** A Conversation-column stand-in rendered before the seat, opening a resource as soon as a seat is mounted. */
    'sidebar-right.test.opener': { kind: 'single'; scope: 'session'; owner: { armed: boolean } }
  }
}

const SESSION = 's-test' as SessionId
const OTHER = 's-other' as SessionId
const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  try {
    for (const runtime of runtimes.splice(0)) await runtime.dispose()
  } finally {
    vi.restoreAllMocks()
  }
})

async function mountSeat({ below = false, entryCount = 0, opener = false, keepMounted = false } = {}) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const frame = { openRightbar: vi.fn(), closeRightbar: vi.fn(), panelInfo: runtime.panelInfo }
  const pin = vi.fn<(address: string, signal: AbortSignal) => void>()
  runtime.ctx.provide('layout', frame as never)
  runtime.ctx.provide('rightPanel', new RightPanelCoordinator())
  runtime.ctx.provide('resources', { pin } as never)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  const catalog = createSnapshotStore<readonly ShortcutCatalogEntry[]>([])
  const releaseWindow = vi.fn()
  const attachWindow = vi.fn(() => releaseWindow)
  runtime.ctx.provide('shortcuts', { register: () => () => {}, attachWindow, catalog } as never)
  runtime.slots.installLocale(locale)
  // Resource-tab cases leave the assistant Conversation body unmounted.
  runtime.ctx.provide('conversation', {})
  runtime.ctx.provide('uiConversation', {})
  const hierarchy = createSnapshotStore<ReturnType<Context['uiWorkspace']['sessionHierarchy']['getSnapshot']>>({
    pending: false, error: null, paths: new Map(), hidden: new Set(), executions: new Set(),
  })
  runtime.ctx.provide('uiWorkspace', { sessionHierarchy: hierarchy })
  await runtime.declare({
    'sidebar-right.test.opener': { kind: 'single', scope: 'session' },
    'rightbar': { kind: 'single', scope: 'root' },
    'conversation.session.header.corner': { kind: 'single', scope: 'session' },
  })
  await runtime.sessions.add({ id: SESSION })
  let reference = runtime.sessions.retainFor(runtime.ctx, SESSION, { source: 'mainView' })
  const feature = await runtime.mount({ inject: [...inject], apply })
  // The frame mounts the Conversation column before the right column, so a
  // Conversation component's mount effect runs before the seat's. The opener
  // stands in for one that opens a resource as soon as a seat is mounted — it
  // reads `mounted` the way a slot component reads its bound hook — and shows
  // only while the Conversation is selected, as the main panel does.
  const opened: string[] = []
  function OpenerMount() {
    const { mounted } = runtime.ctx.sidebarRight
    const seat = useSyncExternalStore(listener => mounted.subscribe(listener), () => mounted.getSnapshot())
    useEffect(() => {
      if (seat === undefined) return
      const address = `orsus-resource://file/session/s-test/arrival-${opened.length + 1}.txt`
      runtime.ctx.sidebarRight.openResource(address)
      opened.push(address)
    }, [seat])
    return null
  }
  function Opener({ usePanelInfo, armed }: PropsRuntime<'sidebar-right.test.opener'>) {
    const visible = usePanelInfo(info => info.activePanelId === null)
    return armed && visible ? <OpenerMount /> : null
  }
  let arm = (_armed: boolean): void => { throw new Error('mountSeat({ opener: true }) renders the opener') }
  let openerView: SlotView<'sidebar-right.test.opener'> | undefined
  if (opener) {
    await act(async () => { runtime.slots.register({ name: 'sidebar-right.test.opener' }, Opener) })
    const view = runtime.renderSlot('sidebar-right.test.opener', { armed: false }, { session: reference })
    openerView = view
    arm = (armed) => { view.update({ armed }) }
  }
  const bodies = new Map<string, SidebarRightTabInfo>()
  const titles = new Map<string, SidebarRightTabInfo>()
  const hooks = new Map<string, PropsRuntime<'sidebar.right.pane.tab'>['useTabInfo']>()
  let mounts = 0
  function Body(props: PropsRuntime<'sidebar.right.pane.tab'>) {
    const info = props.useTabInfo()
    const [instance] = useState(() => ++mounts)
    bodies.set(info.tab.id, info)
    hooks.set(info.tab.id, props.useTabInfo)
    expect(['tabInfo', 'tab', 'paneId', 'visible', 'navigation', 'signal', 'tabActions'].filter(key => key in props)).toEqual([])
    return <span data-tab-body={info.tab.id} data-instance={instance} data-revision={info.tab.navigation.revision} />
  }
  function Title({ useTabInfo }: PropsRuntime<'sidebar.right.pane.tab.title'>) {
    const info = useTabInfo()
    titles.set(info.tab.id, info)
    return <span data-tab-title={info.tab.id}>{info.tab.title}</span>
  }
  await act(async () => {
    runtime.ctx.sidebarRightTabs.register({
      id: 'test/text', kind: 'text', priority: 'builtin', patterns: ['orsus-resource://file/**'],
      title: address => address.slice(address.lastIndexOf('/') + 1),
      keepMounted,
      guide: Array.from({ length: entryCount }, (_, order) => ({ id: String(order), order, title: () => 'Test', description: () => 'Test page' })),
    })
    runtime.slots.register({ name: 'sidebar.right.pane.tab', key: 'test/text' }, Body)
    runtime.slots.register({ name: 'sidebar.right.pane.tab.title', key: 'test/text' }, Title)
  })
  const view = runtime.renderSlot('rightbar', { width: 420, below })
  const registerPage = (kind: string, multiple = false): void => {
    runtime.ctx.sidebarRightTabs.register({ id: `test/${kind}`, kind, multiple, title: () => kind })
    runtime.slots.register({ name: 'sidebar.right.pane.tab', key: `test/${kind}` }, Body)
  }
  const instance = runtime.storeOf('rightbar.session', reference) as ReturnType<ReturnType<typeof createSidebarRightStore>['create']>
  const controller = runtime.ctx.sidebarRight
  const layout = () => instance.getSnapshot().bySession[SESSION]!.layout
  const open = (name = 'a.txt', options?: Parameters<typeof controller.openResource>[1]) => {
    act(() => { controller.openResource(`orsus-resource://file/session/s-test/${name}`, options) })
    return controller.active()!
  }
  const selectSession = (id: SessionId): void => {
    const next = runtime.sessions.retainFor(runtime.ctx, id, { source: 'mainView' })
    reference.release()
    reference = next
  }
  return {
    attachWindow, releaseWindow,
    runtime, feature, controller, instance, actions: instance.actions, layout,
    open, selectSession, frame, pin, bodies, titles, hooks, view, arm, opened, registerPage, catalog,
    openerView: () => openerView!,
  }
}

it('keeps duplicate Session Tabs independent and preserves a body through docking and float focus', async () => {
  const h = await mountSeat()
  await act(async () => {
    h.runtime.ctx.sidebarRightTabs.register({ id: 'test/shared', kind: 'shared', keepMounted: true, title: () => 'Shared' })
    h.runtime.slots.register({ name: 'sidebar.right.pane.tab', key: 'test/shared' }, () => <input data-page-input />)
  })
  act(() => { h.controller.openTab('shared') })
  const tab = h.controller.active()!
  const body = document.querySelector<HTMLInputElement>('[data-page-input]')!
  const cell = body.closest('[data-dockkit-host]')
  const close = vi.fn()
  h.runtime.ctx.effect(() => h.controller.registerCloseHandler('shared', close))
  act(() => { h.controller.openTab('shared', { replaceTab: tab.id, revealIfOpened: false }) })
  expect(close).not.toHaveBeenCalled()
  let otherPane: PaneId | undefined
  act(() => { otherPane = h.controller.split() })
  fireEvent.click(body)
  expect(h.controller.active()?.id).toBe(tab.id)
  expect(otherPane).toBeDefined()
  act(() => { h.controller.openTab('shared', { paneId: otherPane!, revealIfOpened: false, preferNewPane: true }) })
  expect(h.controller.tabsIn(SESSION).filter(tab => tab.kind === 'shared')).toHaveLength(2)
  const duplicate = h.controller.active()!
  expect(duplicate.id).not.toBe(tab.id)
  expect(document.querySelectorAll('[data-page-input]')).toHaveLength(2)
  act(() => { h.controller.close(duplicate.id) })
  act(() => { h.controller.float(tab.id) })
  expect(document.querySelector('[data-page-input]')).toBe(body)
  expect(body.closest('[data-dockkit-host]')).toBe(cell)
  const floating = h.controller.focusedTarget(body)!
  expect(floating.host).toBe('float')
  act(() => { h.actions.setExpanded(SESSION, false) })
  expect(body.closest('[hidden]')).toBeNull()
  expect(body.closest('[aria-hidden="true"]')).toBeNull()
  act(() => { body.focus() })
  expect(h.controller.focusedTarget()?.tabId).toBe(tab.id)
  act(() => { h.controller.dock(floating.paneId) })
  expect(document.querySelector('[data-page-input]')).toBe(body)
  expect(body.closest('[aria-hidden="true"]')).not.toBeNull()
  act(() => { h.controller.toggleExpanded() })
  expect(body.closest('[data-dockkit-host]')).toBe(cell)
})

it('retains a collapsed Session Tab and remounts an unretained hidden body', async () => {
  const h = await mountSeat()
  let latest: SidebarRightTabInfo | undefined
  function Body(props: PropsRuntime<'sidebar.right.pane.tab'>) {
    latest = props.useTabInfo()
    return <input data-retention-parity />
  }
  await act(async () => {
    h.runtime.ctx.sidebarRightTabs.register({ id: 'test/retention', kind: 'retention', title: () => 'Retention' })
    h.runtime.slots.register({ name: 'sidebar.right.pane.tab', key: 'test/retention' }, Body)
  })
  act(() => { h.controller.openTab('retention') })
  const tab = h.controller.active()!
  const body = document.querySelector('[data-retention-parity]')!
  const signal = latest!.tab.signal
  act(() => { h.controller.toggleExpanded() })
  expect(body.isConnected).toBe(true)
  expect(latest!.sidebar.expanded).toBe(false)
  expect(latest!.tab.visible).toBe(false)
  act(() => { h.controller.toggleExpanded() })
  expect(document.querySelector('[data-retention-parity]')).toBe(body)
  act(() => { h.controller.openTab('guide') })
  expect(body.isConnected).toBe(false)
  expect(signal.aborted).toBe(false)
  act(() => { h.controller.focus(tab.id) })
  expect(document.querySelector('[data-retention-parity]')).not.toBe(body)
  expect(latest!.tab.signal).toBe(signal)
})

it('rebinds a restored Session Tab lifetime even when close and undo share one render', async () => {
  const h = await mountSeat()
  let lifetime: AbortSignal | undefined
  function Body(props: PropsRuntime<'sidebar.right.pane.tab'>) {
    lifetime = props.useTabInfo().tab.signal
    const [count, setCount] = useState(0)
    return <button data-restored-tab onClick={() => { setCount(value => value + 1) }}>{count}</button>
  }
  await act(async () => {
    h.runtime.ctx.sidebarRightTabs.register({ id: 'test/restored', kind: 'restored', keepMounted: true, title: () => 'Restored' })
    h.runtime.slots.register({ name: 'sidebar.right.pane.tab', key: 'test/restored' }, Body)
  })
  act(() => { h.controller.openTab('restored') })
  const tab = h.controller.active()!
  const original = document.querySelector('[data-restored-tab]')!
  const before = lifetime!
  fireEvent.click(original)
  act(() => { h.controller.close(tab.id); h.controller._undo() })
  expect(h.controller.active()?.id).toBe(tab.id)
  expect(before.aborted).toBe(true)
  expect(lifetime).not.toBe(before)
  expect(document.querySelector('[data-restored-tab]')).not.toBe(original)
  expect(original.isConnected).toBe(false)
  expect(document.querySelector('[data-restored-tab]')?.textContent).toBe('0')
})

function element(container: HTMLElement, selector: string): HTMLElement {
  const node = container.querySelector<HTMLElement>(selector)
  if (node === null) throw new Error(`expected ${selector}`)
  return node
}

describe('RightbarSeat tab context seat', () => {
  it('draws a kind-keyed context line above matching bodies and nothing for other kinds', async () => {
    const h = await mountSeat()
    function Context({ useTabInfo }: PropsRuntime<'sidebar.right.pane.tab.context'>) {
      return <span data-context-line={useTabInfo().tab.kind} />
    }
    await act(async () => {
      h.registerPage('shell')
      h.registerPage('plain')
      h.runtime.slots.register({ name: 'sidebar.right.pane.tab.context', key: 'shell' }, Context)
    })
    act(() => { h.controller.openTab('shell') })
    const body = document.querySelector('[data-tab-body]')!
    const wrapper = body.closest('div[data-sidebar-right-tab]')!
    expect(wrapper.firstElementChild?.querySelector('[data-context-line]')?.getAttribute('data-context-line')).toBe('shell')
    expect(wrapper.lastElementChild?.contains(body)).toBe(true)
    act(() => { h.controller.openTab('plain') })
    const plain = document.querySelector(`div[data-sidebar-right-tab="${h.controller.active()!.id}"]`)
    expect(plain?.querySelector('[data-tab-body]')).not.toBeNull()
    expect(plain?.querySelector('[data-context-line]')).toBeNull()
  })
})

describe('RightbarSeat presentation', () => {
  it('keeps a background retained body through standard-source registration and removal', async () => {
    const h = await mountSeat({ keepMounted: true })
    const tab = h.open('retained.txt')
    const body = element(h.view.container, `[data-tab-body="${tab.id}"]`)
    await act(async () => { await h.runtime.sessions.add({ id: OTHER }) })
    act(() => { h.selectSession(OTHER) })
    expect(body.isConnected).toBe(true)
    let withdraw = () => {}
    act(() => {
      withdraw = h.runtime.ctx.uiSession.provide({
        props: ['sidebarRetentionProbe'],
        resolve: () => ({ props: { sidebarRetentionProbe: true } }),
      })
    })
    expect(element(h.view.container, `[data-tab-body="${tab.id}"]`)).toBe(body)
    act(withdraw)
    expect(element(h.view.container, `[data-tab-body="${tab.id}"]`)).toBe(body)
    act(() => { h.selectSession(SESSION) })
    expect(element(h.view.container, `[data-tab-body="${tab.id}"]`)).toBe(body)
    expect(h.bodies.get(tab.id)?.tab.signal.aborted).toBe(false)
  })

  it('releases the departing editable selection while retaining its draft', async () => {
    const h = await mountSeat()
    act(() => { h.registerPage('files') })
    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    editor.tabIndex = 0
    editor.textContent = 'unsent draft'
    // jsdom does not implement the browser's inherited contenteditable flag.
    Object.defineProperty(editor, 'isContentEditable', { value: true })
    h.view.container.append(editor)
    editor.focus()
    const selection = document.getSelection()!
    selection.selectAllChildren(editor)
    selection.collapseToEnd()
    act(() => { h.controller.openTabFromTarget('files', h.controller.commandTarget()!) })
    expect(document.activeElement?.hasAttribute('data-dockkit-pane')).toBe(true)
    expect(editor.contains(selection.anchorNode)).toBe(false)
    expect(editor.textContent).toBe('unsent draft')
  })

  it.each(['macos', 'windows'] as const)('keeps %s close commands on newly opened, revealed and replaced pages', async (platform) => {
    const h = await mountSeat()
    act(() => { h.registerPage('browser', true); h.registerPage('files'); h.registerPage('terminal', true) })
    const registry = new ShortcutRegistry('desktop', platform)
    const closeWindow = vi.fn()
    h.runtime.ctx.effect(() => registerSidebarShortcuts({ register: command => registry.register(command),
      runtime: 'desktop' }, h.controller, h.runtime.ctx.locale.bind('sidebarRight'), closeWindow))
    const focusedPane = () => document.activeElement?.getAttribute('data-dockkit-pane')
      ?? document.activeElement?.getAttribute('data-dockkit-float')
    const close = (): void => {
      act(() => { registry.dispatch({ code: 'KeyW', meta: platform === 'macos', control: platform === 'windows',
        alt: false, shift: false, repeat: false, composing: false, defaultPrevented: false },
      { target: document.activeElement, region: 'page', modal: null }, vi.fn()) })
    }
    const composer = document.createElement('textarea')
    h.view.container.append(composer)
    composer.focus()
    act(() => { h.controller.openToolWithFocus('browser', false) })
    expect(h.controller.active()?.kind).toBe('browser')
    expect(focusedPane()).toBe(h.layout().activePaneId)
    close()
    composer.focus()
    act(() => { h.controller.toggleExpanded() })
    expect(focusedPane()).toBe(h.layout().activePaneId)
    close()
    expect(h.layout().expanded).toBe(false)
    expect(closeWindow).not.toHaveBeenCalled()
    act(() => { h.controller.toggleExpanded() })
    act(() => { h.controller.openTabFromTarget('browser', h.controller.commandTarget()!) })
    expect(Object.values(h.layout().tabs).map(tab => tab.kind)).toEqual(['browser'])
    expect(focusedPane()).toBe(h.layout().activePaneId)
    const input = document.createElement('input')
    element(h.view.container, '[data-tab-body]').append(input)
    input.focus()
    act(() => { h.controller.openTabFromTarget('browser', h.controller.commandTarget()!) })
    expect(input.isConnected).toBe(false)
    expect(focusedPane()).toBe(h.layout().activePaneId)
    close()
    expect(Object.values(h.layout().tabs).map(tab => tab.kind)).toEqual(['browser'])
    act(() => { h.controller.openTabFromTarget('files', h.controller.commandTarget()!) })
    const files = h.controller.active()!
    act(() => { h.controller.openTabFromTarget('browser', h.controller.commandTarget()!) })
    act(() => { h.controller.openTabFromTarget('files', h.controller.commandTarget()!) })
    expect(h.controller.active()?.id).toBe(files.id)
    expect(focusedPane()).toBe(h.layout().activePaneId)
    act(() => { h.controller.float(files.id) })
    const float = document.querySelector<HTMLElement>('[data-dockkit-float]')!
    float.focus()
    act(() => { h.controller.openTabFromTarget('files', h.controller.commandTarget()!) })
    expect(focusedPane()).toBe(float.dataset.dockkitFloat)
    act(() => { h.controller.openTabFromTarget('terminal', h.controller.commandTarget()!) })
    expect(document.activeElement?.hasAttribute('data-dockkit-pane')).toBe(true)
    expect(h.controller.active()?.kind).toBe('terminal')
    close()
    expect(h.layout().tabs[files.id]).toBeDefined()
    expect(closeWindow).not.toHaveBeenCalled()
    const outside = document.createElement('input')
    h.view.container.append(outside)
    outside.focus()
    close()
    expect(closeWindow).toHaveBeenCalledOnce()
    // Inside a tab's own window the command closes that window and nothing in the panel.
    const own = document.body.appendChild(document.createElement('iframe'))
    const closeOwn = vi.spyOn(own.contentWindow!, 'close').mockImplementation(() => {})
    const tabs = Object.keys(h.layout().tabs)
    act(() => {
      registry.dispatch({ code: 'KeyW', meta: platform === 'macos', control: platform === 'windows',
        alt: false, shift: false, repeat: false, composing: false, defaultPrevented: false },
      { target: own.contentDocument!.body, region: 'page', modal: null }, vi.fn())
    })
    expect(closeOwn).toHaveBeenCalledOnce()
    expect(Object.keys(h.layout().tabs)).toEqual(tabs)
    expect(closeWindow).toHaveBeenCalledOnce()
    own.remove()
  })

  it('focuses the new pane after splitting replaces the focused pane DOM', async () => {
    const h = await mountSeat()
    h.open()
    element(h.view.container, '[data-dockkit-tab]').focus()
    let created: PaneId | undefined
    act(() => { created = h.controller.split() })
    expect(document.activeElement?.getAttribute('data-dockkit-pane')).toBe(created)
  })

  it('focuses the dock on expansion while leaving floating focus alone on collapse', async () => {
    const h = await mountSeat()
    const tab = h.open()
    act(() => { h.controller.float(tab.id) })
    const floating = element(h.view.container, '[data-dockkit-float]')
    floating.focus()
    act(() => { h.controller.toggleExpanded() })
    expect(document.activeElement).toBe(floating)
    act(() => { h.controller.toggleExpanded() })
    expect(document.activeElement?.getAttribute('data-dockkit-pane')).toBe(dockPaneIds(h.layout())[0])
  })

  it('retains the focused page when its body moves between docked and floating panes', async () => {
    const h = await mountSeat()
    const tab = h.open()
    const input = document.createElement('input')
    document.querySelector<HTMLElement>('[data-tab-body]')!.append(input)
    input.focus()
    await act(async () => { h.controller.float(tab.id) })
    expect(document.activeElement).toBe(input)
    const paneId = input.closest<HTMLElement>('[data-dockkit-float]')?.dataset.dockkitFloat as PaneId | undefined
    expect(paneId).toBeDefined()
    await act(async () => { h.controller.dock(paneId!) })
    expect(document.activeElement).toBe(input)
    expect(input.closest<HTMLElement>('[data-dockkit-pane]')?.dataset.dockkitPane).toBe(h.layout().activePaneId)
  })

  it('hides the workspace right sidebar on global main panels and restores its state on return', async () => {
    const h = await mountSeat()
    h.open('retained.txt')
    const retained = h.layout()
    act(() => { h.runtime.panelInfo.set({ activePanelId: 'other-panel' as MainPanelId }) })
    expect(element(h.view.container, '[data-sidebar-right-session]').hidden).toBe(true)
    expect(h.frame.closeRightbar).toHaveBeenCalled()
    expect(h.layout()).toBe(retained)
    act(() => { h.runtime.panelInfo.set({ activePanelId: null }) })
    expect(element(h.view.container, '[data-sidebar-right-session]').hidden).toBe(false)
    expect(h.view.container.querySelector('[data-sidebar-right-panel]')).not.toBeNull()
    expect(h.frame.openRightbar).toHaveBeenLastCalledWith(false)
    expect(h.layout()).toBe(retained)
  })

  it('unmounts on-screen Session on global panel navigation and restores it immediately on return', async () => {
    const h = await mountSeat({ opener: true })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(h.controller.mounted.getSnapshot()).toBe(SESSION)
    // Armed while the Session is already on screen: the ordinary case.
    act(() => { h.arm(true) })
    expect(h.opened).toHaveLength(1)
    expect(Object.values(h.layout().tabs).map(tab => tab.contentId)).toEqual(h.opened)
    // Switching to a non-workspace panel hides the workspace right sidebar.
    act(() => { h.runtime.panelInfo.set({ activePanelId: 'other-panel' as MainPanelId }) })
    expect(element(h.view.container, '[data-sidebar-right-session]').hidden).toBe(true)
    expect(h.controller.mounted.getSnapshot()).toBeUndefined()
    // Returning to Conversation restores the Session and lets the opener act in the same commit.
    act(() => { h.runtime.panelInfo.set({ activePanelId: null }) })
    expect(h.controller.mounted.getSnapshot()).toBe(SESSION)
    expect(h.opened).toHaveLength(2)
    expect(Object.values(h.layout().tabs).map(tab => tab.contentId)).toEqual(h.opened)
    expect(h.controller.active()?.contentId).toBe(h.opened[1])
    expect(errors.mock.calls.map(call => String(call[0])).filter(text => text.includes('slot entry crashed'))).toEqual([])
    expect(document.querySelector('[data-slot-error]')).toBeNull()
  })

  it('keeps the on-screen Session through its own store commits', async () => {
    const h = await mountSeat({ opener: true })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const published: (SessionId | undefined)[] = []
    const stop = h.controller.mounted.subscribe(() => { published.push(h.controller.mounted.getSnapshot()) })
    try {
      // The opener mounts in the commit that also carries a store commit of the
      // seat, and its effect runs before the seat's own effects.
      act(() => {
        h.actions.toggleExpanded(SESSION)
        h.arm(true)
      })
      expect(published).toEqual([])
      expect(h.opened).toHaveLength(1)
      expect(Object.values(h.layout().tabs).map(tab => tab.contentId)).toContain(h.opened[0])
      expect(errors.mock.calls.map(call => String(call[0])).filter(text => text.includes('slot entry crashed'))).toEqual([])
    } finally { stop() }
  })

  it('names the arriving Session before a Conversation opener acts in the commit that switches Sessions', async () => {
    const h = await mountSeat({ opener: true })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    // The opener holds its own reference, as the Conversation does for its Session.
    const conversation = h.runtime.sessions.retainFor(h.runtime.ctx, SESSION)
    act(() => { h.openerView().update({ armed: false }, { session: conversation }) })
    await act(async () => { await h.runtime.sessions.add({ id: OTHER }) })
    await act(async () => { h.selectSession(OTHER) })
    expect(h.controller.mounted.getSnapshot()).toBe(OTHER)
    // Switching back swaps the seats in the commit that mounts the opener: the
    // departing seat leaves, and the arriving one renders after the opener.
    await act(async () => {
      h.selectSession(SESSION)
      h.openerView().update({ armed: true }, { session: conversation })
    })
    expect(h.controller.mounted.getSnapshot()).toBe(SESSION)
    expect(h.opened).toHaveLength(1)
    expect(Object.values(h.layout().tabs).map(tab => tab.contentId)).toContain(h.opened[0])
    expect(errors.mock.calls.map(call => String(call[0])).filter(text => text.includes('slot entry crashed'))).toEqual([])
    conversation.release()
  })

  it.each([0, 1, 2])('selects the default from %i guide entries and closes with its last tab', async (entryCount) => {
    const h = await mountSeat({ entryCount })
    act(() => { h.controller.toggleExpanded() })
    const initial = Object.values(h.layout().tabs)[0]!
    expect(initial.kind).toBe(entryCount === 1 ? 'text' : 'guide')
    fireEvent.click(element(h.view.container, `[data-dockkit-tab-close="${initial.id}"]`))
    expect(h.layout().expanded).toBe(false)
    // The close leaves the layout empty; the next expansion reseeds.
    expect(Object.keys(h.layout().tabs)).toHaveLength(0)
    act(() => { h.controller.toggleExpanded() })
    const reseeded = Object.values(h.layout().tabs)[0]!
    expect(reseeded.kind).toBe(initial.kind)
    expect(reseeded.id).not.toBe(initial.id)
    if (entryCount !== 1) return
    fireEvent.click(element(h.view.container, '[data-dockkit-add-tab]'))
    fireEvent.click(element(document.body, '[data-sidebar-right-add="guide"]'))
    const guide = Object.values(h.layout().tabs).find(tab => tab.kind === 'guide')!
    expect(h.view.container.querySelector(`[data-dockkit-tab-close="${reseeded.id}"]`)).not.toBeNull()
    expect(h.view.container.querySelector(`[data-dockkit-tab-close="${guide.id}"]`)).not.toBeNull()
    act(() => { h.controller.close(reseeded.id) })
    expect(h.layout().tabs[reseeded.id]).toBeUndefined()
    const preview = h.open('ordinary.txt')
    expect(h.view.container.querySelector(`[data-dockkit-tab-close="${preview.id}"]`)).not.toBeNull()
    act(() => { h.controller.close(preview.id) })
    expect(h.layout().tabs[preview.id]).toBeUndefined()
    expect(Object.keys(h.layout().tabs)).toEqual([guide.id])
    expect(h.layout().expanded).toBe(true)
    act(() => { h.controller.split() })
    expect(Object.values(h.layout().tabs).map(tab => tab.kind)).toEqual(['guide', 'text'])
  })

  it('closes a floating tab without closing the docked pane', async () => {
    const h = await mountSeat()
    const floating = h.open('floating.txt')
    act(() => { h.controller.float(floating.id) })
    const paneId = getPane(h.layout(), h.layout().floats[0]!).id
    const close = document.querySelector<HTMLButtonElement>(`[data-dockkit-float-close="${paneId}"]`)
    expect(close).not.toBeNull()

    fireEvent.click(close!)

    expect(h.layout().tabs[floating.id]).toBeUndefined()
    expect(h.layout().floats).toHaveLength(0)
    expect(getPane(h.layout(), h.layout().rootId).tabs).toHaveLength(1)
  })

  it('keeps the panel mounted while collapsed and releases the frame on unmount', async () => {
    const h = await mountSeat()
    const panel = element(h.view.container, '[data-sidebar-right-panel]')
    expect(panel.hasAttribute('data-sidebar-right-open')).toBe(false)
    expect(panel.getAttribute('aria-hidden')).toBe('true')
    expect(h.frame.closeRightbar).toHaveBeenCalled()
    h.open()
    expect(element(h.view.container, '[data-sidebar-right-panel]')).toBe(panel)
    expect(panel.hasAttribute('data-sidebar-right-open')).toBe(true)
    expect(h.frame.openRightbar).toHaveBeenLastCalledWith(false)
    await h.runtime.dispose()
    expect(h.frame.closeRightbar).toHaveBeenCalled()
  })

  it('expands without replacing the content tree and returns to its own width', async () => {
    const h = await mountSeat()
    const tab = h.open()
    const panel = element(h.view.container, '[data-sidebar-right-panel]')
    const body = element(h.view.container, '[data-tab-body]')
    expect(panel.style.width).toBe('420px')
    fireEvent.click(element(h.view.container, '[data-sidebar-right-mode]'))
    expect(h.layout().mode).toBe('fullscreen')
    expect(h.frame.openRightbar).toHaveBeenLastCalledWith(true)
    // The frame answers with the expanded width.
    h.view.update({ width: 1260, below: false })
    expect(panel.style.width).toBe('100%')
    expect(panel.dataset['sidebarRightPanel']).toBe('fullscreen')
    expect(element(h.view.container, '[data-tab-body]')).toBe(body)
    expect(h.bodies.get(tab.id)?.sidebar).toEqual({ expanded: true })
    fireEvent.click(element(h.view.container, '[data-sidebar-right-mode]'))
    expect(element(h.view.container, '[data-tab-body]')).toBe(body)
    expect(h.frame.openRightbar).toHaveBeenLastCalledWith(false)
    act(() => { h.controller.toggleExpanded() })
    expect(h.layout().expanded).toBe(false)
    expect(h.frame.closeRightbar).toHaveBeenCalled()
  })

  it('keeps its state and content tree when it moves between the bottom row and the column', async () => {
    const h = await mountSeat({ below: true })
    h.open()
    expect(h.layout().mode).toBe('push')
    expect(element(h.view.container, '[data-sidebar-right-panel]').dataset['sidebarRightPanel']).toBe('bottom')
    expect(element(h.view.container, '[data-sidebar-right-panel]').style.width).toBe('')
    const stored = h.instance.getSnapshot()
    const body = element(h.view.container, '[data-tab-body]')
    h.view.update({ width: 420, below: false })
    expect(h.instance.getSnapshot()).toBe(stored)
    expect(element(h.view.container, '[data-tab-body]')).toBe(body)
    expect(element(h.view.container, '[data-sidebar-right-panel]').style.width).toBe('420px')
    expect(h.frame.openRightbar).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('marks the body only while an expanded panel stands beside the page', async () => {
    const h = await mountSeat()
    const beside = () => document.body.hasAttribute('data-sidebar-right-beside')
    h.open()
    expect(beside()).toBe(true)
    fireEvent.click(element(h.view.container, '[data-sidebar-right-mode]'))
    expect(beside()).toBe(false)
    act(() => { h.controller.toggleExpanded() })
    expect(beside()).toBe(false)
    act(() => { h.controller.toggleExpanded() })
    expect(beside()).toBe(true)
    h.view.update({ width: 420, below: true })
    expect(beside()).toBe(false)
    h.view.update({ width: 420, below: false })
    expect(beside()).toBe(true)
    await h.runtime.dispose()
    expect(beside()).toBe(false)
  })

  it('expands the bottom row with the presentation control and keeps the panel open', async () => {
    const h = await mountSeat({ below: true })
    h.open()
    fireEvent.click(element(h.view.container, '[data-sidebar-right-mode]'))
    expect(h.layout().expanded).toBe(true)
    expect(h.layout().mode).toBe('fullscreen')
    expect(element(h.view.container, '[data-sidebar-right-panel]').dataset['sidebarRightPanel']).toBe('fullscreen')
    expect(h.frame.openRightbar).toHaveBeenLastCalledWith(true)
    act(() => { h.controller.toggleExpanded() })
    expect(h.layout()).toMatchObject({ mode: 'push', expanded: false })
    act(() => { h.controller.toggleExpanded() })
    expect(element(h.view.container, '[data-sidebar-right-panel]').dataset['sidebarRightPanel']).toBe('bottom')
  })

  it('restores from unfocused chrome without taking Escape from composition or closing the restored panel', async () => {
    const h = await mountSeat()
    h.open()
    fireEvent.click(element(h.view.container, '[data-sidebar-right-mode]'))
    fireEvent.keyDown(document.body, { key: 'Escape', isComposing: true })
    expect(h.layout().mode).toBe('fullscreen')
    fireEvent.keyDown(document.body, { key: 'Escape', keyCode: 229 })
    expect(h.layout().mode).toBe('fullscreen')
    fireEvent.keyDown(element(h.view.container, '[data-sidebar-right-mode]'), { key: 'Escape', keyCode: 229 })
    expect(h.layout().mode).toBe('fullscreen')
    fireEvent.keyDown(document.body, { key: 'Escape' })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(h.layout()).toMatchObject({ mode: 'push', expanded: true })
  })

  it('restores an expanded panel with Escape before closing it', async () => {
    const h = await mountSeat()
    h.open()
    fireEvent.click(element(h.view.container, '[data-sidebar-right-mode]'))
    const control = element(h.view.container, '[data-sidebar-right-mode]')
    fireEvent.keyDown(control, { key: 'Escape' })
    expect(h.layout()).toMatchObject({ mode: 'push', expanded: true })
    fireEvent.keyDown(control, { key: 'Escape' })
    expect(h.layout().expanded).toBe(false)
  })

  it('expands on a double-click on a lone pane\'s tab and maximizes that pane when split', async () => {
    const h = await mountSeat()
    const tab = h.open()
    const chip = () => element(h.view.container, `[data-dockkit-tab="${tab.id}"]`)
    fireEvent.doubleClick(chip())
    expect(h.layout().mode).toBe('fullscreen')
    fireEvent.doubleClick(chip())
    expect(h.layout().mode).toBe('push')
    act(() => { h.controller.split() })
    fireEvent.doubleClick(chip())
    expect(h.layout().mode).toBe('push')
    expect(h.view.container.querySelector('[data-dockkit-divider]')).toBeNull()
    fireEvent.doubleClick(chip())
    expect(h.view.container.querySelector('[data-dockkit-divider]')).not.toBeNull()
  })

  it('closes on Escape from a control and leaves Escape to a text field', async () => {
    const h = await mountSeat({ below: true })
    h.open()
    const body = element(h.view.container, '[data-tab-body]')
    const field = body.appendChild(document.createElement('input'))
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(h.layout().expanded).toBe(true)
    fireEvent.keyDown(body, { key: 'Escape' })
    expect(h.layout().expanded).toBe(false)
  })

  it('keeps the panel expanded through narrow and wide viewport changes', async () => {
    const h = await mountSeat()
    h.open()
    fireEvent.click(element(h.view.container, '[data-sidebar-right-mode]'))
    const stored = h.instance.getSnapshot()
    h.view.update({ width: 0, below: true })
    h.view.update({ width: 1260, below: false })
    expect(h.frame.openRightbar).toHaveBeenLastCalledWith(true)
    expect(h.instance.getSnapshot()).toBe(stored)
  })

  it('keeps an open panel in the bottom row when its dock track cannot fit', async () => {
    const h = await mountSeat()
    const tab = h.open()
    const signal = h.bodies.get(tab.id)!.tab.signal
    h.view.update({ width: 0, below: true })
    expect(h.layout().expanded).toBe(true)
    expect(h.frame.closeRightbar).toHaveBeenCalledOnce() // The collapsed first render; narrowing closes nothing.
    expect(h.layout().tabs[tab.id]).toBeDefined()
    expect(signal.aborted).toBe(false)
    const stored = h.instance.getSnapshot()
    h.view.update({ width: 420, below: false })
    expect(h.instance.getSnapshot()).toBe(stored)
    expect(h.layout().expanded).toBe(true)
    expect(h.frame.openRightbar).toHaveBeenCalledExactlyOnceWith(false)
  })
})

describe('a tab in its own window', () => {
  /** Register a tool that can leave the panel, and open it. */
  async function openTool(h: Awaited<ReturnType<typeof mountSeat>>): Promise<() => void> {
    await act(async () => {
      h.runtime.ctx.sidebarRightTabs.register({ id: 'test/tool', kind: 'tool', separateWindow: true, title: () => 'Tool' })
      h.runtime.slots.register({ name: 'sidebar.right.pane.tab', key: 'test/tool' }, () => <span data-tool>tool body</span>)
    })
    act(() => { h.controller.openTab('tool') })
    return () => {
      fireEvent.click(element(h.view.container, '[data-dockkit-add-tab]'))
      fireEvent.click(element(document.body, '[data-sidebar-right-add-window]'))
    }
  }

  it('returns to the panel from the same menu item', async () => {
    const h = await mountSeat()
    const events = new EventTarget()
    const child = {
      closed: false, opener: null as Window | null, document: document.implementation.createHTMLDocument(),
      addEventListener: events.addEventListener.bind(events),
      close: () => { child.closed = true; events.dispatchEvent(new Event('pagehide')) },
    }
    vi.spyOn(window, 'open').mockReturnValue(child as Window)
    const moveWindow = await openTool(h)
    moveWindow()
    expect(child.document.querySelector('[data-tool]')).not.toBeNull()
    moveWindow()
    expect(child.closed).toBe(true)
    expect(element(h.view.container, '[data-tool]').textContent).toBe('tool body')
  })

  it('says in the panel that the browser blocked the window, until the notice is closed', async () => {
    const h = await mountSeat()
    vi.spyOn(window, 'open').mockReturnValue(null)
    const moveWindow = await openTool(h)
    moveWindow()
    const notice = element(h.view.container, '[role="alert"]')
    expect(element(h.view.container, '[data-tool]').textContent).toBe('tool body')
    fireEvent.click(notice.querySelector('button')!)
    expect(h.view.container.querySelector('[role="alert"]')).toBeNull()
  })

  it('draws the body and its menus in the window and leaves a notice in the panel', async () => {
    const h = await mountSeat()
    const events = new EventTarget()
    const child = {
      closed: false, opener: null as Window | null, document: document.implementation.createHTMLDocument(),
      addEventListener: events.addEventListener.bind(events),
      close: () => { child.closed = true; events.dispatchEvent(new Event('pagehide')) },
    }
    vi.spyOn(window, 'open').mockReturnValue(child as Window)
    await act(async () => {
      h.runtime.ctx.sidebarRightTabs.register({ id: 'test/tool', kind: 'tool', separateWindow: true, title: () => 'Tool' })
      h.runtime.slots.register({ name: 'sidebar.right.pane.tab', key: 'test/tool' }, ({ useTabInfo }) => {
        const { tab } = useTabInfo()
        return <Menu portal open={tab.visible} onClose={() => {}} anchor={<span data-tool>tool body</span>}
          items={[{ id: 'row', label: 'window row' }]} />
      })
    })
    act(() => { h.controller.openTab('tool') })
    const docked = element(h.view.container, '[data-tool]')
    fireEvent.click(element(h.view.container, '[data-dockkit-add-tab]'))
    fireEvent.click(element(document.body, '[data-sidebar-right-add-window]'))
    // The same element moved: the body did not mount again.
    expect(child.document.querySelector('[data-tool]')).toBe(docked)
    expect(child.document.querySelector('[data-tool]')).not.toBeNull()
    expect(child.document.body.textContent).toContain('window row')
    expect(document.body.textContent).not.toContain('window row')
    expect(h.attachWindow).toHaveBeenCalledExactlyOnceWith(child)
    expect(h.releaseWindow).not.toHaveBeenCalled()
    fireEvent.click(element(h.view.container, '[data-sidebar-right-detached] button'))
    expect(child.closed).toBe(true)
    expect(h.releaseWindow).toHaveBeenCalledOnce()
    expect(element(h.view.container, '[data-tool]').textContent).toBe('tool body')
    expect(element(h.view.container, '[data-tool]')).toBe(docked)
    await vi.waitFor(() => { expect(document.activeElement?.getAttribute('data-dockkit-tab')).toBe(h.controller.active()!.id) })
  })
})

describe('slot-owned useTabInfo', () => {
  it('updates body and title navigation with no layout commit and retains the bound hook', async () => {
    const h = await mountSeat()
    const tab = h.open('a.txt', { params: { line: 3 } })
    const stored = h.instance.getSnapshot()
    const hook = h.hooks.get(tab.id)
    const signal = h.bodies.get(tab.id)!.tab.signal
    act(() => { h.controller.tabDomain.navigate(SESSION, tab.id, { address: tab.contentId, params: { line: 7 } }) })
    expect(h.instance.getSnapshot()).toBe(stored)
    expect(h.hooks.get(tab.id)).toBe(hook)
    expect(h.bodies.get(tab.id)?.tab.navigation).toEqual({ address: tab.contentId, params: { line: 7 }, revision: 2 })
    expect(h.titles.get(tab.id)?.tab.navigation).toBe(h.bodies.get(tab.id)?.tab.navigation)
    expect(h.bodies.get(tab.id)?.tab.signal).toBe(signal)
    expect(element(h.view.container, '[data-tab-body]').dataset['revision']).toBe('2')
  })

  it('isolates same-kind record state and reports inactive titles, hiding, floating and docking', async () => {
    const h = await mountSeat()
    const a = h.open('a.txt')
    const b = h.open('b.txt')
    const bodyB = element(h.view.container, '[data-tab-body]')
    expect(h.titles.get(a.id)?.tab.visible).toBe(true)
    act(() => { h.actions.focusTab(SESSION, a.id) })
    const bodyA = element(h.view.container, '[data-tab-body]')
    expect(bodyA.dataset['instance']).not.toBe(bodyB.dataset['instance'])
    expect(bodyA.dataset['tabBody']).toBe(a.id)
    const signal = h.bodies.get(a.id)!.tab.signal
    act(() => { h.actions.setExpanded(SESSION, false) })
    expect(h.bodies.get(a.id)?.tab.visible).toBe(false)
    expect(h.titles.get(a.id)?.tab.visible).toBe(false)
    expect(h.titles.get(b.id)?.tab.visible).toBe(false)
    expect(element(h.view.container, '[data-tab-body]')).toBe(bodyA)
    expect(signal.aborted).toBe(false)
    act(() => { h.controller.float(a.id) })
    expect(h.bodies.get(a.id)?.tab.visible).toBe(true)
    const paneId = h.bodies.get(a.id)!.panel.id
    expect(h.layout().floats).toContain(paneId)
    act(() => { h.controller.dock(paneId) })
    expect(h.layout().floats).toHaveLength(0)
    expect(h.bodies.get(a.id)?.tab.signal).toBe(signal)
  })

  it('keeps session records and navigation while unmounted, aborting only removal and plugin unload', async () => {
    const h = await mountSeat()
    const own = h.open()
    const info = h.bodies.get(own.id)!
    const stored = h.instance.getSnapshot()
    await h.runtime.sessions.add({ id: OTHER })
    expect(h.instance.getSnapshot()).toBe(stored)
    expect(info.tab.signal.aborted).toBe(false)
    act(() => { h.selectSession(OTHER) })
    act(() => { h.controller.openResource('orsus-resource://file/session/s-other/other.txt', { params: { line: 9 } }) })
    const otherTab = h.controller.active()!
    expect(otherTab.id).toBe(own.id)
    const otherInfo = h.bodies.get(otherTab.id)!
    expect(otherInfo.tab.signal).not.toBe(info.tab.signal)
    act(() => { info.tab.actions.openResource('orsus-resource://file/session/s-test/b.txt') })
    expect(Object.values(h.layout().tabs).map(tab => tab.title)).toContain('b.txt')
    expect(h.controller.active()?.contentId).toBe(otherTab.contentId)
    expect(h.bodies.get(otherTab.id)?.tab.navigation.params).toEqual({ line: 9 })
    act(() => { info.tab.actions.close() })
    expect(info.tab.signal.aborted).toBe(true)
    expect(otherInfo.tab.signal.aborted).toBe(false)
    const remaining = h.bodies.get(h.controller.active()!.id)!
    expect(remaining.tab.navigation.revision).toBe(1)
    await h.feature.dispose()
    expect(remaining.tab.signal.aborted).toBe(true)
    expect(otherInfo.tab.signal.aborted).toBe(true)
    expect(h.runtime.ctx.get('sidebarRight')).toBeUndefined()
  })

  it('updates guide replacements through the same hook and guide boxes through framework injection', async () => {
    const h = await mountSeat()
    // The first expansion seeds the guide the replacement renders over.
    act(() => { h.controller.toggleExpanded() })
    let captured: SidebarRightTabInfo | undefined
    await act(async () => {
      h.runtime.ctx.sidebarRightTabs.register({
        id: 'test/files', kind: 'files', title: () => 'Files',
        guide: [{ id: 'default', order: 1, title: () => 'Files' }],
      })
    })
    expect(h.view.container.querySelector('[data-sidebar-right-guide-entry="files"]')).not.toBeNull()
    await act(async () => {
      h.runtime.slots.register({ name: 'sidebar.right.tab.guide', select: () => true },
        ({ useTabInfo }: PropsRuntime<'sidebar.right.tab.guide'>) => {
          captured = useTabInfo()
          return <span data-guide-replacement={captured.tab.navigation.revision} />
        })
    })
    expect(h.view.container.querySelector('[data-sidebar-right-guide]')).toBeNull()
    expect(captured?.tab.kind).toBe('guide')
    act(() => { h.controller.openTab('guide') })
    const stored = h.instance.getSnapshot()
    const guide = h.controller.active()!
    act(() => { h.controller.tabDomain.navigate(SESSION, guide.id, { address: guide.contentId, params: undefined }) })
    expect(h.instance.getSnapshot()).toBe(stored)
    expect(captured?.tab.navigation.revision).toBe(2)
    expect(element(h.view.container, '[data-guide-replacement]').dataset['guideReplacement']).toBe('2')
    expect(captured?.sidebar.expanded).toBe(true)
  })

  it('follows type replacement and returns to the builtin when it leaves', async () => {
    const h = await mountSeat()
    h.open()
    let release = () => {}
    await act(async () => {
      release = h.runtime.ctx.sidebarRightTabs.register({ id: 'extension/text', kind: 'text', title: () => 'Extension' })
      h.runtime.slots.register({ name: 'sidebar.right.pane.tab', key: 'extension/text' },
        ({ useTabInfo }: PropsRuntime<'sidebar.right.pane.tab'>) => <b data-extension>{useTabInfo().tab.title}</b>)
    })
    expect(element(h.view.container, '[data-extension]').textContent).toBe('a.txt')
    await act(async () => { release() })
    expect(h.view.container.querySelector('[data-extension]')).toBeNull()
    expect(h.view.container.querySelector('[data-tab-body]')).not.toBeNull()
  })

  it('renders unavailable kinds and keeps menu tab/dismiss arguments', async () => {
    const h = await mountSeat()
    let menu: SidebarRightTabMenuOwnerProps | undefined
    await act(async () => {
      h.runtime.slots.register({ name: 'sidebar.right.tab.menu.item', id: 'test' },
        (props: PropsRuntime<'sidebar.right.tab.menu.item'>) => { menu = props; return null })
      h.actions.openContent(SESSION, { kind: 'missing', contentId: 'missing://content', title: 'Missing' }, () => {})
    })
    expect(h.view.container.querySelector('[data-sidebar-right-unavailable]')).not.toBeNull()
    const chip = element(h.view.container, '[data-dockkit-tab]')
    fireEvent.contextMenu(chip)
    expect(menu?.tab.id).toBe(chip.getAttribute('data-dockkit-tab'))
    act(() => { menu?.dismiss() })
    expect(document.querySelector('[data-dockkit-tab-menu]')).toBeNull()
  })

  it('advertises configured pane and page-close controls', async () => {
    const h = await mountSeat()
    const entry = (id: string): ShortcutCatalogEntry => ({ id: id as ShortcutCommandId,
      label: id, aliases: [], binding: null, modified: true, conflicts: [], issue: null,
      keys: ['Ctrl', 'G'], aria: 'Control+G' })
    act(() => {
      h.catalog.set(['page.close', 'pane.fullscreen.toggle', 'sidebar.right.toggle'].map(entry))
      h.controller.toggleExpanded()
    })
    expect(element(h.view.container, '[data-sidebar-right-mode]').getAttribute('aria-keyshortcuts')).toBe('Control+G')
  })

  it('opens a tool over the New tab page, beside it, or moves it into the new pane', async () => {
    const h = await mountSeat()
    act(() => { h.registerPage('files'); h.registerPage('review') })
    const kinds = () => dockPaneIds(h.layout()).map(id => getPane(h.layout(), id).tabs.map(tab => h.layout().tabs[tab]!.kind))
    act(() => { h.controller.toggleExpanded() })
    expect(kinds()).toEqual([['guide']])
    act(() => { h.controller.openToolWithFocus('files', false) })
    expect(kinds()).toEqual([['files']])
    act(() => { h.controller.openToolWithFocus('review', false) })
    expect(kinds()).toEqual([['files', 'review']])
    act(() => { h.controller.openToolWithFocus('files', true) })
    expect(kinds()).toEqual([['review'], ['files']])
    act(() => { h.controller.openToolWithFocus('review', true) })
    expect(kinds()).toEqual([['review'], ['files']])
    expect(h.controller.active()?.kind).toBe('review')
  })

  it('splits and maximizes from the add menu', async () => {
    const h = await mountSeat()
    act(() => { h.controller.toggleExpanded() })
    const openMenu = () => { fireEvent.click(element(h.view.container, '[data-dockkit-add-tab]')) }
    openMenu()
    fireEvent.click(element(document.body, '[data-sidebar-right-add-split]'))
    fireEvent.click(element(document.body, '[data-sidebar-right-add="guide"]'))
    expect(dockPaneIds(h.layout())).toHaveLength(2)
    openMenu()
    fireEvent.click(element(document.body, '[data-sidebar-right-add-maximize]'))
    expect(h.view.container.querySelector('[data-dockkit-divider]')).toBeNull()
    openMenu()
    fireEvent.click(element(document.body, '[data-sidebar-right-add-maximize]'))
    expect(h.view.container.querySelector('[data-dockkit-divider]')).not.toBeNull()
  })

  it('disables the split item while the pane has no room for two', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 90))
    const h = await mountSeat()
    act(() => { h.controller.toggleExpanded() })
    fireEvent.click(element(h.view.container, '[data-dockkit-add-tab]'))
    expect(element(document.body, '[data-sidebar-right-add-split]')).toHaveProperty('disabled', true)
  })
})

describe('intentsFor — the kit\'s gestures as one session\'s store actions', () => {
  it('binds every intent to the session, and asks the navigation face for a guide on add', () => {
    const actions = {
      focusTab: vi.fn(), focusPane: vi.fn(), splitPane: vi.fn(), closeTab: vi.fn(), duplicateTab: vi.fn(),
      floatTab: vi.fn(), unfloatPane: vi.fn(), placeTab: vi.fn(), dropTab: vi.fn(), moveFloat: vi.fn(),
      resizeFloat: vi.fn(), resizeSplit: vi.fn(),
    }
    const openTab = vi.fn()
    const intents = intentsFor(SESSION, actions as unknown as Parameters<typeof intentsFor>[1], openTab)
    const rect = { x: 1, y: 2, width: 300, height: 200 }
    const TAB_1 = 'tab-1' as TabId
    const PANE_1 = 'pane-1' as PaneId
    const PANE_2 = 'pane-2' as PaneId
    const SPLIT_1 = 'split-1' as SplitId
    intents.focusTab(TAB_1)
    intents.focusPane(PANE_1)
    intents.splitPane(PANE_1)
    intents.closeTab(TAB_1)
    intents.duplicateTab(TAB_1)
    intents.floatTab(TAB_1, rect)
    intents.unfloatPane(PANE_2)
    intents.placeTab(TAB_1, PANE_1, 0)
    intents.dropTab(TAB_1, PANE_1, 'right')
    intents.moveFloat(PANE_2, 30, 40)
    intents.resizeFloat(PANE_2, rect)
    intents.resizeSplit(SPLIT_1, [0.3, 0.7])
    expect(actions.focusTab).toHaveBeenCalledWith(SESSION, TAB_1)
    expect(actions.focusPane).toHaveBeenCalledWith(SESSION, PANE_1)
    expect(actions.splitPane).toHaveBeenCalledWith(SESSION, PANE_1)
    expect(actions.closeTab).toHaveBeenCalledWith(SESSION, TAB_1)
    expect(actions.duplicateTab).toHaveBeenCalledWith(SESSION, TAB_1)
    expect(actions.floatTab).toHaveBeenCalledWith(SESSION, TAB_1, rect)
    expect(actions.unfloatPane).toHaveBeenCalledWith(SESSION, PANE_2)
    expect(actions.placeTab).toHaveBeenCalledWith(SESSION, TAB_1, PANE_1, 0)
    expect(actions.dropTab).toHaveBeenCalledWith(SESSION, TAB_1, PANE_1, 'right')
    expect(actions.moveFloat).toHaveBeenCalledWith(SESSION, PANE_2, 30, 40)
    expect(actions.resizeFloat).toHaveBeenCalledWith(SESSION, PANE_2, rect)
    expect(actions.resizeSplit).toHaveBeenCalledWith(SESSION, SPLIT_1, [0.3, 0.7])
    // The add control is the guide opened by kind, in that pane, beside any guide elsewhere.
    intents.addTab(PANE_1)
    expect(openTab).toHaveBeenCalledWith('guide', { paneId: PANE_1, revealIfOpened: false })
  })
})

it('keeps a resource tab and reports a synchronous cleanup failure from its close button', async () => {
  const h = await mountSeat()
  const tab = h.open('terminal')
  const failure = new Error('process still running')
  const release = h.controller.registerCloseHandler('text', () => { throw failure })
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    fireEvent.click(element(h.view.container, `[data-dockkit-tab-close="${tab.id}"]`))
    await expect.poll(() => logged.mock.calls).toEqual([['Sidebar tab close failed:', failure]])
    expect(h.layout().tabs[tab.id]).toBeDefined()
    release()
    fireEvent.click(element(h.view.container, `[data-dockkit-tab-close="${tab.id}"]`))
    expect(h.layout().tabs[tab.id]).toBeUndefined()
  } finally {
    logged.mockRestore()
    release()
  }
})
