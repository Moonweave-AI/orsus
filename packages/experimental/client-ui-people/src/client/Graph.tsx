/**
 * Organization tree: a column per team with its cards stacked under it, with pan, zoom, fit, and arrow keys.
 * @module @moonweaveai/orsus-experimental-client-ui-people/client/Graph
 */

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { ChevronDown, Maximize2, Minus } from 'lucide-react'
import {
  Button, CliMark, conceptIcons, EmptyState, IconNetworkOutlineRegular, IconPlusOutlineRegular, IconUserOutlineRegular, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import { readAgentHarnessId } from './Dialogs.tsx'
import {
  buildGraph, teamHighlight, GRAPH_CARD_MIN_WIDTH, GRAPH_CARD_WIDTH, GRAPH_COLUMN_GAP, GRAPH_FOLD_LIMIT, type GraphNode,
} from './graph-layout.ts'
import { ROLE_PEEK_PREFIX, TEAM_PEEK_PREFIX } from './Peek.tsx'
import type { PeopleT } from './locales.ts'
import { formatCount } from './count-label.ts'
import { teamDisplayName } from './team-name.ts'
import type { PersonEntity, RoleEntity, TeamEntity } from './types.ts'
import css from './Org.module.css'

const { IconButton } = kit
const TeamIcon = conceptIcons.team
const MinusIcon: kit.LabIcon = ({ size = 16 }) => <Minus size={size} aria-hidden="true" />
const MaximizeIcon: kit.LabIcon = ({ size = 16 }) => <Maximize2 size={size} aria-hidden="true" />

/** Free margin around the fitted tree inside the viewport. */
const FIT_PAD = 24
/** Below this zoom the 12 px captions get smaller than 11 px, so groups are folded instead. */
const MIN_READABLE_ZOOM = 0.92

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value))

const fitZoom = (width: number, height: number, viewW: number, viewH: number): number =>
  Math.min(1, (viewW - FIT_PAD * 2) / width, (viewH - FIT_PAD * 2) / height)

/** Props of {@link GraphView}. */
export interface GraphViewProps {
  readonly t: PeopleT
  readonly workspace: string
  readonly people: readonly PersonEntity[]
  readonly roles: readonly RoleEntity[]
  readonly teams: readonly TeamEntity[]
  /** Peek id of the currently selected entity. */
  readonly selected: string | undefined
  readonly onOpen: (peekId: string) => void
  /** True for cards hidden by the active toolbar filters. */
  readonly dim: (node: GraphNode) => boolean
  /** The face of a person or agent, with its state dot. */
  readonly face: (person: PersonEntity) => ReactNode
  /** Optional creator action offered when the organization has no teams or people yet. */
  readonly onCreateAgent?: (() => void) | undefined
}

/**
 * Compute pan and zoom that show the whole tree, centred, at most at full size.
 * @param width - graph bounding width.
 * @param height - graph bounding height.
 * @param viewW - canvas viewport width.
 * @param viewH - canvas viewport height.
 * @returns zoom factor and translation offset.
 */
export function fitGraphViewport(
  width: number,
  height: number,
  viewW: number,
  viewH: number,
): { readonly k: number; readonly x: number; readonly y: number } {
  if (viewW <= 0 || viewH <= 0 || width <= 0 || height <= 0) return { k: 1, x: FIT_PAD, y: FIT_PAD }
  const k = Math.floor(fitZoom(width, height, viewW, viewH) * 100) / 100
  return { k, x: Math.round((viewW - width * k) / 2), y: Math.round((viewH - height * k) / 2) }
}

/**
 * Render the calm top-to-bottom organization tree with pan, zoom, fit, fold cards, and keyboard navigation.
 * @param props - copy, organization entities, selection, filter dimmer, and callbacks.
 * @returns the graph surface.
 */
export function GraphView({
  t, workspace, people, roles, teams, selected, onOpen, dim, face, onCreateAgent,
}: GraphViewProps): ReactNode {
  const [expandedFolds, setExpandedFolds] = useState<ReadonlySet<string>>(() => new Set())
  const labeledTeams = useMemo(
    () => teams.map(team => ({ ...team, name: teamDisplayName(team, t) })),
    [teams, t],
  )
  const foldKeySignature = [...expandedFolds].sort().join(',')
  const box = useRef<HTMLDivElement>(null)
  const nodeRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const [view, setView] = useState({ x: FIT_PAD, y: FIT_PAD, k: 1 })
  const [size, setSize] = useState({ w: 0, h: 0 })
  const data = useMemo(() => {
    const columns = teams.length + (people.some(item => item.roleId === undefined) ? 1 : 0)
    const room = Math.floor((size.w - FIT_PAD * 2 + GRAPH_COLUMN_GAP) / Math.max(1, columns)) - GRAPH_COLUMN_GAP
    const build = (foldLimit: number) => buildGraph(workspace, people, roles, labeledTeams, {
      rolePeekPrefix: ROLE_PEEK_PREFIX,
      teamPeekPrefix: TEAM_PEEK_PREFIX,
      cardWidth: size.w > 0 ? clamp(room, GRAPH_CARD_MIN_WIDTH, GRAPH_CARD_WIDTH) : GRAPH_CARD_WIDTH,
      foldLimit,
      expandedFolds,
      formatMore: count => t('graph.more', { count }),
      formatTeamCount: count => formatCount(t, 'count.teams', count),
      formatRoleCount: count => formatCount(t, 'count.roles', count),
      formatMemberCount: count => t('graph.members', { count }),
      foldHint: t('graph.expand'),
      vacantLabel: t('graph.openRole'),
      unassignedLabel: t('unassigned'),
      noRoleLabel: t('role.none'),
    })
    // Long stacks fold further only while the tree is too tall to be read on the stage.
    let graph = build(GRAPH_FOLD_LIMIT)
    for (let limit = GRAPH_FOLD_LIMIT - 1; limit > 1; limit--) {
      if (size.h <= 0 || (size.h - FIT_PAD * 2) / graph.height >= MIN_READABLE_ZOOM) break
      graph = build(limit)
    }
    return graph
  }, [workspace, people, roles, labeledTeams, foldKeySignature, t, size.w, size.h])
  const [picked, setPicked] = useState<string | null>(null)
  const [focused, setFocused] = useState<string | null>(null)
  const touched = useRef(false)
  const pan = useRef<{ sx: number; sy: number; vx: number; vy: number } | null>(null)

  const fit = useCallback((w: number, h: number): void => {
    if (w <= 0 || h <= 0) return
    setView(fitGraphViewport(data.width, data.height, w, h))
  }, [data.width, data.height])

  useEffect(() => {
    const element = box.current
    if (element === null) return undefined
    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined) setSize({ w: entry.contentRect.width, h: entry.contentRect.height })
    })
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [])

  useEffect(() => { touched.current = false }, [data])
  useEffect(() => { if (!touched.current) fit(size.w, size.h) }, [size.w, size.h, fit])

  useEffect(() => {
    const element = box.current
    if (element === null) return undefined
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      touched.current = true
      const rect = element.getBoundingClientRect()
      const px = event.clientX - rect.left
      const py = event.clientY - rect.top
      setView((prev) => {
        const k = clamp(prev.k * Math.exp(-event.deltaY * 0.0015), 0.4, 2)
        return { k, x: px - ((px - prev.x) / prev.k) * k, y: py - ((py - prev.y) / prev.k) * k }
      })
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => { element.removeEventListener('wheel', onWheel) }
  }, [])

  const selectedNodeId = useMemo(
    () => selected === undefined
      ? undefined
      : (
        data.nodes.find(node => node.open === selected && (node.kind !== 'role' || node.vacant === true))
        ?? data.nodes.find(node => node.open === selected)
      )?.id,
    [data.nodes, selected],
  )
  const activeId = picked ?? selectedNodeId ?? null
  const lit = useMemo(() => activeId === null ? null : teamHighlight(activeId, data), [activeId, data])

  const zoom = (factor: number): void => {
    touched.current = true
    setView((prev) => {
      const k = clamp(prev.k * factor, 0.4, 2)
      const cx = size.w / 2
      const cy = size.h / 2
      return { k, x: cx - ((cx - prev.x) / prev.k) * k, y: cy - ((cy - prev.y) / prev.k) * k }
    })
  }

  const toggleFold = (foldKey: string): void => {
    setExpandedFolds((prev) => {
      const next = new Set(prev)
      if (next.has(foldKey)) next.delete(foldKey)
      else next.add(foldKey)
      return next
    })
  }

  const focusCard = (node: GraphNode): void => {
    setFocused(node.id)
    const el = nodeRefs.current.get(node.id)
    el?.focus()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') { setPicked(null); return }
    if (event.key === '+' || event.key === '=') { event.preventDefault(); zoom(1.2); return }
    if (event.key === '-') { event.preventDefault(); zoom(0.8); return }
    if (event.key === '0') { event.preventDefault(); touched.current = false; fit(size.w, size.h); return }
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return
    const interactive = data.nodes.filter(node => node.kind !== 'root')
    if (interactive.length === 0) return
    const current = interactive.find(node => node.id === focused) ?? interactive[0]
    if (current === undefined) return
    event.preventDefault()
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const stepDir = event.key === 'ArrowRight' ? 1 : -1
      const sameTier = interactive.filter(node => node.tier === current.tier).toSorted((a, b) => a.x - b.x)
      const idx = sameTier.findIndex(node => node.id === current.id)
      const next = sameTier[idx + stepDir]
      if (next !== undefined) focusCard(next)
      return
    }
    const tierStep = event.key === 'ArrowDown' ? 1 : -1
    const candidates = interactive.filter(node => node.tier === current.tier + tierStep)
    const nearest = candidates.toSorted((a, b) => Math.abs(a.x - current.x) - Math.abs(b.x - current.x))[0]
    if (nearest !== undefined) focusCard(nearest)
  }

  if (teams.length === 0 && people.length === 0) {
    return (
      <EmptyState
        illustration="people"
        title={t('empty.title')}
        body={t('graph.empty')}
        action={onCreateAgent === undefined
          ? undefined
          : <Button variant="primary" icon={<IconPlusOutlineRegular size={16} />} onClick={onCreateAgent}>{t('newagent.title')}</Button>}
      />
    )
  }

  return (
    <div
      className={css.gcanvas}
      ref={box}
      role="group"
      aria-label={t('graph.label')}
      onKeyDown={onKeyDown}
      onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
        // Cards and tool buttons keep their own click; capturing the pointer would take it from them.
        if (event.button !== 0 || (event.target as HTMLElement).closest('[data-graph-node], [data-graph-tools]') !== null) return
        setPicked(null)
        pan.current = { sx: event.clientX, sy: event.clientY, vx: view.x, vy: view.y }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event: PointerEvent<HTMLDivElement>) => {
        const start = pan.current
        if (start === null) return
        touched.current = true
        setView(prev => ({ ...prev, x: start.vx + event.clientX - start.sx, y: start.vy + event.clientY - start.sy }))
      }}
      onPointerUp={() => { pan.current = null }}
      onPointerCancel={() => { pan.current = null }}
    >
      <div className={css.gworld} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
        <svg className={css.gsvg} width={Math.max(1, data.width)} height={Math.max(1, data.height)} aria-hidden="true">
          {data.edges.map(edge => (
            <path
              key={edge.id}
              className={css.gedge}
              data-cat={edge.hue}
              data-on={lit?.has(edge.id) || undefined}
              data-dim={(lit !== null && !lit.has(edge.id)) || undefined}
              d={edge.path}
            />
          ))}
        </svg>
        {data.nodes.map((node) => {
          const person = node.personId === undefined ? undefined : people.find(item => item.id === node.personId)
          const harnessId = person?.kind === 'agent' ? readAgentHarnessId(person) : 'orsus'
          const isSelected = selected !== undefined && node.open !== '' && node.open === selected
          const dimmed = (node.kind !== 'root' && dim(node)) || (lit !== null && !lit.has(node.id))
          const open = (): void => {
            if (node.open !== '') onOpen(node.open)
          }
          const click = (): void => {
            if (node.kind === 'fold' && node.foldKey !== undefined) toggleFold(node.foldKey)
            else setPicked(node.id)
          }
          return (
            <button
              key={node.id}
              type="button"
              ref={(el) => {
                if (el === null) nodeRefs.current.delete(node.id)
                else nodeRefs.current.set(node.id, el)
              }}
              data-graph-node={node.id}
              className={css.gcard}
              data-k={node.kind}
              data-vacant={node.vacant || undefined}
              data-stacked={node.stacked || undefined}
              data-dim={dimmed || undefined}
              data-sel={isSelected || node.id === picked || undefined}
              style={{ left: node.x, top: node.y, width: node.w, height: node.h }}
              aria-label={node.label}
              tabIndex={node.kind === 'root' ? -1 : 0}
              onFocus={() => { setFocused(node.id) }}
              onBlur={() => { setFocused(prev => prev === node.id ? null : prev) }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return
                event.preventDefault()
                if (node.kind === 'fold') click()
                else open()
              }}
              onClick={click}
              onDoubleClick={open}
            >
              <span className={css.gcardRow}>
                {node.kind === 'root' && <IconNetworkOutlineRegular size={16} />}
                {node.kind === 'team' && (
                  <span className={css.gtile} data-cat={node.hue}>
                    {node.hue === undefined ? <IconUserOutlineRegular size={14} /> : <TeamIcon size={14} />}
                  </span>
                )}
                {person !== undefined && face(person)}
                {node.vacant === true && <span className={css.vacAv}><IconUserOutlineRegular size={14} /></span>}
                {node.kind === 'fold' && <ChevronDown size={14} aria-hidden="true" />}
                <span className={`${css.col} ${css.grow}`}>
                  <span className={`${css.name} ${css.trunc}`}>{node.label}</span>
                  {node.subtitle !== undefined && <span className={`${css.caption} ${css.trunc}`}>{node.subtitle}</span>}
                </span>
                {harnessId !== 'orsus' && <CliMark id={harnessId} size={14} />}
              </span>
            </button>
          )
        })}
      </div>
      <div className={css.gtools} data-graph-tools>
        <IconButton icon={MinusIcon} label={t('graph.zoom.out')} onClick={() => { zoom(0.8) }} />
        <IconButton icon={IconPlusOutlineRegular} label={t('graph.zoom.in')} onClick={() => { zoom(1.25) }} />
        <IconButton icon={MaximizeIcon} label={t('graph.fit')} onClick={() => { touched.current = false; fit(size.w, size.h) }} />
      </div>
    </div>
  )
}
