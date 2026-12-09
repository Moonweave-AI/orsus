/**
 * Minimal Floating Graph Controls (`GraphControls.tsx`).
 * Section 03.1 & 06.3:
 * - Top-left: ONLY Global / Local scope toggle (+ compact hop depth & back button inside Local).
 * - Bottom-left: quiet node/edge count telemetry.
 * - Bottom-right: ONLY Zoom out, Zoom %, Zoom in, Fit to canvas, and Fullscreen.
 */
import { Tooltip } from '../../../ds/index.ts'
import { useT } from '../../../i18n/index.ts'
import { LucideIcon } from '../design/icons.tsx'
import { graphStore, useGraphStore } from '../state/graphStore.ts'
import css from '../components/workspace.module.css'

export interface GraphControlsProps {
  readonly nodeCount: number
  readonly edgeCount: number
  readonly zoomPct: number
  readonly fallbackFocusId: string | null
  readonly getCurrentCamera: () => { tx: number; ty: number; zoom: number } | undefined
  readonly onZoomOut: () => void
  readonly onZoomIn: () => void
  readonly onFit: () => void
}

export function GraphControls({
  nodeCount,
  edgeCount,
  zoomPct,
  fallbackFocusId,
  getCurrentCamera,
  onZoomOut,
  onZoomIn,
  onFit,
}: GraphControlsProps) {
  const t = useT()
  const scope = useGraphStore((s) => s.scope)
  const localFocusId = useGraphStore((s) => s.localFocusId)
  const localHops = useGraphStore((s) => s.localHops)
  const fullscreen = useGraphStore((s) => s.fullscreen)

  const canEnterLocal = Boolean(localFocusId ?? fallbackFocusId)

  return (
    <>
      {/* Top-left: Global | Local scope switch + Local hop controls */}
      <div className={css.graphTopLeft}>
        <div className={css.scopePill} role="tablist" aria-label="Graph scope">
          <button
            type="button"
            role="tab"
            aria-selected={scope === 'global'}
            className={css.scopePillBtn}
            data-active={scope === 'global' || undefined}
            onClick={() => { graphStore.setScope('global', null, getCurrentCamera()) }}
          >
            {t('memory.scope.global')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={scope === 'local'}
            disabled={!canEnterLocal}
            className={css.scopePillBtn}
            data-active={scope === 'local' || undefined}
            onClick={() => { graphStore.setScope('local', fallbackFocusId, getCurrentCamera()) }}
          >
            {t('memory.scope.local')}
          </button>
        </div>

        {scope === 'local' && (
          <div className={css.hopPill}>
            <Tooltip label={t('memory.scope.backGlobal')}>
              <button
                type="button"
                className={css.iconBtnSm}
                aria-label={t('memory.scope.backGlobal')}
                onClick={() => { graphStore.returnToGlobal() }}
              >
                <LucideIcon name="arrow-left" size={14} />
              </button>
            </Tooltip>
            <span className={css.ctrlSep} />
            {([1, 2, 3] as const).map((h) => (
              <button
                key={h}
                type="button"
                className={css.scopePillBtn}
                style={{ padding: '0 8px' }}
                data-active={localHops === h || undefined}
                onClick={() => { graphStore.setLocalHops(h) }}
              >
                {h === 1 ? t('memory.scope.hops', { n: h }) : t('memory.scope.hopsPlural', { n: h })}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Bottom-left: Quiet graph status */}
      <div className={css.graphBottomLeft} aria-live="polite">
        {t('memory.graph.status', {
          nodes: nodeCount.toLocaleString(),
          edges: edgeCount.toLocaleString(),
        })}
      </div>

      {/* Bottom-right: Strictly Zoom -, %, +, Fit, Fullscreen */}
      <div className={css.graphBottomRight} role="toolbar" aria-label={t('memory.view.graph')}>
        <Tooltip label={t('memory.graph.zoomOut')}>
          <button
            type="button"
            className={css.iconBtnSm}
            aria-label={t('memory.graph.zoomOut')}
            onClick={onZoomOut}
          >
            <LucideIcon name="minus" size={15} />
          </button>
        </Tooltip>
        <span className={css.zoomPct}>{zoomPct}%</span>
        <Tooltip label={t('memory.graph.zoomIn')}>
          <button
            type="button"
            className={css.iconBtnSm}
            aria-label={t('memory.graph.zoomIn')}
            onClick={onZoomIn}
          >
            <LucideIcon name="plus" size={15} />
          </button>
        </Tooltip>
        <span className={css.ctrlSep} />
        <Tooltip label={t('memory.graph.fit')}>
          <button
            type="button"
            className={css.iconBtnSm}
            aria-label={t('memory.graph.fit')}
            onClick={onFit}
          >
            <LucideIcon name="scan" size={15} />
          </button>
        </Tooltip>
        <Tooltip label={fullscreen ? t('memory.graph.exitFullscreen') : t('memory.graph.fullscreen')}>
          <button
            type="button"
            className={css.iconBtnSm}
            aria-label={fullscreen ? t('memory.graph.exitFullscreen') : t('memory.graph.fullscreen')}
            onClick={() => { graphStore.toggleFullscreen() }}
          >
            <LucideIcon name={fullscreen ? 'minimize-2' : 'maximize-2'} size={15} />
          </button>
        </Tooltip>
      </div>
    </>
  )
}
