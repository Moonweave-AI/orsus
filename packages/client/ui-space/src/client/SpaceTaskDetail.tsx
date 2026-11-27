/** One task body shared by the side peek and the full Work page: fields, relations, plan and runs. */
import { Fragment, type ReactNode } from 'react'
import { teamTasks } from '@moonweaveai/dsh-space/types'
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type { SpaceInjected } from './index.ts'
import type { SpaceScreen } from './store.ts'
import { SpaceTaskPeek } from './SpaceTaskPeek.tsx'
import { SpaceStructuredPlan } from './SpaceStructuredPlan.tsx'
import { SpaceTaskAdvanced } from './SpacePage.tsx'
import { TaskAssociations } from './SpaceTaskRelations.tsx'

/** Data, actions and navigation of one task body. */
export type SpaceTaskDetailProps = Pick<PropsRuntime<'main'>, 'useResource'> & Pick<SpaceInjected,
  't' | 'actions' | 'openPage' | 'openSession' | 'openContentReference' | 'humanTask' | 'requestNativeReview'
  | 'startTaskPlanning' | 'trashTask'> & {
    readonly screen: SpaceScreen
    readonly snapshot: NonNullable<SpaceScreen['snapshot']>
    readonly taskId: string
    readonly initialTab?: 'overview' | 'execution'
    readonly onClose: () => void
    readonly onTrashed: () => void
  }

/**
 * Compose the task detail with its project links, dependencies and structured plan.
 * @param props - the readable snapshot, task identity and task commands.
 * @returns the five-view task body.
 */
export function SpaceTaskDetail(props: SpaceTaskDetailProps): ReactNode {
  const { screen, snapshot, taskId, t, actions, trashTask } = props
  const tasks = teamTasks(snapshot, new Date().toISOString(), true).filter(task => task.id === taskId)
  const editable = snapshot.creatableParentPageIds.includes(taskId)
  const trash = trashTask === undefined ? undefined : async (id: string): Promise<void> => {
    const title = snapshot.pages.find(page => page.id === id)?.title ?? id
    await trashTask(id)
    actions.setTeamSelection({ trashedTaskNotice: { id, title } })
  }
  return <SpaceTaskPeek {...props} embedded managedEscape workLayout
    detailsExtra={tasks.map(task => <TaskAssociations key={task.id} snapshot={snapshot} task={task} t={t} actions={actions} />)}
    planExtra={tasks.map(task => <Fragment key={task.id}>
      <SpaceStructuredPlan taskPlan ownerPageId={task.id}
        defaultGoal={snapshot.taskMeta.find(meta => meta.pageId === task.id)?.objective ?? task.title}
        state={snapshot.structuredPlans.find(plan => plan.ownerPageId === task.id)} tasks={[task]}
        {...(task.assigneeId === null || props.startTaskPlanning === undefined
          || !snapshot.agents.some(agent => agent.id === task.assigneeId && agent.status === 'active') ? {}
          : { taskPlanner: { plannerId: task.assigneeId, start: props.startTaskPlanning, openSession: props.openSession } })}
        editable={editable} t={t} actions={actions} />
      {!editable ? null : <SpaceTaskAdvanced taskId={task.id} screen={screen} t={t} actions={actions} showBrief />}
    </Fragment>)}
    {...(trash === undefined ? {} : { onTrash: trash })} />
}
