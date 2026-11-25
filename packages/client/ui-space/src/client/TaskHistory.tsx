/** Work history for settled business tasks and accessible retained attempts. */
import { useState } from 'react'
import { Button, Sheet } from '@moonweaveai/dsh-client-ui-primitives'
import type { TeamTask } from '@moonweaveai/dsh-space/types'
import type { SpaceInjected } from './index.ts'
import type { SpaceScreen } from './store.ts'
import { teamTaskLabel } from './team-presentation.ts'
import css from './SpaceTeamWorkbench.module.css'

/**
 * Keep settled tasks and their latest recorded Sessions reachable from Work.
 * @param props - scoped tasks, retained runs, and authorized opening callbacks.
 * @returns the history sheet.
 */
export function TaskHistory({ tasks, runs, t, onTask, onSession, onClose }: {
  tasks: readonly TeamTask[]
  runs: NonNullable<SpaceScreen['snapshot']>['runs']
  t: SpaceInjected['t']
  onTask: (id: string) => void
  onSession: SpaceInjected['openSession']
  onClose: () => void
}) {
  const [limit, setLimit] = useState(20)
  const completed = tasks.filter(task => task.group === 'history' || task.status === 'done')
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id))
  const latest = new Map<string, typeof runs[number]>()
  for (const run of runs) {
    if (run.sessionId === null) continue
    const previous = latest.get(run.taskPageId)
    if (previous === undefined || previous.startedAt < run.startedAt) latest.set(run.taskPageId, run)
  }
  return <Sheet open title={t('work.task.history')} closeLabel={t('reference.close')} onClose={onClose}>
    {completed.length === 0 ? <p className={css.emptyLine}>{t('work.task.noHistory')}</p>
      : <ul className={css.lifecycleRows}>{completed.slice(0, limit).map((task) => {
        const sessionId = latest.get(task.id)?.sessionId
        return <li key={task.id}>
          <Button variant="ghost" onClick={() => { onTask(task.id) }}>{task.title}</Button>
          <small>{teamTaskLabel(task, t)}</small>
          {sessionId == null ? null : <Button size="sm" variant="ghost"
            onClick={() => { onSession(sessionId) }}>{t('session.open')}</Button>}
        </li>
      })}</ul>}
    {completed.length <= limit ? null : <Button size="sm" variant="ghost"
      onClick={() => { setLimit(value => value + 20) }}>{t('teams.more')}</Button>}
  </Sheet>
}
