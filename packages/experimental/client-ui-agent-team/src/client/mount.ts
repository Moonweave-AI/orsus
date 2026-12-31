/** Source-safe Agent Teams, Composer Swarm Mode, and unified Org + Swarm Observatory registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-api-session-controller/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'
import type {} from '@moonweaveai/orsus-client-ui-space/client'
import type {} from '@moonweaveai/orsus-client-ui-workspace/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import {
  createOrgSnapshotStore,
  createSwarmModeRegistry,
  createSwarmSpaceScopeStore,
  DEFAULT_OBSERVATORY_SCOPE,
  LAUNCH_ORG_SWARM_EVENT,
  OPEN_SWARM_WAVE_EVENT,
  resolveBoundLeadResidentId,
  type LaunchOrgSwarmDetail,
  type OpenSwarmWaveDetail,
  type SwarmObservatoryScope,
} from './org-swarm-store.ts'
import {
  createSwarmTimelineController,
  type SwarmTimelineActions,
} from './swarm-timeline-store.ts'
import {
  createHarnessFleetController,
  type HarnessFleetReadActions,
} from './harness-fleet-store.ts'
import { SwarmSidebarIcon } from './views/SwarmIcons.tsx'
import type { SwarmSourceKind } from './swarm-data.ts'
import { SwarmComposerChip, type SwarmComposerChipInjected } from './SwarmComposerChip.tsx'
import { SwarmComposerTrack, type SwarmComposerTrackInjected } from './SwarmComposerTrack.tsx'
import {
  DEFAULT_OBSERVATORY_UI_STATE,
  SwarmPage,
  type SwarmObservatoryUiState,
  type SwarmPageInjected,
} from './SwarmPage.tsx'
import { isRefused, refusedActionText } from './cluster-actions.ts'
import { createClusterPageController } from './cluster-store.ts'
import { TeamPanel, type TeamPanelInjected } from './TeamPanel.tsx'
import type { ClusterAgentItem } from './cluster-types.ts'
import { en, NS, zh, type TeamKey } from './locales.ts'

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Agent Teams roster, task-board, and Swarm Observatory copy. */
    'agent-team': TeamKey
  }
}

/** First-class primary sidebar panel identity for the Swarm Observatory. */
export const SWARM_PANEL_ID = 'swarm' as MainPanelId

/** Target panel identity for `组织与智能体`. */
const ORG_PANEL_ID = 'org-chart' as MainPanelId

/** Target panel identity for Messages (`消息群聊`). */
const MESSAGES_PANEL_ID = 'comms-messages' as MainPanelId

/** Target panel identity for Projects (`项目任务`). */
const WORK_PROJECTS_PANEL_ID = 'work-projects' as MainPanelId

/** Fallback panel identity for Projects when `work-projects` is not mounted. */
const LEGACY_PROJECTS_PANEL_ID = 'projects' as MainPanelId

/** Target panel identity for Goals (`目标`). */
const GOALS_PANEL_ID = 'goals' as MainPanelId

/** Side peek kind registered by `client-ui-people` for inspecting/editing an Org agent. */
const PEOPLE_PEEK_KIND = 'people-entity'

/** Minimal duck-typed SidePeek service used to open an Org agent's profile directly. */
interface DuckSidePeekService {
  open?(target: { readonly kind: string; readonly id: string }): void
}

/** The slice of the command palette service this plugin contributes to. */
interface TeamPalette {
  registerProvider(provider: () => readonly {
    readonly id: string
    readonly title: string
    readonly section: 'commands'
    readonly keywords: readonly string[]
    onSelect(): void
  }[]): () => void
}

/** Minimal duck-typed Workspace list service used to attach new Swarm sessions to the active workspace. */
interface DuckWorkspacesService {
  readonly list?: {
    getSnapshot(): {
      readonly items: readonly {
        readonly workspaceId: string
        readonly sessionIds: readonly string[]
      }[]
    }
  }
  getSnapshot?(): {
    readonly items: readonly {
      readonly workspaceId: string
      readonly sessionIds: readonly string[]
    }[]
  }
}

/** Minimal duck-typed WorkspaceStore action face used to bind an Org Resident or adopt a specialist. */
interface DuckWorkspaceStoreActions {
  act?(action: string, input: Readonly<Record<string, unknown>>): Promise<unknown>
  load?(kind: string): Promise<void>
}

const CLIENT_PERM_RANK: Readonly<Record<'read' | 'ask' | 'write', number>> = {
  read: 1,
  ask: 2,
  write: 3,
}

const CLIENT_EXECUTION_PLUGIN = /(?:^|[-/:])(shell|subprocess|terminal|computer-use|browser-use)(?:$|-)/iu
const CLIENT_COORDINATION_PLUGIN = /(?:^|[-/:])(agent-team|agent-bus|memory|todo|goal|workspace-domain)(?:$|-)/iu

function capSpecialistPermsForAdopt(
  leadPerms: Readonly<Record<string, 'off' | 'read' | 'ask' | 'write'>> | undefined,
): Record<string, 'read' | 'ask' | 'write'> {
  if (leadPerms === undefined) return { files: 'read', web: 'read' }
  const out: Record<string, 'read' | 'ask' | 'write'> = {}
  for (const [pluginId, level] of Object.entries(leadPerms)) {
    if (level === 'off' || pluginId === 'agents') continue
    const ceiling: 'read' | 'ask' | 'write' = CLIENT_EXECUTION_PLUGIN.test(pluginId)
      ? 'ask'
      : CLIENT_COORDINATION_PLUGIN.test(pluginId)
        ? 'write'
        : 'read'
    out[pluginId] = CLIENT_PERM_RANK[level] <= CLIENT_PERM_RANK[ceiling] ? level : ceiling
  }
  return Object.keys(out).length > 0 ? out : { files: 'read', web: 'read' }
}

/** Required browser services for navigation, slots, and localized copy. */
export const inject = ['sessions', 'uiWorkspace', 'slots', 'locale', 'remote']

/**
 * Register the Team locale dictionaries, Composer `[☍ Swarm]` toggle pill, Session Header
 * team panel, unified Org + Swarm Observatory page, `orsus:launch-org-swarm`
 * launcher listener, breadcrumbs, and command palette entries.
 * @param ctx - Client Context carrying the injected navigation, locale, slot, and Session services.
 */
export function registerAgentTeamUi(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-agent-team: dictionaries')
  const t = ctx.locale.bind(NS)
  const sessions = ctx.sessions

  const orgStore = createOrgSnapshotStore(ctx, { deferPageKinds: true })
  const timeline = createSwarmTimelineController(ctx, { lazy: true })
  const harnessFleet = createHarnessFleetController(ctx)
  const swarmModes = createSwarmModeRegistry()
  const observatoryScope = createSnapshotStore<SwarmObservatoryScope>(DEFAULT_OBSERVATORY_SCOPE)
  const observatoryUi = createSnapshotStore<SwarmObservatoryUiState>(DEFAULT_OBSERVATORY_UI_STATE)
  const clusterResetRef: { current?: () => void } = {}
  const spaceScopeStore = createSwarmSpaceScopeStore(ctx, () => {
    observatoryUi.set({ selectedRunId: null })
    observatoryScope.set(DEFAULT_OBSERVATORY_SCOPE)
    timeline.resetForSpaceSwitch()
    clusterResetRef.current?.()
  })

  const open = createSnapshotStore(false)

  const leadSessionId = (sessionId: SessionId): SessionId => {
    const address = sessions.binding(sessionId)?.session.getSnapshot().subagent?.address
    return address?.parentSessionId ?? sessionId
  }

  const openSwarmPage = (): void => {
    ctx.get('layout')?.selectPanel(SWARM_PANEL_ID)
  }

  const openOrgPage = (): void => {
    ctx.get('layout')?.selectPanel(ORG_PANEL_ID)
  }

  const openOrgAgentProfile = (residentId: string): void => {
    open.set(false)
    ctx.get('layout')?.selectPanel(ORG_PANEL_ID)
    const sidePeek = (ctx as { get?: (name: string) => DuckSidePeekService | undefined }).get?.('sidePeek')
    sidePeek?.open?.({ kind: PEOPLE_PEEK_KIND, id: residentId })
  }

  const navigateSource = (sourceKind: SwarmSourceKind, sourceId: string): void => {
    open.set(false)
    switch (sourceKind) {
      case 'group':
        ctx.get('layout')?.selectPanel(MESSAGES_PANEL_ID)
        return
      case 'task': {
        const hasWorkProjects = ctx.slots.entries('main').some(entry => entry.options.key === WORK_PROJECTS_PANEL_ID)
        ctx.get('layout')?.selectPanel(hasWorkProjects ? WORK_PROJECTS_PANEL_ID : LEGACY_PROJECTS_PANEL_ID)
        return
      }
      case 'goal':
        ctx.get('layout')?.selectPanel(GOALS_PANEL_ID)
        return
      case 'session':
        ctx.get('layout')?.selectPanel(null)
        if (sourceId.length > 0) ctx.uiWorkspace.openSession(sourceId as SessionId)
        return
    }
  }

  const adoptSpecialistIntoOrg = async (detail: ClusterAgentItem): Promise<void> => {
    const orgSnapshot = orgStore.getSnapshot()
    const trimmedName = detail.name.trim().slice(0, 40).trimEnd() || 'Specialist'
    const existing = orgSnapshot.people.find(
      person => person.kind === 'agent'
        && person.status !== 'retired'
        && person.name.trim().toLowerCase() === trimmedName.toLowerCase(),
    )
    if (existing !== undefined) {
      openOrgAgentProfile(existing.id)
      return
    }
    const wsStore = (ctx as { get?: (name: string) => DuckWorkspaceStoreActions | undefined }).get?.('workspaceStore')
    if (typeof wsStore?.act !== 'function') {
      openOrgPage()
      return
    }
    const leadAgent = orgSnapshot.people.find(person => person.kind === 'agent' && person.status !== 'retired')
    const model = detail.model?.trim() || leadAgent?.model
    const perms = capSpecialistPermsForAdopt(leadAgent?.perms)
    const prompt = detail.roleTitle?.trim() || trimmedName
    const about = `[team-specialist] ${detail.roleTitle?.trim() || trimmedName}`.slice(0, 2_000)
    const rawResult = await wsStore.act('createAgent', {
      name: trimmedName,
      ...detail.roleTitle === undefined ? {} : { role: detail.roleTitle.slice(0, 80), title: detail.roleTitle.slice(0, 80) },
      about,
      prompt: prompt.slice(0, 2_000),
      ...model === undefined ? {} : { model },
      perms,
    })
    if (isRefused(rawResult)) throw new Error(refusedActionText(rawResult, t))
    await wsStore.load?.('person').catch(() => undefined)
    const resultRecord = typeof rawResult === 'object' && rawResult !== null
      ? rawResult as { readonly ok?: unknown; readonly value?: unknown }
      : undefined
    const createdId = resultRecord?.ok === true && typeof resultRecord.value === 'string' && resultRecord.value.length > 0
      ? resultRecord.value
      : undefined
    if (createdId !== undefined) {
      openOrgAgentProfile(createdId)
    } else {
      openOrgPage()
    }
  }

  const resolveActiveWorkspaceId = (): string | undefined => {
    const scopedDefault = ctx.uiWorkspace.spaceScope.getSnapshot().defaultWorkspaceId
    if (scopedDefault !== null) return scopedDefault
    const workspaces = (ctx as { get?: (name: string) => DuckWorkspacesService | undefined }).get?.('workspaces')
    const items = workspaces?.list?.getSnapshot().items ?? workspaces?.getSnapshot?.().items
    if (items === undefined || items.length === 0) return undefined
    const listSnapshot = sessions.list.getSnapshot()
    const currentId = Object.values(listSnapshot.byId)
      .find(item => (item.retainedBy.mainView ?? 0) > 0)?.id
    if (currentId !== undefined) {
      const owning = items.find(ws => ws.sessionIds.includes(currentId))
      if (owning !== undefined) return owning.workspaceId
    }
    return items[0]?.workspaceId
  }

  const blankMission = (list: ReturnType<typeof sessions.list.getSnapshot>, prefix: string): SessionId | undefined =>
    Object.values(list.byId).find((summary) => {
      const work = list.projectionsBySession[summary.id]?.values['sessionWork'] as { readonly ref?: string } | null | undefined
      return summary.blank && work?.ref?.startsWith(prefix) === true
    })?.id

  const createSwarmSession = async (options?: {
    readonly teamId?: string
    readonly agentIds?: readonly string[]
    readonly workRef?: string
  }): Promise<SessionId> => {
    const workspaceId = resolveActiveWorkspaceId()
    const location = workspaceId === undefined ? {} : { workspaceId: workspaceId as never }
    // A mission is one item of work with one Session: a mission nobody has said anything in yet is opened again.
    // One agent has its own Session in each Space, in that Space's folder.
    const space = ctx.uiWorkspace.spaceScope.getSnapshot().activeSpaceId
    const newMission = `mission:${space ?? ''}:`
    const unused = options?.workRef === undefined ? blankMission(sessions.list.getSnapshot(), newMission) : undefined
    const createdId = unused ?? (await sessions.forWork({
      kind: 'chat',
      ref: options?.workRef === undefined ? `${newMission}${randomUUID()}` : JSON.stringify([space, options.workRef]),
      ...location,
    })).sessionId
    if (options?.agentIds !== undefined && options.agentIds.length > 0) {
      swarmModes.setCrew(createdId, options.agentIds, options.teamId)
    } else if (options?.teamId !== undefined) {
      swarmModes.setCrew(createdId, [], options.teamId)
    } else {
      swarmModes.setEnabled(createdId, true)
    }
    const leadResidentId = options?.agentIds?.[0]
      ?? orgStore.getSnapshot().people.find(person => person.kind === 'agent' && person.status !== 'retired')?.id
    if (leadResidentId !== undefined) {
      const wsStore = (ctx as { get?: (name: string) => DuckWorkspaceStoreActions | undefined }).get?.('workspaceStore')
      if (typeof wsStore?.act === 'function') {
        await wsStore.act('bindSessionAgent', { sessionId: createdId, agent: leadResidentId }).catch(() => undefined)
      }
    }
    ctx.get('layout')?.selectPanel(null)
    ctx.uiWorkspace.openSession(createdId)
    return createdId
  }

  const openPageSession = (leadId: SessionId, memberId?: SessionId): void => {
    ctx.get('layout')?.selectPanel(null)
    if (memberId === undefined || memberId === leadId) {
      ctx.uiWorkspace.openSession(leadId)
      return
    }
    ctx.uiWorkspace.openSession({
      parentSessionId: leadId,
      childSessionId: memberId,
      mode: 'continuable',
    })
  }

  const cluster = createClusterPageController(ctx, {
    orgStore,
    spaceScopeStore,
    timeline,
    createSwarmSession,
    openSession: openPageSession,
    refusedText: result => refusedActionText(result, t),
    openOrgPage,
    navigateSource,
    configureAgent: openOrgAgentProfile,
    adoptAgent: adoptSpecialistIntoOrg,
  })
  clusterResetRef.current = cluster.resetForSpaceSwitch

  ctx.effect(() => orgStore.subscribe(() => {
    if (cluster.store.getSnapshot().loading) return
    const snap = orgStore.getSnapshot()
    const hasActiveWaves = (snap.groups ?? []).some(group => group.activeWave !== undefined)
      || (snap.runs?.length ?? 0) > 0
    if (hasActiveWaves) timeline.notifyLiveWaveActivity()
  }), 'client-ui-agent-team: incremental live timeline refresh')

  // Sync Swarm Mode preferences onto the Host work-session row before ordinary prompt admission so
  // the Lead receives Swarm instructions via its system prompt without altering the user's message.
  const syncedSwarmSessions = new Set<SessionId>()
  // The Host keeps Swarm Mode across a reload, so the chip must show it and turning it off must reach the Host.
  ctx.effect(() => {
    const adoptStored = (): void => {
      for (const row of orgStore.getSnapshot().workSessions) {
        if (row.status === 'closed' || row.sessionId === undefined || row.swarmMode === undefined) continue
        const sessionId = row.sessionId as SessionId
        if (swarmModes.adopt(sessionId, row.swarmMode)) syncedSwarmSessions.add(sessionId)
      }
    }
    adoptStored()
    return orgStore.subscribe(adoptStored)
  }, 'client-ui-agent-team: stored Swarm Mode')
  ctx.effect(() => ctx.on('conversation/before-send', async (sessionId, next) => {
    const mode = swarmModes.get(sessionId)
    const resolved = mode.enabled ? { sessionId, mode } : swarmModes.resolveForSend(sessionId)
    const wsStore = (ctx as { get?: (name: string) => DuckWorkspaceStoreActions | undefined }).get?.('workspaceStore')
    if (resolved !== undefined) {
      if (typeof wsStore?.act === 'function') {
        const orgSnapshot = orgStore.getSnapshot()
        if (resolveBoundLeadResidentId(orgSnapshot, sessionId) === undefined) {
          const leadResidentId = resolved.mode.selectedAgentIds[0]
            ?? orgSnapshot.people.find(person => person.kind === 'agent' && person.status !== 'retired')?.id
          if (leadResidentId !== undefined) {
            await wsStore.act('bindSessionAgent', { sessionId, agent: leadResidentId }).catch(() => undefined)
          }
        }
        await wsStore.act('setSessionSwarmMode', {
          sessionId,
          enabled: true,
          selectedAgentIds: [...resolved.mode.selectedAgentIds],
          ...resolved.mode.teamId === undefined ? {} : { teamId: resolved.mode.teamId },
        }).catch(() => undefined)
      }
      syncedSwarmSessions.add(sessionId)
      open.set(true)
    } else if (syncedSwarmSessions.delete(sessionId) && typeof wsStore?.act === 'function') {
      await wsStore.act('setSessionSwarmMode', { sessionId, enabled: false }).catch(() => undefined)
    }
    return next()
  }), 'client-ui-agent-team: swarm before-send sync')

  // Listen for `orsus:launch-org-swarm` dispatched from `组织与智能体` (`Org.tsx` / `PersonPeek`).
  ctx.effect(() => {
    if (typeof window === 'undefined') return () => undefined
    const onLaunch = (event: Event): void => {
      const detail = (event as CustomEvent<LaunchOrgSwarmDetail | undefined>).detail
      if (detail === undefined) return
      if (detail.mode === 'session') {
        void createSwarmSession({
          ...detail.teamId === undefined ? {} : { teamId: detail.teamId },
          ...detail.agentIds === undefined ? {} : { agentIds: detail.agentIds },
        }).catch((error: unknown) => {
          openSwarmPage()
          cluster.showFailure(error instanceof Error ? error.message : String(error))
        })
        return
      }
      const nextScope: SwarmObservatoryScope = {
        kind: detail.teamId !== undefined ? 'team' : 'org',
        ...detail.teamId === undefined ? {} : { teamId: detail.teamId },
        ...detail.agentIds === undefined ? {} : { agentIds: detail.agentIds },
      }
      observatoryScope.set(nextScope)
      cluster.actions.setScope(nextScope)
      openSwarmPage()
    }
    window.addEventListener(LAUNCH_ORG_SWARM_EVENT, onLaunch)
    return () => { window.removeEventListener(LAUNCH_ORG_SWARM_EVENT, onLaunch) }
  }, 'client-ui-agent-team: org swarm launcher event')

  // Listen for `orsus:open-swarm-wave` dispatched from Messages or other surfaces to focus a wave/group/run.
  ctx.effect(() => {
    if (typeof window === 'undefined') return () => undefined
    const onOpenWave = (event: Event): void => {
      const detail = (event as CustomEvent<OpenSwarmWaveDetail | undefined>).detail
      if (detail === undefined) return
      const waveScope: SwarmObservatoryScope = {
        kind: 'org',
        ...detail.waveId === undefined ? {} : { waveId: detail.waveId },
        ...detail.groupId === undefined ? {} : { groupId: detail.groupId },
        ...detail.runId === undefined ? {} : { runId: detail.runId },
      }
      observatoryScope.set(waveScope)
      cluster.actions.setScope(waveScope)
      cluster.actions.setTab(detail.waveId === undefined ? 'live' : 'map')
      const currentUi = observatoryUi.getSnapshot()
      if (currentUi.tab !== 'detail') observatoryUi.set({ ...currentUi, tab: 'detail' })
      openSwarmPage()
    }
    window.addEventListener(OPEN_SWARM_WAVE_EVENT, onOpenWave)
    return () => {
      window.removeEventListener(OPEN_SWARM_WAVE_EVENT, onOpenWave)
    }
  }, 'client-ui-agent-team: open swarm wave event')

  const composerActions: SwarmComposerChipInjected = {
    hooks: {
      swarmModes: swarmModes.store,
      org: orgStore,
    },
    setSwarmEnabled: (sessionId, enabled) => { swarmModes.setEnabled(sessionId, enabled) },
    setSwarmCrew: (sessionId, agentIds, teamId) => { swarmModes.setCrew(sessionId, agentIds, teamId) },
    toggleSwarmAgent: (sessionId, agentId) => { swarmModes.toggleAgent(sessionId, agentId) },
    openSplitPane: () => {
      open.set(true)
    },
    openOrgPage,
  }

  const actions: TeamPanelInjected = {
    hooks: { open, cluster: cluster.store },
    setOpen: (value) => { open.set(value) },
    clusterActions: cluster.actions,
    openClusterPage(leadId, tab) {
      open.set(false)
      const scope: SwarmObservatoryScope = { kind: 'session', sessionId: leadId }
      observatoryScope.set(scope)
      cluster.actions.setScope(scope)
      cluster.actions.setTab(tab)
      openSwarmPage()
    },
    openTeammate(sessionId: SessionId, childSessionId: SessionId): void {
      const parentSessionId = leadSessionId(sessionId)
      if ((sessions.retainInfo(sessionId).getSnapshot().retainedBy.mainView ?? 0) === 0) return
      if (childSessionId === parentSessionId) {
        ctx.uiWorkspace.openSession(parentSessionId)
        return
      }
      ctx.uiWorkspace.openSession({
        parentSessionId,
        childSessionId,
        mode: 'continuable',
      })
    },
  }

  const timelineActions: SwarmTimelineActions = {
    notifyLiveWaveActivity: timeline.notifyLiveWaveActivity,
    setPreset: timeline.setPreset,
    setRange: timeline.setRange,
    setPlayhead: timeline.setPlayhead,
    setPlaying: timeline.setPlaying,
    loadMore: timeline.loadMore,
    refresh: timeline.refresh,
  }

  const readOnlyFleetActions: HarnessFleetReadActions = Object.freeze({
    refresh: harnessFleet.refresh,
    loadRunDiff: harnessFleet.loadRunDiff,
  })

  const composerTrackActions: SwarmComposerTrackInjected = {
    openSession(targetSessionId: SessionId, parentSessionId?: SessionId): void {
      ctx.get('layout')?.selectPanel(null)
      if (parentSessionId !== undefined && parentSessionId !== targetSessionId) {
        ctx.uiWorkspace.openSession({
          parentSessionId,
          childSessionId: targetSessionId,
          mode: 'continuable',
        })
        return
      }
      ctx.uiWorkspace.openSession(targetSessionId)
    },
  }

  const pageActions: SwarmPageInjected = {
    hooks: {
      cluster: cluster.store,
      org: orgStore,
      scope: observatoryScope,
      ui: observatoryUi,
      spaceScope: spaceScopeStore,
      timeline: timeline.store,
      harnessFleet: harnessFleet.store,
    },
    clusterActions: cluster.actions,
    timelineActions,
    harnessFleetActions: readOnlyFleetActions,
    openOrgPage,
    setScope: (next) => {
      observatoryScope.set(next)
      cluster.actions.setScope(next)
    },
    setTab: (tab) => {
      const current = observatoryUi.getSnapshot()
      if (current.tab !== tab) observatoryUi.set({ ...current, tab })
      cluster.actions.setTab(tab)
    },
    setActiveMode: (mode) => {
      const current = observatoryUi.getSnapshot()
      if (current.activeMode !== mode) observatoryUi.set({ ...current, activeMode: mode })
      if (mode === 'harnessFleet') cluster.actions.setDetailsSection('engines')
    },
    setSelectedRunId: (runId) => {
      const current = observatoryUi.getSnapshot()
      if (current.selectedRunId !== runId) observatoryUi.set({ ...current, selectedRunId: runId })
    },
    openSession: openPageSession,
  }
  Object.freeze(pageActions)

  ctx.slots.inject(
    'conversation.input.left',
    () => ctx.slots.register({
      name: 'conversation.input.left',
      id: 'agent-team-swarm',
      order: -10,
      locale: NS,
      inject: () => composerActions,
    }, SwarmComposerChip),
  )

  ctx.slots.inject(
    'conversation.input.dock',
    () => ctx.slots.register({
      name: 'conversation.input.dock',
      id: 'agent-team-subagents-track',
      order: 15,
      locale: NS,
      inject: () => composerTrackActions,
    }, SwarmComposerTrack),
  )

  ctx.slots.inject(
    'conversation.session.header.actions',
    () => ctx.slots.register({
      name: 'conversation.session.header.actions',
      id: 'agent-team',
      order: -20,
      locale: NS,
      inject: () => actions,
    }, TeamPanel),
  )

  ctx.slots.inject(
    'main',
    () => ctx.slots.register({
      name: 'main',
      key: SWARM_PANEL_ID,
      locale: NS,
      inject: () => pageActions,
    }, kit.memberGate(name => kit.optionalService(ctx, name), SwarmPage)),
  )

  ctx.slots.inject(
    'sidebar.panellist',
    () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: SWARM_PANEL_ID,
      order: 34,
      locale: NS,
      label: () => t('nav.swarm'),
    }, SwarmSidebarIcon),
  )

  ctx.inject(['breadcrumbs'], (withCrumbs) => {
    const crumbs = kit.crumbSource(() => [
      { id: `${SWARM_PANEL_ID}:group`, label: t('nav.group') },
      { id: SWARM_PANEL_ID, label: t('nav.swarm') },
    ])
    withCrumbs.effect(() => {
      const stop = withCrumbs.locale.subscribe(() => { crumbs.refresh() })
      const withdraw = withCrumbs.breadcrumbs.register(SWARM_PANEL_ID, crumbs)
      return () => { stop(); withdraw() }
    }, 'client-ui-agent-team: breadcrumbs')
  })

  ctx.inject(['commandPalette'], (scope) => {
    const palette = scope.get('commandPalette') as TeamPalette
    scope.effect(() => palette.registerProvider(() => [
      {
        id: 'command:agent-team',
        title: t('trigger'),
        section: 'commands',
        keywords: ['team', 'agents', 'teammates', 'swarm'],
        onSelect: () => { open.set(true) },
      },
      {
        id: 'command:swarm-observatory',
        title: t('palette.observatory'),
        section: 'commands',
        keywords: ['swarm', 'multi-agent', 'orchestration', 'workbench', 'waves'],
        onSelect: () => { openSwarmPage() },
      },
      {
        id: 'command:harness-fleet',
        title: t('harness.paletteOpen'),
        section: 'commands',
        keywords: ['harness', 'fleet', 'worktree', 'claude', 'codex', 'acp', 'fanout'],
        onSelect: () => {
          const current = observatoryUi.getSnapshot()
          observatoryUi.set({ ...current, activeMode: 'harnessFleet' })
          cluster.actions.setDetailsSection('engines')
          openSwarmPage()
        },
      },
    ]), 'client-ui-agent-team: palette entry')
  })
}
