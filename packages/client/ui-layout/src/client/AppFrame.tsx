/**
 * Three-column shell frame, registered into the built-in 'root' slot (the web
 * shell renders only 'root'). Owns the grid tracks (sidebar | center |
 * rightbar), the drag handles (pointer capture + rAF throttle), the column
 * solve (columns.ts), and the child-slot render decisions: the sidebar slot
 * receives live parameters from that solve. The root-scoped main slot selects
 * the Conversation or a global panel. Each column occupant owns its Session
 * binding and reports the geometry it needs.
 *
 * An open right panel continues the center card on its right side, or takes a
 * row under it when the two cannot fit side by side. The occupant reports
 * whether it is shown and expanded through `ctx.layout`. Everything arrives through the framework
 * shares — zero cordis or framework imports, zero self-made hooks.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import {
  DialogTrailContext, EntitySurfaceContext, PagePanelSeatContext, RightPanelContext, kit, useModalLayer,
  type DialogTrail, type EntitySurfaceHost, type EntitySurfaceRef, type RightPanelHost,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { LocaleSnapshot } from '@moonweaveai/orsus-client-locale/client'
import type {
  PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore, SnapshotSelectorHook,
} from '@moonweaveai/orsus-client-ui-slots'
import {
  CENTER_MIN, computeColumns, defaultRightbarWidth, DRAWER_GUTTER, DRAWER_WIDTH, RAIL_MIN, rightbarMax, RIGHTBAR_MIN,
  SESSION_INSET, SIDEBAR_AUTO_COLLAPSE, SIDEBAR_COLLAPSED, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN,
} from './columns.ts'
import { DocumentTitle } from './DocumentTitle.tsx'
import { watchFrameMarks } from './frame-marks.ts'
import { parseHashRoute } from './hash-routing.ts'
import { HostConnectionBanner, type HostConnectionBannerProps } from './HostConnectionBanner.tsx'
import { HierarchyBar, type HierarchyBarProps } from './HierarchyBar.tsx'
import { LabToastHost } from './LabToastHost.tsx'
import { SidePeekHost, type SidePeekHostProps } from './SidePeekHost.tsx'
import type { PeekTarget } from './side-peek.ts'
import { ContextTrailBar, DialogContextTrail, type ContextTrailBarProps, type DialogContextTrailProps } from './ContextTrailBar.tsx'
import type { createLayoutStore } from './stores.ts'
import css from './AppFrame.module.css'

/** Full composed props: runtime share + child-slot render share + store share. */
export type AppFrameProps =
  & PropsRuntime<'root'>
  & PropsRenderSlots<'sidebar' | 'main' | 'rightbar' | 'shell.bottom' | 'shell.notice' | 'shell.topbar' | 'shell.topbar.root' | 'shell.overlay' | 'shell.ambient' | 'shell.leading' | 'shell.peek' | 'entity.chip' | 'entity.embed'>
  & PropsStore<ReturnType<typeof createLayoutStore>>
  & PropsLocale<'common'>
  & ContextTrailBarProps
  & HostConnectionBannerProps
  & Pick<DialogContextTrailProps, 'useDialogTrail' | 'getPanelTrailLabel' | 'returnFromDialog'>
  & HierarchyBarProps
  & Pick<SidePeekHostProps, 'useSidePeek' | 'backPeek' | 'closePeek' | 'expandPeek' | 'guardPeek'>
  & {
    readonly dialogCommands: Pick<DialogTrail, 'register' | 'rename'>
    readonly rightPanelHost: RightPanelHost
    readonly openEntity?: ((ref: EntitySurfaceRef, mode?: 'peek' | 'main') => void) | undefined
    readonly useLocale: SnapshotSelectorHook<Pick<LocaleSnapshot, 'active'>>
  }

/** Center column grid item (session-body building block). */
function CenterColumn(props: { children?: ReactNode }) {
  return <main id="main" className={css.centerCol}>{props.children}</main>
}

/** The column and its page wrapper are mounted whenever the frame is. */
function useFrameMarks(frameRef: RefObject<HTMLDivElement>, centerRef: RefObject<HTMLDivElement>): void {
  useLayoutEffect(() => {
    const center = centerRef.current as HTMLDivElement
    return watchFrameMarks(frameRef.current as HTMLDivElement, center.parentElement as HTMLElement, center)
  }, [frameRef, centerRef])
}

/** Panels that render their own header row; the shell hides its breadcrumb bar and floats trailing controls. */
const OWN_HEADER_PANELS: ReadonlySet<string> = new Set([
  'comms-inbox',
  'comms-messages',
  'swarm',
  'org-chart',
  'work-projects',
])

/**
 * The top-bar actions seat: present for panels without their own header; panels in {@link OWN_HEADER_PANELS}
 * suppress the redundant breadcrumb row and float trailing actions inside the panel's top-right edge. The
 * Conversation renders its own header row too, so it shows only a non-empty context trail and no breadcrumbs.
 */
function TopBar({ usePanelInfo, renderSlot, children }:
Pick<PropsRuntime<'root'>, 'usePanelInfo'> & PropsRenderSlots<'shell.topbar' | 'shell.topbar.root'>
& { children: (actions: ReactNode, root: ReactNode, hideEmpty: boolean) => ReactNode }) {
  const activePanelId = usePanelInfo(info => info.activePanelId)
  const isConversation = activePanelId === null
  const ownHeader = activePanelId !== null && OWN_HEADER_PANELS.has(activePanelId)
  const entries = useMemo(() => renderSlot('shell.topbar', {}), [renderSlot])
  const root = useMemo(() => renderSlot('shell.topbar.root', {}), [renderSlot])
  if (ownHeader) {
    return (
      <div className={css.barControls} data-shell-bar-controls>
        {entries}
      </div>
    )
  }
  return children(
    isConversation ? undefined : <div className={css.trailActions} data-shell-trail-actions>{entries}</div>,
    root,
    isConversation,
  )
}

/** Subscribe to the main key without subscribing the column frame to each panel id. */
function MainPanel({ usePanelInfo, renderSlot }: Pick<PropsRuntime<'root'>, 'usePanelInfo'> & PropsRenderSlots<'main'>) {
  const panelId = usePanelInfo(info => info.activePanelId)
  const previous = useRef(panelId)
  const changed = previous.current !== panelId
  useLayoutEffect(() => { previous.current = panelId }, [panelId])
  return (
    <div key={panelId ?? 'conversation'} className={css.mainPanel} data-page-scroll="" data-panel-entering={changed || undefined}>
      {renderSlot('main', {}, { entryKey: panelId ?? 'conversation' })}
    </div>
  )
}

/**
 * Close the drawer when the page or Session under it changes. While the window starts, the page its address already names
 * and the first Session arrive late; neither is navigation, so a drawer opened by then stays open.
 */
function CloseDrawerOnNavigation({ open, close, usePanelInfo, useSessions }:
  Pick<PropsRuntime<'root'>, 'usePanelInfo' | 'useSessions'> & { open: boolean; close: () => void }) {
  const panel = usePanelInfo(info => info.activePanelId)
  const session = useSessions(state => state.ids.find(id => (state.byId[id]?.retainedBy.mainView ?? 0) !== 0))
  const previous = useRef({ panel, session, address: window.location.hash })
  useLayoutEffect(() => {
    const before = previous.current
    previous.current = { panel, session, address: window.location.hash }
    const awaited = parseHashRoute(before.address)
    const pageChanged = before.panel !== panel && !(awaited.matched && awaited.panelId === panel)
    const sessionChanged = panel === null && before.session !== undefined && before.session !== session
    if (open && (pageChanged || sessionChanged)) close()
  }, [close, open, panel, session])
  return null
}

/**
 * Right column grid item. Zero-width unless the occupant asked for a track; the
 * occupant's panel is positioned against the column's right edge, which never
 * moves, so it can hang over the centre when there is no track.
 */
function RightbarColumn(props: { children?: ReactNode }) {
  return <div className={css.rightbarCol} data-rightbar-col>{props.children}</div>
}

/**
 * One drag handle: pointer capture, rAF-throttled dx reports against the drag-start origin.
 * `side` keys the hover-reveal CSS to the owning column.
 */
function DragHandle(props: {
  side: 'sidebar' | 'rightbar'
  left: number
  onStart: () => void
  onDrag: (dx: number) => void
  onEnd: () => void
  /** The handle is a focusable separator: arrows step, Home and End jump, Enter and double click restore. */
  keyboard: { label: string; value: number; min: number; max: number; resize: (px: number | null) => void }
}) {
  const [dragging, setDragging] = useState(false)
  const origin = useRef(0)
  const latest = useRef(0)
  const frame = useRef<number | null>(null)
  const capture = useRef<{ element: HTMLDivElement; id: number } | null>(null)
  const callbacks = useRef({ onStart: props.onStart, onDrag: props.onDrag, onEnd: props.onEnd })
  callbacks.current = { onStart: props.onStart, onDrag: props.onDrag, onEnd: props.onEnd }

  const endDrag = useCallback(() => {
    const active = capture.current
    if (active === null) return
    capture.current = null
    if (frame.current !== null) { cancelAnimationFrame(frame.current); frame.current = null }
    if (active.element.hasPointerCapture(active.id)) active.element.releasePointerCapture(active.id)
    setDragging(false)
    callbacks.current.onEnd()
  }, [])
  useEffect(() => endDrag, [endDrag])

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || capture.current !== null) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    capture.current = { element: e.currentTarget, id: e.pointerId }
    origin.current = e.clientX
    latest.current = e.clientX
    callbacks.current.onStart()
    setDragging(true)
  }, [])
  const onPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (capture.current?.id !== e.pointerId) return
    latest.current = e.clientX
    frame.current ??= requestAnimationFrame(() => {
      frame.current = null
      callbacks.current.onDrag(latest.current - origin.current)
    })
  }, [])
  const onPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (capture.current?.id !== e.pointerId) return
    callbacks.current.onDrag(e.clientX - origin.current)
    endDrag()
  }, [endDrag])
  const onPointerCancel = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (capture.current?.id === e.pointerId) endDrag()
  }, [endDrag])

  return (
    <div
      className={css.handle}
      style={{ left: props.left }}
      data-side={props.side}
      data-dragging={dragging || undefined}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={props.keyboard.label}
      aria-valuenow={Math.round(props.keyboard.value)}
      aria-valuemin={props.keyboard.min}
      aria-valuemax={Math.round(props.keyboard.max)}
      onDoubleClick={() => { props.keyboard.resize(null) }}
      onKeyDown={(event) => {
        const { keyboard, side } = props
        const step = event.shiftKey ? 64 : 16
        // The handle sits on the sidebar's right edge and on the right column's left edge.
        const next = event.key === (side === 'sidebar' ? 'ArrowRight' : 'ArrowLeft') ? keyboard.value + step
          : event.key === (side === 'sidebar' ? 'ArrowLeft' : 'ArrowRight') ? keyboard.value - step
            : event.key === 'Home' ? keyboard.min
              : event.key === 'End' ? keyboard.max
                : event.key === 'Enter' ? null : undefined
        if (next === undefined) return
        event.preventDefault()
        keyboard.resize(next === null ? null : Math.min(keyboard.max, Math.max(keyboard.min, next)))
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onPointerCancel}
    />
  )
}

/** The three-column frame (see module doc). */
export function AppFrame({
  useStore,
  useSessions,
  usePanelInfo,
  actions,
  renderSlot,
  t,
  useTrail,
  returnTo,
  trailText,
  useDialogTrail,
  getPanelTrailLabel,
  returnFromDialog,
  dialogCommands,
  useConnectionState,
  reconnectHost,
  useBreadcrumbs,
  useSidePeek,
  backPeek,
  closePeek,
  expandPeek,
  guardPeek,
  rightPanelHost,
  openEntity,
  useLocale,
}: AppFrameProps) {
  const activeLocale = useLocale(snapshot => snapshot.active)
  const labCopy = activeLocale.startsWith('zh') ? kit.zh : kit.en
  const layoutInfo = useStore(state => state.layoutInfo)
  const ownHeader = usePanelInfo(info => info.activePanelId !== null && OWN_HEADER_PANELS.has(info.activePanelId))
  const frameRef = useRef<HTMLDivElement | null>(null)
  const noticesRef = useRef<HTMLDivElement | null>(null)
  const centerRef = useRef<HTMLDivElement>(null)
  useFrameMarks(frameRef, centerRef)
  const [pagePanelSeat, setPagePanelSeat] = useState<HTMLElement | null>(null)
  const viewport = layoutInfo.viewportWidth

  // Track the frame's own box, top-right chrome width, ownHeader barControls width, and the height of the notices,
  // which move the page bar down and with it the controls that float over that bar:
  // one rAF-throttled ResizeObserver + MutationObserver keeps clearance variables exact.
  useLayoutEffect(() => {
    const el = frameRef.current
    /* v8 ignore next -- the ref is always attached by effect time: the frame div renders unconditionally. */
    if (el === null) return
    let raf: number | null = null
    let disposed = false
    let observedChrome: Element | null = null
    let observedBarControls: Element | null = null
    const scheduleMeasure = (): void => {
      if (disposed) return
      raf ??= requestAnimationFrame(() => {
        raf = null
        measure()
      })
    }
    const observer = new ResizeObserver(scheduleMeasure)
    const measureVar = (
      selector: string,
      cssVar: string,
      current: Element | null,
    ): Element | null => {
      const node = el.querySelector<HTMLElement>(selector)
      if (node !== current) {
        if (current !== null) observer.unobserve(current)
        if (node !== null) observer.observe(node)
      }
      if (node === null) {
        el.style.removeProperty(cssVar)
        return null
      }
      const rectWidth = node.getBoundingClientRect().width
      const nodeWidth = rectWidth > 0 ? rectWidth : node.offsetWidth
      if (nodeWidth > 0) {
        el.style.setProperty(cssVar, `${Math.ceil(nodeWidth)}px`)
      } else {
        el.style.removeProperty(cssVar)
      }
      return node
    }
    // The notice row is always mounted inside the frame this effect measures.
    const notices = noticesRef.current as HTMLDivElement
    const measure = () => {
      const width = el.getBoundingClientRect().width
      if (width > 0) actions.setViewportWidth(width)
      observedChrome = measureVar('[data-sidebar-right-chrome]', '--dsw-right-chrome-measured', observedChrome)
      observedBarControls = measureVar('[data-shell-bar-controls]', '--dsw-bar-controls-measured', observedBarControls)
      const noticeHeight = notices.offsetHeight
      if (noticeHeight > 0) el.style.setProperty('--dsw-frame-notice-height', `${noticeHeight}px`)
      else el.style.removeProperty('--dsw-frame-notice-height')
    }
    observer.observe(el)
    observer.observe(notices)
    measure()
    const mutations = typeof MutationObserver === 'function'
      ? new MutationObserver((records) => {
        if (disposed) return
        const chromeDetached = observedChrome !== null && !el.contains(observedChrome)
        const controlsDetached = observedBarControls !== null && !el.contains(observedBarControls)
        if (chromeDetached || controlsDetached) {
          scheduleMeasure()
          return
        }
        const selector = observedChrome === null && observedBarControls === null
          ? '[data-sidebar-right-chrome], [data-shell-bar-controls]'
          : observedChrome === null
            ? '[data-sidebar-right-chrome]'
            : observedBarControls === null
              ? '[data-shell-bar-controls]'
              : null
        if (selector === null) return
        const inserted = records.some(record => [...record.addedNodes].some(node =>
          node instanceof Element && (node.matches(selector) || node.querySelector(selector) !== null)))
        if (inserted) scheduleMeasure()
      })
      : null
    mutations?.observe(el, { childList: true, subtree: true })
    return () => {
      disposed = true
      mutations?.disconnect()
      observer.disconnect()
      if (raf !== null) cancelAnimationFrame(raf)
    }
  }, [actions])

  const narrow = viewport < SIDEBAR_AUTO_COLLAPSE
  // Only Web at 860-1023px keeps a 56px icon rail; expanding it opens the
  // drawer over the content. A closed column is otherwise hidden, and its
  // reopen control sits in the shell.leading seat or the Windows caption row.
  const darwin = document.documentElement.dataset.platform === 'darwin'
  const windowsTitlebar = document.documentElement.hasAttribute('data-windows-titlebar')
  const drawer = darwin || windowsTitlebar ? narrow : viewport < RAIL_MIN || (narrow && layoutInfo.narrowExpanded)
  const rail = !drawer && narrow
  const sidebarCollapsed = drawer || rail ? !layoutInfo.narrowExpanded : layoutInfo.sidebar === 0
  const sidebarPreference = sidebarCollapsed
    ? 0
    : layoutInfo.sidebar === 0 ? SIDEBAR_DEFAULT : layoutInfo.sidebar
  const wide = layoutInfo.rightbarShown && layoutInfo.rightbarWide
  // The Windows title bar menu stands outside the frame and starts after a collapsed sidebar's controls.
  useLayoutEffect(() => {
    if (!sidebarCollapsed) return
    const root = document.documentElement
    root.setAttribute('data-frame-sidebar-collapsed', '')
    return () => { root.removeAttribute('data-frame-sidebar-collapsed') }
  }, [sidebarCollapsed])
  const drawerOpen = drawer && !sidebarCollapsed && !wide
  const collapsedWidth = rail ? SIDEBAR_COLLAPSED : 0
  // Windows keeps fixed caption controls inside the zero-width column.
  const sidebarHidden = !drawer && !rail && !windowsTitlebar && sidebarCollapsed
  const leftTrack = drawer ? 0 : sidebarCollapsed ? collapsedWidth : sidebarPreference
  const hierarchical = useBreadcrumbs(crumbs => crumbs.length > 0)
  const sidePeekOpen = useSidePeek(state => state.target !== undefined)
  const renderPeek = useCallback((target: PeekTarget) =>
    renderSlot('shell.peek', { id: target.id }, { entryKey: target.kind }), [renderSlot])
  const sidebarColRef = useRef<HTMLDivElement>(null)
  const closeDrawer = useCallback(() => {
    actions.setNarrowExpanded(false)
  }, [actions])
  const leadingSeatRef = useRef<HTMLDivElement>(null)
  // Read before the commit that removes the seat, while its focused control still exists.
  const leadingHadFocus = leadingSeatRef.current?.contains(document.activeElement) === true
  const wasHidden = useRef(sidebarHidden)
  useLayoutEffect(() => {
    // The column stays mounted while it is hidden.
    const column = sidebarColRef.current as HTMLDivElement
    const columnHadFocus = column.contains(document.activeElement)
    // An inert column refuses focus, so it opens before its toggle takes the focus.
    column.inert = wide || sidebarHidden || (drawer && !drawerOpen)
    // The toggle that had focus leaves view with its column or seat; focus follows to its counterpart.
    if (wasHidden.current !== sidebarHidden) {
      wasHidden.current = sidebarHidden
      if (sidebarHidden && columnHadFocus) leadingSeatRef.current?.querySelector('button')?.focus()
      else if (!sidebarHidden && leadingHadFocus) column.querySelector<HTMLElement>('[data-sidebar-toggle]')?.focus()
    }
  }, [drawer, drawerOpen, sidebarHidden, leadingHadFocus, wide])
  useModalLayer(sidebarColRef, drawerOpen, closeDrawer)
  // Opening on a narrow frame collapses the left sidebar. Eligibility must
  // include that space before the occupant's first shown report arrives.
  const normalSidebar = drawer ? 0 : sidebarPreference
  const trailingInset = darwin ? 0 : SESSION_INSET
  const leadingInset = leftTrack === 0 ? trailingInset : 0
  const maxRightbar = rightbarMax(viewport)
  const effectiveRightbar = layoutInfo.rightbar ?? defaultRightbarWidth(viewport)
  const normal = computeColumns(
    viewport, normalSidebar, effectiveRightbar, collapsedWidth, leadingInset, trailingInset,
  )
  // A panel that cannot fit beside the Conversation docks in a row under it.
  const below = normal.rightbar === 0
  const dockedBelow = below && layoutInfo.rightbarShown
  const dockedBeside = !below && layoutInfo.rightbarShown
  const cols = computeColumns(
    viewport, drawer ? 0 : sidebarPreference, dockedBeside ? normal.rightbar : 0, collapsedWidth, leadingInset, trailingInset,
  )
  const panelWidth = wide ? viewport : normal.rightbar
  const colsRef = useRef(cols)
  colsRef.current = cols
  const rightbarWidth = useRef(normal.rightbar)
  rightbarWidth.current = normal.rightbar

  // The drag base is the rendered width captured at drag start (grabbing a
  // concession-clamped panel must not jump back to the stored preference);
  // it stays frozen for the whole gesture so dx deltas do not compound.
  const sidebarBase = useRef(0)
  const rightbarBase = useRef(0)
  // Track-level transitions pause for the whole gesture: eased tracks would
  // detach the column edge from the pointer (AppFrame.module.css).
  const [dragging, setDragging] = useState(false)
  // Track easing is scoped to a discrete sidebar toggle: data-animating goes
  // up when the collapse state flips and comes down at transition end (timeout
  // as the reduced-motion fallback). The right panel takes its track at once.
  // Steady-state viewport updates stay instant (AppFrame.module.css), and so
  // does a toggle arriving together with a viewport change — that is the
  // responsive auto-collapse firing mid window-resize, where easing would
  // chase the live window edge. The counter restarts the settle window when a
  // re-toggle interrupts a running transition.
  const [animating, setAnimating] = useState(0)
  const previousCollapsed = useRef(sidebarCollapsed)
  const previousViewport = useRef(viewport)
  useLayoutEffect(() => {
    const viewportChanged = previousViewport.current !== viewport
    previousViewport.current = viewport
    if (previousCollapsed.current === sidebarCollapsed) return
    previousCollapsed.current = sidebarCollapsed
    if (viewportChanged) return
    setAnimating(token => token + 1)
  }, [sidebarCollapsed, viewport])
  useEffect(() => {
    if (animating === 0) return
    const frame = frameRef.current
    /* v8 ignore next -- the ref is always attached by effect time: the frame div renders unconditionally. */
    if (frame === null) return
    const settle = () => { setAnimating(0) }
    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target === frame && event.propertyName === 'grid-template-columns') settle()
    }
    frame.addEventListener('transitionend', onTransitionEnd)
    const timer = setTimeout(settle, 600)
    return () => {
      frame.removeEventListener('transitionend', onTransitionEnd)
      clearTimeout(timer)
    }
  }, [animating])
  const onDragEnd = useCallback(() => { setDragging(false) }, [])
  const onSidebarStart = useCallback(() => { sidebarBase.current = colsRef.current.sidebar; setDragging(true) }, [])
  const onSidebarDrag = useCallback((dx: number) => {
    actions.setSidebar(sidebarBase.current + dx)
  }, [actions])
  const onRightbarStart = useCallback(() => { rightbarBase.current = rightbarWidth.current; setDragging(true) }, [])
  const onRightbarDrag = useCallback((dx: number) => {
    actions.setRightbar(rightbarBase.current - dx)
  }, [actions])
  const productTitle = process.env.ORSUS_CLIENT_TITLE ?? t('brand.localBuild')
  // The rendered template lets the grid solve the squeeze natively: the centre
  // declares its protected minimum and the right column bids up to the clamped
  // preference, so a window resize lands in the same layout pass as the frame
  // edge. The JS solve lags the viewport by a ResizeObserver + rAF frame; when
  // it priced the squeeze itself, the centre column absorbed each width change
  // whole and was corrected two frames later — visible jitter. cols keeps only
  // the discrete decisions (track present, collapse state) and the drag base.
  // Keep the covered conversation at its normal size so scroll anchors survive restoration.
  const panelTracks = dockedBeside
    ? `minmax(${leadingInset + CENTER_MIN}px, 1fr) minmax(0px, ${effectiveRightbar + trailingInset}px)`
    : 'minmax(0px, 1fr) minmax(0px, 0px)'
  const sidebarWidth = drawer ? Math.min(DRAWER_WIDTH, viewport - DRAWER_GUTTER) : cols.sidebar
  const sidebar = useMemo(() => renderSlot('sidebar', {
    collapsed: !drawer && sidebarCollapsed,
    width: sidebarWidth,
    ...(drawer ? { onNavigate: closeDrawer, drawer: true } : {}),
  }), [renderSlot, drawer, sidebarCollapsed, sidebarWidth, closeDrawer])
  const main = useMemo(() => (
    <MainPanel usePanelInfo={usePanelInfo} renderSlot={renderSlot} />
  ), [usePanelInfo, renderSlot])
  const overlays = useMemo(() => renderSlot('shell.overlay', {}), [renderSlot])
  const ambient = useMemo(() => renderSlot('shell.ambient', {}), [renderSlot])
  // Seat over the main panels' top-left corner for a sidebar that is out of
  // view: a closed drawer or a hidden column. The Windows zero-width collapse
  // keeps its controls in the caption row (ui-sidebar). AppFrame.module.css publishes the matching
  // --dsw-frame-leading-clearance under the same conditions.
  const leading = useMemo(() => renderSlot('shell.leading', {}), [renderSlot])
  const leadingMounted = !wide && (drawer ? !drawerOpen : sidebarHidden)
  useLayoutEffect(() => {
    const frame = frameRef.current
    if (frame === null) return
    const panel = frame.querySelector<HTMLElement>('[data-rightbar-col]')
    if (wide && panel !== null && !panel.contains(document.activeElement) &&
      (document.activeElement === document.body || frame.contains(document.activeElement))) {
      panel.querySelector<HTMLElement>('[data-sidebar-right-open] [data-sidebar-right-mode="push"]')?.focus({ preventScroll: true })
    }
    for (const region of frame.querySelectorAll<HTMLElement>(':scope > main, :scope > [data-shell-bottom]')) {
      region.inert = wide
    }
  }, [wide])
  const dialogTrail = useMemo<DialogTrail>(() => ({
    ...dialogCommands,
    renderTrail: (id, heading) => <DialogContextTrail dialogId={id} heading={heading} useTrail={useTrail} useDialogTrail={useDialogTrail}
      usePanelInfo={usePanelInfo} useSessions={useSessions} getPanelTrailLabel={getPanelTrailLabel}
      returnFromDialog={returnFromDialog} trailText={trailText} />,
  }), [dialogCommands, useTrail, useDialogTrail, usePanelInfo, useSessions, getPanelTrailLabel, returnFromDialog, trailText])

  const frame = (
    <div
      ref={frameRef}
      className={css.frame}
      style={{ gridTemplateColumns: `${cols.sidebar}px ${panelTracks}` }}
      data-sidebar-collapsed={sidebarCollapsed || undefined}
      data-rail={rail || undefined}
      data-drawer={drawer || undefined}
      data-drawer-open={drawerOpen || undefined}
      data-sidebar-hidden={sidebarHidden || undefined}
      data-rightbar-collapsed={(!wide && cols.rightbar === 0) || undefined}
      data-rightbar-beside={dockedBeside || undefined}
      data-rightbar-below={dockedBelow || undefined}
      data-rightbar-fullscreen={wide || undefined}
      data-own-page-header={ownHeader || undefined}
      data-side-peek-open={sidePeekOpen || undefined}
      data-dragging={dragging || undefined}
      data-animating={animating > 0 || undefined}
    >
      <DocumentTitle
        productTitle={productTitle}
        useSessions={useSessions}
        usePanelInfo={usePanelInfo}
      />
      {drawer && <CloseDrawerOnNavigation open={drawerOpen} close={closeDrawer} usePanelInfo={usePanelInfo} useSessions={useSessions} />}
      <div ref={sidebarColRef} className={css.sidebarCol} tabIndex={drawer ? -1 : undefined}
        role={drawerOpen ? 'dialog' : undefined} aria-modal={drawerOpen || undefined}
        aria-label={drawerOpen ? trailText('drawer.label') : undefined}
        data-shortcut-modal={drawerOpen ? 'sidebar-drawer' : undefined}>
        {sidebar}
      </div>
      {drawerOpen && <button type="button" className={css.scrim} tabIndex={-1} aria-label={trailText('drawer.close')}
        onClick={closeDrawer} />}
      <CenterColumn>
        <div ref={centerRef} className={css.centerMain} data-own-header={ownHeader || undefined}>
          <div ref={noticesRef} className={css.notices}>
            <HostConnectionBanner useConnectionState={useConnectionState} reconnectHost={reconnectHost} trailText={trailText} />
            {renderSlot('shell.notice', {})}
          </div>
          <TopBar usePanelInfo={usePanelInfo} renderSlot={renderSlot}>
            {(actions, root, hideEmpty) => hierarchical && !hideEmpty
              ? <HierarchyBar useBreadcrumbs={useBreadcrumbs} trailText={trailText} barActions={actions}
                spaceRoot={(drawer || sidebarCollapsed) && root} />
              : <ContextTrailBar useTrail={useTrail} returnTo={returnTo} trailText={trailText} useDialogTrail={useDialogTrail}
                actions={actions} hideEmpty={hideEmpty} />}
          </TopBar>
          {main}
        </div>
        <div ref={setPagePanelSeat} className={css.pagePanelSeat} data-page-panel-seat />
        <SidePeekHost useSidePeek={useSidePeek} backPeek={backPeek} closePeek={closePeek} expandPeek={expandPeek}
          guardPeek={guardPeek} renderPeek={renderPeek} trailText={trailText} />
        <div className={css.ambientSeat} data-shell-ambient>{ambient}</div>
      </CenterColumn>
      <RightbarColumn>
        {renderSlot('rightbar', { width: panelWidth, below: below && !wide })}
      </RightbarColumn>
      <div className={css.bottomRow} data-shell-bottom>
        {renderSlot('shell.bottom', {})}
      </div>
      <div className={css.overlayLayer} data-shell-overlay>
        {overlays}
      </div>
      {leadingMounted && (
        <div ref={leadingSeatRef} className={css.leadingSeat} data-shell-leading>
          {leading}
        </div>
      )}
      {/* The collapsed rail is fixed-width: no resize handle while closed. */}
      {!wide && !drawer && !sidebarCollapsed && <DragHandle side="sidebar" left={cols.sidebar} onStart={onSidebarStart} onDrag={onSidebarDrag} onEnd={onDragEnd}
        keyboard={{ label: trailText('column.resize'), value: cols.sidebar, min: SIDEBAR_MIN, max: SIDEBAR_MAX,
          resize: (px) => { actions.setSidebar(px ?? SIDEBAR_DEFAULT) } }} />}
      {dockedBeside && !wide && (
        <DragHandle side="rightbar" left={viewport - normal.rightbar - trailingInset} onStart={onRightbarStart} onDrag={onRightbarDrag} onEnd={onDragEnd}
          keyboard={{ label: trailText('rightbar.resize'), value: normal.rightbar, min: RIGHTBAR_MIN,
            max: maxRightbar, resize: actions.setRightbar }} />
      )}
    </div>
  )
  const entitySurfaceHost = useMemo<EntitySurfaceHost>(() => ({
    renderChip: chipProps => renderSlot('entity.chip', chipProps),
    renderEmbed: embedProps => renderSlot('entity.embed', embedProps),
    ...(openEntity === undefined ? {} : { open: openEntity }),
  }), [renderSlot, openEntity])
  return (
    <kit.LabCopyContext.Provider value={labCopy}>
      <LabToastHost>
        <PagePanelSeatContext.Provider value={pagePanelSeat}>
          <RightPanelContext.Provider value={rightPanelHost}>
            <DialogTrailContext.Provider value={dialogTrail}>
              <EntitySurfaceContext.Provider value={entitySurfaceHost}>{frame}</EntitySurfaceContext.Provider>
            </DialogTrailContext.Provider>
          </RightPanelContext.Provider>
        </PagePanelSeatContext.Provider>
      </LabToastHost>
    </kit.LabCopyContext.Provider>
  )
}
