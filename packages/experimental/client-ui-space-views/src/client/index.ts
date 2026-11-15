/** Browser entry registering the Space saved-view renderer slot. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { registerSpaceViews } from './mount.ts'
import { registerListView } from '../list/mount.ts'
import { registerBoardView } from '../board/mount.ts'
import { registerActivityView } from '../activity/mount.ts'
import { registerGanttView } from '../gantt/mount.ts'
import { registerWorkloadView } from '../workload/mount.ts'
import { registerCalendarView } from '../calendar/mount.ts'
import { registerFormView } from '../form/mount.ts'

export { inject } from './mount.ts'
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

/**
 * Register the Space views dictionaries and the saved-view dispatch slot on the Client Context.
 * @param ctx - Client Context with the declared `inject` services available.
 */
export function apply(ctx: ClientContext): void {
  registerSpaceViews(ctx)
  registerListView(ctx)
  registerBoardView(ctx)
  registerActivityView(ctx)
  registerGanttView(ctx)
  registerWorkloadView(ctx)
  registerCalendarView(ctx)
  registerFormView(ctx)
}
