/** Source-safe Inbox page browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import { Inbox } from './Inbox.tsx'
import { memberPanel } from '../client/member-panel.ts'
import { InboxIcon } from './InboxIcon.tsx'
import { InboxPeek } from './InboxPeek.tsx'
import { DecisionToasts } from './DecisionToasts.tsx'
import { createPendingDecisions, type InboxDecisions } from './pending-decisions.ts'
import { INBOX_ITEM_PEEK, PLANNER_TASK_PEEK, peekId, peekPaths, registerPagePath } from '../client/paths.ts'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import { en, NS, zh, type InboxKey } from './locales.ts'
import { formatLocaleSource } from '../client/format-locale.ts'
import { registerInboxBadge } from './InboxBadge.tsx'
import type {} from '@moonweaveai/dsh-experimental-client-ui-home-inbox/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Inbox page copy. */
    'inbox': InboxKey
  }
}

/** Main panel id of the Inbox page. */
export const PANEL_ID = 'inbox' as MainPanelId

/** Required browser services: slots, localized copy, and the mounted `inbox` Remote namespace. */
export const inject = ['slots', 'locale', 'uiSpaceMemberAccess', 'remote.inbox', 'breadcrumbs', 'sidePeek']

/** Main panel that lists automations, including the rule behind a failed run. */
const AUTOMATIONS_PANEL = 'schedules' as MainPanelId
const CUSTOMIZE_PANEL = 'customize' as MainPanelId

const MemberPanel = memberPanel(Inbox)
const MemberPeek = memberPanel(InboxPeek)

/**
 * Register the dictionary, the Inbox main panel, its sidebar entry, and the Inbox item side peek.
 * @param ctx - Client Context carrying the injected services.
 * @param takeInitialItem - optional one-time navigation from an authorized surface.
 * @param changes - local invalidation target for changes made by Home or Inbox.
 * @param openItemPage - show one item on the Inbox page, as the side peek's full-page command.
 * @returns the owner of pending approvals, which the urgent-request toast defers to.
 */
export function registerInbox(
  ctx: ClientContext,
  takeInitialItem?: () => string | undefined,
  changes?: EventTarget,
  openItemPage?: (id: string) => void,
): InboxDecisions {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-home-inbox: inbox dictionaries')
  const t = ctx.locale.bind(NS)
  const formatLocale = formatLocaleSource(ctx.locale)
  const labels = () => ({ group: t('crumb.group'), panel: t('panel') })
  const showDetailCrumb = registerPagePath(ctx, PANEL_ID, labels)
  const headings = peekPaths(ctx, labels, () => t('page.title'))
  const onInboxChanged = changes === undefined ? undefined : () => { changes.dispatchEvent(new Event('change')) }
  const decisions = createPendingDecisions({
    send: (request, signal) => ctx.remote.inbox.decide(request, signal),
    memberAccess: ctx.uiSpaceMemberAccess,
    onSettled: () => { onInboxChanged?.() },
    page: window,
  })
  ctx.effect(() => () => { decisions.dispose() }, 'client-ui-home-inbox: pending inbox decisions')
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'inbox-decisions', locale: NS,
    inject: () => ({ decisions, memberAccess: ctx.uiSpaceMemberAccess }),
  }, DecisionToasts))
  const setupSpace = (): void => { ctx.get('uiSpaceNavigateSetup')?.('home') }
  const injected = () => {
    const layout = ctx.get('layout')
    const openPage = ctx.get('uiSpaceOpenPage')
    const spaces = ctx.get('uiSpaceMembers')
    const missingSpace = spaces === undefined || ctx.get('uiSpaceNavigateSetup') === undefined ? undefined : {
      spaces, title: t('space.none'), body: t('space.noneBody'), action: t('space.setup'), setup: setupSpace,
    }
    return {
      missingSpace,
      formatLocale, decisions, takeInitialItem, port: ctx.remote.inbox, memberAccess: ctx.uiSpaceMemberAccess, signInMessage: t('error.unauthenticated'),
      showDetailCrumb,
      openTaskPeek: (pageId: string) => { ctx.sidePeek.open({ kind: PLANNER_TASK_PEEK, id: peekId(pageId) }) },
      openPage,
      openAutomations: layout === undefined || !ctx.slots.entries('main').some(entry => entry.options.key === AUTOMATIONS_PANEL)
        ? undefined
        : () => { layout.selectPanel(AUTOMATIONS_PANEL) },
      openReauth: layout === undefined || !ctx.slots.entries('main').some(entry => entry.options.key === CUSTOMIZE_PANEL)
        ? undefined
        : () => { layout.selectPanel(CUSTOMIZE_PANEL) },
      onInboxChanged,
    }
  }
  ctx.effect(() => ctx.sidePeek.register(INBOX_ITEM_PEEK, {
    crumbs: headings.source,
    expand: (id) => { openItemPage?.(id) },
  }), 'client-ui-home-inbox: inbox item peek')
  ctx.slots.inject('shell.peek', () => ctx.slots.register({
    name: 'shell.peek', key: INBOX_ITEM_PEEK, locale: NS, inject: () => ({ ...injected(), showDetailCrumb: undefined, renamePeek: headings.rename }),
  }, MemberPeek))
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, MemberPanel))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 6, locale: NS, label: () => t('panel'),
  }, InboxIcon))
  if (changes !== undefined) registerInboxBadge(ctx, PANEL_ID, changes, formatLocale)
  return decisions
}
