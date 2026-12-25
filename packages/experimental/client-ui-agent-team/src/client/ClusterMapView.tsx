/**
 * `Map` tab of the Agent cluster page: interactive left-to-right mission DAG canvas
 * with agent figure on each node, state colour/icon, inline approval/question resolution,
 * pan, zoom, fit, keyboard navigation, and floating `'Change the plan'` composer.
 */

import { useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent, type WheelEvent, type RefObject } from 'react'
import {
  Button,
  EmptyState,
  IconChevronDownOutlineMedium,
  Tag,
  kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS } from './locales.ts'
import type { ClusterDerivedView } from './cluster-model.ts'
import { MAP_MARGIN, MAP_NODE_WIDTH, mapPath, type ClusterMapLine } from './cluster-map-layout.ts'
import type { ClusterMapNode, ClusterPageActions } from './cluster-types.ts'
import { ClusterInlineQuestionBox, useClusterDrafts, useDraft, type ClusterDrafts } from './ClusterDetailPanel.tsx'
import css from './ClusterPage.module.css'

/** Props for {@link ClusterMapView}. */
export interface ClusterMapViewProps {
  readonly derived: ClusterDerivedView
  /** Cards at the positions to draw them, see `layoutMap`. */
  readonly nodes: readonly ClusterMapNode[]
  readonly edges: readonly ClusterMapLine[]
  /** Opens or closes a fold card. */
  readonly onToggleFold: (key: string) => void
  /** Reports the drawn height of every node whenever one changed. */
  readonly onMeasure: (heights: Readonly<Record<string, number>>) => void
  readonly zoom: number
  readonly pan: { readonly x: number; readonly y: number }
  readonly onPanChange: (next: { readonly x: number; readonly y: number }) => void
  readonly onZoomStep: (delta: number) => void
  readonly onFit: () => void
  /** Canvas element, measured by {@link onFit}. */
  readonly canvasRef: RefObject<HTMLDivElement>
  readonly readOnly: boolean
  readonly actions: ClusterPageActions
  readonly t: TranslateNS<typeof NS>
  /** Owner of the unsent plan changes; without it they last as long as the map. */
  readonly drafts?: ClusterDrafts | undefined
}

/** Space at the lower edge of the canvas that belongs to the "Change the plan" box. */
const COMPOSER_SPACE = 84
/** Free space around a fitted graph. */
const FIT_MARGIN = 24
/** Smallest fitted scale: the 12 px text of a card stays at least 11 px on screen. */
const READABLE_SCALE = 0.92

type Point = { readonly x: number; readonly y: number }

function bounds(nodes: readonly ClusterMapNode[]) {
  return {
    minX: Math.min(...nodes.map(n => n.x)),
    maxX: Math.max(...nodes.map(n => n.x + MAP_NODE_WIDTH)),
    minY: Math.min(...nodes.map(n => n.y)),
    maxY: Math.max(...nodes.map(n => n.y + n.height)),
  }
}

/**
 * Compute zoom and offset of the first view: the whole graph while its text stays readable, else its start.
 * @param nodes - positioned map cards.
 * @param viewportWidth - canvas width in CSS pixels.
 * @param viewportHeight - canvas height in CSS pixels.
 * @returns `{ zoom, pan }`.
 */
export function computeMapFitTransform(
  nodes: readonly ClusterMapNode[],
  viewportWidth: number,
  viewportHeight: number,
): { readonly zoom: number; readonly pan: Point } {
  if (nodes.length === 0 || viewportWidth <= 0 || viewportHeight <= 0) {
    return { zoom: 1, pan: { x: 0, y: 0 } }
  }
  const { minX, maxX, minY, maxY } = bounds(nodes)
  const height = viewportHeight - COMPOSER_SPACE
  const whole = Math.min(viewportWidth / (maxX - minX + 2 * FIT_MARGIN), height / (maxY - minY + 2 * FIT_MARGIN))
  const scale = Number(Math.min(1, Math.max(READABLE_SCALE, whole)).toFixed(2))
  const place = (from: number, to: number, size: number): number => (to - from) * scale + 2 * FIT_MARGIN <= size
    ? Math.round((size - (from + to) * scale) / 2)
    : Math.round(FIT_MARGIN - from * scale)
  return { zoom: scale, pan: { x: place(minX, maxX, viewportWidth), y: place(minY, maxY, height) } }
}

/**
 * Render the left-to-right mission graph canvas and floating `'Change the plan'` composer.
 * @param props - Derived nodes/edges, transform state, callbacks, and translator.
 * @returns Complete `Map` tab view.
 */
export function ClusterMapView({
  derived,
  nodes: mapNodes,
  edges: mapEdges,
  onToggleFold,
  onMeasure,
  zoom,
  pan,
  onPanChange,
  onZoomStep,
  onFit,
  canvasRef,
  readOnly,
  actions,
  t,
  drafts,
}: ClusterMapViewProps) {
  const { selectedMission, allAgents } = derived
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const missionKey = selectedMission?.id ?? ''
  const wishKey = `plan:${missionKey}`
  const own = useClusterDrafts()
  const kept = drafts ?? own
  const [wishText, setWishText] = useDraft(kept, wishKey)
  const [target, setTarget] = useState({ missionKey, agentId: null as string | null })
  // A recipient is chosen for one mission; another mission starts again with all agents.
  if (target.missionKey !== missionKey) setTarget({ missionKey, agentId: null })
  const targetAgentId = target.missionKey === missionKey ? target.agentId : null
  const setTargetAgentId = (agentId: string | null): void => { setTarget({ missionKey, agentId }) }
  // Live data may reorder the missions; the one typed for stays selected.
  const pinMission = (): void => { if (selectedMission !== undefined) actions.selectMission(selectedMission.id) }
  const sending = kept.sending.has(wishKey)
  const dragRef = useRef<{ readonly startX: number; readonly startY: number; readonly panX: number; readonly panY: number } | null>(null)
  const nodeRefs = useRef<Map<string, HTMLElement>>(new Map())
  const reported = useRef<Readonly<Record<string, number>>>({})

  const nodeById = new Map(mapNodes.map(n => [n.id, n]))
  useLayoutEffect(() => {
    const heights = Object.fromEntries([...nodeRefs.current].map(([id, element]) => [id, element.offsetHeight]))
    const known = reported.current
    if (mapNodes.every(node => heights[node.id] === known[node.id])) return
    reported.current = heights
    onMeasure(heights)
  }, [mapNodes, onMeasure])
  const pointed = hoveredId ?? focusedId
  const onPath = pointed === null || !nodeById.has(pointed) ? undefined : mapPath(pointed, mapEdges)
  const targetAgent = targetAgentId === null ? undefined : allAgents.find(a => a.id === targetAgentId)

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if ((event.target as HTMLElement).closest('[data-map-node], [data-map-composer]')) return
    dragRef.current = { startX: event.clientX, startY: event.clientY, panX: pan.x, panY: pan.y }
  }

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const active = dragRef.current
    if (active === null) return
    onPanChange({
      x: active.panX + (event.clientX - active.startX),
      y: active.panY + (event.clientY - active.startY),
    })
  }

  const handlePointerUp = (): void => {
    dragRef.current = null
  }

  /** A plain wheel scrolls the map, never past its own edges. */
  const scrollBy = (dx: number, dy: number): void => {
    const canvas = canvasRef.current
    if (canvas === null || mapNodes.length === 0) return
    const { minX, maxX, minY, maxY } = bounds(mapNodes)
    const clamp = (value: number, from: number, to: number, size: number): number => {
      const start = FIT_MARGIN - from * zoom
      const end = size - FIT_MARGIN - to * zoom
      return Math.round(Math.min(Math.max(start, end), Math.max(Math.min(start, end), value)))
    }
    onPanChange({
      x: clamp(pan.x - dx, minX, maxX, canvas.clientWidth),
      y: clamp(pan.y - dy, minY, maxY, canvas.clientHeight - COMPOSER_SPACE),
    })
  }

  const handleWheel = (event: WheelEvent<HTMLDivElement>): void => {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault()
      onZoomStep(event.deltaY < 0 ? 0.1 : -0.1)
    } else scrollBy(event.deltaX, event.deltaY)
  }

  const focusNode = (id: string): void => {
    setFocusedId(id)
    const element = nodeRefs.current.get(id)
    const canvas = canvasRef.current
    element?.focus()
    if (element === undefined || canvas === null) return
    // The canvas does not scroll, so a step outside it is moved into view.
    const shown = canvas.getBoundingClientRect()
    const box = element.getBoundingClientRect()
    const inside = (start: number, end: number, from: number, to: number): number =>
      start < from ? from - start : end > to ? Math.max(to - end, from - start) : 0
    const x = inside(box.left, box.right, shown.left + 16, shown.right - 16)
    const y = inside(box.top, box.bottom, shown.top + 16, shown.bottom - COMPOSER_SPACE)
    if (x !== 0 || y !== 0) onPanChange({ x: pan.x + x, y: pan.y + y })
  }

  const handleCanvasKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if ((event.target as HTMLElement).tagName === 'INPUT') return
    if (event.key === '+' || event.key === '=') {
      event.preventDefault()
      onZoomStep(0.15)
      return
    }
    if (event.key === '-') {
      event.preventDefault()
      onZoomStep(-0.15)
      return
    }
    if (event.key === '0') {
      event.preventDefault()
      onFit()
      return
    }
    if (mapNodes.length === 0) return
    const current = (focusedId === null ? undefined : nodeById.get(focusedId)) ?? mapNodes[0]
    if (current === undefined) return

    // A button under the focus handles Enter itself.
    if (event.key === 'Enter' && (event.target as HTMLElement).tagName === 'BUTTON') return
    if (event.key === 'Enter' && current.sessionId !== undefined) {
      event.preventDefault()
      void actions.openAgentSession(current.sessionId, current.leadSessionId)
      return
    }
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault()
      const dir = event.key === 'ArrowRight' ? 1 : -1
      const candidates = mapNodes.filter(n => n.column === current.column + dir)
      const next = candidates.toSorted((a, b) => Math.abs(a.y - current.y) - Math.abs(b.y - current.y))[0]
      if (next !== undefined) focusNode(next.id)
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const dir = event.key === 'ArrowDown' ? 1 : -1
      const sameCol = mapNodes.filter(n => n.column === current.column).toSorted((a, b) => a.y - b.y)
      const idx = sameCol.findIndex(n => n.id === current.id)
      const next = sameCol[idx + dir]
      if (next !== undefined) focusNode(next.id)
    }
  }

  const handleWishSubmit = (event: FormEvent): void => {
    event.preventDefault()
    const trimmed = wishText.trim()
    if (trimmed === '' || sending || readOnly) return
    // Without a mission there is no plan to change; a named agent gets the text as a message.
    const direct = selectedMission === undefined ? allAgents.find(ag => ag.id === targetAgentId) : undefined
    kept.send(wishKey, trimmed, () => direct === undefined
      ? actions.sendPlanWish(selectedMission, trimmed, targetAgentId)
      : actions.sendAgentMessage(direct, trimmed))
  }

  const agentPickerItems: kit.MenuEntry[] = [
    {
      id: 'all',
      label: t('cluster.allAgents'),
      checked: targetAgentId === null,
      role: 'menuitemradio',
      onSelect: () => { setTargetAgentId(null) },
    },
    ...(selectedMission?.agents ?? allAgents).map(ag => ({
      id: ag.id,
      label: ag.name,
      checked: targetAgentId === ag.id,
      role: 'menuitemradio' as const,
      onSelect: () => { setTargetAgentId(ag.id) },
    })),
  ]

  return (
    <div
      ref={canvasRef}
      className={css.mapCanvas}
      data-cluster-tab="map"
      tabIndex={0}
      role="region"
      aria-label={t('cluster.mapAria')}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onWheel={handleWheel}
      onKeyDown={handleCanvasKeyDown}
    >
      {mapNodes.length === 0 ? (
        <EmptyState
          illustration="agents" title={t('cluster.mapEmptyTitle')} body={t('cluster.mapEmpty')}
          action={readOnly ? undefined : (
            <Button variant="primary" size="md" onClick={() => { void actions.startNewMission() }}>
              {t('cluster.newMission')}
            </Button>
          )}
        />
      ) : (
        <div
          className={css.mapStage}
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
        >
          <svg className={css.mapEdgesSvg} aria-hidden="true">
            {mapEdges.map(edge => (
              <path
                key={edge.id}
                d={edge.path}
                transform={`translate(${MAP_MARGIN} ${MAP_MARGIN})`}
                data-edge={edge.id}
                className={onPath === undefined ? css.mapEdge : onPath.has(edge.id) ? css.mapEdgeOn : css.mapEdgeOff}
              />
            ))}
          </svg>

          {mapNodes.map((node) => {
            const off = onPath !== undefined && !onPath.has(node.id) && node.state !== 'waiting'
            const measureRef = (el: HTMLElement | null): void => {
              if (el === null) nodeRefs.current.delete(node.id)
              else nodeRefs.current.set(node.id, el)
            }
            const hover = {
              onPointerEnter: () => { setHoveredId(node.id) },
              onPointerLeave: () => { setHoveredId(null) },
              onFocus: () => { setFocusedId(node.id) },
              onBlur: () => { setFocusedId(null) },
            }
            if (node.kind === 'fold') {
              return (
                <button
                  key={node.id}
                  type="button"
                  ref={measureRef}
                  className={`${css.mapNode} ${css.mapFold}`}
                  style={{ left: `${node.x}px`, top: `${node.y}px` }}
                  aria-expanded={node.expanded}
                  data-map-node={node.id}
                  data-off={off || undefined}
                  {...hover}
                  onClick={() => { onToggleFold(node.foldKey as string) }}
                >
                  <IconChevronDownOutlineMedium size={14} />
                  <span>{node.title}</span>
                </button>
              )
            }
            const stateClass = node.state === 'waiting'
              ? `${css.mapNode} ${css.mapNodeWaiting}`
              : node.state === 'error' ? `${css.mapNode} ${css.mapNodeError}` : css.mapNode
            return (
              <div
                key={node.id}
                ref={measureRef}
                data-off={off || undefined}
                {...hover}
                className={stateClass}
                style={{ left: `${node.x}px`, top: `${node.y}px` }}
                tabIndex={0}
                role="group"
                aria-label={`${node.title} — ${node.subtitle}`}
                data-map-node={node.id}
                data-node-state={node.state}
                onClick={() => {
                  if (node.agentId !== undefined) actions.selectAgent(node.agentId)
                }}
                onDoubleClick={() => {
                  if (node.sessionId !== undefined) void actions.openAgentSession(node.sessionId, node.leadSessionId)
                }}
              >
                {node.kind === 'mission' ? (
                  <>
                    <span className={css.mapRootLabel}>{node.subtitle}</span>
                    <strong className={css.mapRootTitle}>{node.title}</strong>
                    {node.actorName !== undefined && node.avatarSeed !== undefined && (
                      <span className={css.mapRootOwner}>
                        <kit.PersonAvatar id={node.avatarSeed} kind="human" name={node.actorName} size={18} />
                        <span>{node.actorName}</span>
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    <div className={css.mapNodeHead}>
                      {node.avatarSeed !== undefined && (
                        <span
                          className={css.avatarWrap}
                          data-ring={node.state === 'running' ? 'working' : undefined}
                        >
                          {node.actorKind === 'human'
                            ? <kit.PersonAvatar id={node.avatarSeed} kind="human" name={node.actorName ?? node.title} size={28} />
                            : (
                              <kit.AgentAvatar
                                agentId={node.avatarSeed}
                                name={node.actorName ?? node.title}
                                size={28}
                                live={node.state === 'running'}
                                presence={false}
                              />
                            )}
                        </span>
                      )}
                      <div className={css.mapNodeTitles}>
                        <b className={css.mapNodeTitle}>{node.title}</b>
                        <span className={css.mapNodeSub}>{node.subtitle}</span>
                      </div>
                    </div>

                    {(node.addedLines !== undefined || node.deletedLines !== undefined) && (
                      <span className={css.mapNodeStats}>
                        {node.addedLines !== undefined && <span className={css.diffPlus}>+{node.addedLines}</span>}
                        {node.deletedLines !== undefined && <span className={css.diffMinus}> −{node.deletedLines}</span>}
                      </span>
                    )}

                    {node.files !== undefined && node.files.length > 0 && (
                      <div className={css.mapNodeTags}>
                        {node.files.map(file => <Tag key={file}>{file}</Tag>)}
                      </div>
                    )}

                    {node.body !== undefined && node.prompt === undefined && (
                      <p className={css.mapNodeBody}>{node.body}</p>
                    )}

                    {node.prompt !== undefined && (
                      <ClusterInlineQuestionBox
                        key={node.prompt.id}
                        prompt={node.prompt}
                        readOnly={readOnly}
                        compact
                        onDecide={actions.decidePrompt}
                        t={t}
                        drafts={kept}
                        onAnswerFocus={pinMission}
                      />
                    )}
                  </>
                )}
              </div>
            )
          })}
        </div>
      )}

      <form className={css.mapComposerWrap} data-map-composer onSubmit={handleWishSubmit}>
        <div className={`${css.composerBox} ${css.composerBoxElevated}`}>
          <input
            type="text"
            className={css.composerInput}
            value={wishText}
            disabled={sending || readOnly}
            placeholder={t('cluster.changePlanPlaceholder')}
            aria-label={t('cluster.changePlanPlaceholder')}
            onFocus={pinMission}
            onChange={(e) => { pinMission(); setWishText(e.target.value) }}
          />
          <kit.Menu
            label={t('cluster.targetAgentAria')}
            align="end"
            width={188}
            items={agentPickerItems}
            trigger={({ open: _open, ...btnProps }) => (
              <Button variant="ghost" size="sm" {...btnProps}>
                <span>{targetAgent?.name ?? t('cluster.allAgents')}</span>
                <IconChevronDownOutlineMedium size={14} />
              </Button>
            )}
          />
          <button
            type="submit"
            className={wishText.trim() !== '' && !readOnly ? `${css.sendCircle} ${css.sendCircleActive}` : css.sendCircle}
            disabled={sending || readOnly || wishText.trim() === ''}
            aria-label={t('cluster.sendPlanWishAria')}
          >
            <kit.IconArrowUp size={16} />
          </button>
        </div>
      </form>
    </div>
  )
}
