/** Browser entry of the People pages: registers the Org & agents panel, its path, and its sidebar entry. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import type { Crumb, MainPanelId, PeekId, PeekKind } from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'
import type {} from '@moonweaveai/orsus-client-ui-space/client'
import type {} from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { brandString } from '@moonweaveai/orsus-brand'
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { EntityRouterService } from '@moonweaveai/orsus-client-ui-entity-surface/client'
import { modelName, OrgController, type ModelCatalogLoader } from './controller.ts'
import { registerPeopleEntityAdapters } from './entity-adapters.ts'
import { en, NS, zh, type PeopleKey } from './locales.ts'
import { Org, type InviteTrigger, type MemberPageOpenTrigger, type ProfileOpenRequest, type ProfileOpenTrigger } from './Org.tsx'
import { PersonPeek, ROLE_PEEK_PREFIX, TEAM_PEEK_PREFIX, type OpenRelatedEntity } from './Peek.tsx'
import type { AgentProfileTab } from './Profile.tsx'
import type { OpenAgentComputer } from './Peek.tsx'
import type { WorksAloneApi, WorksAloneRemote } from './WorksAlone.tsx'
import { OrgIcon } from './OrgIcon.tsx'
import { teamDisplayName } from './team-name.ts'
import './types.ts'
export type { AgentEnvironment, AllowanceEntity, PersonEntity, RoleEntity, TeamEntity, Waiting } from './types.ts'
export type { AgentProfileTab } from './Profile.tsx'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Optional Comms DM opener that locates or creates the exact direct message with `personId`. */
    uiCommsOpenDm?: (personId: string) => void
    /** Opens Org & agents and shows `Profile.tsx` for `agentId` on the requested `tab`. */
    uiPeopleOpenAgentProfile?: (agentId: string, tab?: AgentProfileTab) => void
  }
}

declare module '@moonweaveai/orsus-client-ui-slots' {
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
export const inject = ['slots', 'locale', 'layout', 'breadcrumbs', 'workspaceStore', 'uiSpaceMemberAccess', 'sidePeek', 'remote']

function resolveActiveSpaceId(ctx: Context): string | undefined {
  if (typeof ctx.get !== 'function') return undefined
  for (const key of ['uiSpace', 'uiSpaceMembers'] as const) {
    const svc: unknown = kit.optionalService(ctx, key)
    if (typeof svc !== 'object' || svc === null) continue
    if ('getSnapshot' in svc && typeof svc.getSnapshot === 'function') {
      const snap: unknown = (svc as { getSnapshot(): unknown }).getSnapshot()
      if (typeof snap === 'object' && snap !== null && 'spaceId' in snap && typeof snap.spaceId === 'string' && snap.spaceId !== '') {
        return snap.spaceId
      }
    }
    if ('spaceId' in svc && typeof (svc as { spaceId?: unknown }).spaceId === 'string') {
      const id = (svc as { spaceId: string }).spaceId
      if (id !== '') return id
    }
  }
  return undefined
}

/**
 * Register the Org & agents panel, its path, and its sidebar entry.
 * @param ctx - browser context with the declared services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-people: dictionaries')
  const t = ctx.locale.bind(NS)
  const loadCatalog: ModelCatalogLoader = async () => {
    const session = typeof ctx.get === 'function'
      ? kit.optionalService(ctx, 'remote.session') as { modelCatalog(): ReturnType<ModelCatalogLoader> } | undefined
      : undefined
    if (session === undefined) return { ok: false }
    return await session.modelCatalog()
  }
  const commands = new OrgController(ctx.workspaceStore, loadCatalog, () => resolveActiveSpaceId(ctx))
  ctx.effect(() => {
    commands.start()
    const refreshModels = (): void => { void commands.refreshModels() }
    const disposers: Array<() => void> = []
    if (typeof (ctx.remote as { readonly $on?: unknown } | undefined)?.$on === 'function') {
      disposers.push(
        ctx.remote.$on('llm/adapters-updated', refreshModels),
        ctx.remote.$on('settings/document-updated', refreshModels),
        ctx.remote.$on('credentials/record-updated', refreshModels),
        ctx.remote.$on('credentials/reference-updated', refreshModels),
      )
    }
    const events = ctx as { readonly on?: (event: string, listener: () => void) => () => void }
    if (typeof events.on === 'function') {
      disposers.push(events.on('connection/reset', refreshModels))
    }
    return () => {
      for (const dispose of disposers) dispose()
    }
  }, 'client-ui-people: load the organization')
  const members = typeof ctx.get === 'function' ? ctx.get('uiSpaceMembers') : undefined
  // Offered only where there is someone to switch between: a member signed in here, or another one who has a sign-in.
  const switchOffered = {
    getSnapshot: (): boolean => {
      const directory = members?.getSnapshot()
      if (directory === undefined) return false
      return directory.signedInName !== null
        || directory.members.some(member => !member.self && (member.email !== undefined || member.can.resetPassword))
    },
    subscribe: (listener: () => void): (() => void) => members?.subscribe(listener) ?? (() => undefined),
  }
  const inviteListeners = new Set<() => void>()
  let pendingInvite = false
  const inviteTrigger: InviteTrigger & { fire(): void } = {
    fire(): void {
      if (inviteListeners.size === 0) {
        pendingInvite = true
        return
      }
      for (const listener of inviteListeners) listener()
    },
    subscribe(listener: () => void): () => void {
      inviteListeners.add(listener)
      if (pendingInvite) {
        pendingInvite = false
        listener()
      }
      return () => { inviteListeners.delete(listener) }
    },
  }
  ctx.effect(
    () => members?.adoptPage((invite) => {
      ctx.layout.selectPanel(PANEL_ID)
      if (invite) inviteTrigger.fire()
    }) ?? (() => undefined),
    'client-ui-people: adopt space members page',
  )
  const profileListeners = new Set<(req: ProfileOpenRequest) => void>()
  let pendingProfile: ProfileOpenRequest | undefined
  const profileTrigger: ProfileOpenTrigger & { fire(req: ProfileOpenRequest): void } = {
    fire(req: ProfileOpenRequest): void {
      if (profileListeners.size === 0) {
        pendingProfile = req
        return
      }
      for (const listener of profileListeners) listener(req)
    },
    subscribe(listener: (req: ProfileOpenRequest) => void): () => void {
      profileListeners.add(listener)
      if (pendingProfile !== undefined) {
        const next = pendingProfile
        pendingProfile = undefined
        listener(next)
      }
      return () => { profileListeners.delete(listener) }
    },
  }
  const memberPageListeners = new Set<(personId: string) => void>()
  let pendingMemberPage: string | undefined
  const memberPageTrigger: MemberPageOpenTrigger & { fire(personId: string): void } = {
    fire(personId: string): void {
      if (memberPageListeners.size === 0) {
        pendingMemberPage = personId
        return
      }
      for (const listener of memberPageListeners) listener(personId)
    },
    subscribe(listener: (personId: string) => void): () => void {
      memberPageListeners.add(listener)
      if (pendingMemberPage !== undefined) {
        const next = pendingMemberPage
        pendingMemberPage = undefined
        listener(next)
      }
      return () => { memberPageListeners.delete(listener) }
    },
  }
  const expandMemberPage = (id?: string): void => {
    if (typeof ctx.sidePeek.close === 'function') ctx.sidePeek.close()
    ctx.layout.selectPanel(PANEL_ID)
    if (id === undefined || id === '' || id.startsWith(ROLE_PEEK_PREFIX) || id.startsWith(TEAM_PEEK_PREFIX)) return
    memberPageTrigger.fire(id)
  }
  const openEntity: OpenRelatedEntity | undefined = (() => {
    if (typeof ctx.get !== 'function') return undefined
    return (kind, id) => {
      const router = kit.optionalService(ctx, 'entityRouter') as EntityRouterService | undefined
      router?.open({ kind, id }, 'peek')
    }
  })()
  const openAgentProfile = (agentId: string, tab?: AgentProfileTab): void => {
    if (agentId === '') return
    ctx.layout.selectPanel(PANEL_ID)
    profileTrigger.fire(tab === undefined ? { agentId } : { agentId, tab })
  }
  if (typeof ctx.provide === 'function') {
    ctx.effect(() => ctx.provide('uiPeopleOpenAgentProfile', openAgentProfile), 'client-ui-people: open agent profile')
  }
  const openSignIn = kit.signInOpener(name => (typeof ctx.get === 'function' ? kit.optionalService(ctx, name) : undefined))
  const openModelSettings = (): void => {
    const nav = typeof ctx.get === 'function'
      ? kit.optionalService(ctx, 'settingsNavigation') as { readonly openSection?: (id: string) => void } | undefined
      : undefined
    if (nav?.openSection !== undefined) {
      nav.openSection('models')
      return
    }
    ctx.layout.selectPanel('settings' as MainPanelId)
  }
  const openMessages = (personId?: string): void => {
    if (personId !== undefined && personId !== '') {
      const openDm = typeof ctx.get === 'function' ? ctx.get('uiCommsOpenDm') : undefined
      if (typeof openDm === 'function') {
        if (typeof ctx.sidePeek.close === 'function') ctx.sidePeek.close()
        openDm(personId)
        return
      }
    }
    ctx.layout.selectPanel('comms-messages' as MainPanelId)
  }
  const openInbox = (): void => { ctx.layout.selectPanel('comms-inbox' as MainPanelId) }
  const launchSwarm = (detail: { readonly mode: 'session' | 'observatory'; readonly teamId?: string; readonly agentIds?: readonly string[] }): void => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('orsus:launch-org-swarm', { detail }))
    }
  }
  const Authorized = kit.memberPage(ctx.uiSpaceMemberAccess, Org, () => t('error.unauthenticated'), { onSignIn: openSignIn })
  const openPeek = (id: string): void => { ctx.sidePeek.open({ kind: PEOPLE_PEEK, id: brandString<PeekId>(id) }) }
  const worksAlone: WorksAloneApi = {
    remote: () => kit.optionalService(ctx, 'remote.residentProfile') as WorksAloneRemote | undefined,
    openSession: (sessionId) => {
      const workspace = kit.optionalService(ctx, 'uiWorkspace') as { openSession(id: string): void } | undefined
      workspace?.openSession(sessionId)
    },
  }
  // Read at render, so the button follows whether the Environment tab is installed.
  const computerProps = (): { openComputer?: OpenAgentComputer } => {
    const tab = (typeof ctx.get === 'function' ? kit.optionalService(ctx, 'environmentViewTab') : undefined) as { openResidentComputer?: OpenAgentComputer } | undefined
    if (tab?.openResidentComputer === undefined) return {}
    const open = tab.openResidentComputer
    return {
      openComputer: async (residentId, surface) => {
        const refused = await open(residentId, surface)
        // The side peek would cover the computer that just opened beside the page.
        if (refused === undefined) ctx.sidePeek.close()
        return refused
      },
    }
  }
  const injected = () => ({
    ...computerProps(),
    worksAlone,
    hooks: { model: commands.source, switchOffered },
    openMemberSignIn: members === undefined ? undefined : () => { members.openSignIn() },
    commands,
    openPeek,
    onExpandPage: expandMemberPage,
    openModelSettings,
    openMessages,
    openInbox,
    openEntity,
    launchSwarm,
    inviteTrigger,
    profileTrigger,
    memberPageTrigger,
    locale: typeof ctx.locale.getLocale === 'function' ? ctx.locale.getLocale().active : undefined,
  })
  const MemberPeek = kit.memberPage(ctx.uiSpaceMemberAccess, PersonPeek, () => t('error.unauthenticated'), { onSignIn: openSignIn })
  const headings = new Map<string, SnapshotStore<readonly Crumb[]>>()
  const nameOf = (id: string): string => {
    const store = ctx.workspaceStore
    const role = id.startsWith(ROLE_PEEK_PREFIX) ? store.view('role').byId.get(id.slice(ROLE_PEEK_PREFIX.length)) : undefined
    const team = id.startsWith(TEAM_PEEK_PREFIX) ? store.view('team').byId.get(id.slice(TEAM_PEEK_PREFIX.length)) : undefined
    return role?.name ?? teamDisplayName(team, t) ?? store.view('person').byId.get(id)?.name ?? id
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
    expand: (id) => { expandMemberPage(id) },
  }), 'client-ui-people: peek')
  ctx.slots.inject('shell.peek', () => ctx.slots.register({ name: 'shell.peek', key: PEOPLE_PEEK, locale: NS, inject: injected }, MemberPeek))
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, Authorized))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 30, locale: NS, label: () => t('title'),
  }, OrgIcon))
  const crumbs = createSnapshotStore<readonly Crumb[]>([{ id: PANEL_ID, label: t('title') }])
  ctx.effect(() => {
    const relabel = (): void => { crumbs.set([{ id: PANEL_ID, label: t('title') }]) }
    const stop = ctx.locale.subscribe(relabel)
    const unregister = ctx.breadcrumbs.register(PANEL_ID, crumbs)
    return () => { stop(); unregister() }
  }, 'client-ui-people: breadcrumbs')
  const openPanel = (): void => { ctx.layout.selectPanel(PANEL_ID) }
  const catalogName = (route: string): string => modelName(commands.source.getSnapshot().modelOptions, route)
  ctx.inject(['entityRegistry'], (scope) => {
    scope.effect(
      () => registerPeopleEntityAdapters(scope.entityRegistry, {
        store: ctx.workspaceStore, t, openPeek, openPanel, modelName: catalogName,
      }),
      'client-ui-people: entity adapters',
    )
  })
}
