/** Interactive d3-force view of the organization: pan, zoom, drag, and open any node. */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { Button } from '@moonweaveai/dsh-client-ui-primitives'
import { graphKinds, type OrgGraph, type OrgGraphKind, type OrgGraphTarget } from './graph-model.ts'
import { layoutGraph, positionsOf, type Point } from './graph-layout.ts'
import type { OrgTranslate } from './locales.ts'
import css from './OrgGraph.module.css'

const MIN_ZOOM = 0.32
const MAX_ZOOM = 2.2
const ZOOM_STEP = 1.2
const DRAG_THRESHOLD = 4
const FALLBACK_SIZE = { width: 800, height: 520 }

const RADIUS: Record<OrgGraphKind, number> = {
  space: 16, team: 12, role: 8, vacant: 8, agent: 9, agentUnassigned: 9, member: 9, memberUnassigned: 9,
}

interface Camera {
  readonly x: number
  readonly y: number
  readonly zoom: number
}

interface Gesture {
  readonly pointerId: number
  readonly start: Point
  readonly origin: Point
  /** Dragged node; absent while panning. */
  readonly node?: string
  moved: boolean
}

const clampZoom = (zoom: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))

function fitCamera(positions: ReadonlyMap<string, Point>, size: { width: number; height: number }): Camera {
  const points = [...positions.values()]
  const xs = points.map(point => point.x)
  const ys = points.map(point => point.y)
  const left = Math.min(0, ...xs)
  const right = Math.max(0, ...xs)
  const top = Math.min(0, ...ys)
  const bottom = Math.max(0, ...ys)
  const zoom = clampZoom(Math.min(1.2, size.width / (right - left + 160), size.height / (bottom - top + 96)))
  return { zoom, x: size.width / 2 - (left + right) / 2 * zoom, y: size.height / 2 - (top + bottom) / 2 * zoom }
}

/**
 * Draw the graph and its legend.
 * @param props - filtered graph, label toggle, node activation, and translation.
 * @returns the graph canvas with zoom and reset controls.
 */
export function OrgForceGraph({ graph, labels, onLabels, onOpen, t }: {
  readonly graph: OrgGraph
  readonly labels: boolean
  readonly onLabels: (labels: boolean) => void
  readonly onOpen: (target: OrgGraphTarget) => void
  readonly t: OrgTranslate
}): ReactNode {
  const canvas = useRef<SVGSVGElement>(null)
  const remembered = useRef(new Map<string, Point>())
  const pins = useRef(new Map<string, Point>())
  const gesture = useRef<Gesture>()
  const suppressClick = useRef(false)
  /** The camera follows the layout until the user moves it. */
  const userMoved = useRef(false)
  const [resets, setResets] = useState(0)
  const [positions, setPositions] = useState<ReadonlyMap<string, Point>>(new Map())
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, zoom: 1 })
  const [focus, setFocus] = useState<string>()
  const signature = JSON.stringify([graph.nodes.map(node => node.key), graph.edges.map(edge => [edge.from, edge.to])])
  // Relabelled nodes keep the layout; only a change of nodes or relations moves them.
  const layout = useMemo(() => layoutGraph(graph, remembered.current, pins.current), [signature, resets])

  const size = (): { width: number; height: number } => {
    const box = canvas.current?.getBoundingClientRect()
    return box === undefined || box.width === 0 || box.height === 0 ? FALLBACK_SIZE : box
  }
  const publish = (): void => {
    const next = positionsOf(layout.nodes)
    for (const [key, point] of next) remembered.current.set(key, point)
    setPositions(next)
  }

  useEffect(() => {
    publish()
    if (!userMoved.current) setCamera(fitCamera(positionsOf(layout.nodes), size()))
    layout.simulation.on('tick', publish)
    return () => { layout.simulation.on('tick', null).stop() }
  }, [layout])

  useEffect(() => {
    const element = canvas.current
    /* v8 ignore next -- React attaches the ref before running this effect. */
    if (element === null) return
    // React registers wheel listeners as passive, which cannot keep the page from scrolling.
    const wheel = (event: WheelEvent): void => {
      event.preventDefault()
      const box = element.getBoundingClientRect()
      zoomAt(Math.exp(-event.deltaY * 0.0015), { x: event.clientX - box.left, y: event.clientY - box.top })
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => { element.removeEventListener('wheel', wheel) }
  }, [])

  function zoomAt(factor: number, anchor: Point): void {
    userMoved.current = true
    setCamera((current) => {
      const zoom = clampZoom(current.zoom * factor)
      const ratio = zoom / current.zoom
      return { zoom, x: anchor.x - (anchor.x - current.x) * ratio, y: anchor.y - (anchor.y - current.y) * ratio }
    })
  }
  const zoomCentre = (factor: number): void => {
    const box = size()
    zoomAt(factor, { x: box.width / 2, y: box.height / 2 })
  }
  const reset = (): void => {
    pins.current.clear()
    remembered.current.clear()
    userMoved.current = false
    setResets(count => count + 1)
  }

  const begin = (event: PointerEvent<SVGElement>, node?: { readonly key: string; readonly point: Point }): void => {
    if (event.button !== 0 || gesture.current !== undefined) return
    event.stopPropagation()
    suppressClick.current = false
    const origin = node?.point ?? camera
    gesture.current = {
      pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, origin, moved: false,
      ...(node === undefined ? {} : { node: node.key }),
    }
  }
  const move = (event: PointerEvent<SVGSVGElement>): void => {
    const active = gesture.current
    if (active === undefined || active.pointerId !== event.pointerId) return
    const dx = event.clientX - active.start.x
    const dy = event.clientY - active.start.y
    if (!active.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return
      active.moved = true
      userMoved.current = true
      // Capturing only after the threshold leaves a plain click targeted at the node.
      if (typeof event.currentTarget.setPointerCapture === 'function') event.currentTarget.setPointerCapture(event.pointerId)
      if (active.node !== undefined) layout.simulation.alphaTarget(0.3).restart()
    }
    if (active.node === undefined) {
      setCamera(current => ({ ...current, x: active.origin.x + dx, y: active.origin.y + dy }))
      return
    }
    const point = { x: active.origin.x + dx / camera.zoom, y: active.origin.y + dy / camera.zoom }
    pins.current.set(active.node, point)
    const dragged = layout.nodes.get(active.node)
    if (dragged !== undefined) Object.assign(dragged, { x: point.x, y: point.y, fx: point.x, fy: point.y })
    publish()
  }
  const end = (event: PointerEvent<SVGSVGElement>): void => {
    const active = gesture.current
    if (active === undefined || active.pointerId !== event.pointerId) return
    gesture.current = undefined
    suppressClick.current = active.moved
    if (active.moved && active.node !== undefined) layout.simulation.alphaTarget(0)
  }
  const activate = (target: OrgGraphTarget | undefined): void => {
    if (suppressClick.current) { suppressClick.current = false; return }
    if (target !== undefined) onOpen(target)
  }
  const keyActivate = (event: KeyboardEvent, target: OrgGraphTarget | undefined): void => {
    if (target === undefined || (event.key !== 'Enter' && event.key !== ' ')) return
    event.preventDefault()
    onOpen(target)
  }

  const near = useMemo(() => focus === undefined ? undefined : new Set([focus, ...graph.edges.flatMap(edge =>
    edge.from === focus ? [edge.to] : edge.to === focus ? [edge.from] : [])]), [focus, graph])

  return <div className={css.graph}>
    <div className={css.tools}>
      <ul className={css.legend}>
        {graphKinds.map(kind => <li key={kind}>
          <svg width="14" height="14" viewBox="-7 -7 14 14" aria-hidden="true"><circle className={css.mark} data-kind={kind} r="5" /></svg>
          <span>{t(`graph.kind.${kind}`)} {graph.nodes.filter(node => node.kind === kind).length}</span>
        </li>)}
      </ul>
      <div className={css.controls}>
        <Button size="sm" variant="ghost" aria-pressed={labels} onClick={() => { onLabels(!labels) }}>{t('graph.labels')}</Button>
        <Button size="sm" variant="ghost" aria-label={t('graph.zoomOut')} onClick={() => { zoomCentre(1 / ZOOM_STEP) }}>−</Button>
        <Button size="sm" variant="ghost" aria-label={t('graph.zoomIn')} onClick={() => { zoomCentre(ZOOM_STEP) }}>+</Button>
        <Button size="sm" variant="ghost" onClick={reset}>{t('graph.reset')}</Button>
      </div>
    </div>
    <svg ref={canvas} className={css.canvas} role="group" aria-label={t('graph.label')}
      onPointerDown={(event) => { begin(event) }} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
      <g transform={`translate(${camera.x} ${camera.y}) scale(${camera.zoom})`} data-graph-camera>
        {graph.edges.map((edge) => {
          const from = positions.get(edge.from)
          const to = positions.get(edge.to)
          return from === undefined || to === undefined ? null
            : <line key={`${edge.from}>${edge.to}`} className={css.edge} data-edge={edge.kind}
              data-dim={focus !== undefined && edge.from !== focus && edge.to !== focus || undefined}
              x1={from.x} y1={from.y} x2={to.x} y2={to.y} />
        })}
        {graph.nodes.map((node) => {
          const point = positions.get(node.key)
          if (point === undefined) return null
          const interactive = node.target !== undefined
          return <g key={node.key} className={css.node} transform={`translate(${point.x} ${point.y})`}
            data-node={node.key} data-kind={node.kind} data-dim={near !== undefined && !near.has(node.key) || undefined}
            {...(interactive ? { role: 'button', tabIndex: 0 } : { role: 'img' })}
            aria-label={t('graph.node', { kind: t(`graph.kind.${node.kind}`), name: node.label })}
            onPointerDown={(event) => { begin(event, { key: node.key, point }) }}
            onPointerEnter={() => { setFocus(node.key) }} onPointerLeave={() => { setFocus(undefined) }}
            onFocus={() => { setFocus(node.key) }} onBlur={() => { setFocus(undefined) }}
            onClick={() => { activate(node.target) }} onKeyDown={(event) => { keyActivate(event, node.target) }}>
            <circle className={css.mark} data-kind={node.kind} r={RADIUS[node.kind]} />
            {(labels || focus === node.key) && <text className={css.label} y={RADIUS[node.kind] + 14}>{node.label}</text>}
          </g>
        })}
      </g>
    </svg>
    <p className={css.hint}>{graph.nodes.length <= 1 ? t('graph.empty') : t('graph.hint')}</p>
  </div>
}
