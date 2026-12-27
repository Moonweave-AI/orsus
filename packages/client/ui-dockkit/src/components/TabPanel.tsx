/**
 * The docked surface's one tab strip (drag source, drop target, the surface's
 * controls) and one pane's body with the dock preview overlay. Presentational;
 * every gesture leaves through `PaneCallbacks`, and a body comes from `renderTab`.
 *
 * The strip lists every docked pane's tabs in pane order, as one tablist. A chip
 * carries its type's icon, a title, and its close control; the context menu
 * (secondary press) carries the same close plus whatever the embedder appends.
 * The focused docked pane's active tab is the selected chip; while several panes
 * are shown, each pane's active chip is ringed. Between neighbouring chips sits
 * a slot, blank until a drag targets that index, when it draws the drop caret,
 * so a caret never widens the row; the two end slots exist only while targeted.
 * The chip box is the strip's one shrinking part: what no longer fits scrolls
 * there, keeping the selected chip in view, and the add control, the split
 * control and the embedder's chrome after it keep their width.
 */
import { Fragment, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import clsx from 'clsx'
import { EmptyState, IconCloseOutlineMedium, IconCompareSplitOutlineRegular, IconPlusOutlineRegular, Tooltip } from '@moonweaveai/orsus-client-ui-primitives'
import type { DockZone, LayoutState, PaneNode, TabId } from '../contract/types.ts'
import { activeDockPaneId } from '../engine/planner.ts'
import { dockPaneIds, getPane, getTab } from '../engine/tree.ts'
import { panelDomId, tabDomId, type PaneCallbacks, type SplitBlock } from './render.ts'
import { TabMenu } from './TabMenu.tsx'
import { TabTitle } from './TabTitle.tsx'
import css from './dockkit.module.css'

/**
 * The ic_ds_panel_left_outline_16 frame alone: its outer and inner rounded
 * rectangles as one even-odd ring, without the divider. The glyphs below draw
 * inside it so they read as siblings of the panel controls beside them.
 */
const PANEL_FRAME = 'M9.67272 0.522841C10.8339 0.522841 11.76 0.522714 12.4963 0.602493C13.2453 0.683657 13.8789 0.854248 14.4264 1.25197C14.7504 1.48739 15.0355 1.77247 15.2709 2.0965C15.6686 2.64394 15.8392 3.27758 15.9204 4.02655C16.0002 4.7629 16 5.68895 16 6.85014V9.14986C16 10.3111 16.0002 11.2371 15.9204 11.9735C15.8392 12.7224 15.6686 13.3561 15.2709 13.9035C15.0355 14.2275 14.7504 14.5126 14.4264 14.748C13.8789 15.1458 13.2453 15.3163 12.4963 15.3975C11.76 15.4773 10.8339 15.4772 9.67272 15.4772H6.3273C5.16611 15.4772 4.24006 15.4773 3.50371 15.3975C2.75474 15.3163 2.1211 15.1458 1.57366 14.748C1.24963 14.5126 0.964549 14.2275 0.729131 13.9035C0.331407 13.3561 0.160817 12.7224 0.0796529 11.9735C-0.000126137 11.2371 1.25338e-09 10.3111 1.25338e-09 9.14986V6.85014C1.25329e-09 5.68895 -0.000126137 4.7629 0.0796529 4.02655C0.160817 3.27758 0.331407 2.64394 0.729131 2.0965C0.964549 1.77247 1.24963 1.48739 1.57366 1.25197C2.1211 0.854248 2.75474 0.683657 3.50371 0.602493C4.24006 0.522714 5.16611 0.522841 6.3273 0.522841H9.67272ZM4.1828 14.0873L5.54303 14.1118C5.78636 14.1128 6.04709 14.1169 6.3273 14.1169H9.67272C10.8639 14.1169 11.7032 14.1164 12.3493 14.0465C12.9824 13.9779 13.3497 13.8494 13.6268 13.6482C13.8354 13.4966 14.0195 13.3125 14.1711 13.1039C14.3723 12.8268 14.5007 12.4595 14.5693 11.8264C14.6393 11.1803 14.6398 10.341 14.6398 9.14986V6.85014C14.6398 5.65896 14.6393 4.81967 14.5693 4.1736C14.5007 3.54048 14.3723 3.17318 14.1711 2.89609C14.0195 2.68747 13.8354 2.50337 13.6268 2.35179C13.3497 2.1506 12.9824 2.02212 12.3493 1.95353C11.7032 1.88358 10.8639 1.88307 9.67272 1.88307H6.3273C6.04709 1.88307 5.78636 1.8862 5.54303 1.88715L4.1828 1.91166C3.99125 1.9216 3.8148 1.93577 3.65076 1.95353C3.01764 2.02212 2.65034 2.1506 2.37325 2.35179C2.16463 2.50337 1.98052 2.68747 1.82895 2.89609C1.62776 3.17318 1.49928 3.54048 1.43069 4.1736C1.36074 4.81967 1.36023 5.65896 1.36023 6.85014V9.14986C1.36023 10.341 1.36074 11.1803 1.43069 11.8264C1.49928 12.4595 1.62776 12.8268 1.82895 13.1039C1.98052 13.3125 2.16463 13.4966 2.37325 13.6482C2.65034 13.8494 3.01764 13.9779 3.65076 14.0465C3.81478 14.0642 3.99127 14.0774 4.1828 14.0873Z'

/**
 * The drop hint's fill per zone: the half or the whole a release would fill
 * drawn solid, so the hint names its zone before its caption is read. A half
 * is drawn out to the frame's outer edge, under the ring, so its visible edge
 * is exactly the ring's inner edge with no seam at the corners; the whole sits
 * one stroke inside the frame so the ring stays visible around it.
 */
const ZONE_FILL: Record<DockZone, string> = {
  center: 'M4.56 3.48H11.44A1.6 1.6 0 0 1 13.04 5.08V10.92A1.6 1.6 0 0 1 11.44 12.52H4.56A1.6 1.6 0 0 1 2.96 10.92V5.08A1.6 1.6 0 0 1 4.56 3.48Z',
  left: 'M4 0.523H8V15.477H4A4 4 0 0 1 0 11.477V4.523A4 4 0 0 1 4 0.523Z',
  right: 'M8 0.523H12A4 4 0 0 1 16 4.523V11.477A4 4 0 0 1 12 15.477H8Z',
  top: 'M0 8V4.523A4 4 0 0 1 4 0.523H12A4 4 0 0 1 16 4.523V8Z',
  bottom: 'M0 8H16V11.477A4 4 0 0 1 12 15.477H4A4 4 0 0 1 0 11.477Z',
}

/** The drop hint's glyph: the panel frame with the zone's fill drawn solid. */
function ZoneGlyph({ zone }: { readonly zone: DockZone }): ReactNode {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path fillRule="evenodd" clipRule="evenodd" d={PANEL_FRAME} fill="currentColor" />
      <path d={ZONE_FILL[zone]} fill="currentColor" />
    </svg>
  )
}

/**
 * One landing card, inset inside the region a release would fill: a dashed
 * frame, the zone's glyph, and its caption. `active` is the region under the
 * pointer; a sibling shown for orientation only draws quieter.
 */
function DockHint({ zone, active, labels }: {
  readonly zone: DockZone
  readonly active: boolean
  readonly labels: PaneCallbacks['labels']
}): ReactNode {
  return (
    <div className={css.dockHint} data-dockkit-dock-zone={zone} data-dockkit-drop-active={active || undefined}>
      <div className={css.dockHintCard}>
        <ZoneGlyph zone={zone} />
        <span className={css.dockHintLabel}>{labels.dropZone[zone]}</span>
      </div>
    </div>
  )
}

/**
 * The chip a navigation key moves focus to, in the WAI-ARIA tabs pattern with
 * manual activation: Left and Right step through the strip and wrap, Home and
 * End jump to its ends. Selecting is a separate key.
 * @returns the chip to focus, or `undefined` when the key is not a navigation key.
 */
function chipToFocus(key: string, tabs: readonly TabId[], tabId: TabId): TabId | undefined {
  const count = tabs.length
  const index = tabs.indexOf(tabId)
  switch (key) {
    case 'ArrowLeft': return tabs[(index - 1 + count) % count]
    case 'ArrowRight': return tabs[(index + 1) % count]
    case 'Home': return tabs[0]
    case 'End': return tabs.at(-1)
    default: return undefined
  }
}

/** Whether a key selects the focused chip. */
function selects(key: string): boolean {
  return key === 'Enter' || key === ' '
}

/** Room left between the active chip and the edge of the chip box it was scrolled past. */
const CHIP_MARGIN = 2

/**
 * Keep the selected chip in the chip box's view when the selected tab, the row of
 * chips, or the box's width changes. A chip already in view moves nothing.
 */
function useActiveChipInView(
  box: RefObject<HTMLDivElement | null>,
  chips: ReadonlyMap<TabId, HTMLElement>,
  order: string,
  activeTabId: TabId | undefined,
): void {
  useLayoutEffect(() => {
    const element = box.current
    const chip = activeTabId === undefined ? undefined : chips.get(activeTabId)
    if (element === null || chip === undefined) return undefined
    const reveal = (): void => {
      const bounds = element.getBoundingClientRect()
      const rect = chip.getBoundingClientRect()
      if (rect.left < bounds.left) element.scrollLeft += rect.left - bounds.left - CHIP_MARGIN
      else if (rect.right > bounds.right) element.scrollLeft += rect.right - bounds.right + CHIP_MARGIN
    }
    reveal()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(reveal)
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [box, chips, order, activeTabId])
}

/** Why the split control cannot act right now. */
function splitBlockedTitle(labels: PaneCallbacks['labels'], block: SplitBlock): string {
  switch (block) {
    case 'budget': return labels.splitPaneDisabled
    case 'width': return labels.splitPaneNarrow
  }
}

/** What the one strip needs: the live layout, the gestures, and what is shown of the docked panes. */
export interface TabStripProps {
  readonly state: LayoutState
  readonly callbacks: PaneCallbacks
  /** Whether one docked pane is shown alone, so no chip is ringed. */
  readonly maximized: boolean
  /** Whether the embedder's docked area is collapsed or off screen: the strip is inert and invisible. */
  readonly dormant: boolean
}

/** A keyboard selection or move whose chip takes the focus back once the layout changed. */
interface FocusRequest {
  readonly tabId: TabId
  readonly origin: Element | null
  readonly state: LayoutState
}

/**
 * The strip over all docked panes. Its add and split controls act on the focused docked pane.
 * @param props - layout, gestures and presentation.
 * @returns the strip without a content container.
 */
export function TabStrip({ state, callbacks, maximized, dormant }: TabStripProps): ReactNode {
  // The open context menu and the chip that opened it; the menu positions
  // itself against that chip from its portal.
  const [menu, setMenu] = useState<{ readonly tabId: TabId; readonly anchor: HTMLElement } | undefined>(undefined)
  // The mounted chips by tab, for the keys that move focus between them.
  const [chips] = useState(() => new Map<TabId, HTMLElement>())
  const strip = useRef<HTMLDivElement | null>(null)
  const stripTabs = useRef<HTMLDivElement | null>(null)
  const focusRequest = useRef<FocusRequest>()
  const [addAnchor, setAddAnchor] = useState<HTMLElement | null>(null)
  const panes = dockPaneIds(state).map(id => getPane(state, id))
  const focused = getPane(state, activeDockPaneId(state))
  const entries = panes.flatMap(pane => pane.tabs.map((tabId, index) => ({ pane, tabId, index })))
  const tabIds = entries.map(entry => entry.tabId)
  const selectedTabId = focused.activeTabId
  const ringed = panes.length > 1 && !maximized
  useActiveChipInView(stripTabs, chips, tabIds.join(' '), selectedTabId)
  useLayoutEffect(() => {
    // The ref targets an unconditional element attached before this effect.
    const element = strip.current as HTMLDivElement
    element.inert = dormant
    const active = document.activeElement
    if (dormant && active instanceof HTMLElement && element.contains(active)) active.blur()
  }, [dormant])
  useLayoutEffect(() => {
    const request = focusRequest.current
    if (request === undefined || request.state === state) return
    focusRequest.current = undefined
    const active = document.activeElement
    // Preserve deliberate focus taken by another control or the newly shown body.
    if (active !== null && active !== document.body && active !== document.documentElement && active !== request.origin) return
    chips.get(request.tabId)?.focus({ preventScroll: true })
  }, [state, chips])
  const block = callbacks.splitBlock(focused.id)
  const target = callbacks.dropTarget
  const caret = target?.kind === 'strip' ? target : undefined
  const caretAt = (pane: PaneNode, index: number): boolean => caret?.paneId === pane.id && caret.index === index
  const last = entries.at(-1)

  const requestFocus = (tabId: TabId): void => {
    focusRequest.current = { tabId, origin: document.activeElement, state }
  }

  /** Select a tab from a click or a key, unless it is the selected tab of the active pane already: that changes nothing. */
  const activate = (pane: PaneNode, tabId: TabId): void => {
    if (state.activePaneId === pane.id && pane.activeTabId === tabId) return
    requestFocus(tabId)
    callbacks.onFocusTab(tabId)
  }

  const focusChip = (tabId: TabId): void => {
    const chip = chips.get(tabId)
    /* v8 ignore next -- every tab in the strip has a mounted chip, registered by its ref. */
    if (chip === undefined) return
    chip.focus()
  }

  return (
    // The window drag claim is withdrawn while any pane floats: a floating panel
    // earlier in the document than this row (`FloatLayer` mounts anywhere) would
    // have its own subtraction overridden by the row's drag box.
    <div ref={strip} className={clsx(css.tabStrip, css.dockStrip)} data-dockkit-strip={focused.id}
      data-dockkit-pane-of={focused.id}
      data-dockkit-strip-dormant={dormant || undefined}
      data-dockkit-strip-has-chrome={callbacks.chrome === undefined ? undefined : ''}
      data-window-drag={state.floats.length === 0 ? true : undefined}>
      <div ref={stripTabs} className={css.stripTabs} role="tablist" aria-label={callbacks.labels.tabStrip} data-dockkit-strip-tabs={focused.id}
        onWheel={(event) => { if (event.deltaX === 0 && !event.ctrlKey) event.currentTarget.scrollLeft += event.deltaY }}>
        {entries.map(({ pane, tabId, index }, position) => {
          const tab = getTab(state, tabId)
          const active = tabId === pane.activeTabId
          const selected = tabId === selectedTabId
          // The end of one pane's run and the start of the next are one visual slot.
          const previous = entries[position - 1]
          const caretIndex = caretAt(pane, index) ? index
            : index === 0 && previous !== undefined && caretAt(previous.pane, previous.index + 1) ? previous.index + 1
              : undefined
          return (
            <Fragment key={tabId}>
              {(position > 0 || caretIndex !== undefined) && (
                <div
                  className={clsx(css.slot, caretIndex !== undefined && css.slotCaret)}
                  data-dockkit-caret={caretIndex}
                />
              )}
              <div
                role="tab"
                id={tabDomId(callbacks.idPrefix, tabId)}
                aria-selected={selected}
                aria-controls={callbacks.panelPerTab ? panelDomId(callbacks.idPrefix, tabId)
                  : active ? panelDomId(callbacks.idPrefix, pane.id) : undefined}
                tabIndex={selected || (selectedTabId === undefined && position === 0) ? 0 : -1}
                className={clsx(
                  css.tab,
                  ringed && active && css.tabShown,
                  selected && css.tabActive,
                  callbacks.draggingTabId === tabId && css.tabDragging,
                )}
                data-dockkit-tab={tabId}
                data-dockkit-pane-of={pane.id}
                data-dockkit-tab-shown={ringed && active || undefined}
                ref={(element) => {
                  if (element === null) chips.delete(tabId)
                  else chips.set(tabId, element)
                }}
                // Focus lands on click, not on press: a state change between
                // pointerdown and the first pointermove rebuilds this subtree,
                // and Chromium cancels the pointer when the pressed element is
                // replaced — which would abandon every drag. A drag that ends
                // elsewhere fires no click, and its own operation carries focus.
                onPointerDown={(event) => {
                  // A secondary press is the menu, never a drag.
                  if (event.button === 2) return
                  callbacks.onTabPressed(tabId, event)
                }}
                onClick={() => { activate(pane, tabId) }}
                onKeyDown={(event) => {
                  // Keys on the chip's nested close control are that control's.
                  if (event.target !== event.currentTarget) return
                  if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey
                    && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
                    event.preventDefault()
                    requestFocus(tabId)
                    callbacks.onMoveTab(tabId, event.key === 'ArrowLeft' ? -1 : 1)
                    return
                  }
                  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return
                  const next = chipToFocus(event.key, tabIds, tabId)
                  if (next !== undefined) {
                    event.preventDefault()
                    focusChip(next)
                    return
                  }
                  if (event.key === 'Delete') {
                    event.preventDefault()
                    callbacks.onCloseTab(tabId)
                    return
                  }
                  if (selects(event.key)) {
                    event.preventDefault()
                    activate(pane, tabId)
                  }
                }}
                onDoubleClick={() => { callbacks.onTabDoubleClick?.(pane.id) }}
                onAuxClick={(event) => {
                  if (event.button !== 1) return
                  event.preventDefault()
                  callbacks.onCloseTab(tabId)
                }}
                onContextMenu={(event) => {
                  event.preventDefault()
                  const anchor = event.currentTarget
                  setMenu(current => current?.tabId === tabId ? undefined : { tabId, anchor })
                }}
              >
                <TabTitle tab={tab} render={callbacks.renderTabTitle} />
                <Tooltip disabled={menu !== undefined} label={callbacks.labels.closeTab} shortcutKeys={callbacks.labels.closeTabKeys} side="bottom" delayMs={500}>
                  <button
                    type="button"
                    className={css.tabClose}
                    tabIndex={-1}
                    aria-label={callbacks.labels.closeTabNamed?.(tab.title) ?? callbacks.labels.closeTab}
                    aria-keyshortcuts={callbacks.labels.closeTabShortcut}
                    data-dockkit-tab-close={tabId}
                    // A nested control stops its own press: otherwise the press
                    // starts a drag, captures the pointer, and this click never lands.
                    onPointerDown={(event) => { event.stopPropagation() }}
                    onClick={(event) => {
                      event.stopPropagation()
                      callbacks.onCloseTab(tabId)
                    }}
                    // A close that asks first leaves the chip; its second click is not the chip's double-click.
                    onDoubleClick={(event) => { event.stopPropagation() }}
                  >
                    <IconCloseOutlineMedium size={14} />
                  </button>
                </Tooltip>
                {menu?.tabId === tabId && (
                  <TabMenu
                    labels={callbacks.labels}
                    anchor={menu.anchor}
                    onClose={() => { setMenu(undefined); callbacks.onCloseTab(tabId) }}
                    onDismiss={() => { setMenu(undefined) }}
                    extras={callbacks.renderTabMenuItems?.(tab, () => { setMenu(undefined) })}
                  />
                )}
              </div>
            </Fragment>
          )
        })}
        {last !== undefined && caretAt(last.pane, last.index + 1) && (
          <div className={clsx(css.slot, css.slotCaret)} data-dockkit-caret={last.index + 1} />
        )}
      </div>
      {(callbacks.renderAddMenu !== undefined || callbacks.canAddTab(focused.id)) && (
        <Tooltip label={callbacks.labels.addTab} side="bottom" delayMs={500}>
          <button
            type="button"
            className={css.addTab}
            aria-label={callbacks.labels.addTab}
            data-dockkit-add-tab={focused.id}
            aria-haspopup={callbacks.renderAddMenu === undefined ? undefined : 'menu'}
            aria-expanded={callbacks.renderAddMenu === undefined ? undefined : addAnchor !== null}
            onClick={(event) => {
              if (callbacks.renderAddMenu === undefined) { callbacks.onAddTab(focused.id); return }
              const anchor = event.currentTarget
              setAddAnchor(current => current === null ? anchor : null)
            }}
          >
            <IconPlusOutlineRegular size={16} />
          </button>
        </Tooltip>
      )}
      {addAnchor !== null && callbacks.renderAddMenu !== undefined && (
        <TabMenu
          labels={callbacks.labels}
          anchor={addAnchor}
          anchorToggles
          onClose={undefined}
          onDismiss={() => { setAddAnchor(null) }}
          extras={callbacks.renderAddMenu(focused.id, () => { setAddAnchor(null) }, block)}
        />
      )}
      {callbacks.renderAddMenu === undefined && !(callbacks.hideSplitWhenBlocked && block !== undefined) && (
        <Tooltip label={block === undefined ? callbacks.labels.splitPane : splitBlockedTitle(callbacks.labels, block)} shortcutKeys={callbacks.labels.splitPaneKeys} side="bottom" delayMs={500}>
          <span
            tabIndex={block === undefined ? undefined : 0}
            aria-label={block === undefined ? undefined : splitBlockedTitle(callbacks.labels, block)}
          >
            <button
              type="button"
              className={css.iconButton}
              aria-label={callbacks.labels.splitPane}
              aria-keyshortcuts={callbacks.labels.splitPaneShortcut}
              disabled={block !== undefined}
              data-dockkit-split-button={focused.id}
              data-dockkit-split-blocked={block}
              onClick={() => { callbacks.onSplitPane(focused.id) }}
            >
              <IconCompareSplitOutlineRegular size={16} />
            </button>
          </span>
        </Tooltip>
      )}
      {/* The embedder's surface-wide controls, at the surface's corner. */}
      {callbacks.chrome !== undefined && (
        <div className={css.stripChrome} data-dockkit-strip-chrome>{callbacks.chrome}</div>
      )}
    </div>
  )
}

/** @param props - target pane and drag preview. @returns body-local drop feedback, or nothing. */
export function PaneDropHints({ pane, callbacks }: Pick<TabPanelProps, 'pane' | 'callbacks'>): ReactNode {
  const target = callbacks.dropTarget
  const zone = target?.kind === 'zone' && target.paneId === pane.id ? target.zone : undefined
  if (zone === undefined) return null
  const drawn = (side: 'left' | 'right'): 'left' | 'right' | 'top' | 'bottom' =>
    callbacks.stackedDrops ? side === 'left' ? 'top' : 'bottom' : side
  return <>
    <div className={css.dockScrim} data-dockkit-dock-scrim />
    {callbacks.horizontalDrops && zone !== 'center'
      ? <>
        <DockHint zone={drawn('left')} active={zone === 'left'} labels={callbacks.labels} />
        <DockHint zone={drawn('right')} active={zone === 'right'} labels={callbacks.labels} />
      </>
      : <DockHint zone={zone} active labels={callbacks.labels} />}
  </>
}

/** A pane and the live layout it reads its tabs from. */
export interface TabPanelProps {
  readonly state: LayoutState
  readonly pane: PaneNode
  readonly callbacks: PaneCallbacks
}

/** @param props - pane state and gestures. @returns one pane's body in the recursive, visibility-mounted layout. */
export function TabPanel({ state, pane, callbacks }: TabPanelProps): ReactNode {
  const active = pane.activeTabId === undefined ? undefined : getTab(state, pane.activeTabId)
  return (
    <section
      className={css.pane}
      data-dockkit-pane={pane.id}
      tabIndex={-1}
      data-dockkit-pane-active={state.activePaneId === pane.id || undefined}
      data-dockkit-pane-marked={state.activePaneId === pane.id && dockPaneIds(state).length > 1 || undefined}
      onClick={() => {
        if (state.activePaneId !== pane.id) callbacks.onFocusPane(pane.id)
      }}
    >
      <div
        className={css.paneBody}
        {...active !== undefined && {
          role: 'tabpanel',
          id: panelDomId(callbacks.idPrefix, pane.id),
          'aria-labelledby': tabDomId(callbacks.idPrefix, active.id),
        }}
      >
        {active === undefined
          ? <EmptyState compact illustration="docs" title={callbacks.labels.emptyPane} body={callbacks.labels.emptyPaneBody} />
          : callbacks.renderTab(active)}
        <PaneDropHints pane={pane} callbacks={callbacks} />
      </div>
    </section>
  )
}
