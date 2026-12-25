/** The drawing area of the Memory map: circles with names, arrows with their relation, panning, zooming and dragging. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent, ReactElement, ReactNode } from 'react'
import { IconButton, hueStyle } from '@moonweaveai/orsus-client-ui-primitives'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { MemoryIcon, memoryGlyph } from '../design/icons.tsx'
import { mapKindMeta, type MapLink, type MapNode } from './graph.ts'
import { boundsOf, linesOf, namesThatFit, nameWidth, wordsThatFit, type MapLayout, type Point } from './layout.ts'
import css from './MemoryMap.module.css'

/** Pointer travel in pixels after which a press drags instead of picking. */
const DRAG = 4
/** Longest time between the two clicks of a double click. */
const DOUBLE_MS = 500
const MIN_ZOOM = 0.1
const MAX_ZOOM = 2
/** Largest zoom chosen by "fit", so that a small map is not blown up. */
const FIT_ZOOM = 1.15
/** Zoom below which text grows against the map, so that it stays readable. */
const TEXT_ZOOM = 0.88
const PAN_STEP = 56
const EDGE = 32
/** Below this zoom, opening a circle moves to it and its neighbours. */
const READ_ZOOM = 0.62

/** What stands out while something is hovered, selected or searched. */
export interface MapFocus {
  readonly nodes: ReadonlySet<string>
  readonly links: ReadonlySet<string>
}

/** Props for {@link MapStage}. */
export interface MapStageProps {
  readonly t: KnowledgeTranslate
  readonly nodes: readonly MapNode[]
  readonly links: readonly MapLink[]
  readonly layout: MapLayout
  readonly focus: MapFocus | undefined
  readonly selectedId: string | undefined
  /** Number of memories folded into a name. */
  readonly folded: ReadonlyMap<string, number>
  /** Fits the map again when it changes. */
  readonly fitKey: string
  /** Node to bring into view; `seq` repeats the request for the same node. */
  readonly reveal: { readonly id: string; readonly seq: number } | undefined
  /** Restores the computed positions; absent while no circle was dragged. */
  readonly onTidy: (() => void) | undefined
  readonly onMove: (id: string, at: Point) => void
  /** Circle the pointer rests on; its name is always shown. */
  readonly hoverId: string | undefined
  readonly onHover: (id: string | undefined) => void
  readonly onSelectNode: (id: string | undefined) => void
  readonly onSelectLink: (id: string) => void
  readonly onFocusNode: (id: string) => void
  readonly onSearch: () => void
  readonly children?: ReactNode
}

interface Camera { readonly x: number; readonly y: number; readonly zoom: number }
interface Press {
  readonly id: string | undefined
  readonly px: number
  readonly py: number
  readonly from: Camera
  readonly at: Point | undefined
  moved: boolean
}

const clampZoom = (zoom: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))

/** Camera that shows the given circles with their names, centred and at most at `most`. */
const fit = (layout: MapLayout, ids: Iterable<string>, size: { readonly width: number; readonly height: number }, most: number): Camera => {
  const box = boundsOf(layout, ids)
  if (box === undefined) return { x: size.width / 2, y: size.height / 2, zoom: 1 }
  const zoom = clampZoom(Math.min(
    most, (size.width - EDGE * 2) / Math.max(1, box.right - box.left), (size.height - EDGE * 2) / Math.max(1, box.bottom - box.top),
  ))
  return { zoom, x: size.width / 2 - (box.left + box.right) / 2 * zoom, y: size.height / 2 - (box.top + box.bottom) / 2 * zoom }
}
const DIRECTIONS: Readonly<Record<string, Point>> = {
  ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
}

/**
 * Render the map and its gestures. Camera and drag state live here; the owner keeps selection and positions.
 * @param props - shown nodes and links, their layout, highlight and callbacks.
 * @returns the stage element.
 */
export function MapStage(props: MapStageProps): ReactElement {
  const { t, nodes, links, layout, focus, selectedId } = props
  const [size, setSize] = useState({ width: 960, height: 560 })
  const [camera, placeCamera] = useState<Camera>()
  /** Circles the camera moved to; empty again after any other move. */
  const followed = useRef<ReadonlySet<string>>()
  const setCamera = (next: Camera | undefined, shown?: ReadonlySet<string>): void => {
    followed.current = shown
    placeCamera(next)
  }
  const [held, setHeld] = useState(false)
  const stage = useRef<HTMLDivElement>(null)
  const press = useRef<Press>()
  const picked = useRef<{ readonly id: string; readonly x: number; readonly y: number; readonly atMs: number }>()
  const touches = useRef(new Map<number, Point>())

  const fitted = useMemo(() => fit(layout, layout.at.keys(), size, FIT_ZOOM), [layout, size])
  const view = camera ?? fitted
  const dots = (view.zoom < 0.5 ? 56 : 28) * view.zoom

  // Measured before the first paint, so that the map never jumps after it appears.
  useLayoutEffect(() => {
    const element = stage.current
    if (element === null) return
    const measure = (): void => {
      if (element.clientWidth > 0) setSize({ width: element.clientWidth, height: element.clientHeight })
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [])
  useLayoutEffect(() => { setCamera(undefined) }, [props.fitKey])

  const zoomAt = (factor: number, x = size.width / 2, y = size.height / 2): void => {
    const zoom = clampZoom(view.zoom * factor)
    const scale = zoom / view.zoom
    setCamera({ zoom, x: x - (x - view.x) * scale, y: y - (y - view.y) * scale })
  }
  const zoomRef = useRef(zoomAt)
  zoomRef.current = zoomAt
  // React listens for wheel events passively; the page behind must not scroll while the map zooms.
  useEffect(() => {
    const element = stage.current
    if (element === null) return
    const wheel = (event: WheelEvent): void => {
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      zoomRef.current(Math.exp(-Math.max(-60, Math.min(60, event.deltaY)) * 0.004), event.clientX - rect.left, event.clientY - rect.top)
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => { element.removeEventListener('wheel', wheel) }
  }, [])

  const viewRef = useRef({ view, size, layout, focus })
  viewRef.current = { view, size, layout, focus }
  useEffect(() => {
    const now = viewRef.current
    const at = props.reveal === undefined ? undefined : now.layout.at.get(props.reveal.id)
    if (at === undefined) return
    // On a small stage the whole map is too small to read: go to the circle and its neighbours.
    if (now.view.zoom < READ_ZOOM && now.focus !== undefined) {
      const shown = now.focus.nodes
      setCamera(fit(now.layout, shown, now.size, 1), shown)
      return
    }
    const [x, y] = [now.view.x + at.x * now.view.zoom, now.view.y + at.y * now.view.zoom]
    if (x > 72 && y > 72 && x < now.size.width - 72 && y < now.size.height - 72) return
    const zoom = Math.max(now.view.zoom, 0.8)
    setCamera({ zoom, x: now.size.width / 2 - at.x * zoom, y: now.size.height / 2 - at.y * zoom })
  }, [props.reveal])
  // The panel of a circle takes part of a narrow stage; what was moved to stays in the middle of the rest.
  useEffect(() => {
    if (followed.current !== undefined) setCamera(fit(viewRef.current.layout, followed.current, size, 1), followed.current)
  }, [size])

  const textScale = Math.max(1, TEXT_ZOOM / view.zoom)
  const byWeight = useMemo(() => [...nodes].sort((a, b) =>
    Number(focus?.nodes.has(b.id) ?? false) - Number(focus?.nodes.has(a.id) ?? false)
    || Number(a.kind === 'memory') - Number(b.kind === 'memory') || b.degree - a.degree || a.title.localeCompare(b.title)), [nodes, focus])
  const named = useMemo(() => namesThatFit(byWeight, layout, textScale), [byWeight, layout, textScale])
  const lines = useMemo(() => linesOf(links, layout), [links, layout])
  const kindOfNode = useMemo(() => new Map(nodes.map(node => [node.id, node.kind])), [nodes])
  const worded = useMemo(() => wordsThatFit(
    focus === undefined ? lines : lines.filter(line => focus.links.has(line.link.id)), layout, textScale, focus?.nodes,
  ), [lines, layout, textScale, focus])

  // The first click can unfold memories and move the circle away, so the second one counts by place and time, not by target.
  const secondClick = (event: MouseEvent<HTMLDivElement>): boolean => {
    const first = picked.current
    picked.current = undefined
    if (first === undefined || event.detail === 0 || event.timeStamp - first.atMs > DOUBLE_MS
      || Math.hypot(event.clientX - first.x, event.clientY - first.y) > DRAG * 2) return false
    props.onFocusNode(first.id)
    return true
  }
  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (!(event.target instanceof Element) || event.target.closest('[data-map-tools]') !== null) return
    touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (touches.current.size > 1) { press.current = undefined; return }
    const id = event.target.closest('[data-map-node]')?.getAttribute('data-map-node') ?? undefined
    const at = id === undefined ? undefined : layout.at.get(id)
    press.current = { id, px: event.clientX, py: event.clientY, from: view, at, moved: false }
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const before = touches.current.get(event.pointerId)
    if (before !== undefined && touches.current.size === 2) {
      const other = [...touches.current].find(([id]) => id !== event.pointerId)?.[1]
      touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (other === undefined) return
      const rect = event.currentTarget.getBoundingClientRect()
      const was = Math.hypot(before.x - other.x, before.y - other.y)
      const is = Math.hypot(event.clientX - other.x, event.clientY - other.y)
      if (was > 0) zoomAt(is / was, (event.clientX + other.x) / 2 - rect.left, (event.clientY + other.y) / 2 - rect.top)
      return
    }
    const start = press.current
    if (start === undefined || event.buttons === 0) return
    const [dx, dy] = [event.clientX - start.px, event.clientY - start.py]
    if (!start.moved) {
      if (Math.hypot(dx, dy) < DRAG) return
      start.moved = true
      setHeld(true)
      setCamera(start.from)
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    if (start.id === undefined || start.at === undefined) setCamera({ ...start.from, x: start.from.x + dx, y: start.from.y + dy })
    else props.onMove(start.id, { x: start.at.x + dx / start.from.zoom, y: start.at.y + dy / start.from.zoom })
  }
  const release = (event: PointerEvent<HTMLDivElement>): void => {
    touches.current.delete(event.pointerId)
    setHeld(false)
  }

  const nearestTowards = (direction: Point): MapNode | undefined => {
    const from = selectedId === undefined ? undefined : layout.at.get(selectedId)
    if (from === undefined) return byWeight[0]
    let best: MapNode | undefined
    let least = Infinity
    for (const node of nodes) {
      const at = layout.at.get(node.id)
      if (at === undefined || node.id === selectedId) continue
      const [dx, dy] = [at.x - from.x, at.y - from.y]
      const ahead = dx * direction.x + dy * direction.y
      const aside = Math.abs(dx * direction.y) + Math.abs(dy * direction.x)
      if (ahead <= 0 || aside > ahead * 2) continue
      const cost = ahead + aside * 1.5
      if (cost < least) { least = cost; best = node }
    }
    return best
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const direction = DIRECTIONS[event.key]
    if (direction !== undefined && event.shiftKey) {
      setCamera({ ...view, x: view.x - direction.x * PAN_STEP, y: view.y - direction.y * PAN_STEP })
    } else if (direction !== undefined) {
      const next = nearestTowards(direction)
      if (next !== undefined) {
        props.onSelectNode(next.id)
        const circles = stage.current?.querySelectorAll<HTMLElement>('[data-map-node]') ?? []
        ;[...circles].find(circle => circle.dataset['mapNode'] === next.id)?.focus({ preventScroll: true })
      }
    } else if (event.key === '+' || event.key === '=') zoomAt(1.25)
    else if (event.key === '-' || event.key === '_') zoomAt(0.8)
    else if (event.key === '0') setCamera(undefined)
    else if (event.key === '/') props.onSearch()
    else if (event.key === 'Escape' && selectedId !== undefined) {
      props.onSelectNode(undefined)
      stage.current?.focus()
    } else return
    event.preventDefault()
  }

  const textVars: CSSProperties & Record<'--text-scale', number> = { '--text-scale': textScale }
  return (
    <div
      ref={stage}
      className={css.stage}
      data-map-stage=""
      role="application"
      aria-label={t('memory.map.canvasView')}
      tabIndex={0}
      data-held={held || undefined}
      style={{ backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${dots}px ${dots}px` }}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={release}
      onPointerCancel={release}
      onClickCapture={(event) => {
        // The click that ends a drag picks nothing.
        const moved = press.current?.moved === true
        press.current = undefined
        if (moved) event.stopPropagation()
        else if (secondClick(event)) event.stopPropagation()
        else if (event.target instanceof Element && event.target.matches('[data-map-stage], [data-map-world], [data-map-lines]')) {
          props.onSelectNode(undefined)
        }
      }}
    >
      <div
        className={css.world}
        data-map-world=""
        data-still={held || camera !== undefined || undefined}
        style={{ ...textVars, transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}
      >
        <svg className={css.lines} aria-hidden="true" data-map-lines="">
          {lines.map((line) => {
            const from = kindOfNode.get(line.link.source)
            const lit = focus?.links.has(line.link.id) === true
            return (
              <g
                key={line.link.id}
                className={css.line}
                style={from === undefined ? undefined : hueStyle(mapKindMeta(from).hue)}
                data-map-link={line.link.id}
                data-mention={line.link.relation === undefined || undefined}
                data-lit={lit || undefined}
                data-dim={focus !== undefined && !lit || undefined}
              >
                <path className={css.stroke} d={line.path} />
                {line.link.relation !== undefined && (
                  <>
                    <path
                      className={css.arrow}
                      d="M0 0L-9 -4.5L-9 4.5Z"
                      transform={`translate(${line.to.x} ${line.to.y}) rotate(${line.head})`}
                    />
                    <path className={css.hit} d={line.path} onClick={() => { props.onSelectLink(line.link.id) }} />
                    {worded.has(line.link.id) && (
                      <text
                        className={css.words}
                        transform={`translate(${line.middle.x} ${line.middle.y}) rotate(${line.angle})`}
                        dominantBaseline="central"
                        textAnchor="middle"
                      >
                        {line.link.relation}
                      </text>
                    )}
                  </>
                )}
              </g>
            )
          })}
        </svg>
        {nodes.map((node) => {
          const [at, room] = [layout.at.get(node.id), layout.sizes.get(node.id)]
          if (at === undefined || room === undefined) return null
          const meta = mapKindMeta(node.kind)
          const waiting = props.folded.get(node.id) ?? 0
          const place: CSSProperties & Record<'--radius', string> & Record<'--label', number> = {
            ...hueStyle(meta.hue), transform: `translate(${at.x}px, ${at.y}px)`,
            '--radius': `${room.radius}px`, '--label': nameWidth(room),
          }
          return (
            <button
              key={node.id}
              type="button"
              className={css.node}
              style={place}
              data-above={(named.get(node.id) ?? (room.above === true ? 'above' : 'below')) === 'above' || undefined}
              aria-label={`${node.title}, ${t(meta.one)}`}
              aria-pressed={node.id === selectedId}
              tabIndex={-1}
              data-map-node={node.id}
              data-map-kind={node.kind}
              data-dim={focus !== undefined && !focus.nodes.has(node.id) || undefined}
              onPointerEnter={() => { if (!held) props.onHover(node.id) }}
              onPointerLeave={() => { props.onHover(undefined) }}
              onClick={(event) => {
                if (event.detail > 0) picked.current = { id: node.id, x: event.clientX, y: event.clientY, atMs: event.timeStamp }
                props.onSelectNode(node.id)
              }}
            >
              <span className={css.circle}>
                <MemoryIcon name={node.icon} size={node.kind === 'memory' ? 12 : 20} />
              </span>
              {waiting > 0 && <span className={css.waiting} aria-hidden="true">+{waiting}</span>}
              {(named.has(node.id) || node.id === selectedId || node.id === props.hoverId) && (
                <span className={css.name}>{node.title}</span>
              )}
            </button>
          )
        })}
      </div>
      {props.children}
      <div className={css.tools} data-map-tools="">
        {props.onTidy !== undefined && (
          <IconButton icon={memoryGlyph('rotate-ccw')} label={t('memory.map.tidy')} onClick={() => { setCamera(undefined); props.onTidy?.() }} />
        )}
        <IconButton icon={memoryGlyph('minus')} label={t('memory.map.zoomOut')} onClick={() => { zoomAt(0.8) }} />
        <IconButton icon={memoryGlyph('plus')} label={t('memory.map.zoomIn')} onClick={() => { zoomAt(1.25) }} />
        <IconButton icon={memoryGlyph('expand')} label={t('memory.map.fit')} onClick={() => { setCamera(undefined) }} />
      </div>
    </div>
  )
}
