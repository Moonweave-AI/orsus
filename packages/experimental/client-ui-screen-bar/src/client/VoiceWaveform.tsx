/**
 * 30 Hz live audio-level waveform rendered as crisp SVG bars during active voice capture.
 * Updates bar heights smoothly from measured RMS samples while honoring `prefers-reduced-motion`.
 * @module @moonweaveai/orsus-experimental-client-ui-screen-bar/client/VoiceWaveform
 */

import { useEffect, useRef } from 'react'
import css from './ScreenBar.module.css'

/** Props accepted by {@link VoiceWaveform}. */
export interface VoiceWaveformProps {
  /** Latest measured RMS microphone level in `[0, 1]`. */
  readonly level: number
  /** True while microphone capture is active. */
  readonly active: boolean
  /** Localized accessible description (omitted when decorative inside a labeled mic button). */
  readonly ariaLabel?: string
  /** Target update cadence in frames per second (default `30`). */
  readonly fps?: number
  /** Explicit override for reduced-motion mode; defaults to `window.matchMedia('(prefers-reduced-motion: reduce)')`. */
  readonly reducedMotion?: boolean
}

const BAR_COUNT = 5
const BAR_WEIGHTS = [0.55, 0.85, 1, 0.8, 0.5] as const

function detectReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Compact 5-bar SVG audio level indicator driven at 30 Hz from measured PCM RMS energy.
 * Under `prefers-reduced-motion`, bars hold steady non-animated heights representing current level.
 * @param props - Live level, active state, cadence, and accessibility label.
 * @returns SVG waveform element.
 */
export function VoiceWaveform({
  level,
  active,
  ariaLabel,
  fps = 30,
  reducedMotion,
}: VoiceWaveformProps) {
  const isReduced = reducedMotion ?? detectReducedMotion()
  const svgRef = useRef<SVGSVGElement | null>(null)
  const latestLevel = useRef(0)
  latestLevel.current = active ? Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0)) : 0

  useEffect(() => {
    const svg = svgRef.current
    if (svg === null) return
    const rects = Array.from(svg.querySelectorAll('rect'))

    const applyHeights = (currentLevel: number): void => {
      const amplified = Math.min(1, currentLevel * 4.5)
      for (let i = 0; i < rects.length; i++) {
        const rect = rects[i]
        if (rect === undefined) continue
        const weight = BAR_WEIGHTS[i] ?? 0.6
        const height = active ? Math.max(2, Math.round(2 + amplified * weight * 12)) : 2
        const y = Math.round((14 - height) / 2)
        rect.setAttribute('height', String(height))
        rect.setAttribute('y', String(y))
      }
    }

    if (!active || isReduced) {
      applyHeights(latestLevel.current)
      return
    }

    const minFrameMs = 1000 / Math.max(1, fps)
    const history = new Array<number>(BAR_COUNT).fill(0)
    let rafId = 0
    let lastDraw = -Infinity

    const draw = (now: number): void => {
      if (now - lastDraw >= minFrameMs) {
        lastDraw = now
        history.shift()
        history.push(latestLevel.current)
        for (let i = 0; i < rects.length; i++) {
          const rect = rects[i]
          if (rect === undefined) continue
          const sample = history[i] ?? 0
          const weight = BAR_WEIGHTS[i] ?? 0.6
          const amplified = Math.min(1, sample * 4.5)
          const height = Math.max(2, Math.round(2 + amplified * weight * 12))
          const y = Math.round((14 - height) / 2)
          rect.setAttribute('height', String(height))
          rect.setAttribute('y', String(y))
        }
      }
      rafId = requestAnimationFrame(draw)
    }

    rafId = requestAnimationFrame(draw)
    return () => { cancelAnimationFrame(rafId) }
  }, [active, fps, isReduced, level])

  return (
    <svg
      ref={svgRef}
      className={css.waveform}
      viewBox="0 0 24 14"
      role={ariaLabel === undefined ? undefined : 'img'}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel === undefined ? 'true' : undefined}
      data-reduced-motion={isReduced ? 'true' : 'false'}
      data-active={active ? 'true' : 'false'}
    >
      {BAR_WEIGHTS.map((_, index) => (
        <rect
          key={index}
          className={css.waveformBar}
          x={index * 5 + 1}
          y={6}
          width={2.5}
          height={2}
          rx={1.25}
          fill="currentColor"
        />
      ))}
    </svg>
  )
}
