/** Register the saved-view renderers after their Host Remote is available. */
import type { Context } from '@moonweaveai/cordis'
import { registerSpaceViews } from './mount.ts'
import { registerListView } from '../list/mount.ts'
import { registerBoardView } from '../board/mount.ts'
import { registerActivityView } from '../activity/mount.ts'
import { registerGanttView } from '../gantt/mount.ts'
import { registerWorkloadView } from '../workload/mount.ts'
import { registerCalendarView } from '../calendar/mount.ts'
import { registerFormView } from '../form/mount.ts'

export { inject } from './mount.ts'

/**
 * Register the Space views dictionaries and the saved-view dispatch slot on the Client Context.
 * @param ctx - Client Context with the declared `inject` services available.
 */
export function registerViews(ctx: Context): void {
  registerSpaceViews(ctx)
  registerListView(ctx)
  registerBoardView(ctx)
  registerActivityView(ctx)
  registerGanttView(ctx)
  registerWorkloadView(ctx)
  registerCalendarView(ctx)
  registerFormView(ctx)
}
