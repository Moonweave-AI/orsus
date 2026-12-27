/**
 * Agent run spans inside one day column of Week or Day view: renders recorded run intervals and planned
 * `schedule` occurrences as true time spans with agent avatar, title, recorded start–end time, and session jump.
 */

import type { MutableRefObject } from 'react'
import { ExternalLink } from 'lucide-react'
import { IconButton, hueStyle } from '@moonweaveai/orsus-client-ui-primitives'
import { Who } from '../projects/parts.tsx'
import { displayBlockTitle, useT, useWork, type Block, type Id, type Task } from '../projects/model.tsx'
import { LAYER_HUE, effectiveBlockRunState, type PlannedScheduleRun } from './schedules.ts'
import { fmtHour, isEditableBlock } from './slots.ts'
import type { PopoverSelection } from './TimeGridView.tsx'
import css from './calendar.module.css'

/** Props of {@link AgentLaneColumn}. */
export interface AgentLaneColumnProps {
  readonly mode: 'week' | 'day'
  readonly dayOff: number
  readonly runBlocks: readonly Block[]
  readonly schedules: readonly PlannedScheduleRun[]
  readonly tasks: readonly Task[]
  readonly minHour: number
  readonly spanHours: number
  readonly selectedKey: string | null
  readonly resizeDraft: { readonly id: Id; readonly day: number; readonly to: number } | null
  readonly movingBlockId?: Id | null | undefined
  readonly suppressClickRef?: MutableRefObject<boolean> | undefined
  readonly laneStyle: (id: string) => { readonly left: string; readonly width: string }
  /** Whether a span is drawn as a narrow strip that shows only the agent's picture. */
  readonly isStrip: (id: string) => boolean
  readonly onSelectItem: (selection: PopoverSelection) => void
  readonly onBeginMove?: ((e: React.PointerEvent<HTMLButtonElement>, block: Block) => void) | undefined
  readonly onBeginResize?: ((e: React.PointerEvent<HTMLButtonElement>, block: Block) => void) | undefined
  readonly onKeyboardResize?: ((block: Block, nextTo: number) => void) | undefined
}

/**
 * Render agent runs and planned automation schedules as recorded spans inside a day column.
 * @param props - day offset, run blocks, projected schedules, grid bounds, lane placement, and popover callback.
 * @returns fragment of positioned agent run span blocks.
 */
export function AgentLaneColumn({
  mode,
  dayOff,
  runBlocks,
  schedules,
  tasks,
  minHour,
  spanHours,
  selectedKey,
  resizeDraft,
  movingBlockId = null,
  suppressClickRef,
  laneStyle,
  isStrip,
  onSelectItem,
  onBeginMove,
  onBeginResize,
  onKeyboardResize,
}: AgentLaneColumnProps) {
  const t = useT()
  const work = useWork()
  if (runBlocks.length === 0 && schedules.length === 0) return null

  const yPct = (hour: number): string => `${((hour - minHour) / spanHours) * 100}%`
  const hPct = (dur: number): string => `${(dur / spanHours) * 100}%`

  return (
    <>
      {runBlocks.map((b) => {
        const effTo = resizeDraft?.id === b.id && resizeDraft.day === dayOff ? resizeDraft.to : b.to
        const dur = Math.max(0.25, effTo - b.from)
        const label = displayBlockTitle(b)
        const runState = effectiveBlockRunState(b, work.runs)
        const isOutline = runState === undefined || runState === 'planned'
        const statusDetail = runState === 'stopped'
          ? t('entity.runStatus.stopped')
          : runState === 'running'
            ? t('entity.runStatus.running')
            : undefined
        const editable = !work.readOnly && isEditableBlock(b)
        const linkedTask = b.task === undefined ? undefined : tasks.find(x => x.id === b.task)
        const matchedRun = b.run === undefined ? undefined : work.runs.find(r => r.id === b.run)
        const sessionId = b.session ?? matchedRun?.session ?? linkedTask?.sessionId
        const canJumpSession = sessionId !== undefined && work.openTaskSession !== undefined
        const itemKey = `block:${b.id}:${String(dayOff)}`
        const timeRange = `${fmtHour(b.from)}–${fmtHour(effTo)}`

        return (
          <div
            key={itemKey}
            className={css['agentSpanWrap']}
            data-dragging={movingBlockId === b.id || undefined}
            style={{ top: yPct(b.from), height: `calc(${hPct(dur)} - 2px)`, ...laneStyle(`run:${b.id}`) }}
          >
            <button
              type="button"
              className={css['agentSpan']} style={hueStyle(LAYER_HUE.run)}
              data-mode={mode}
              data-short={dur < 0.85 || undefined}
              data-outline={isOutline || undefined}
              data-strip={isStrip(`run:${b.id}`) || undefined}
              data-selected={selectedKey === itemKey || undefined}
              data-editable={(editable && b.repeat === undefined) || undefined}
              onPointerDown={(e) => { onBeginMove?.(e, b) }}
              aria-label={`${label} · ${timeRange}${statusDetail === undefined ? '' : ` · ${statusDetail}`}`}
              title={`${label} · ${timeRange}${isOutline ? '' : ` · ${t('cal.runRecord')}`}`}
              onClick={(e) => {
                if (suppressClickRef?.current === true) return
                onSelectItem({ kind: 'block', block: b, dayOff, anchor: e.currentTarget })
              }}
            >
              <span className={css['agentFig']}>
                <Who id={b.who} size={dur < 0.85 ? 15 : 18} />
              </span>
              {!isStrip(`run:${b.id}`) && (
                <span className={css['agentSpanBody']}>
                  <span className={css['eventTitle']}>{label}</span>
                  {dur >= 0.85 && (
                    <span className={css['eventTime']}>
                      {timeRange}
                      {statusDetail !== undefined && ` · ${statusDetail}`}
                    </span>
                  )}
                </span>
              )}
            </button>
            {mode === 'day' && canJumpSession && (
              <span className={css['agentQuickOpen']}>
                <IconButton
                  icon={ExternalLink}
                  size="xs"
                  label={t('cal.openSession')}
                  onClick={() => {
                    void work.openTaskSession?.({
                      ...(b.who === null ? {} : { agent: b.who }),
                      task: b.task ?? '',
                      project: b.project ?? linkedTask?.project ?? '',
                      title: label,
                      blockId: b.id,
                      ...(b.run === undefined ? {} : { runId: b.run }),
                      sessionId,
                    })
                  }}
                />
              </span>
            )}
            {editable && b.repeat === undefined && onBeginResize !== undefined && (
              <button
                type="button"
                className={css['resizeGrip']}
                data-testid={`cal-resize-${b.id}`}
                aria-label={`${label} · ${t('cal.resizeEnd')}`}
                onPointerDown={(e) => { onBeginResize(e, b) }}
                onClick={(e) => { e.stopPropagation() }}
                onKeyDown={(e) => {
                  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && onKeyboardResize !== undefined) {
                    e.preventDefault(); e.stopPropagation()
                    const nextTo = Math.max(b.from + 0.5, Math.min(24, b.to + (e.key === 'ArrowDown' ? 0.5 : -0.5)))
                    if (nextTo !== b.to) onKeyboardResize(b, nextTo)
                  }
                }}
              />
            )}
          </div>
        )
      })}

      {schedules.map((sched) => {
        const dur = Math.max(0.25, sched.to - sched.from)
        const timeRange = `${fmtHour(sched.from)}–${fmtHour(sched.to)}`

        return (
          <div
            key={sched.id}
            className={css['agentSpanWrap']}
            style={{ top: yPct(sched.from), height: `calc(${hPct(dur)} - 2px)`, ...laneStyle(sched.id) }}
          >
            <button
              type="button"
              className={css['agentSpan']} style={hueStyle(LAYER_HUE.run)}
              data-mode={mode}
              data-short={dur < 0.85 || undefined}
              data-outline="true"
              data-schedule="true"
              data-strip={isStrip(sched.id) || undefined}
              data-selected={selectedKey === sched.id || undefined}
              aria-label={`${sched.title} · ${timeRange} · ${sched.every}`}
              title={`${sched.title} · ${timeRange} · ${sched.every}`}
              onClick={(e) => { onSelectItem({ kind: 'schedule', schedule: sched, anchor: e.currentTarget }) }}
            >
              <span className={css['agentFig']}>
                <Who id={sched.owner} size={dur < 0.85 ? 15 : 18} />
              </span>
              {!isStrip(sched.id) && (
                <span className={css['agentSpanBody']}>
                  <span className={css['eventTitle']}>{sched.title}</span>
                  {dur >= 0.85 && (
                    <span className={css['eventTime']}>{mode === 'day' ? `${timeRange} · ${sched.every}` : timeRange}</span>
                  )}
                </span>
              )}
            </button>
          </div>
        )
      })}
    </>
  )
}
