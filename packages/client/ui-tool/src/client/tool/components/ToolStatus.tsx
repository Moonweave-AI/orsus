import { memo, useEffect, useState } from 'react'
import { IconCheckOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { ToolRowState, ToolTiming } from '../models/tool-call-model.ts'
import css from './ToolStatus.module.css'

/** Re-render period of a running call's elapsed timer. */
const TIMER_TICK_MS = 250

/**
 * Format an elapsed duration for a tool row.
 * @param ms - elapsed milliseconds; negative values clamp to zero.
 * @param t - conversation locale seat.
 * @returns milliseconds below 1s, one-decimal seconds below 1m, otherwise minutes and seconds.
 */
export function formatToolDuration(ms: number, t: TranslateNS<'conversation'>): string {
  const elapsed = Math.max(0, ms)
  if (elapsed < 1000) return t('row.durationMs', { ms: Math.round(elapsed) })
  if (elapsed < 60_000) return t('row.durationSeconds', { seconds: (elapsed / 1000).toFixed(1) })
  const total = Math.floor(elapsed / 1000)
  return t('row.durationMinutes', { minutes: Math.floor(total / 60), seconds: total % 60 })
}

/** Current time that advances while `live`, so a running call shows its elapsed time. */
function useNow(live: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!live) return
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, TIMER_TICK_MS)
    return () => { clearInterval(timer) }
  }, [live])
  return now
}

/**
 * Trailing status of a tool row: a live timer while running, then the recorded
 * duration with a success check or the failure label; a call held for a human
 * decision reads as waiting. Interrupted and
 * still-preparing calls show nothing because no duration is meaningful.
 * @param props.state - row lifecycle state.
 * @param props.timing - recorded call times, or null when the call start is outside the loaded window.
 * @param props.t - conversation locale seat.
 * @returns the status element, or null.
 */
export const ToolStatus = memo(function ToolStatus({ state, timing, t }: {
  state: ToolRowState
  timing: ToolTiming | null
  t: TranslateNS<'conversation'>
}) {
  const live = state === 'running' && timing !== null
  const now = useNow(live)
  if (state === 'waiting') return <span className={css.status} data-tool-status={state}>{t('row.waiting')}</span>
  if (timing === null || state === 'preparing' || state === 'stopped') return null
  const elapsed = (timing.endTime ?? now) - timing.startTime
  return (
    <span className={css.status} data-tool-status={state}>
      {state === 'ok' && <IconCheckOutlineRegular size={12} aria-hidden="true" />}
      {state === 'error' && <span>{t('row.failed')}</span>}
      <span>{formatToolDuration(elapsed, t)}</span>
    </span>
  )
})
