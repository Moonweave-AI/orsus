/**
 * Windowing for long lists in normal page flow: only the rows near the window are drawn, and the height of the others
 * is held by spacers. Rows keep their own elements and styles, so a windowed list looks like the whole one.
 *
 * Rows are measured as they are drawn. A change of height above what the reader looks at (rows measured, older rows
 * added, a picture that loads) is taken out of the scroll position, so the text in view does not move. A row that holds
 * the focus, a part of the text selection, or a key the caller pins stays drawn wherever the list is scrolled.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

/** Lists up to this many rows are drawn whole. */
const DRAW_ALL = 50
/** Drawn beyond each edge of the window, in pixels. */
const OVERSCAN = 600
/** The window is followed in steps of this many pixels, so most scroll events render nothing. */
const STEP = 200
/** A reader this close to the end stays there while the list grows. */
const AT_END = 80

/** A drawn row, or the space held for rows that are not drawn. */
export type RowWindowSegment =
  | { readonly key: string; readonly index: number; readonly space?: undefined }
  | { readonly key: string; readonly space: number; readonly index?: undefined }

/** Options of {@link useRowWindow}. */
export interface RowWindowOptions {
  /** Stable key of every row, in order. */
  readonly keys: readonly string[]
  /** Height taken for a row that was not drawn yet, in pixels. */
  readonly estimate: number
  /** Keys that stay drawn wherever the list is scrolled, such as a dragged card. */
  readonly pinned?: readonly (string | null | undefined)[] | undefined
  /** The list opens at its last row and keeps a reader who is there at the end. */
  readonly end?: boolean | undefined
  /** Lists up to this many rows are drawn whole. */
  readonly threshold?: number | undefined
}

/** What {@link useRowWindow} gives the list that draws the rows. */
export interface RowWindow {
  /** Ref of the element whose children are exactly the segments. */
  readonly ref: (list: HTMLElement | null) => void
  /** Rows and spaces to draw, in order. */
  readonly segments: readonly RowWindowSegment[]
  /** Whether some rows may be left out. */
  readonly windowed: boolean
  /**
   * Attributes of one row element: its key, and its place among all rows for a screen reader.
   * @param index - row index.
   */
  readonly row: (index: number) => {
    readonly 'data-window-row': string
    readonly 'aria-setsize'?: number
    readonly 'aria-posinset'?: number
  }
  /**
   * Bring a row that may not be drawn to the middle of the view.
   * @param key - row key.
   * @returns whether the list has the key.
   */
  readonly reveal: (key: string) => boolean
}

interface View {
  readonly from: number
  readonly to: number
}

interface Held {
  readonly focus?: string | undefined
  readonly selected?: readonly [string, string] | 'all' | undefined
  readonly reveal?: string | undefined
}

interface Anchor {
  readonly key: string | undefined
  readonly offset: number
  readonly height: number
}

function rowsOf(list: HTMLElement): HTMLElement[] {
  return [...list.children].filter((child): child is HTMLElement => child instanceof HTMLElement && child.dataset['windowRow'] !== undefined)
}

/** The element whose scroll position moves the list; a horizontal scroller that shows all of its height is passed over. */
function scrollerOf(list: HTMLElement): HTMLElement | undefined {
  for (let node: HTMLElement | null = list; node !== null; node = node.parentElement) {
    const overflow = node.ownerDocument.defaultView?.getComputedStyle(node).overflowY
    if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight + 1) return node
  }
  return undefined
}

function offsetsOf(keys: readonly string[], heights: ReadonlyMap<string, number>, estimate: number, gap: number): number[] {
  const offsets = [0]
  let at = 0
  for (const key of keys) {
    at += (heights.get(key) ?? estimate) + gap
    offsets.push(at)
  }
  return offsets
}

/** Index of the last row that starts at or before a position. */
function rowAt(offsets: readonly number[], position: number): number {
  let low = 0
  let high = offsets.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if ((offsets[middle] as number) <= position) low = middle
    else high = middle - 1
  }
  return low
}

/**
 * Draw only the rows of a long list that are near the window.
 * @param options - row keys and how the list behaves.
 * @returns the segments to draw and the ref of the element that holds them.
 */
export function useRowWindow(options: RowWindowOptions): RowWindow {
  const { keys, estimate, pinned, end = false, threshold = DRAW_ALL } = options
  const windowed = keys.length > threshold
  const [list, setList] = useState<HTMLElement | null>(null)
  const [view, setView] = useState<View>()
  // Compared outside React: a replayed update that builds an equal object would render, and settle, without end.
  const followed = useRef<View>()
  const [held, setHeld] = useState<Held>({})
  const [measured, setMeasured] = useState(0)
  const heights = useRef(new Map<string, number>())
  const gap = useRef(0)
  const anchor = useRef<Anchor>()
  const scrollHeight = useRef<number>()
  const revealing = useRef<string>()
  const indexes = useMemo(() => new Map(keys.map((key, index) => [key, index])), [keys])
  const offsets = useMemo(
    () => windowed ? offsetsOf(keys, heights.current, estimate, gap.current) : [],
    // The measured heights and the gap are read from refs; `measured` counts their changes.
    [windowed, keys, estimate, measured],
  )

  const readView = useCallback((element: HTMLElement): void => {
    const box = element.getBoundingClientRect()
    // Without a layout (a hidden page) there is nothing to follow.
    if (box.width === 0 && box.height === 0) return
    const height = element.ownerDocument.defaultView?.innerHeight ?? 0
    const from = Math.floor((-box.top - OVERSCAN) / STEP) * STEP
    const to = Math.ceil((height - box.top + OVERSCAN) / STEP) * STEP
    if (followed.current?.from === from && followed.current.to === to) return
    followed.current = { from, to }
    setView(followed.current)
  }, [])

  const readAnchor = useCallback((element: HTMLElement, scroller: HTMLElement | undefined): void => {
    const box = element.getBoundingClientRect()
    const clip = scroller?.getBoundingClientRect()
    const top = clip?.top ?? 0
    const bottom = clip?.bottom ?? element.ownerDocument.defaultView?.innerHeight ?? 0
    const first = rowsOf(element).find((row) => {
      const at = row.getBoundingClientRect()
      return at.bottom > top && at.top < bottom
    })
    anchor.current = {
      key: first?.dataset['windowRow'],
      offset: first === undefined ? 0 : first.getBoundingClientRect().top - box.top,
      height: box.height,
    }
  }, [])

  /** Measure the drawn rows, keep the text in view where it was, and follow the window. */
  const settle = useCallback((element: HTMLElement): void => {
    const rows = rowsOf(element)
    const style = element.ownerDocument.defaultView?.getComputedStyle(element)
    const spacing = Number.parseFloat(style?.rowGap ?? '') || 0
    let changed = spacing !== gap.current
    gap.current = spacing
    for (const row of rows) {
      const height = row.offsetHeight
      const key = row.dataset['windowRow'] as string
      if (height > 0 && heights.current.get(key) !== height) {
        heights.current.set(key, height)
        changed = true
      }
    }
    const scroller = scrollerOf(element)
    if (scroller !== undefined) {
      // The position is kept here; the browser doing the same would move it twice.
      scroller.style.overflowAnchor = 'none'
      const atEnd = scrollHeight.current === undefined || scrollHeight.current - scroller.scrollTop - scroller.clientHeight <= AT_END
      if (end && atEnd && revealing.current === undefined) {
        if (scroller.scrollHeight !== scrollHeight.current) scroller.scrollTop = scroller.scrollHeight
      } else if (anchor.current !== undefined) {
        const box = element.getBoundingClientRect()
        const kept = anchor.current.key === undefined ? undefined : rows.find(row => row.dataset['windowRow'] === anchor.current?.key)
        // With no row in view, the list moves the reader only when all of it is above them.
        const above = anchor.current.key === undefined && box.bottom <= scroller.getBoundingClientRect().top
        const delta = kept !== undefined
          ? kept.getBoundingClientRect().top - box.top - anchor.current.offset
          : above ? box.height - anchor.current.height : 0
        if (Math.abs(delta) >= 1) scroller.scrollTop += delta
      }
      scrollHeight.current = scroller.scrollHeight
    }
    const target = revealing.current === undefined ? undefined : rows.find(row => row.dataset['windowRow'] === revealing.current)
    if (target !== undefined) {
      revealing.current = undefined
      // A document without layout has no scrolling to do.
      if (typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'center' })
    }
    readAnchor(element, scroller)
    readView(element)
    if (changed) setMeasured(count => count + 1)
  }, [end, readAnchor, readView])

  useLayoutEffect(() => {
    if (windowed && list !== null) settle(list)
  })

  const latest = useRef({ indexes, settle })
  latest.current = { indexes, settle }

  useEffect(() => {
    if (!windowed || list === null) return undefined
    const document = list.ownerDocument
    const frame = document.defaultView
    const follow = (): void => {
      readAnchor(list, scrollerOf(list))
      readView(list)
    }
    const rowKey = (node: Node | null): string | undefined => {
      let element = node instanceof Element ? node : node?.parentElement ?? null
      while (element !== null && element.parentElement !== list) element = element.parentElement
      return element instanceof HTMLElement ? element.dataset['windowRow'] : undefined
    }
    const onFocus = (event: Event): void => {
      const focus = rowKey(event.target as Node)
      if (focus !== undefined) setHeld(current => current.focus === focus ? current : { ...current, focus })
    }
    const onSelection = (): void => {
      const selection = document.getSelection()
      let selected: Held['selected']
      if (selection !== null && !selection.isCollapsed && selection.rangeCount > 0) {
        const range = selection.getRangeAt(0)
        if (range.intersectsNode(list)) {
          const first = rowKey(range.startContainer)
          const last = rowKey(range.endContainer)
          const keysNow = [...latest.current.indexes.keys()]
          // A selection that reaches past the list takes its rows up to that end.
          if (first === undefined && last === undefined) selected = 'all'
          else selected = [first ?? (keysNow[0] as string), last ?? (keysNow.at(-1) as string)]
        }
      }
      setHeld(current => String(current.selected) === String(selected) ? current : { ...current, selected })
    }
    // Scroll events do not bubble; capturing sees every scroller around the list.
    document.addEventListener('scroll', follow, { capture: true, passive: true })
    document.addEventListener('selectionchange', onSelection)
    frame?.addEventListener('resize', follow)
    list.addEventListener('focusin', onFocus)
    return () => {
      document.removeEventListener('scroll', follow, { capture: true })
      document.removeEventListener('selectionchange', onSelection)
      frame?.removeEventListener('resize', follow)
      list.removeEventListener('focusin', onFocus)
    }
  }, [windowed, list, readAnchor, readView])

  const drawn: number[] = []
  if (windowed) {
    const total = offsets[keys.length] as number
    const height = typeof window === 'undefined' ? 0 : window.innerHeight
    const shown = view ?? (end
      ? { from: total - height - OVERSCAN, to: total }
      : { from: 0, to: height + OVERSCAN })
    const wanted = new Set<number>()
    if (shown.to > 0 && shown.from < total) {
      const last = Math.min(keys.length - 1, rowAt(offsets, shown.to))
      for (let index = rowAt(offsets, Math.max(0, shown.from)); index <= last; index++) wanted.add(index)
    }
    const keep = (key: string | null | undefined, around = 0): void => {
      const index = key === null || key === undefined ? undefined : indexes.get(key)
      if (index === undefined) return
      for (let near = Math.max(0, index - around); near <= Math.min(keys.length - 1, index + around); near++) wanted.add(near)
    }
    // The neighbours of the focused row stay, so the next Tab or arrow has somewhere to go.
    keep(held.focus, 1)
    keep(held.reveal, 1)
    // The row the reader looks at stays drawn when rows are added above it, so it can be held in place.
    keep(anchor.current?.key)
    for (const key of pinned ?? []) keep(key, 1)
    if (held.selected === 'all') for (let index = 0; index < keys.length; index++) wanted.add(index)
    else if (held.selected !== undefined) {
      const first = indexes.get(held.selected[0])
      const last = indexes.get(held.selected[1])
      if (first !== undefined && last !== undefined) {
        for (let index = Math.min(first, last); index <= Math.max(first, last); index++) wanted.add(index)
      }
    }
    drawn.push(...[...wanted].sort((left, right) => left - right))
  }

  const segments: RowWindowSegment[] = []
  if (windowed) {
    let next = 0
    const hold = (to: number): void => {
      if (to <= next) return
      const space = Math.max(0, (offsets[to] as number) - (offsets[next] as number) - gap.current)
      segments.push({ key: `space:${keys[next] as string}`, space })
    }
    for (const index of drawn) {
      hold(index)
      segments.push({ key: keys[index] as string, index })
      next = index + 1
    }
    hold(keys.length)
  } else {
    keys.forEach((key, index) => { segments.push({ key, index }) })
  }

  // One observer for the drawn rows: a picture that loads late or a row that unfolds changes a height without a render.
  const observer = useRef<{ readonly watch: ResizeObserver; readonly rows: Set<Element> }>()
  useLayoutEffect(() => {
    if (!windowed || list === null || typeof ResizeObserver === 'undefined') return
    observer.current ??= {
      watch: new ResizeObserver(() => {
        // An observer also reports each row it starts to watch; only a height that differs moves anything.
        const moved = rowsOf(list).some((element) => {
          const height = element.offsetHeight
          return height > 0 && heights.current.get(element.dataset['windowRow'] as string) !== height
        })
        if (moved) latest.current.settle(list)
      }),
      rows: new Set(),
    }
    const { watch, rows } = observer.current
    const now = new Set<Element>(rowsOf(list))
    for (const row of rows) if (!now.has(row)) { watch.unobserve(row); rows.delete(row) }
    for (const row of now) if (!rows.has(row)) { watch.observe(row); rows.add(row) }
  })
  useEffect(() => () => {
    observer.current?.watch.disconnect()
    observer.current = undefined
  }, [list])

  const row = useCallback<RowWindow['row']>((index) => {
    const key = keys[index] as string
    return windowed
      ? { 'data-window-row': key, 'aria-setsize': keys.length, 'aria-posinset': index + 1 }
      : { 'data-window-row': key }
  }, [keys, windowed])
  const reveal = useCallback((key: string): boolean => {
    if (!latest.current.indexes.has(key)) return false
    revealing.current = key
    setHeld(current => ({ ...current, reveal: key }))
    return true
  }, [])

  return { ref: setList, segments, windowed, row, reveal }
}
