/**
 * Minimal floating controls for the Knowledge Graph canvas.
 * Top-left: strictly `Global | Local` scope switch (+ hop depth & back button when inside Local).
 * Bottom-left: quiet entity/relation count + optional bi-temporal `asOf` time-travel toggle.
 * Bottom-right: Zoom -, %, +, Fit to canvas, and Fullscreen.
 */

import type { ReactElement } from 'react'
import { Tooltip } from '@moonweaveai/orsus-client-ui-primitives'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { MemoryIcon } from '../design/icons.tsx'
import type { CameraSnapshot, GraphScopeMode } from '../state/model.ts'
import css from '../components/MemoryWorkspace.module.css'

/** Props for {@link GraphControls}. */
export interface GraphControlsProps {
  readonly t: KnowledgeTranslate
  readonly scope: GraphScopeMode
  readonly localFocusId: string | null
  readonly localHops: 1 | 2 | 3
  readonly fullscreen: boolean
  readonly nodeCount: number
  readonly edgeCount: number
  readonly zoomPct: number
  readonly fallbackFocusId: string | null
  readonly timeTravelOpen: boolean
  readonly timeTravelTimestamps: readonly string[]
  readonly timeTravelIndex: number
  readonly getCurrentCamera: () => CameraSnapshot | undefined
  readonly onSetScope: (scope: GraphScopeMode, focusId: string | null, cam?: CameraSnapshot) => void
  readonly onReturnGlobal: () => void
  readonly onSetLocalHops: (hops: 1 | 2 | 3) => void
  readonly onZoomOut: () => void
  readonly onZoomIn: () => void
  readonly onFit: () => void
  readonly onToggleFullscreen: () => void
  readonly onToggleTimeTravel: () => void
  readonly onChangeTimeTravelIndex: (index: number) => void
  readonly onJumpLiveTime: () => void
}

/**
 * Render restrained floating Graph controls positioned outside the primary canvas center.
 * @param props - current graph scope, zoom telemetry, time-travel state, and handlers.
 * @returns floating control overlay elements.
 */
export function GraphControls({
  t,
  scope,
  localFocusId,
  localHops,
  fullscreen,
  nodeCount,
  edgeCount,
  zoomPct,
  fallbackFocusId,
  timeTravelOpen,
  timeTravelTimestamps,
  timeTravelIndex,
  getCurrentCamera,
  onSetScope,
  onReturnGlobal,
  onSetLocalHops,
  onZoomOut,
  onZoomIn,
  onFit,
  onToggleFullscreen,
  onToggleTimeTravel,
  onChangeTimeTravelIndex,
  onJumpLiveTime,
}: GraphControlsProps): ReactElement {
  const canEnterLocal = Boolean(localFocusId ?? fallbackFocusId)
  const isLive = timeTravelIndex >= timeTravelTimestamps.length
  const activeStamp = !isLive ? timeTravelTimestamps[timeTravelIndex] : undefined

  return (
    <>
      <div className={css.graphTopLeft}>
        <div className={css.scopePill} role="tablist" aria-label={t('memory.graph.scopeAria')}>
          <button
            type="button"
            role="tab"
            aria-selected={scope === 'global'}
            className={css.scopePillBtn}
            data-active={scope === 'global' || undefined}
            onClick={() => { onSetScope('global', null, getCurrentCamera()) }}
          >
            {t('memory.graph.scopeGlobal')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={scope === 'local'}
            disabled={!canEnterLocal}
            className={css.scopePillBtn}
            data-active={scope === 'local' || undefined}
            onClick={() => { onSetScope('local', localFocusId ?? fallbackFocusId, getCurrentCamera()) }}
          >
            {t('memory.graph.scopeLocal')}
          </button>
        </div>

        {scope === 'local' && (
          <div className={css.hopPill}>
            <Tooltip label={t('memory.graph.backGlobal')} side="bottom">
              <button
                type="button"
                className={css.iconBtnSm}
                aria-label={t('memory.graph.backGlobal')}
                onClick={onReturnGlobal}
              >
                <MemoryIcon name="arrow-left" size={14} />
              </button>
            </Tooltip>
            <span className={css.ctrlSep} />
            {([1, 2, 3] as const).map(h => (
              <button
                key={h}
                type="button"
                className={css.scopePillBtn}
                data-active={localHops === h || undefined}
                onClick={() => { onSetLocalHops(h) }}
              >
                {t('memory.graph.hops', { count: h })}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className={css.graphBottomLeft} aria-live="polite">
        <span>{t('memory.graph.nodeCount', { nodes: nodeCount, edges: edgeCount })}</span>
        {timeTravelTimestamps.length > 0 && (
          <>
            <span className={css.ctrlSep} />
            <button
              type="button"
              className={css.popoverLinkBtn}
              aria-pressed={timeTravelOpen}
              onClick={onToggleTimeTravel}
            >
              {t('memory.graph.timeTravelToggle')}
            </button>
          </>
        )}
      </div>

      {timeTravelOpen && timeTravelTimestamps.length > 0 && (
        <div className={css.timeTravelBar}>
          <MemoryIcon name="history" size={14} />
          <span>{t('memory.graph.timeTravelLabel')}</span>
          <input
            type="range"
            min={0}
            max={timeTravelTimestamps.length}
            value={timeTravelIndex}
            aria-label={t('memory.graph.timeTravelLabel')}
            className={css.settingRange}
            onChange={(e) => { onChangeTimeTravelIndex(Number(e.target.value)) }}
          />
          <span className={css.propMono}>
            {activeStamp === undefined ? t('memory.graph.liveLatest') : activeStamp.slice(0, 10)}
          </span>
          {!isLive && (
            <button type="button" className={css.popoverLinkBtn} onClick={onJumpLiveTime}>
              {t('memory.graph.jumpLive')}
            </button>
          )}
        </div>
      )}

      <div className={css.graphBottomRight} role="toolbar" aria-label={t('memory.aria.graph')}>
        <Tooltip label={t('memory.graph.zoomOut')} side="top">
          <button
            type="button"
            className={css.iconBtnSm}
            aria-label={t('memory.graph.zoomOut')}
            onClick={onZoomOut}
          >
            <MemoryIcon name="minus" size={15} />
          </button>
        </Tooltip>
        <span className={css.zoomPct}>{zoomPct}%</span>
        <Tooltip label={t('memory.graph.zoomIn')} side="top">
          <button
            type="button"
            className={css.iconBtnSm}
            aria-label={t('memory.graph.zoomIn')}
            onClick={onZoomIn}
          >
            <MemoryIcon name="plus" size={15} />
          </button>
        </Tooltip>
        <span className={css.ctrlSep} />
        <Tooltip label={t('memory.graph.fit')} side="top">
          <button
            type="button"
            className={css.iconBtnSm}
            aria-label={t('memory.graph.fit')}
            onClick={onFit}
          >
            <MemoryIcon name="scan" size={15} />
          </button>
        </Tooltip>
        <Tooltip label={fullscreen ? t('memory.graph.exitFullscreen') : t('memory.graph.fullscreen')} side="top">
          <button
            type="button"
            className={css.iconBtnSm}
            aria-label={fullscreen ? t('memory.graph.exitFullscreen') : t('memory.graph.fullscreen')}
            onClick={onToggleFullscreen}
          >
            <MemoryIcon name={fullscreen ? 'minimize-2' : 'maximize-2'} size={15} />
          </button>
        </Tooltip>
      </div>
    </>
  )
}
