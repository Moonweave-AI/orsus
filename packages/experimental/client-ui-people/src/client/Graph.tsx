/* oxlint-disable @stylistic/max-len -- one-line handlers keep the port diffable against the design lab page */
/** Relationship graph: workspace, teams, roles, and people as draggable nodes over a force layout. */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Maximize, Minus } from 'lucide-react'
import { IconNetworkOutlineRegular, IconPlusOutlineRegular, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { buildGraph, settle, step, type GraphEdge, type GraphNode } from './graph-layout.ts'
import { ROLE_PEEK_PREFIX } from './Peek.tsx'
import type { PeopleT } from './locales.ts'
import type { PersonEntity, RoleEntity, TeamEntity } from './types.ts'
import css from './Org.module.css'

const { IconButton, PersonAvatar } = kit
const MinusIcon: kit.LabIcon = ({ size = 16 }) => <Minus size={size} strokeWidth={1.5} aria-hidden="true" />
const MaximizeIcon: kit.LabIcon = ({ size = 16 }) => <Maximize size={size} strokeWidth={1.5} aria-hidden="true" />

/** Props of {@link GraphView}. */
export interface GraphViewProps {
  readonly t: PeopleT
  readonly workspace: string
  readonly people: readonly PersonEntity[]
  readonly roles: readonly RoleEntity[]
  readonly teams: readonly TeamEntity[]
  /** Peek id of the shown entity. */
  readonly selected: string | undefined
  readonly onOpen: (peekId: string) => void
  /** True for nodes the current filters hide. */
  readonly dim: (node: GraphNode) => boolean
}

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value))

/**
 * Org graph with zoom, pan, drag, hover neighbours, and a legend.
 * @param props - copy, the entities, the selection, and the callbacks.
 * @returns the canvas.
 */
export function GraphView({ t, workspace, people, roles, teams, selected, onOpen, dim }: GraphViewProps): ReactNode {
  const signature = JSON.stringify([workspace, people.map(item => [item.id, item.roleId, item.name]), roles.map(item => [item.id, item.holder, item.team, item.name]), teams.map(item => [item.id, item.owner, item.name])])
  const data = useMemo(() => settle(buildGraph(workspace, people, roles, teams, ROLE_PEEK_PREFIX)), [signature])
  const [, bump] = useReducer((tick: number) => tick + 1, 0)
  const box = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ x: 0, y: 0, k: 1 })
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [hover, setHover] = useState<string | null>(null)
  const [legendOpen, setLegendOpen] = useState(true)
  const touched = useRef(false)
  const raf = useRef(0)
  const alpha = useRef(0)
  const fit = useCallback((w: number, h: number): void => {
    if (w === 0) return
    const xs = data.nodes.map(node => node.x)
    const ys = data.nodes.map(node => node.y)
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
    const k = clamp(Math.min((w - 220) / (x1 - x0 || 1), (h - 190) / (y1 - y0 || 1)), 0.45, 1.3)
    setView({ k, x: w / 2 - ((x0 + x1) / 2) * k, y: h / 2 - ((y0 + y1) / 2) * k })
  }, [data])
  useEffect(() => {
    const element = box.current as HTMLDivElement
    const observer = new ResizeObserver(([entry]) => { if (entry !== undefined) setSize({ w: entry.contentRect.width, h: entry.contentRect.height }) })
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [])
  useEffect(() => { touched.current = false }, [data])
  useEffect(() => { if (!touched.current) fit(size.w, size.h) }, [size.w, size.h, fit])
  useEffect(() => {
    const element = box.current as HTMLDivElement
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      touched.current = true
      const rect = element.getBoundingClientRect()
      const px = event.clientX - rect.left
      const py = event.clientY - rect.top
      setView((v) => { const k = clamp(v.k * Math.exp(-event.deltaY * 0.0015), 0.3, 2.2); return { k, x: px - ((px - v.x) / v.k) * k, y: py - ((py - v.y) / v.k) * k } })
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => { element.removeEventListener('wheel', onWheel) }
  }, [])
  useEffect(() => () => { cancelAnimationFrame(raf.current) }, [])
  const run = (): void => {
    cancelAnimationFrame(raf.current)
    const loop = (): void => {
      step(data.nodes, data.edges, alpha.current)
      alpha.current *= 0.97
      bump()
      if (alpha.current > 0.03) raf.current = requestAnimationFrame(loop)
    }
    raf.current = requestAnimationFrame(loop)
  }
  const byId = useMemo(() => new Map(data.nodes.map(node => [node.id, node])), [data])
  const neighbours = useMemo(() => {
    if (hover === null) return null
    const set = new Set([hover])
    for (const edge of data.edges) { if (edge.a === hover) set.add(edge.b); if (edge.b === hover) set.add(edge.a) }
    return set
  }, [hover, data])
  const drag = useRef<{ id: string; sx: number; sy: number; moved: boolean } | null>(null)
  const pan = useRef<{ sx: number; sy: number; vx: number; vy: number } | null>(null)
  const toWorld = (event: { clientX: number; clientY: number }): { x: number; y: number } => {
    const rect = (box.current as HTMLDivElement).getBoundingClientRect()
    return { x: (event.clientX - rect.left - view.x) / view.k, y: (event.clientY - rect.top - view.y) / view.k }
  }
  const onNodeDown = (event: PointerEvent, node: GraphNode): void => {
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { id: node.id, sx: event.clientX, sy: event.clientY, moved: false }
  }
  const onNodeMove = (event: PointerEvent, node: GraphNode): void => {
    const current = drag.current
    if (current?.id !== node.id) return
    if (!current.moved && Math.hypot(event.clientX - current.sx, event.clientY - current.sy) < 4) return
    current.moved = true
    node.pin = true
    Object.assign(node, toWorld(event))
    alpha.current = 0.4
    run()
  }
  const onNodeUp = (node: GraphNode): void => {
    const current = drag.current
    drag.current = null
    node.pin = node.kind === 'root'
    if (current !== null && !current.moved && node.open !== '') onOpen(node.open)
    else if (current?.moved === true) { alpha.current = 0.2; run() }
  }
  const edgeOn = (edge: GraphEdge): boolean => neighbours === null || (neighbours.has(edge.a) && neighbours.has(edge.b) && (edge.a === hover || edge.b === hover))
  const zoom = (factor: number): void => {
    touched.current = true
    setView((v) => { const k = clamp(v.k * factor, 0.35, 2.2); const cx = size.w / 2; const cy = size.h / 2; return { k, x: cx - ((cx - v.x) / v.k) * k, y: cy - ((cy - v.y) / v.k) * k } })
  }
  return (
    <div className={css.gcanvas} ref={box} role="group" aria-label={t('graph.label')}
      onPointerDown={(event) => { if (event.button !== 0) return; pan.current = { sx: event.clientX, sy: event.clientY, vx: view.x, vy: view.y }; event.currentTarget.setPointerCapture(event.pointerId) }}
      onPointerMove={(event) => { const start = pan.current; if (start === null) return; touched.current = true; setView(v => ({ ...v, x: start.vx + event.clientX - start.sx, y: start.vy + event.clientY - start.sy })) }}
      onPointerUp={() => { pan.current = null }}>
      <div className={css.gworld} style={{ transform: `translate(${view.x}px, ${view.y}px)` }}>
        <svg className={css.gsvg} width="1" height="1" aria-hidden>
          <g transform={`scale(${view.k})`}>
            {data.edges.map((edge) => {
              const a = byId.get(edge.a) as GraphNode
              const b = byId.get(edge.b) as GraphNode
              const nx = -(b.y - a.y) * 0.06
              const ny = (b.x - a.x) * 0.06
              return <path key={`${edge.kind}:${edge.a}->${edge.b}`} className={css.gedge} data-kind={edge.kind} data-dim={neighbours !== null && !edgeOn(edge)} d={`M${a.x},${a.y} Q${(a.x + b.x) / 2 + nx},${(a.y + b.y) / 2 + ny} ${b.x},${b.y}`} />
            })}
          </g>
        </svg>
        {data.nodes.map((node) => {
          const member = node.kind === 'agent' || node.kind === 'person'
          const memberEntity = member ? people.find(item => item.id === node.open) : undefined
          const dimmed = (neighbours !== null && !neighbours.has(node.id)) || (node.kind !== 'root' && dim(node))
          const style = { left: node.x * view.k, top: node.y * view.k, ...node.hue === undefined ? {} : { ['--hue' as string]: node.hue } } as CSSProperties
          return (
            <button key={node.id} type="button" className={css.gnode} data-k={node.kind} data-cat={node.hue} data-vacant={node.vacant} data-un={node.unassigned} data-dim={dimmed}
              data-sel={selected !== undefined && node.open === selected} style={style} aria-label={node.label} tabIndex={node.kind === 'root' ? -1 : 0}
              onPointerDown={(event) => { onNodeDown(event, node) }} onPointerMove={(event) => { onNodeMove(event, node) }} onPointerUp={() => { onNodeUp(node) }}
              onPointerEnter={() => { setHover(node.id) }} onPointerLeave={() => { setHover(null) }} onFocus={() => { setHover(node.id) }} onBlur={() => { setHover(null) }}
              onKeyDown={(event) => { if (event.key === 'Enter' && node.open !== '') onOpen(node.open) }}>
              {node.kind === 'root' && <span className={css.gmark}><IconNetworkOutlineRegular size={20} /></span>}
              {node.kind === 'team' && <><span className={css.gteam}>{node.label}</span><span className={`${css.caption} ${css.tnum}`}>{t('graph.roles', { count: roles.filter(role => role.team === node.team).length })}</span></>}
              {node.kind === 'role' && <span className={css.grole}>{node.vacant === true && <i className={css.gwarn} />}{node.label}</span>}
              {member && <><PersonAvatar id={node.open} kind={node.kind === 'agent' ? 'agent' : 'human'} name={node.label} avatar={memberEntity?.avatar} size={36} /><span className={css.glabel}>{node.label}</span></>}
            </button>
          )
        })}
      </div>
      <div className={css.gtools}>
        <IconButton icon={MinusIcon} label={t('graph.zoom.out')} onClick={() => { zoom(0.8) }} />
        <IconButton icon={IconPlusOutlineRegular} label={t('graph.zoom.in')} onClick={() => { zoom(1.25) }} />
        <IconButton icon={MaximizeIcon} label={t('graph.fit')} onClick={() => { touched.current = false; fit(size.w, size.h) }} />
      </div>
      <div className={css.glegend}>
        <button type="button" className={css.glegendBtn} aria-expanded={legendOpen} onClick={() => { setLegendOpen(open => !open) }}>
          {legendOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          {t('graph.legend')}
        </button>
        {legendOpen && (
          <>
            <span><i className={css.lgTeam} />{t('team')}</span><span><i className={css.lgRole} />{t('role')}</span><span><i className={css.lgHuman} />{t('member')}</span>
            <span><i className={css.lgAgent} />{t('agent')}</span><span><i className={css.lgVac} />{t('vacant')}</span><span><i className={css.lgUn} />{t('unassigned')}</span>
          </>
        )}
      </div>
    </div>
  )
}
