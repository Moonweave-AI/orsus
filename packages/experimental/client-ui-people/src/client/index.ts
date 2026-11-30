/** Browser entry of the People pages: registers the Org & agents panel, its path, and its sidebar entry. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { Crumb, MainPanelId, PeekId, PeekKind } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import type {} from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import { brandString } from '@moonweaveai/dsh-brand'
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/dsh-client-store'
import { OrgController } from './controller.ts'
import { en, NS, zh, type PeopleKey } from './locales.ts'
import { memberPage } from './member-page.ts'
import { Org } from './Org.tsx'
import { PersonPeek, ROLE_PEEK_PREFIX } from './Peek.tsx'
import { OrgIcon } from './OrgIcon.tsx'
import './types.ts'
export type { AllowanceEntity, Duty, PersonEntity, RoleEntity, TeamEntity, Waiting } from './types.ts'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** People pages copy. */
    people: PeopleKey
  }
}

/** Main panel id of the Org & agents page. */
export const PANEL_ID = 'org-chart' as MainPanelId

/** Peek kind of a person, agent, or vacant role of the organization. */
export const PEOPLE_PEEK = brandString<PeekKind>('people-entity')

/** Browser services required before the panel is mounted. */
export const inject = ['slots', 'locale', 'layout', 'breadcrumbs', 'workspaceStore', 'uiSpaceMemberAccess', 'sidePeek']

/**
 * Register the Org & agents panel, its path, and its sidebar entry.
 * @param ctx - browser context with the declared services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-people: dictionaries')
  const t = ctx.locale.bind(NS)
  const commands = new OrgController(ctx.workspaceStore)
  ctx.effect(() => { commands.start(); return () => undefined }, 'client-ui-people: load the organization')
  const Authorized = memberPage(ctx.uiSpaceMemberAccess, Org, () => t('error.unauthenticated'))
  const openPeek = (id: string): void => { ctx.sidePeek.open({ kind: PEOPLE_PEEK, id: brandString<PeekId>(id) }) }
  const injected = () => ({ hooks: { model: commands.source }, commands, openPeek })
  const MemberPeek = memberPage(ctx.uiSpaceMemberAccess, PersonPeek, () => t('error.unauthenticated'))
  const headings = new Map<string, SnapshotStore<readonly Crumb[]>>()
  const nameOf = (id: string): string => {
    const store = ctx.workspaceStore
    const role = id.startsWith(ROLE_PEEK_PREFIX) ? store.view('role').byId.get(id.slice(ROLE_PEEK_PREFIX.length)) : undefined
    return role?.name ?? store.view('person').byId.get(id)?.name ?? id
  }
  ctx.effect(() => ctx.sidePeek.register(PEOPLE_PEEK, {
    crumbs: (id) => {
      const crumbs = [{ id: PANEL_ID, label: t('title') }, { id: PANEL_ID, label: nameOf(id) }]
      const held = headings.get(id)
      if (held !== undefined) { held.set(crumbs); return held }
      const created = createSnapshotStore<readonly Crumb[]>(crumbs)
      headings.set(id, created)
      return created
    },
    expand: () => undefined,
  }), 'client-ui-people: peek')
  ctx.slots.inject('shell.peek', () => ctx.slots.register({ name: 'shell.peek', key: PEOPLE_PEEK, locale: NS, inject: injected }, MemberPeek))
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, Authorized))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 8, locale: NS, label: () => t('title'),
  }, OrgIcon))
  const crumbs = createSnapshotStore<readonly Crumb[]>([{ id: PANEL_ID, label: t('title') }])
  ctx.effect(() => {
    const relabel = (): void => { crumbs.set([{ id: PANEL_ID, label: t('title') }]) }
    const stop = ctx.locale.subscribe(relabel)
    const unregister = ctx.breadcrumbs.register(PANEL_ID, crumbs)
    return () => { stop(); unregister() }
  }, 'client-ui-people: breadcrumbs')
}
