/**
 * Three-column shell frame, registered into the built-in 'root' slot (the web
 * shell renders only 'root'). Owns the grid tracks (sidebar | center |
 * rightbar), the drag handles (pointer capture + rAF throttle), the column
 * solve (columns.ts), and the child-slot render decisions: the sidebar slot
 * receives live parameters from that solve. The root-scoped main slot selects
 * the Conversation or a global panel. Each column occupant owns its Session
 * binding and reports the geometry it needs.
 *
 * The right column is a track, not a box: its occupant draws its panel anchored
 * to the frame's right edge at the resolved normal width, and the
 * track only decides whether the centre makes room for it. The occupant reports
 * shown/track/fullscreen through `ctx.layout`; fullscreen keeps the reported
 * track but hides the outer resize handle. Everything arrives through the framework
 * shares — zero cordis or framework imports, zero self-made hooks.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  DialogTrailContext, EntitySurfaceContext, RightPanelContext, kit, useModalLayer,
  type DialogTrail, type EntitySurfaceHost, type EntitySurfaceRef, type RightPanelHost,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { LocaleSnapshot } from '@moonweaveai/orsus-client-locale/client'
import type {
  PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore, SnapshotSelectorHook,
} from '@moonweaveai/orsus-client-ui-slots'
import { CENTER_MIN, clampWidth, computeColumns, defaultRightbarWidth, MOBILE_NAVIGATION_MAX, RAIL_MIN, RIGHTBAR_MAX_RATIO, RIGHTBAR_MIN, SIDEBAR_AUTO_COLLAPSE, SIDEBAR_COLLAPSED, SIDEBAR_DEFAULT } from './columns.ts'
import { DocumentTitle } from './DocumentTitle.tsx'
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

/** Panels that render their own header row; the shell hides its breadcrumb bar and floats trailing controls. */
const OWN_HEADER_PANELS: ReadonlySet<string> = new Set([
  'home',
  'comms-inbox',
  'comms-messages',
  'swarm',
  'org-chart',
])

/**
 * The top-bar actions seat: present for panels without their own header; panels in {@link OWN_HEADER_PANELS}
 * suppress the redundant breadcrumb row and float trailing actions inside the panel's top-right edge.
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

function CloseDrawerOnNavigation({ open, close, usePanelInfo, useSessions }:
  Pick<PropsRuntime<'root'>, 'usePanelInfo' | 'useSessions'> & { open: boolean; close: () => void }) {
  const panel = usePanelInfo(info => info.activePanelId)
  const session = useSessions(state => state.ids.find(id => (state.byId[id]?.retainedBy.mainView ?? 0) !== 0))
  const previous = useRef({ panel, session })
  useLayoutEffect(() => {
    const changed = previous.current.panel !== panel || previous.current.session !== session
    previous.current = { panel, session }
    if (open && changed) close()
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
function DragHandle(props: { side: 'sidebar' | 'rightbar'; left: number; onStart: () => void; onDrag: (dx: number) => void; onEnd: () => void }) {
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
  const viewport = layoutInfo.viewportWidth

  // Track the frame's own box, top-right chrome width, and ownHeader barControls width:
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
    const measure = () => {
      const width = el.getBoundingClientRect().width
      if (width > 0) actions.setViewportWidth(width)
      observedChrome = measureVar('[data-sidebar-right-chrome]', '--dsw-right-chrome-measured', observedChrome)
      observedBarControls = measureVar('[data-shell-bar-controls]', '--dsw-bar-controls-measured', observedBarControls)
    }
    observer.observe(el)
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
  // Desktop reopen controls occupy the frame's shell.leading seat (macOS) or
  // the Windows caption row; neither platform keeps an icon rail. On Web,
  // 860-1023px stays in a 56px icon rail with the inset panel preserved.
  const darwin = document.documentElement.dataset.platform === 'darwin'
  const windowsTitlebar = document.documentElement.hasAttribute('data-windows-titlebar')
  const drawer = darwin || windowsTitlebar ? narrow : viewport < RAIL_MIN
  const rail = !drawer && narrow
  const sidebarCollapsed = drawer || rail ? !layoutInfo.narrowExpanded : layoutInfo.sidebar === 0
  const sidebarPreference = sidebarCollapsed
    ? 0
    : layoutInfo.sidebar === 0 ? SIDEBAR_DEFAULT : layoutInfo.sidebar
  const drawerOpen = drawer && !sidebarCollapsed
  const mobile = drawer && viewport <= MOBILE_NAVIGATION_MAX
  const collapsedWidth = darwin || windowsTitlebar || drawer ? 0 : SIDEBAR_COLLAPSED
  const leftTrack = drawer ? 0 : sidebarCollapsed ? collapsedWidth : sidebarPreference
  const rightbarPreference = layoutInfo.rightbar ?? defaultRightbarWidth(viewport - leftTrack)
  const hierarchical = useBreadcrumbs(crumbs => crumbs.length > 0)
  const sidePeekOpen = useSidePeek(state => state.target !== undefined)
  const renderPeek = useCallback((target: PeekTarget) =>
    renderSlot('shell.peek', { id: target.id }, { entryKey: target.kind }), [renderSlot])
  const sidebarColRef = useRef<HTMLDivElement>(null)
  const [navigationSeat, setNavigationSeat] = useState<HTMLDivElement | null>(null)
  const closeDrawer = useCallback(() => {
    actions.setNarrowExpanded(false)
  }, [actions])
  useLayoutEffect(() => {
    if (sidebarColRef.current !== null) sidebarColRef.current.inert = drawer && !drawerOpen
  }, [drawer, drawerOpen])
  useModalLayer(sidebarColRef, drawerOpen, closeDrawer)
  const openDrawer = useCallback(() => {
    actions.setNarrowExpanded(true)
  }, [actions])
  // Opening on a narrow frame collapses the left sidebar. Eligibility must
  // include that space before the occupant's first shown report arrives.
  const normalSidebar = drawer ? 0 : sidebarPreference
  const normal = computeColumns(viewport, normalSidebar, rightbarPreference, collapsedWidth)
  const cols = computeColumns(viewport, drawer ? 0 : sidebarPreference, layoutInfo.rightbarTrack ? rightbarPreference : 0, collapsedWidth)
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
  // Track easing is scoped to a discrete open/close toggle: data-animating
  // goes up when the collapse state or the rightbar track flips and comes down
  // at transition end (timeout as the reduced-motion/covered-frame fallback).
  // Steady-state viewport updates stay instant (AppFrame.module.css), and so
  // does a toggle arriving together with a viewport change — that is the
  // responsive auto-collapse firing mid window-resize, where easing would
  // chase the live window edge. The counter restarts the settle window when a
  // re-toggle interrupts a running transition.
  const [animating, setAnimating] = useState(0)
  const trackToggle = `${sidebarCollapsed}:${layoutInfo.rightbarTrack}`
  const previousToggle = useRef(trackToggle)
  const previousViewport = useRef(viewport)
  useLayoutEffect(() => {
    const viewportChanged = previousViewport.current !== viewport
    previousViewport.current = viewport
    if (previousToggle.current === trackToggle) return
    previousToggle.current = trackToggle
    if (viewportChanged) return
    setAnimating(token => token + 1)
  }, [trackToggle, viewport])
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
  const rightbarMax = cols.rightbar === 0 ? 0 : clampWidth(rightbarPreference, RIGHTBAR_MIN, viewport * RIGHTBAR_MAX_RATIO)
  const sidebarWidth = drawer ? Math.min(288, Math.floor(viewport * 0.86)) : cols.sidebar
  const sidebar = useMemo(() => renderSlot('sidebar', {
    collapsed: !drawer && sidebarCollapsed,
    width: sidebarWidth,
    ...(drawer ? {
      onNavigate: closeDrawer,
      responsiveNavigation: { element: navigationSeat, mobile, open: drawerOpen, openDrawer },
    } : {}),
  }), [renderSlot, drawer, sidebarCollapsed, sidebarWidth, closeDrawer, navigationSeat, mobile, drawerOpen, openDrawer])
  const main = useMemo(() => (
    <MainPanel usePanelInfo={usePanelInfo} renderSlot={renderSlot} />
  ), [usePanelInfo, renderSlot])
  const overlays = useMemo(() => renderSlot('shell.overlay', {}), [renderSlot])
  const ambient = useMemo(() => renderSlot('shell.ambient', {}), [renderSlot])
  // Window-chrome seat over the main panels' top-left corner: only a fully
  // hidden sidebar column on macOS desktop leaves window chrome without a
  // home — the Windows zero-width collapse keeps its controls in the caption
  // row (ui-sidebar). AppFrame.module.css publishes the matching
  // --dsw-frame-leading-clearance under the same collapsed condition.
  const leading = useMemo(() => renderSlot('shell.leading', {}), [renderSlot])
  const leadingMounted = darwin && sidebarCollapsed && !drawer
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
      style={{
        ...(windowsTitlebar
          ? { '--dsw-windows-sidebar-width': `${cols.sidebar}px` } : {}),
        gridTemplateColumns:
          `${cols.sidebar}px minmax(${cols.rightbar === 0 ? 0 : CENTER_MIN}px, 1fr) minmax(0px, ${rightbarMax}px)`,
      }}
      data-sidebar-collapsed={sidebarCollapsed || undefined}
      data-rail={rail || undefined}
      data-drawer={drawer || undefined}
      data-drawer-open={drawerOpen || undefined}
      data-mobile={mobile || undefined}
      data-rightbar-collapsed={cols.rightbar === 0 || undefined}
      data-rightbar-fullscreen={layoutInfo.rightbarFullscreen || undefined}
      data-rightbar-instant={layoutInfo.rightbarInstant || undefined}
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
      {mobile && darwin && <div className={css.mobileChrome} aria-hidden="true" data-window-drag />}
      {drawer && <div ref={setNavigationSeat} className={css.responsiveNavigation} />}
      <CenterColumn>
        <div className={css.centerMain} data-own-header={ownHeader || undefined}>
          <HostConnectionBanner useConnectionState={useConnectionState} reconnectHost={reconnectHost} trailText={trailText} />
          {renderSlot('shell.notice', {})}
          <TopBar usePanelInfo={usePanelInfo} renderSlot={renderSlot}>
            {(actions, root, hideEmpty) => hierarchical
              ? <HierarchyBar useBreadcrumbs={useBreadcrumbs} trailText={trailText} barActions={actions} spaceRoot={root} />
              : <ContextTrailBar useTrail={useTrail} returnTo={returnTo} trailText={trailText} useDialogTrail={useDialogTrail}
                actions={actions} hideEmpty={hideEmpty} />}
          </TopBar>
          {main}
        </div>
        <SidePeekHost useSidePeek={useSidePeek} backPeek={backPeek} closePeek={closePeek} expandPeek={expandPeek}
          guardPeek={guardPeek} renderPeek={renderPeek} trailText={trailText} />
        <div className={css.ambientSeat} data-shell-ambient>{ambient}</div>
      </CenterColumn>
      <RightbarColumn>
        {renderSlot('rightbar', { width: normal.rightbar, viewportWidth: viewport, canShow: normal.rightbar > 0 })}
      </RightbarColumn>
      <div className={css.bottomRow} data-shell-bottom>
        {renderSlot('shell.bottom', {})}
      </div>
      <div className={css.overlayLayer} data-shell-overlay>
        {overlays}
      </div>
      {leadingMounted && (
        <div className={css.leadingSeat} data-shell-leading>
          {leading}
        </div>
      )}
      {/* The collapsed rail is fixed-width: no resize handle while closed. */}
      {!drawer && !sidebarCollapsed && <DragHandle side="sidebar" left={cols.sidebar} onStart={onSidebarStart} onDrag={onSidebarDrag} onEnd={onDragEnd} />}
      {layoutInfo.rightbarShown && !layoutInfo.rightbarFullscreen && normal.rightbar > 0 && (
        <DragHandle side="rightbar" left={viewport - normal.rightbar} onStart={onRightbarStart} onDrag={onRightbarDrag} onEnd={onDragEnd} />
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
        <RightPanelContext.Provider value={rightPanelHost}>
          <DialogTrailContext.Provider value={dialogTrail}>
            <EntitySurfaceContext.Provider value={entitySurfaceHost}>{frame}</EntitySurfaceContext.Provider>
          </DialogTrailContext.Provider>
        </RightPanelContext.Provider>
      </LabToastHost>
    </kit.LabCopyContext.Provider>
  )
}
