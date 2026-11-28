/** Register the organization page, its drawers, and its takeover of Space member management. */

import type { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/dsh-brand'
import type {} from '@moonweaveai/dsh-client-locale/client'
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/dsh-client-store'
import type { Crumb, MainPanelId, PeekId, PeekKind } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import type { ResidentAgents } from '@moonweaveai/dsh-experimental-client-ui-resident/client'
import type {} from '@moonweaveai/dsh-experimental-client-ui-org/remote'
import { assertNever } from '@moonweaveai/dsh-util-values'
import type { OrgChartPort } from '../chart/port.ts'
import { OrgDrawer } from './drawers/OrgDrawer.tsx'
import { createOrgDrafts, type OrgDrawerInjected } from './drawers/shared.tsx'
import { entityId, readEntityId, type OrgEntity } from './entity.ts'
import { en, NS, zh } from './locales.ts'
import { buildOrgModel, type OrgPerson } from './model.ts'
import { createOrgData, type OrgRosterPort } from './org-data.ts'
import { OrgDetailPage } from './OrgDetailPage.tsx'
import { OrgIcon } from './OrgIcon.tsx'
import { INITIAL_VIEW, OrgPage, type OrgPageInjected, type OrgViewState } from './OrgPage.tsx'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface SlotMap {
    /** Organization safety controls shown below the organization views. */
    'org.governance': {
      kind: 'single'
      scope: 'root'
      owner: { readonly circleId?: string | undefined }
    }
  }
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /**
     * Show the agent creation drawer.
     * @returns false when the right side or an unsaved sheet refused.
     */
    uiHireAgent(): boolean
  }
}

/** Main panel id of the organization page. */
export const PANEL_ID = 'org-chart' as MainPanelId

/** Main panel that shows an expanded drawer. */
export const DETAIL_PANEL_ID = 'org-detail' as MainPanelId

/** Side-peek kind of every organization drawer. */
export const ORG_PEEK = brandString<PeekKind>('org-entity')

/** Browser services the page requires. */
export const inject = [
  'slots', 'locale', 'layout', 'sidePeek', 'breadcrumbs', 'uiSpaceMemberAccess', 'uiSpaceMembers', 'remote.orgChart',
]

/**
 * Register the dictionaries, panels, drawers, and sidebar entry.
 * @param ctx - Client Context carrying the {@link inject} services.
 */
export function registerOrgPage(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-org: dictionaries')
  const t = ctx.locale.bind(NS)
  const members = ctx.uiSpaceMembers
  const view = createSnapshotStore<OrgViewState>(INITIAL_VIEW)
  const agents = createSnapshotStore<{ readonly seam: ResidentAgents | null }>({ seam: null })
  const agentSeam = {
    getSnapshot: (): ResidentAgents | null => agents.getSnapshot().seam,
    subscribe: (listener: () => void) => agents.subscribe(listener),
  }
  const drafts = createOrgDrafts()
  const selection = createSnapshotStore<PeekId | null>(null)
  const data = createOrgData({
    chart: () => ctx.get('remote.orgChart') as OrgChartPort,
    roster: () => ctx.get('remote.residentProfile') as OrgRosterPort | undefined,
    access: ctx.uiSpaceMemberAccess,
  })
  ctx.effect(() => () => { data.dispose() }, 'client-ui-org: organization data')

  const show = (entity: OrgEntity): void => { ctx.sidePeek.open({ kind: ORG_PEEK, id: entityId(entity) }) }
  const openPerson = (person: Pick<OrgPerson, 'kind' | 'id'>): void => {
    if (person.kind === 'agent') agentSeam.getSnapshot()?.open(person.id)
    else show({ type: 'member', id: person.id })
  }
  const createAgent = (roleId?: string): void => {
    agentSeam.getSnapshot()?.create(roleId === undefined ? {} : { roleId })
  }

  const heading = (id: PeekId): string => {
    const entity = readEntityId(id)
    if (entity === undefined) return t('panel')
    const model = buildOrgModel(data.state.getSnapshot().chart.value, data.state.getSnapshot().roster.value,
      members.getSnapshot().members)
    switch (entity.type) {
      case 'team': return model.teams.find(team => team.id === entity.id)?.name ?? t('team.kind')
      case 'role': return model.roles.find(role => role.id === entity.id)?.name ?? t('role.kind')
      case 'member': return model.people.find(person => person.kind === 'human' && person.id === entity.id)?.name
        ?? t('member.kind')
      case 'new-team': return t('team.new')
      case 'new-role': return t('role.new')
      case 'invite': return t('invite.title')
      /* v8 ignore next -- closed-union backstop. */
      default: return assertNever(entity)
    }
  }
  const root = (): readonly Crumb[] => [{ id: 'group', label: t('crumb.group') }, { id: PANEL_ID, label: t('panel') }]
  const path = (id: PeekId): readonly Crumb[] => [{ id: 'group', label: t('crumb.group') }, { id: `entity:${id}`, label: heading(id) }]
  const pageCrumbs = createSnapshotStore<readonly Crumb[]>(root())
  const detailCrumbs = createSnapshotStore<readonly Crumb[]>([])
  const peekCrumbs = new Map<PeekId, SnapshotStore<readonly Crumb[]>>()
  const relabel = (): void => {
    pageCrumbs.set(root())
    const selected = selection.getSnapshot()
    detailCrumbs.set(selected === null ? [] : path(selected))
    for (const [id, store] of peekCrumbs) store.set(path(id))
  }

  ctx.effect(() => {
    let identity = members.getSnapshot().identity
    const stops = [
      data.state.subscribe(relabel),
      selection.subscribe(relabel),
      ctx.locale.subscribe(relabel),
      members.subscribe(() => {
        const next = members.getSnapshot().identity
        // Unsaved input, names, and temporary passwords never carry over to another Space or member.
        if (next !== identity) {
          identity = next
          drafts.reset()
        }
        relabel()
      }),
      ctx.breadcrumbs.register(PANEL_ID, pageCrumbs),
      ctx.breadcrumbs.register(DETAIL_PANEL_ID, detailCrumbs),
    ]
    return () => { for (const stop of stops) stop() }
  }, 'client-ui-org: headings and drafts')

  ctx.effect(() => ctx.sidePeek.register(ORG_PEEK, {
    crumbs: (id) => {
      let store = peekCrumbs.get(id)
      if (store === undefined) {
        store = createSnapshotStore<readonly Crumb[]>(path(id))
        peekCrumbs.set(id, store)
      }
      return store
    },
    expand: (id) => {
      selection.set(id)
      ctx.layout.selectPanel(DETAIL_PANEL_ID)
    },
  }), 'client-ui-org: organization peek')

  const shared = {
    watch: (): (() => void) => {
      const release = data.watch()
      void members.refresh()
      return release
    },
    reload: () => data.reload(),
    show,
    openPerson,
    createAgent,
  }
  const drawer = (
    replace: (entity: OrgEntity) => void, dismiss: () => void,
  ): Omit<OrgDrawerInjected, 'useOrgData' | 'useOrgDirectory' | 'useOrgAgents'> & {
    hooks: { orgData: typeof data.state; orgDirectory: typeof members; orgAgents: typeof agentSeam }
  } => ({
    ...shared, replace, dismiss, drafts, members,
    write: data.write, candidates: data.candidates,
    hooks: { orgData: data.state, orgDirectory: members, orgAgents: agentSeam },
  })
  const peekFace = drawer(
    (entity) => { if (ctx.sidePeek.back()) show(entity) },
    () => { ctx.sidePeek.back() },
  )
  const detailFace = {
    ...drawer(
      (entity) => { selection.set(entityId(entity)) },
      () => { ctx.layout.selectPanel(PANEL_ID) },
    ),
    hooks: { orgData: data.state, orgDirectory: members, orgAgents: agentSeam, orgSelection: selection },
  }
  const pageFace = {
    watch: shared.watch,
    reload: () => {
      void data.reload()
      void members.refresh()
    },
    setView: (patch: Partial<OrgViewState>) => { view.set({ ...view.getSnapshot(), ...patch }) },
    signIn: () => { members.openSignIn() },
    setupSpace: () => { ctx.get('uiSpaceNavigateSetup')?.('home') },
    show,
    openAgent: (residentId: string) => { openPerson({ kind: 'agent', id: residentId }) },
    createAgent: () => { createAgent() },
    hooks: {
      orgAccess: ctx.uiSpaceMemberAccess, orgData: data.state, orgDirectory: members, orgView: view, orgAgents: agentSeam,
    },
  } satisfies Record<Exclude<keyof OrgPageInjected, `use${string}`> | 'hooks', unknown>

  ctx.slots.inject('shell.peek', () => ctx.slots.register({
    name: 'shell.peek', key: ORG_PEEK, locale: NS, inject: () => peekFace,
  }, OrgDrawer))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: DETAIL_PANEL_ID, locale: NS, inject: () => detailFace,
  }, OrgDetailPage))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: PANEL_ID, locale: NS, inject: () => pageFace,
    children: { 'org.governance': { kind: 'single', scope: 'root' } },
  }, OrgPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 8, locale: NS, label: () => t('nav'),
  }, OrgIcon))

  // Member management lives on this page while it is mounted.
  ctx.effect(() => members.adoptPage(() => {
    view.set({ ...view.getSnapshot(), tab: 'roster', search: '', teamId: '', kind: 'all' })
    ctx.layout.selectPanel(PANEL_ID)
  }), 'client-ui-org: member management')

  ctx.inject(['remote.residentProfile'], (scope) => {
    scope.effect(() => {
      void data.reload()
      return () => {}
    }, 'client-ui-org: agent roster availability')
  })
  ctx.inject(['uiResidentAgents'], (scope) => {
    scope.effect(() => {
      const seam = scope.uiResidentAgents
      agents.set({ seam })
      const stop = seam.subscribe(() => { void data.reload() })
      const unprovide = scope.provide('uiHireAgent', () => seam.create())
      return () => {
        unprovide()
        stop()
        agents.set({ seam: null })
      }
    }, 'client-ui-org: agent drawers')
  })
}
