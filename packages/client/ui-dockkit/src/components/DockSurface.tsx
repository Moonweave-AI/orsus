/**
 * The docked surface: one tab strip over the split tree, plus the tab and divider gestures.
 * This is the whole kit as far as an embedder's layout column is concerned —
 * chrome around it (a rail, a header, a collapsed state) belongs to the embedder.
 *
 * A gesture only previews until it ends, then leaves through one intent, so the
 * embedder's operation sequence stays the single source of truth. Releasing a tab
 * clear of this surface floats it; releasing inside it but on no pane is not a
 * move at all.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { DockIntents, DockLabels, AddMenu, TabMenuExtras, TabRenderer } from '../contract/adapter.ts'
import type { LayoutState, PaneId, SplitId, TabId } from '../contract/types.ts'
import { clampSizes, FLOAT_DEFAULT_SIZE, MIN_PANE_FRACTION } from '../engine/constraints.ts'
import { activeDockPaneId } from '../engine/planner.ts'
import { dockPaneIds, findTabPane, getPane, getSplit } from '../engine/tree.ts'
import type { DropTarget, HalvesFit } from '../engine/geometry.ts'
import {
  containsPoint, dividerSizes, floatRectAt, insertionIndex, passedThreshold, zoneInRect,
} from '../engine/geometry.ts'
import { fitOf, measurePaneFits, paneElements, rectOf, sameFits } from './measure.ts'
import { useGesture } from './pointer.ts'
import { PaneTree, type SizePreview } from './PaneTree.tsx'
import { TabStrip } from './TabPanel.tsx'
import { TabLayout, type TabRetention } from './TabLayout.tsx'
import type { PaneCallbacks, SplitBlock } from './render.ts'
import css from './dockkit.module.css'

/** What the docked surface needs: the layout, its limits, and the outward contracts. */
export interface DockSurfaceProps {
  readonly state: LayoutState
  /**
   * Whether another pane may still be created: the pane budget. Width is the
   * kit's own concern — a pane too narrow for two working halves keeps its
   * split control disabled with `labels.splitPaneNarrow` (see README).
   */
  readonly canSplit: boolean
  /** Hide a blocked split control — pane budget spent or pane too narrow — instead of rendering it disabled; defaults to false. */
  readonly hideSplitWhenBlocked?: boolean
  /** Body drop geometry: all edge bands, or left/right halves with whole-pane moves once splitting is unavailable. */
  readonly dropZones?: 'edges' | 'horizontal'
  /** Smallest share a divider may leave a pane; defaults to the kit's fraction. */
  readonly minPaneFraction?: number
  /** Surface width in pixels below which two panes are drawn one above the other; omit to keep them side by side. */
  readonly stackBelow?: number | undefined
  /**
   * Whether the strip draws the add control while a pane is the focused one.
   * Omit to always draw it. `false` leaves the strip's end controls where they
   * are and the chips as the only shrinking part.
   */
  readonly canAddTab?: (paneId: PaneId) => boolean
  /** Menu behind the add control; see {@link AddMenu}. It takes over the split control. */
  readonly renderAddMenu?: AddMenu
  /**
   * Set to show one docked pane alone while the other stays mounted; DockLayout
   * only. The pane shown is the focused one, so selecting a tab of the covered
   * pane in the strip brings that pane forward.
   */
  readonly maximizedPane?: PaneId | undefined
  /** Double-click on a tab, after it is selected; omit for no gesture. */
  readonly onTabDoubleClick?: (paneId: PaneId) => void
  readonly intents: DockIntents
  readonly labels: DockLabels
  readonly renderTab: TabRenderer
  /**
   * What a tab's chip shows as its title; omit to show the record's `title`
   * text. An embedder-internal seam: the Sidebar dispatches it to a per-kind
   * slot, and nothing outside that embedder is expected to supply it.
   */
  readonly renderTabTitle?: TabRenderer
  /** Extra items for a tab's context menu; omit for the kit's own item only. */
  readonly renderTabMenuItems?: TabMenuExtras
  /**
   * Surface-wide controls, drawn at the far end of the tab strip so the
   * surface needs no header of its own. The kit places them; what they do is
   * the embedder's.
   */
  readonly chrome?: ReactNode
  /**
   * Called with the room rule's latest readings whenever they change, so an
   * embedder driving splits programmatically can honour the same rule the
   * split control does. A pane absent from the map has not been measured.
   */
  readonly onRoom?: (fits: ReadonlyMap<PaneId, HalvesFit>) => void
}

/** A divider drag: the split it moves and the fractions it started from. */
interface DividerDrag {
  readonly splitId: SplitId
  /** The boundary being moved: between child `index` and `index + 1`. */
  readonly index: number
  readonly axis: 'row' | 'column'
  /** Pointer coordinate along the axis at the press. */
  readonly origin: number
  /** The split's pixel extent along the axis, so travel converts to fractions. */
  readonly extent: number
  readonly sizes: readonly number[]
}

/** What the gesture is currently showing, before anything settles. */
interface Preview {
  readonly draggingTabId: TabId | undefined
  readonly dropTarget: DropTarget | undefined
  readonly sizes: SizePreview | undefined
}

const NO_PREVIEW: Preview = { draggingTabId: undefined, dropTarget: undefined, sizes: undefined }

/** Nothing measured yet: every pane fits until a reading says otherwise. */
const NO_FITS: ReadonlyMap<PaneId, HalvesFit> = new Map()

/** The default policy for the omitted callback: every pane offers the add control. */
const ALWAYS = (): boolean => true

/**
 * The pane and slot a point over the one strip stands for. The slot between two
 * panes' runs ends the earlier pane, unless the point is over the later run's first chip.
 */
function stripSlot(strip: HTMLElement, x: number): DropTarget {
  const chips = [...strip.querySelectorAll<HTMLElement>('[data-dockkit-tab]')]
  const rects = chips.map(chip => chip.getBoundingClientRect())
  const slot = insertionIndex(rects, x)
  // The attributes are the kit's own PaneIds written on render.
  const paneOf = (element: HTMLElement | undefined): PaneId | undefined => element?.dataset.dockkitPaneOf as PaneId | undefined
  const next = paneOf(chips[slot])
  const previous = paneOf(chips[slot - 1])
  const nextRect = rects[slot]
  // A drag starts on a chip, so the strip holds one before or after every slot.
  const paneId = (previous === undefined || (nextRect !== undefined && x >= nextRect.x) ? next : previous) as PaneId
  return { kind: 'strip', paneId, index: chips.slice(0, slot).filter(chip => paneOf(chip) === paneId).length }
}

/**
 * Resolve where a pointer sits inside the docked surface. An edge zone is only
 * offered where the split it would make is allowed: within the pane budget and
 * with room for two halves; otherwise the release is not a move at all.
 */
function hitTest(
  root: HTMLElement,
  x: number,
  y: number,
  canSplit: boolean,
  fits: ReadonlyMap<PaneId, HalvesFit>,
  dropZones: 'edges' | 'horizontal',
  stacked: boolean,
): DropTarget | undefined {
  const strip = root.querySelector<HTMLElement>('[data-dockkit-strip]')
  if (strip !== null && containsPoint(strip.getBoundingClientRect(), x, y)) return stripSlot(strip, x)
  for (const [paneId, pane] of paneElements(root)) {
    const rect = pane.getBoundingClientRect()
    if (!containsPoint(rect, x, y)) continue
    const zone = dropZones === 'horizontal'
      ? canSplit && fitOf(fits, paneId).row
        // Stacked panes hold the same order top to bottom, so the upper half is the model's left.
        ? (stacked ? y < rect.y + rect.height / 2 : x < rect.x + rect.width / 2) ? 'left' : 'right'
        : 'center'
      : zoneInRect(rect, x, y)
    if (zone !== 'center') {
      const fit = fitOf(fits, paneId)
      const room = zone === 'left' || zone === 'right' ? fit.row : fit.column
      if (!canSplit || !room) return undefined
    }
    return { kind: 'zone', paneId, zone }
  }
  return undefined
}

/** Fractions a divider drag has reached, clamped to the pane minimum. */
function draggedSizes(drag: DividerDrag, x: number, y: number, minimum: number): readonly number[] {
  const moved = (drag.axis === 'row' ? x : y) - drag.origin
  const delta = drag.extent > 0 ? moved / drag.extent : 0
  return clampSizes(dividerSizes(drag.sizes, drag.index, delta), minimum)
}

/** Fractions closer than this are the same split: renormalizing recorded sizes moves them by no more. */
const SIZE_TOLERANCE = 1e-9

/** Whether two fraction lists describe the same split. */
function sameSizes(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((size, index) => {
    const other = b[index]
    return other !== undefined && Math.abs(size - other) < SIZE_TOLERANCE
  })
}

/** The split tree and the gestures over it. */
function Surface({
  state, canSplit, canAddTab, renderAddMenu, onTabDoubleClick, intents, labels, renderTab, renderTabTitle, renderTabMenuItems, chrome,
  onRoom,
  draw, stackBelow, maximizedPane, dormant = false, panelPerTab = false,
  dropZones = 'edges', minPaneFraction = MIN_PANE_FRACTION, hideSplitWhenBlocked = false,
}: DockSurfaceProps & {
  /** Whether the docked area is collapsed or off screen. */
  readonly dormant?: boolean
  readonly panelPerTab?: boolean
  readonly draw: (callbacks: PaneCallbacks, preview: SizePreview | undefined, stacked: boolean) => ReactNode
}): ReactNode {
  const [stacked, setStacked] = useState(false)
  const idPrefix = useId()
  const surface = useRef<HTMLDivElement | null>(null)
  const [preview, setPreview] = useState<Preview>(NO_PREVIEW)
  const [fits, setFits] = useState(NO_FITS)
  const begin = useGesture(() => { setPreview(NO_PREVIEW) })

  /** Run `use` on the surface element, which every commit and every press inside it has mounted. */
  const withSurface = useCallback((use: (root: HTMLElement) => void): void => {
    const root = surface.current
    /* v8 ignore next -- ref-null guard: the surface div renders unconditionally. */
    if (root === null) return
    use(root)
  }, [])

  // The room rule reads pixels, which the layout state does not carry: measure
  // after every commit (a split, a divider drag, a closed tab all move panes)
  // and whenever the surface itself is resized (the embedder's column dragged
  // wider or narrower). A reading that changed nothing renders nothing.
  const remeasure = useCallback((): void => {
    withSurface((root) => {
      const width = root.getBoundingClientRect().width
      const narrow = stackBelow !== undefined && width > 0 && width < stackBelow
      setStacked(narrow)
      const measured = measurePaneFits(root, hideSplitWhenBlocked)
      // `row` answers whether a second pane fits; stacked, that pane goes below.
      const next = narrow
        ? new Map([...measured].map(([id, fit]) => [id, { row: fit.column, column: fit.column }]))
        : measured
      setFits(current => sameFits(current, next) ? current : next)
    })
  }, [withSurface, hideSplitWhenBlocked, stackBelow])
  useLayoutEffect(() => { remeasure() })
  useEffect(() => { onRoom?.(fits) }, [fits, onRoom])
  useEffect(() => {
    const root = surface.current
    if (root === null || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(() => { remeasure() })
    observer.observe(root)
    return () => { observer.disconnect() }
  }, [remeasure])

  /** Why a pane cannot split right now: the budget first, then its own width. */
  const splitBlock = (paneId: PaneId): SplitBlock | undefined => {
    if (!canSplit) return 'budget'
    return fitOf(fits, paneId).row ? undefined : 'width'
  }

  const callbacks: PaneCallbacks = {
    onFocusTab: intents.focusTab.bind(intents),
    onFocusPane: intents.focusPane.bind(intents),
    onSplitPane: intents.splitPane.bind(intents),
    onAddTab: intents.addTab.bind(intents),
    onCloseTab: intents.closeTab.bind(intents),
    // A press is not yet a drag: the chip lifts, and the drop preview follows,
    // once the pointer has travelled the threshold. A release before that is a
    // click and reports nothing here.
    onTabPressed: (tabId, event) => {
      withSurface((root) => {
        const startX = event.clientX
        const startY = event.clientY
        let dragging = false
        begin(event.currentTarget, event.pointerId, {
          move: (moved) => {
            if (!dragging) {
              if (!passedThreshold(startX, startY, moved.clientX, moved.clientY)) return
              dragging = true
            }
            setPreview({
              ...NO_PREVIEW,
              draggingTabId: tabId,
              dropTarget: hitTest(root, moved.clientX, moved.clientY, canSplit, fits, dropZones, stacked),
            })
          },
          up: (released) => {
            if (!dragging) return
            const target = hitTest(root, released.clientX, released.clientY, canSplit, fits, dropZones, stacked)
            if (target === undefined) {
              if (containsPoint(root.getBoundingClientRect(), released.clientX, released.clientY)) return
              intents.floatTab(tabId, floatRectAt(released.clientX, released.clientY, FLOAT_DEFAULT_SIZE))
              return
            }
            if (target.kind === 'strip') intents.placeTab(tabId, target.paneId, target.index)
            else intents.dropTab(tabId, target.paneId, target.zone)
          },
        })
      })
    },
    onDividerPressed: (splitId, index, event) => {
      const split = getSplit(state, splitId)
      const box = rectOf(event.currentTarget.parentElement)
      const axis = stacked ? 'column' : split.axis
      const drag: DividerDrag = {
        splitId,
        index,
        axis,
        origin: axis === 'row' ? event.clientX : event.clientY,
        extent: axis === 'row' ? box.width : box.height,
        sizes: split.sizes,
      }
      // A release that left the fractions where they were — a click on the
      // divider, a drag returned to its start, or one pushed further into the
      // clamp — is not a resize and reports nothing.
      begin(event.currentTarget, event.pointerId, {
        move: (moved) => {
          setPreview({ ...NO_PREVIEW, sizes: { splitId, sizes: draggedSizes(drag, moved.clientX, moved.clientY, minPaneFraction) } })
        },
        up: (released) => {
          const sizes = draggedSizes(drag, released.clientX, released.clientY, minPaneFraction)
          if (sameSizes(sizes, drag.sizes)) return
          intents.resizeSplit(splitId, sizes)
        },
      })
    },
    splitBlock,
    hideSplitWhenBlocked,
    canAddTab: canAddTab ?? ALWAYS,
    renderAddMenu,
    onTabDoubleClick,
    onMoveTab: (tabId, step) => {
      const pane = findTabPane(state, tabId)
      const index = pane.tabs.indexOf(tabId)
      if (pane.tabs[index + step] !== undefined) {
        // The caret slot counts the moved chip, so one place to the right is two slots on.
        intents.placeTab(tabId, pane.id, step > 0 ? index + 2 : index - 1)
        return
      }
      const panes = dockPaneIds(state)
      const next = panes[panes.indexOf(pane.id) + step]
      if (next !== undefined) intents.placeTab(tabId, next, step > 0 ? 0 : getPane(state, next).tabs.length)
      else if (panes.length === 1 && pane.tabs.length > 1 && splitBlock(pane.id) === undefined) {
        intents.dropTab(tabId, pane.id, step > 0 ? 'right' : 'left')
      }
    },
    dropTarget: preview.dropTarget,
    horizontalDrops: dropZones === 'horizontal',
    draggingTabId: preview.draggingTabId,
    labels,
    renderTab,
    renderTabTitle,
    renderTabMenuItems,
    stackedDrops: stacked,
    idPrefix,
    panelPerTab,
    chrome,
  }
  const panes = dockPaneIds(state)
  const maximized = maximizedPane !== undefined && panes.length === 2 && panes.includes(maximizedPane)

  return (
    <div className={css.surface} ref={surface} data-dockkit-surface data-dockkit-drop-zones={dropZones}>
      <TabStrip state={state} callbacks={callbacks} maximized={maximized} dormant={dormant} />
      {draw(callbacks, preview.sizes, stacked)}
    </div>
  )
}

/** Recursive docked layout; floating content is rendered separately by FloatLayer. */
export function DockSurface(props: DockSurfaceProps): ReactNode {
  // The recursive tree shows every pane, so the maximize request is DockLayout's alone.
  return <Surface {...props} maximizedPane={undefined} draw={(callbacks, preview) =>
    <PaneTree state={props.state} nodeId={props.state.rootId} callbacks={callbacks} preview={preview} />} />
}

/** Horizontal Sidebar layout with stable tab containers across docking and floating. */
export type DockLayoutProps = DockSurfaceProps & TabRetention

/**
 * Render one pane or two horizontal panes, and their floats, in one stable content tree.
 * @param props - layout, gestures and lazy body-retention policy.
 * @returns the layout; the containing ancestors must not establish a fixed-position containing block.
 *   They may clip `overflow`, which does not reach the fixed-position floats.
 */
export function DockLayout(props: DockLayoutProps): ReactNode {
  const { state, maximizedPane, active = true } = props
  const panes = dockPaneIds(state)
  // A maximize request follows the focus: the strip can select a tab of the covered pane.
  const shown = maximizedPane !== undefined && panes.includes(maximizedPane) ? activeDockPaneId(state) : undefined
  return <Surface {...props} panelPerTab dormant={!state.expanded || !active} draw={(callbacks, preview, stacked) =>
    <TabLayout {...props} maximizedPane={shown} callbacks={callbacks} preview={preview} stacked={stacked} />} />
}
