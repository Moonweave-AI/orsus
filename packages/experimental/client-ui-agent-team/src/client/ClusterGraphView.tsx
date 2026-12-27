/**
 * The one graph of the swarm page: a tree of Space, agents, work, turns, thinking, tool calls, files, results, and
 * workers that unfolds by click, with search, a kind filter, zoom that shows or hides depth, and details at the side.
 */

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent } from 'react'
import {
  Button, EmptyState, IconButton, IconChevronDownOutlineMedium, IconMaximizeOutlineRegular, IconPlusOutlineMedium,
  SearchField, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { Minus } from 'lucide-react'
import type { NS, TeamKey } from './locales.ts'
import {
  GRAPH_COLUMN, GRAPH_ROW, buildWorkTree, clipLabel, labelEnd, layoutWorkTree, type GraphKind, type GraphNode,
} from './work-graph.ts'
import { clockTime } from './cluster-format.ts'
import type { SwarmTrace, SwarmTraceKind, SwarmWorkItem } from './work-types.ts'
import type { ClusterWorkSearch } from './cluster-types.ts'
import css from './ClusterGraphView.module.css'

/** Props for {@link ClusterGraphView}. */
export interface ClusterGraphViewProps {
  readonly spaceName: string
  readonly items: readonly SwarmWorkItem[]
  readonly traces: Readonly<Record<string, SwarmTrace>>
  /** Read the trace of one item. */
  readonly onUnfold: (itemId: string) => void
  /** The Host's last search answer. */
  readonly search?: ClusterWorkSearch | null | undefined
  /** Search every trace; empty words and no kind end the search. */
  readonly onSearch?: ((query: string, kind: SwarmTraceKind | undefined, pages: number) => void) | undefined
  readonly onOpenSession: (sessionId: SessionId) => void
  readonly t: TranslateNS<typeof NS>
}

const MIN_ZOOM = 0.3
const MAX_ZOOM = 1.8
/** Nodes this far outside the visible part are still drawn, so panning shows no gap. */
const OVERSCAN = 2 * GRAPH_COLUMN

/** Kinds that live in traces, so a filter for them asks the Host. */
const TRACE_KINDS: readonly SwarmTraceKind[] = ['turn', 'thinking', 'tool', 'file', 'result']
/** Pause in typing before the Host is asked. */
const SEARCH_DELAY_MS = 250

const clamp = (zoom: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(zoom.toFixed(3))))

/**
 * Render the graph.
 * @param props - scoped work set, read traces, callbacks, and translator.
 * @returns toolbar, canvas, and the detail side.
 */
export function ClusterGraphView({ spaceName, items, traces, onUnfold, search, onSearch, onOpenSession, t }: ClusterGraphViewProps) {
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 32, y: 32 })
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const [selected, setSelected] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<GraphKind | null>(null)
  const canvas = useRef<HTMLDivElement>(null)
  const drag = useRef<{ readonly x: number; readonly y: number }>()
  /** The node just opened or closed; it stays where it is on screen, and its children come into view. */
  const reveal = useRef<{ readonly id: string; readonly y: number }>()

  const traceKind = TRACE_KINDS.find(value => value === kind)
  const words = query.trim()
  const searching = words !== '' || traceKind !== undefined
  useEffect(() => {
    const timer = setTimeout(() => { onSearch?.(words, traceKind, 1) }, searching ? SEARCH_DELAY_MS : 0)
    return () => { clearTimeout(timer) }
  }, [words, traceKind, searching, onSearch])
  const answer = searching && search?.query === words && search.kind === traceKind ? search : undefined

  // A trace the person unfolded is complete; a searched one holds only the matches.
  const shown = useMemo(() => ({ ...answer?.traces, ...traces }), [answer?.traces, traces])
  const tree = useMemo(() => buildWorkTree(spaceName, items, shown, t), [spaceName, items, shown, t])
  const placed = useMemo(() => layoutWorkTree(tree, folds, zoom, { query, kind }), [tree, folds, zoom, query, kind])
  const byId = useMemo(() => new Map(placed.map(entry => [entry.node.id, entry])), [placed])
  const chosen = selected === null ? undefined : byId.get(selected)?.node
  const kinds = useMemo(() => {
    const present = new Set<GraphKind>()
    const visit = (node: GraphNode): void => { present.add(node.kind); node.children.forEach(visit) }
    visit(tree)
    for (const value of TRACE_KINDS) present.add(value)
    present.delete('space')
    return [...present]
  }, [tree])

  useEffect(() => {
    const goal = reveal.current
    const entry = goal === undefined ? undefined : byId.get(goal.id)
    if (goal === undefined || entry === undefined) return
    const child = placed.find(candidate => candidate.parentId === goal.id)
    // The trace of an opened item is still being read; its children follow with the next layout.
    reveal.current = folds.get(goal.id) === true && child === undefined ? { id: goal.id, y: entry.y } : undefined
    const view = canvas.current?.clientWidth ?? 0
    const moved = (goal.y - entry.y) * zoom
    setPan((current) => {
      const room = child === undefined || view === 0 ? current.x : view - 16 - (child.x + GRAPH_COLUMN) * zoom
      const x = Math.min(current.x, Math.max(room, 24 - entry.x * zoom))
      return x === current.x && moved === 0 ? current : { x, y: current.y + moved }
    })
  }, [placed, byId, folds, zoom])

  const width = canvas.current?.clientWidth ?? 0
  const height = canvas.current?.clientHeight ?? 0
  const onScreen = (x: number, y: number): boolean => {
    if (width === 0 || height === 0) return true
    const left = x * zoom + pan.x
    const top = y * zoom + pan.y
    return left > -OVERSCAN && left < width + OVERSCAN && top > -OVERSCAN && top < height + OVERSCAN
  }

  const select = (node: GraphNode): void => {
    setSelected(node.id)
    const open = byId.get(node.id)?.open === true
    const expandable = node.children.length > 0 || node.traceOf !== undefined
    if (!expandable) return
    reveal.current = { id: node.id, y: byId.get(node.id)?.y ?? 0 }
    if (node.traceOf !== undefined) onUnfold(node.traceOf)
    setFolds(current => new Map(current).set(node.id, !open))
  }
  const fit = (): void => {
    const liveWidth = canvas.current?.clientWidth ?? 0
    const liveHeight = canvas.current?.clientHeight ?? 0
    const right = Math.max(1, ...placed.map(entry => entry.x + GRAPH_COLUMN))
    const bottom = Math.max(1, ...placed.map(entry => entry.y + GRAPH_ROW))
    setZoom(liveWidth === 0 || liveHeight === 0
      ? 1
      : clamp(Math.min(1, Math.max(1, liveWidth - 64) / right, Math.max(1, liveHeight - 64) / bottom)))
    setPan({ x: 32, y: 32 })
  }
  const startDrag = (event: ReactPointerEvent): void => {
    if ((event.target as Element).closest('[role="treeitem"]') !== null) return
    reveal.current = undefined
    drag.current = { x: event.clientX - pan.x, y: event.clientY - pan.y }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const onWheel = (event: WheelEvent): void => {
    reveal.current = undefined
    if (event.ctrlKey || event.metaKey) setZoom(value => clamp(value * (event.deltaY > 0 ? 0.9 : 1.1)))
    else setPan(value => ({ x: value.x - event.deltaX, y: value.y - event.deltaY }))
  }

  if (items.length === 0) {
    return (
      <div className={css.graph} data-cluster-tab="map">
        <EmptyState illustration="agents" title={t('work.graphEmptyTitle')} body={t('work.graphEmptyBody')} />
      </div>
    )
  }

  const kindLabel = (value: GraphKind): string => t(`work.kind.${value}`)
  return (
    <div className={css.graph} data-cluster-tab="map">
      <div className={css.toolbar}>
        <SearchField
          className={css.search} value={query} ariaLabel={t('work.search')} clearLabel={t('work.clearSearch')} onChange={setQuery}
        />
        <kit.Menu
          label={t('work.kindFilter')}
          width={200}
          items={[null, ...kinds].map(value => ({
            id: value ?? 'all',
            label: value === null ? t('work.allKinds') : kindLabel(value),
            checked: kind === value,
            role: 'menuitemradio' as const,
            onSelect: () => { setKind(value) },
          }))}
          trigger={({ open: _open, ...menu }) => (
            <Button variant="ghost" size="sm" {...menu}>
              <span>{kind === null ? t('work.allKinds') : kindLabel(kind)}</span>
              <IconChevronDownOutlineMedium size={14} />
            </Button>
          )}
        />
        {answer?.more === true && (
          <Button variant="ghost" size="sm" onClick={() => { onSearch?.(words, traceKind, answer.pages + 1) }}>
            {t('work.more')}
          </Button>
        )}
        <span className={css.zoomTools}>
          <IconButton icon={Minus} label={t('cluster.zoomOut')} size="xs" onClick={() => { setZoom(value => clamp(value - 0.2)) }} />
          <IconButton icon={IconPlusOutlineMedium} label={t('cluster.zoomIn')} size="xs" onClick={() => { setZoom(value => clamp(value + 0.2)) }} />
          <IconButton icon={IconMaximizeOutlineRegular} label={t('cluster.fitMap')} size="xs" onClick={fit} />
        </span>
      </div>
      <div className={css.body}>
        <div
          ref={canvas}
          className={css.canvas}
          onPointerDown={startDrag}
          onPointerMove={(event) => {
            if (drag.current !== undefined) setPan({ x: event.clientX - drag.current.x, y: event.clientY - drag.current.y })
          }}
          onPointerUp={() => { drag.current = undefined }}
          onPointerCancel={() => { drag.current = undefined }}
          onWheel={onWheel}
        >
          {placed.length === 0 && (!searching || answer !== undefined || onSearch === undefined) && <p className={css.noMatch}>{t('work.noMatch')}</p>}
          <svg className={css.svg} role="tree" aria-label={t('cluster.mapAria')}>
            <g transform={`translate(${String(pan.x)} ${String(pan.y)}) scale(${String(zoom)})`}>
              {placed.map(({ node, x, y, parentId }) => {
                const parent = parentId === undefined ? undefined : byId.get(parentId)
                if (parent === undefined || (!onScreen(x, y) && !onScreen(parent.x, parent.y))) return null
                const from = parent.x + labelEnd(parent.node.label)
                const middle = (from + x) / 2
                return (
                  <path
                    key={`edge:${node.id}`} className={css.edge}
                    d={`M ${String(from)} ${String(parent.y)} C ${String(middle)} ${String(parent.y)} ${String(middle)} ${String(y)} ${String(x - 8)} ${String(y)}`}
                  />
                )
              })}
              {placed.map(({ node, x, y, depth, open }) => onScreen(x, y) && (
                <g
                  key={node.id}
                  role="treeitem"
                  tabIndex={0}
                  aria-level={depth + 1}
                  aria-label={`${kindLabel(node.kind)}: ${node.label}`}
                  aria-selected={selected === node.id}
                  {...(node.children.length > 0 || node.traceOf !== undefined ? { 'aria-expanded': open } : {})}
                  className={css.node}
                  data-node={node.id}
                  data-kind={node.kind}
                  data-state={node.state}
                  transform={`translate(${String(x)} ${String(y)})`}
                  onClick={() => { select(node) }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' && event.key !== ' ') return
                    event.preventDefault()
                    select(node)
                  }}
                >
                  <rect className={css.hit} x={-12} y={-GRAPH_ROW / 2 + 2} width={GRAPH_COLUMN - 36} height={GRAPH_ROW - 4} rx={6} />
                  <circle className={css.dot} r={node.kind === 'space' || node.kind === 'agent' ? 6 : 4} />
                  {!open && (node.children.length > 0 || node.traceOf !== undefined) && <circle className={css.more} r={8} />}
                  <text className={css.label} x={14} dy="0.35em">{clipLabel(node.label)}</text>
                </g>
              ))}
            </g>
          </svg>
        </div>
        {chosen !== undefined && (
          <aside className={css.side} aria-label={chosen.label}>
            <span className={css.sideKind}>
              {[kindLabel(chosen.kind), chosen.state === undefined ? '' : t(`work.state.${chosen.state}` as TeamKey)].filter(Boolean).join(' · ')}
            </span>
            <strong className={css.sideTitle}>{chosen.label}</strong>
            {chosen.at !== undefined && chosen.at > 0 && <span className={css.sideKind}>{clockTime(new Date(chosen.at))}</span>}
            {chosen.detail !== undefined && chosen.detail !== chosen.label && <p className={css.sideDetail}>{chosen.detail}</p>}
            {chosen.sessionId !== undefined && (
              <Button variant="secondary" size="sm" onClick={() => { onOpenSession(chosen.sessionId as SessionId) }}>
                {t('page.openSession')}
              </Button>
            )}
          </aside>
        )}
      </div>
    </div>
  )
}
