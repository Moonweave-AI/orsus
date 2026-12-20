/** Global full-lifecycle Swarm timeline scrubber with high-DPI density histogram, zoom presets, and playhead controls. */

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type WheelEvent } from 'react'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS, TeamKey } from './locales.ts'
import type {
  SwarmTimelineActions,
  SwarmTimelineBucket,
  SwarmTimelinePreset,
  SwarmTimelineState,
} from './swarm-timeline-store.ts'
import { formatWallClockTick } from './views/LiveFlowViews.tsx'
import css from './SwarmWorkbench.module.css'

/** Props for {@link SwarmTimelineBar}. */
export interface SwarmTimelineBarProps {
  /** Reactive full-lifecycle timeline snapshot. */
  readonly state: SwarmTimelineState
  /** Interactive range, preset, playback, and pagination actions. */
  readonly actions: SwarmTimelineActions
  /** Localized translator bound to `agent-team`. */
  readonly t: TranslateNS<typeof NS>
  /** Compact density when rendered inside the docked session drawer. */
  readonly compact?: boolean | undefined
}

const PRESET_ITEMS: readonly {
  readonly id: Exclude<SwarmTimelinePreset, 'custom'>
  readonly labelKey: TeamKey
}[] = [
  { id: 'live', labelKey: 'timeline.live' },
  { id: '15m', labelKey: 'timeline.preset15m' },
  { id: '1h', labelKey: 'timeline.preset1h' },
  { id: '24h', labelKey: 'timeline.preset24h' },
  { id: '7d', labelKey: 'timeline.preset7d' },
  { id: 'all', labelKey: 'timeline.presetAll' },
]

const PLAYBACK_DURATION_MS = 8_000
const MIN_DRAG_PX = 4

type DragMode = 'select' | 'move' | 'start' | 'end'

interface DragState {
  readonly mode: DragMode
  readonly startX: number
  readonly anchorMs: number
  readonly initialFromMs: number
  readonly initialToMs: number
  readonly moved: boolean
}

function drawHistogramCanvas(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  buckets: readonly SwarmTimelineBucket[],
  earliestMs: number,
  latestMs: number,
  windowFromMs: number,
  windowToMs: number,
  playheadMs: number | null,
): void {
  let ctx2d: CanvasRenderingContext2D | null = null
  try {
    ctx2d = canvas.getContext('2d')
  } catch (_unavailableCanvas) {
    return
  }
  if (ctx2d === null || width <= 0 || height <= 0) return

  const dpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
    ? Math.max(1, Math.min(3, window.devicePixelRatio))
    : 1
  const pixelWidth = Math.max(1, Math.round(width * dpr))
  const pixelHeight = Math.max(1, Math.round(height * dpr))
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth
    canvas.height = pixelHeight
  }

  ctx2d.save()
  ctx2d.scale(dpr, dpr)
  ctx2d.clearRect(0, 0, width, height)

  const totalSpan = Math.max(1, latestMs - earliestMs)
  const padTop = 6
  const padBottom = 4
  const plotHeight = Math.max(8, height - padTop - padBottom)

  // Baseline rule
  ctx2d.strokeStyle = 'rgba(128, 128, 144, 0.22)'
  ctx2d.lineWidth = 1
  ctx2d.beginPath()
  ctx2d.moveTo(0, height - padBottom + 0.5)
  ctx2d.lineTo(width, height - padBottom + 0.5)
  ctx2d.stroke()

  if (buckets.length > 0) {
    let maxWeight = 1
    for (const bucket of buckets) {
      const weight = Math.max(bucket.spanCount, bucket.activeAgents)
      if (weight > maxWeight) maxWeight = weight
    }

    for (const bucket of buckets) {
      const x1 = ((bucket.startMs - earliestMs) / totalSpan) * width
      const x2 = ((bucket.endMs - earliestMs) / totalSpan) * width
      const barW = Math.max(2, x2 - x1 - 1)
      const weight = Math.max(bucket.spanCount, bucket.activeAgents)
      if (weight <= 0 && bucket.errorCount <= 0) continue

      const norm = Math.sqrt(weight / maxWeight)
      const barH = Math.max(3, norm * plotHeight)
      const y = height - padBottom - barH
      const inWindow = bucket.endMs >= windowFromMs && bucket.startMs <= windowToMs

      ctx2d.fillStyle = inWindow
        ? 'rgba(59, 130, 246, 0.72)'
        : 'rgba(100, 116, 139, 0.30)'
      ctx2d.fillRect(x1, y, barW, barH)

      if (bucket.errorCount > 0) {
        const errH = Math.min(barH, Math.max(3, Math.ceil((bucket.errorCount / Math.max(1, bucket.spanCount)) * barH)))
        ctx2d.fillStyle = inWindow ? 'rgba(239, 68, 68, 0.92)' : 'rgba(239, 68, 68, 0.45)'
        ctx2d.fillRect(x1, y, barW, errH)
      }
    }
  }

  // Dimmed outside-of-window scrims
  const selLeft = Math.max(0, Math.min(width, ((windowFromMs - earliestMs) / totalSpan) * width))
  const selRight = Math.max(selLeft, Math.min(width, ((windowToMs - earliestMs) / totalSpan) * width))
  ctx2d.fillStyle = 'rgba(15, 23, 42, 0.10)'
  if (selLeft > 0) ctx2d.fillRect(0, 0, selLeft, height)
  if (selRight < width) ctx2d.fillRect(selRight, 0, width - selRight, height)

  // Playhead hairline
  if (playheadMs !== null) {
    const px = Math.max(1, Math.min(width - 1, ((playheadMs - earliestMs) / totalSpan) * width))
    ctx2d.strokeStyle = 'rgba(245, 158, 11, 0.95)'
    ctx2d.lineWidth = 1.5
    ctx2d.beginPath()
    ctx2d.moveTo(px, 0)
    ctx2d.lineTo(px, height)
    ctx2d.stroke()
  }

  ctx2d.restore()
}

/**
 * Unified global full-lifecycle Swarm timeline scrubber bar featuring a high-DPI `<canvas>`
 * activity density histogram (with error markers), drag-to-select & edge-handle resize,
 * mouse-wheel zoom around pointer, quick zoom presets, Play/Pause playhead playback, and cursor pagination.
 * @param props - timeline state, interactive actions, translator, and compact layout flag.
 * @returns interactive Affect-UI timeline scrubber tray.
 */
export function SwarmTimelineBar({ state, actions, t, compact = false }: SwarmTimelineBarProps) {
  const trackRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const [trackWidth, setTrackWidth] = useState(640)
  const [dragging, setDragging] = useState(false)

  const earliestMs = state.earliestMs
  const latestMs = state.latestMs
  const hasRange = earliestMs !== null && latestMs !== null && latestMs >= earliestMs
  const safeEarliest = earliestMs ?? 0
  const safeLatest = hasRange ? Math.max(safeEarliest + 1_000, latestMs) : safeEarliest + 1_000
  const totalSpanMs = Math.max(1_000, safeLatest - safeEarliest)

  const windowFromMs = state.windowFromMs !== null
    ? Math.max(safeEarliest, Math.min(safeLatest, state.windowFromMs))
    : safeEarliest
  const windowToMs = state.windowToMs !== null
    ? Math.max(windowFromMs + 1_000, Math.min(safeLatest, state.windowToMs))
    : safeLatest

  const isHistorical = state.preset !== 'live' || state.playheadMs !== null
  const canvasHeight = compact ? 36 : 46

  const totalErrorCount = useMemo(
    () => state.overviewBuckets.reduce((sum, bucket) => sum + bucket.errorCount, 0),
    [state.overviewBuckets],
  )

  // Observe track width with RAF coalescing
  useEffect(() => {
    const track = trackRef.current
    if (track === null) return
    const readWidth = (): void => {
      const next = Math.round(track.getBoundingClientRect().width)
      if (next > 0) setTrackWidth(prev => (prev === next ? prev : next))
    }
    readWidth()
    if (typeof ResizeObserver === 'undefined') return
    let rafId: number | null = null
    const observer = new ResizeObserver(() => {
      if (rafId !== null) return
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(() => {
          rafId = null
          readWidth()
        })
      } else {
        readWidth()
      }
    })
    observer.observe(track)
    return () => {
      observer.disconnect()
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
    }
  }, [])

  // Redraw high-DPI histogram canvas whenever buckets, bounds, window, or playhead update
  useEffect(() => {
    const canvas = canvasRef.current
    if (canvas === null || !hasRange) return
    drawHistogramCanvas(
      canvas,
      trackWidth,
      canvasHeight,
      state.overviewBuckets,
      safeEarliest,
      safeLatest,
      windowFromMs,
      windowToMs,
      state.playheadMs,
    )
  }, [
    hasRange,
    trackWidth,
    canvasHeight,
    state.overviewBuckets,
    safeEarliest,
    safeLatest,
    windowFromMs,
    windowToMs,
    state.playheadMs,
  ])

  // Historical Play/Pause animation loop via requestAnimationFrame
  const playheadRef = useRef<number>(state.playheadMs ?? windowFromMs)
  playheadRef.current = state.playheadMs ?? windowFromMs
  useEffect(() => {
    if (!state.playing || !hasRange) return
    const span = Math.max(1_000, windowToMs - windowFromMs)
    const msPerRealMs = span / PLAYBACK_DURATION_MS
    let lastFrameTime: number | null = null
    let rafId: number | null = null

    const step = (now: number): void => {
      if (lastFrameTime === null) {
        lastFrameTime = now
      } else {
        const dt = Math.max(0, Math.min(100, now - lastFrameTime))
        lastFrameTime = now
        const nextPlayhead = playheadRef.current + dt * msPerRealMs
        if (nextPlayhead >= windowToMs) {
          actions.setPlayhead(windowToMs)
          actions.setPlaying(false)
          return
        }
        actions.setPlayhead(nextPlayhead)
      }
      rafId = requestAnimationFrame(step)
    }
    rafId = requestAnimationFrame(step)
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
    }
  }, [state.playing, hasRange, windowFromMs, windowToMs, actions])

  const clientXToMs = useCallback((clientX: number): number => {
    const rect = trackRef.current?.getBoundingClientRect()
    const width = rect !== undefined && rect.width > 0 ? rect.width : trackWidth
    const left = rect?.left ?? 0
    const ratio = Math.max(0, Math.min(1, (clientX - left) / Math.max(1, width)))
    return safeEarliest + ratio * totalSpanMs
  }, [safeEarliest, totalSpanMs, trackWidth])

  const beginDrag = (mode: DragMode, event: PointerEvent<HTMLElement>): void => {
    if (!hasRange || event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const anchorMs = clientXToMs(event.clientX)
    dragRef.current = {
      mode,
      startX: event.clientX,
      anchorMs,
      initialFromMs: windowFromMs,
      initialToMs: windowToMs,
      moved: false,
    }
    setDragging(true)
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch (_captureUnsupported) {
        // Synthetic pointer events in jsdom have no active pointer id.
      }
    }
  }

  const handlePointerMove = (event: PointerEvent<HTMLElement>): void => {
    const drag = dragRef.current
    if (drag === null || !hasRange) return
    const moved = drag.moved || Math.abs(event.clientX - drag.startX) >= MIN_DRAG_PX
    if (!moved) return
    dragRef.current = { ...drag, moved: true }
    const currentMs = clientXToMs(event.clientX)
    if (drag.mode === 'select') {
      actions.setRange(Math.min(drag.anchorMs, currentMs), Math.max(drag.anchorMs, currentMs))
      return
    }
    if (drag.mode === 'start') {
      actions.setRange(Math.min(currentMs, drag.initialToMs - 1_000), drag.initialToMs)
      return
    }
    if (drag.mode === 'end') {
      actions.setRange(drag.initialFromMs, Math.max(currentMs, drag.initialFromMs + 1_000))
      return
    }
    const deltaMs = currentMs - drag.anchorMs
    const span = drag.initialToMs - drag.initialFromMs
    const clampedFrom = Math.max(safeEarliest, Math.min(safeLatest - span, drag.initialFromMs + deltaMs))
    actions.setRange(clampedFrom, clampedFrom + span)
  }

  const endDrag = (event: PointerEvent<HTMLElement>): void => {
    const drag = dragRef.current
    if (drag === null) return
    dragRef.current = null
    setDragging(false)
    if (!drag.moved && hasRange) {
      // Single click on the track or inside the selection places the playhead at that instant.
      actions.setPlayhead(clientXToMs(event.clientX))
    }
  }

  const handleWheel = (event: WheelEvent<HTMLDivElement>): void => {
    if (!hasRange || event.deltaY === 0) return
    event.preventDefault()
    const pivotMs = clientXToMs(event.clientX)
    const curSpan = Math.max(1_000, windowToMs - windowFromMs)
    const zoomFactor = event.deltaY < 0 ? 0.75 : 1.33
    const nextSpan = Math.max(1_000, Math.min(totalSpanMs, curSpan * zoomFactor))
    const pivotRatio = (pivotMs - windowFromMs) / curSpan
    const rawFrom = pivotMs - pivotRatio * nextSpan
    const nextFrom = Math.max(safeEarliest, Math.min(safeLatest - nextSpan, rawFrom))
    actions.setRange(nextFrom, nextFrom + nextSpan)
  }

  const handleKeyAdjust = (edge: 'start' | 'end', event: KeyboardEvent<HTMLButtonElement>): void => {
    if (!hasRange) return
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const stepMs = Math.max(1_000, Math.round(totalSpanMs * 0.05))
    const delta = event.key === 'ArrowLeft' ? -stepMs : stepMs
    if (edge === 'start') {
      actions.setRange(Math.min(windowToMs - 1_000, windowFromMs + delta), windowToMs)
    } else {
      actions.setRange(windowFromMs, Math.max(windowFromMs + 1_000, windowToMs + delta))
    }
  }

  const selLeftPct = ((windowFromMs - safeEarliest) / totalSpanMs) * 100
  const selWidthPct = Math.max(1.2, ((windowToMs - windowFromMs) / totalSpanMs) * 100)
  const playheadPct = state.playheadMs === null
    ? null
    : Math.max(0, Math.min(100, ((state.playheadMs - safeEarliest) / totalSpanMs) * 100))

  const nowRef = Date.now()
  const rangeSummary = hasRange
    ? `${formatWallClockTick(windowFromMs, nowRef)} — ${formatWallClockTick(windowToMs, nowRef)}`
    : t('timeline.empty')

  const oneWave = state.totalWaves === 1
  const statsText = state.totalSpans > state.spans.length && state.spans.length > 0
    ? t(oneWave ? 'timeline.statsLoadedOneWave' : 'timeline.statsLoaded', {
      loaded: String(state.spans.length),
      total: String(state.totalSpans),
      waves: String(state.totalWaves),
    })
    : t(oneWave ? 'timeline.statsOneWave' : 'timeline.stats', {
      waves: String(state.totalWaves),
      spans: String(state.totalSpans),
    })

  return (
    <section
      className={css.auiTray}
      aria-label={t('timeline.title')}
      data-swarm-timeline-bar
      data-preset={state.preset}
      data-historical={isHistorical ? 'true' : 'false'}
      data-window-from={hasRange ? String(Math.round(windowFromMs)) : ''}
      data-window-to={hasRange ? String(Math.round(windowToMs)) : ''}
      data-playhead-ms={state.playheadMs === null ? '' : String(Math.round(state.playheadMs))}
      data-bucket-count={String(state.overviewBuckets.length)}
    >
      <div className={`${css.auiCard} ${css.timelineCard}`}>
        <div className={css.timelineHeader}>
          <div className={css.timelineStatusGroup}>
            <span className={isHistorical ? `${css.pill} ${css.pillAmber}` : `${css.pill} ${css.pillBlue}`}>
              <span
                className={isHistorical ? `${css.statusDot} ${css.statusDotWaiting}` : `${css.statusDot} ${css.statusDotRunning}`}
                aria-hidden="true"
              />
              {t(isHistorical ? 'timeline.historicalMode' : 'timeline.live')}
            </span>
            <span className={`${css.mono} ${css.muted} ${css.trunc}`} data-timeline-range-label>
              {rangeSummary}
            </span>
            {state.playheadMs !== null && (
              <span className={`${css.pill} ${css.pillAmber} ${css.mono}`} data-timeline-playhead-badge>
                {t('timeline.playhead', { time: formatWallClockTick(state.playheadMs, nowRef) })}
              </span>
            )}
            {totalErrorCount > 0 && (
              <span className={`${css.pill} ${css.pillRed} ${css.mono}`}>
                {t('timeline.errorCount', { count: String(totalErrorCount) })}
              </span>
            )}
          </div>

          <div className={css.timelineControls}>
            <div className={css.timelinePresets} role="group" aria-label={t('timeline.title')}>
              {PRESET_ITEMS.map((item) => {
                const active = state.preset === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    data-timeline-preset={item.id}
                    className={active ? `${css.timelinePresetBtn} ${css.timelinePresetBtnActive}` : css.timelinePresetBtn}
                    onClick={() => { actions.setPreset(item.id) }}
                  >
                    {t(item.labelKey)}
                  </button>
                )
              })}
            </div>

            {hasRange && (
              <button
                type="button"
                className={state.playing ? `${css.miniBtn} ${css.miniBtnApprove}` : css.miniBtn}
                data-timeline-play-toggle
                aria-pressed={state.playing}
                onClick={() => { actions.setPlaying(!state.playing) }}
              >
                {state.playing ? `❚❚ ${t('timeline.pause')}` : `▶ ${t('timeline.play')}`}
              </button>
            )}

            {isHistorical && (
              <button
                type="button"
                className={css.miniBtn}
                data-timeline-jump-live
                onClick={() => { actions.setPreset('live') }}
              >
                {t('timeline.jumpLive')}
              </button>
            )}

            {state.nextCursor !== null && (
              <button
                type="button"
                className={css.miniBtn}
                data-timeline-load-more
                disabled={state.loadingMore}
                onClick={() => { void actions.loadMore() }}
              >
                {state.loadingMore ? t('timeline.loadingMore') : t('timeline.loadMore')}
              </button>
            )}

            <span className={`${css.mono} ${css.muted}`}>
              {state.loading ? t('timeline.loading') : statsText}
            </span>
          </div>
        </div>

        <div
          ref={trackRef}
          className={dragging ? `${css.timelineTrack} ${css.timelineTrackDragging}` : css.timelineTrack}
          style={{ height: `${canvasHeight}px` }}
          role="region"
          aria-label={t('timeline.scrubberLabel')}
          data-timeline-track
          onPointerDown={(event) => { beginDrag('select', event) }}
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onWheel={handleWheel}
        >
          <canvas
            ref={canvasRef}
            className={css.timelineCanvas}
            data-timeline-canvas
            aria-hidden="true"
          />

          {hasRange && (
            <div
              className={css.timelineSelection}
              data-timeline-selection
              style={{
                left: `${selLeftPct}%`,
                width: `${Math.min(100 - selLeftPct, selWidthPct)}%`,
              }}
              onPointerDown={(event) => { beginDrag('move', event) }}
              onPointerMove={handlePointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
            >
              <button
                type="button"
                className={`${css.timelineHandle} ${css.timelineHandleStart}`}
                data-timeline-handle="start"
                aria-label={t('timeline.handleStart')}
                onPointerDown={(event) => { beginDrag('start', event) }}
                onPointerMove={handlePointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                onKeyDown={(event) => { handleKeyAdjust('start', event) }}
              />
              <button
                type="button"
                className={`${css.timelineHandle} ${css.timelineHandleEnd}`}
                data-timeline-handle="end"
                aria-label={t('timeline.handleEnd')}
                onPointerDown={(event) => { beginDrag('end', event) }}
                onPointerMove={handlePointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                onKeyDown={(event) => { handleKeyAdjust('end', event) }}
              />
            </div>
          )}

          {playheadPct !== null && (
            <span
              className={css.timelinePlayhead}
              data-timeline-playhead
              style={{ left: `${playheadPct}%` }}
              aria-hidden="true"
            />
          )}
        </div>
      </div>
    </section>
  )
}
