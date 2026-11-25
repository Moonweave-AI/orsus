/** Register the package's Web pages once their Remote methods are available. */
import type { Context } from '@moonweaveai/cordis'
import { inject as homeInject, registerHome } from '../home/mount.ts'
import { inject as inboxInject, PANEL_ID as INBOX_PANEL, registerInbox } from '../inbox/mount.ts'
import { inject as plannerInject, registerPlanner } from '../planner/mount.ts'
import { registerInboxNotifications } from './inbox-notifications.tsx'

/** Browser services used when registering the pages. */
export const pagesInject = [...new Set([homeInject, inboxInject, plannerInject].flat())]

/**
 * Register the Web panels and their sidebar entries.
 * @param ctx - Client Context with the page services and Remote methods.
 */
export function registerPages(ctx: Context): void {
  let nextInboxItem: string | undefined
  const inboxChanges = new EventTarget()
  const layout = ctx.get('layout')
  registerHome(ctx, layout === undefined ? undefined : (id) => {
    nextInboxItem = id
    try { layout.selectPanel(INBOX_PANEL) }
    catch (error) { nextInboxItem = undefined; throw error }
  }, () => { inboxChanges.dispatchEvent(new Event('change')) })
  registerInbox(ctx, () => {
    const selection = nextInboxItem
    nextInboxItem = undefined
    return selection
  }, inboxChanges)
  if (layout !== undefined) registerInboxNotifications(ctx, () => { layout.selectPanel(INBOX_PANEL) })
  registerPlanner(ctx)
}
