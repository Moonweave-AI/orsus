/** Side-peek body of one task: the shared task detail for the Space and viewer that opened it. */
import { useContext, useEffect, useRef, type ReactNode } from 'react'
import { EmptyState, SidePeekContext } from '@moonweaveai/orsus-client-ui-primitives'
import type { PeekOwnerProps } from '@moonweaveai/orsus-client-ui-layout/client'
import type { PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SpaceInjected } from './index.ts'
import { readSpaceTaskPeekId, spaceTask } from './task-peek.ts'
import { SpaceExecutionOverlays } from './SpacePage.tsx'
import { SpaceTaskDetail } from './SpaceTaskDetail.tsx'
import css from './SpaceTaskPeek.module.css'

/** Peek identity with the Space values and resources of the `shell.peek` slot. */
export type SpaceTaskPeekBodyProps = PeekOwnerProps & PropsRuntime<'shell.peek'> & SpaceInjected

/**
 * Show one task beside the current panel. The body shows nothing from the task
 * once its Space, viewer or read access changes.
 * @param props - the previewed task and its authorized actions.
 * @returns the task detail, a pending body, or the unavailable notice.
 */
export function SpaceTaskPeekBody(props: SpaceTaskPeekBodyProps): ReactNode {
  const { id, t, closePeek, reportTaskPeek } = props
  const screen = props.useSpace(value => value)
  const target = readSpaceTaskPeekId(id)
  const root = useRef<HTMLDivElement>(null)
  const peek = useContext(SidePeekContext)
  // A trash result that arrives after this body was replaced must not close the next preview.
  const shown = useRef(true)
  useEffect(() => {
    shown.current = true
    return () => { shown.current = false }
  }, [])
  useEffect(() => reportTaskPeek?.(), [reportTaskPeek])
  // Description and agreement fields save on blur; blur the focused one before the body is replaced or removed.
  useEffect(() => peek?.guard(() => {
    const active = document.activeElement
    if (active instanceof HTMLElement && root.current?.contains(active) === true) active.blur()
    return true
  }), [peek])
  if (screen.accessStale === true && screen.status !== 'error') return <div className={css.peekHost} aria-busy="true" />
  const record = spaceTask(screen, target)
  if (record === undefined) {
    return <div role="status">
      <EmptyState compact illustration="missing" title={t('work.task.unavailable')} body={t('work.task.unavailableBody')} />
    </div>
  }
  return <div className={css.peekHost} ref={root}>
    <SpaceTaskDetail key={id} {...props} screen={screen} snapshot={record.snapshot} taskId={target.taskId}
      initialTab={target.tab} onClose={closePeek}
      onTrashed={() => { if (shown.current) closePeek() }} />
    <SpaceExecutionOverlays {...props} screen={screen} />
  </div>
}
