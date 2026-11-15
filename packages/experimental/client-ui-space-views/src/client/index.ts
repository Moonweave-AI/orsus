/** Browser entry for the Space saved-view renderers. */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-api-remotes/client'
import remote from '@moonweaveai/dsh-experimental-client-ui-space-views/remote'
import { inject as viewInject, registerViews } from './views.ts'

export type { SpaceViewOwnerProps, SpaceViewRow } from './slots.ts'
export type { SpaceViewsKey } from './locales.ts'
export { MemberPicker } from '../member/MemberPicker.tsx'
export type { MemberOption, MemberPickerProps } from '../member/MemberPicker.tsx'
export { MemberAvatar } from '../member/MemberAvatar.tsx'
export type { MemberAvatarProps } from '../member/MemberAvatar.tsx'
export { registerListView } from '../list/mount.ts'
export { registerBoardView, BOARD_VIEW_KIND } from '../board/mount.ts'
export { BoardView, type BoardViewProps, type BoardCellSaver } from '../board/BoardView.tsx'
export { registerGanttView, GANTT_VIEW_KIND } from '../gantt/mount.ts'
export { GanttView, type GanttViewProps, type GanttCellSaver } from '../gantt/GanttView.tsx'
export type { GanttBlocker } from '../gantt/model.ts'
export { registerWorkloadView, WORKLOAD_VIEW_KIND } from '../workload/mount.ts'
export {
  WorkloadView,
  type WorkloadViewProps,
  type WorkloadAgent,
  type WorkloadPerson,
} from '../workload/WorkloadView.tsx'
export { registerCalendarView, CALENDAR_VIEW_KIND } from '../calendar/mount.ts'
export { CalendarView, type CalendarViewProps, type CalendarOccurrence, type CalendarRitualKind } from '../calendar/CalendarView.tsx'
export { registerFormView, FORM_VIEW_KIND } from '../form/mount.ts'
export { FormView, type FormViewProps, type FormInjected } from '../form/FormView.tsx'

/** Client Remote loader and the services used by the saved-view renderers. */
export const inject = ['remote']

/**
 * Mount the generated Host methods before registering saved views.
 * @param ctx - browser plugin context.
 */
export async function apply(ctx: Context): Promise<void> {
  await ctx.remote.$mount(remote)
  ctx.inject(viewInject, registerViews)
}
