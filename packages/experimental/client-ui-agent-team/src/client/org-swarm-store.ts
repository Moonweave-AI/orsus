/** Unified browser store bridging live `workspaceStore` Org entities with per-session Swarm mode and Observatory scope. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/dsh-client-store'
import { lab } from '@moonweaveai/dsh-client-ui-primitives'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import type { WorkspaceState } from '@moonweaveai/dsh-experimental-client-workspace-store/client'

/** Window custom event dispatched by `Org.tsx` / `PersonPeek` to launch or inspect a Swarm for Org members. */
export const LAUNCH_ORG_SWARM_EVENT = 'dsh:launch-org-swarm'

/** Window custom event dispatched by Messages or other surfaces to focus a wave, group, or run in Swarm Observatory. */
export const OPEN_SWARM_WAVE_EVENT = 'dsh:open-swarm-wave'

/** Payload carried by {@link LAUNCH_ORG_SWARM_EVENT}. */
export interface LaunchOrgSwarmDetail {
  /** Whether to start a live Swarm Work Session or focus the Swarm Observatory. */
  readonly mode: 'session' | 'observatory'
  /** Optional Org Team id to scope the session crew or Observatory filter. */
  readonly teamId?: string
  /** Optional canonical Org Resident agent ids to pre-select. */
  readonly agentIds?: readonly string[]
}

/** Payload carried by {@link OPEN_SWARM_WAVE_EVENT}. */
export interface OpenSwarmWaveDetail {
  /** Optional collaboration wave identifier to focus. */
  readonly waveId?: string
  /** Optional Messages group identifier to focus. */
  readonly groupId?: string
  /** Optional task or goal run identifier to focus. */
  readonly runId?: string
}

/** Reactive focus target bridging {@link OPEN_SWARM_WAVE_EVENT} from `mount.ts` into `SwarmWorkbench`. */
export const swarmWaveFocusStore: SnapshotStore<OpenSwarmWaveDetail | null> = createSnapshotStore<OpenSwarmWaveDetail | null>(null)

/** One Inbox item an Org agent is currently waiting on. */
export interface OrgWaitingItem {
  readonly id: string
  readonly title: string
  readonly at: number
}

/** One standing duty configured on an Org agent. */
export interface OrgDutyRecord {
  readonly id: string
  readonly text: string
  readonly cadence: string
  readonly on: boolean
}

/** Canonical `person` entity projected from `workspaceStore`. */
export interface OrgPersonRecord {
  readonly id: string
  readonly kind: 'human' | 'agent'
  readonly name: string
  readonly status: 'active' | 'invited' | 'retired'
  readonly avatar?: string
  readonly title?: string
  readonly about?: string
  readonly roleId?: string
  readonly model?: string
  readonly state?: 'working' | 'thinking' | 'waiting' | 'blocked' | 'online' | 'idle' | 'none'
  readonly paused?: boolean
  readonly waiting?: readonly OrgWaitingItem[]
  readonly perms?: Readonly<Record<string, 'off' | 'read' | 'ask' | 'write'>>
  readonly duties?: readonly OrgDutyRecord[]
}

/** Canonical `team` entity projected from `workspaceStore`. */
export interface OrgTeamRecord {
  readonly id: string
  readonly name: string
  readonly purpose: string
  readonly owner?: string
  readonly parent?: string
}

/** Canonical `role` entity projected from `workspaceStore`. */
export interface OrgRoleRecord {
  readonly id: string
  readonly name: string
  readonly team: string
  readonly desc: string
  readonly holder?: string
}

/** Optional work-session entity read from `workspaceStore` when present. */
export interface OrgWorkSessionRecord {
  readonly id: string
  readonly title?: string
  readonly sessionId?: string
  readonly agent?: string
  readonly agentId?: string
  readonly status?: string
}

/** One collaboration step inside a Messages group wave (either an agent or a human gate). */
export interface OrgGroupWaveStepRecord {
  readonly id?: string
  readonly stepId?: string
  readonly assigneeId?: string
  readonly assigneeName?: string
  readonly assigneeKind?: 'agent' | 'human'
  readonly actorId?: string
  readonly actorName?: string
  readonly agentId?: string
  readonly agentName?: string
  readonly actorKind?: 'agent' | 'human'
  readonly label?: string
  readonly title?: string
  readonly objective?: string
  readonly summary?: string
  readonly status?: string
  readonly startedAt?: number
  readonly startMs?: number
  readonly endedAt?: number
  readonly endMs?: number
  readonly durationMs?: number
  readonly humanPrompt?: string
  readonly prompt?: string
  readonly kind?: 'orchestrator' | 'worker' | 'tool' | 'handoff' | 'synthesis'
  readonly tokenIn?: number
  readonly tokenOut?: number
}

/** Live or recent multi-actor collaboration wave attached to a Messages group. */
export interface OrgGroupActiveWave {
  readonly id?: string
  readonly waveId?: string
  readonly label?: string
  readonly title?: string
  readonly summary?: string
  readonly status?: string
  readonly lead?: string
  readonly startedAt?: number
  readonly endedAt?: number
  readonly updatedAt?: number
  readonly steps?: readonly OrgGroupWaveStepRecord[]
}

/** Live per-actor activity item projected on a Messages group. */
export interface OrgGroupLiveActivityRecord {
  readonly id?: string
  readonly actorId?: string
  readonly agentId?: string
  readonly agent?: string
  readonly agentName?: string
  readonly actorName?: string
  readonly actorKind?: 'agent' | 'human'
  readonly phase?: string
  readonly stepTitle?: string
  readonly currentToolLabel?: string
  readonly label?: string
  readonly summary?: string
  readonly status?: string
  readonly startedAt?: number
  readonly updatedAt?: number
  readonly waveId?: string
  readonly stepId?: string
  readonly humanPrompt?: string
}

/** Cross-actor handoff edge recorded on a Messages group. */
export interface OrgGroupHandoffRecord {
  readonly id?: string
  readonly threadId?: string
  readonly from: string
  readonly to: string
  readonly state?: string
  readonly hops?: number
  readonly objective?: string
  readonly summary?: string
  readonly timestamp?: number
}

/** Canonical `group` entity projected from `workspaceStore` for cross-surface Messages waves. */
export interface OrgGroupWaveRecord {
  readonly id: string
  readonly name: string
  readonly kind?: string
  readonly members?: readonly string[]
  readonly lead?: string
  readonly activeWave?: OrgGroupActiveWave
  readonly liveActivities?: readonly OrgGroupLiveActivityRecord[]
  readonly handoffs?: readonly OrgGroupHandoffRecord[]
  readonly typingAgents?: readonly string[]
}

/** Canonical `run` entity projected from `workspaceStore` for task and goal runs. */
export interface OrgRunRecord {
  readonly id: string
  readonly title: string
  readonly agent: string
  readonly status: string
  readonly task?: string
  readonly project?: string
  readonly goal?: string
  readonly session?: string
  readonly startedAt?: number
  readonly endedAt?: number
}

/** Canonical `goal` entity projected from `workspaceStore`. */
export interface OrgGoalRecord {
  readonly id: string
  readonly title: string
  readonly owner?: string | null
  readonly status?: string
  readonly state?: string
  readonly projects?: readonly string[]
}

/** Live snapshot of the workspace's canonical Org and cross-surface entities. */
export interface OrgSnapshot {
  readonly people: readonly OrgPersonRecord[]
  readonly teams: readonly OrgTeamRecord[]
  readonly roles: readonly OrgRoleRecord[]
  readonly workSessions: readonly OrgWorkSessionRecord[]
  readonly groups?: readonly OrgGroupWaveRecord[]
  readonly runs?: readonly OrgRunRecord[]
  readonly goals?: readonly OrgGoalRecord[]
  readonly connected: boolean
}

/** Per-session composer Swarm Mode configuration. */
export interface SwarmSessionMode {
  readonly enabled: boolean
  /** Empty means Auto Org Crew; non-empty restricts delegation hints to these Org agent ids. */
  readonly selectedAgentIds: readonly string[]
  /** Optional Org Team filter associated with this session's Swarm crew. */
  readonly teamId?: string
}

/** Shared Observatory scope filter driven by the page switcher or cross-surface launchers. */
export interface SwarmObservatoryScope {
  readonly kind: 'org' | 'team' | 'session'
  readonly teamId?: string
  readonly sessionId?: SessionId
  readonly agentIds?: readonly string[]
  readonly waveId?: string
  readonly groupId?: string
  readonly runId?: string
}

/** Empty baseline Org snapshot before `workspaceStore` connects. */
export const EMPTY_ORG_SNAPSHOT: OrgSnapshot = Object.freeze({
  people: [],
  teams: [],
  roles: [],
  workSessions: [],
  groups: [],
  runs: [],
  goals: [],
  connected: false,
})

/** Default disabled Swarm Mode configuration for a Session. */
export const DEFAULT_SWARM_SESSION_MODE: SwarmSessionMode = Object.freeze({
  enabled: false,
  selectedAgentIds: [],
})

/** Default Observatory scope showing the unified Org Overview. */
export const DEFAULT_OBSERVATORY_SCOPE: SwarmObservatoryScope = Object.freeze({
  kind: 'org',
})

/** Minimal duck-typed slice of `workspaceStore` read dynamically without hard `inject`. */
interface DuckWorkspaceStore {
  getSnapshot(): WorkspaceState
  subscribe(listener: () => void): () => void
  load?(kind: string): Promise<void>
}

function asArray(items: readonly unknown[] | undefined): readonly unknown[] {
  return Array.isArray(items) ? items : []
}

function snapshotFromWorkspaceState(state: WorkspaceState): OrgSnapshot {
  const kinds = state.kinds as Readonly<Record<string, { readonly items?: readonly unknown[] } | undefined>>
  const people = asArray(kinds['person']?.items) as readonly OrgPersonRecord[]
  lab.syncAgentLooks(people)
  return {
    people,
    teams: asArray(kinds['team']?.items) as readonly OrgTeamRecord[],
    roles: asArray(kinds['role']?.items) as readonly OrgRoleRecord[],
    workSessions: asArray(kinds['session']?.items) as readonly OrgWorkSessionRecord[],
    groups: asArray(kinds['group']?.items) as readonly OrgGroupWaveRecord[],
    runs: asArray(kinds['run']?.items) as readonly OrgRunRecord[],
    goals: asArray(kinds['goal']?.items) as readonly OrgGoalRecord[],
    connected: true,
  }
}

/**
 * Create a reactive Org snapshot store that automatically connects to `ctx.workspaceStore`
 * whenever it is mounted, without adding a hard static dependency on `workspaceStore`.
 * @param ctx - Client Cordis context.
 * @returns reactive {@link SnapshotStore} of live Org entities.
 */
export function createOrgSnapshotStore(ctx: ClientContext): SnapshotStore<OrgSnapshot> {
  const orgStore = createSnapshotStore<OrgSnapshot>(EMPTY_ORG_SNAPSHOT)

  ctx.inject(['workspaceStore' as never], (scope) => {
    const ws = (scope as { get?: (name: string) => DuckWorkspaceStore | undefined }).get?.('workspaceStore')
    if (ws === undefined || typeof ws.getSnapshot !== 'function' || typeof ws.subscribe !== 'function') return

    const sync = (): void => {
      orgStore.set(snapshotFromWorkspaceState(ws.getSnapshot()))
    }
    scope.effect(() => {
      sync()
      if (typeof ws.load === 'function') {
        void ws.load('person').catch(() => undefined)
        void ws.load('team').catch(() => undefined)
        void ws.load('role').catch(() => undefined)
        void ws.load('session').catch(() => undefined)
        void ws.load('group').catch(() => undefined)
        void ws.load('run').catch(() => undefined)
        void ws.load('goal').catch(() => undefined)
      }
      const unsub = ws.subscribe(sync)
      return () => {
        unsub()
        orgStore.set(EMPTY_ORG_SNAPSHOT)
      }
    }, 'client-ui-agent-team: workspaceStore bridge')
  })

  return orgStore
}

/**
 * Reactive registry tracking per-session composer Swarm Mode toggles and selected Org crew.
 */
export interface SwarmModeRegistry {
  /** Observable map from SessionId to its Swarm Mode state. */
  readonly store: SnapshotStore<Readonly<Record<string, SwarmSessionMode>>>
  /** Read one session's current Swarm Mode configuration. */
  get(sessionId: SessionId): SwarmSessionMode
  /** Enable or disable Swarm Mode for a session. */
  setEnabled(sessionId: SessionId, enabled: boolean): void
  /** Set selected Org agent ids (empty = Auto Org Crew) and optional team id. */
  setCrew(sessionId: SessionId, agentIds: readonly string[], teamId?: string): void
  /** Toggle one Org agent id in or out of the session's selected crew. */
  toggleAgent(sessionId: SessionId, agentId: string): void
  /** Record which blank session most recently enabled Swarm Mode for blank-send routing. */
  setActiveBlankSession(sessionId: SessionId | null): void
  /** Resolve the active Swarm Mode for an incoming composer send (handling blank sessions). */
  resolveForSend(sessionId: SessionId | null): { readonly sessionId: SessionId; readonly mode: SwarmSessionMode } | undefined
}

/**
 * Construct a per-session Swarm Mode registry.
 * @returns {@link SwarmModeRegistry} bound to an observable snapshot store.
 */
export function createSwarmModeRegistry(): SwarmModeRegistry {
  const store = createSnapshotStore<Readonly<Record<string, SwarmSessionMode>>>({})
  let activeBlankSession: SessionId | null = null

  const get = (sessionId: SessionId): SwarmSessionMode =>
    store.getSnapshot()[sessionId] ?? DEFAULT_SWARM_SESSION_MODE

  const update = (sessionId: SessionId, next: SwarmSessionMode): void => {
    store.set({ ...store.getSnapshot(), [sessionId]: next })
  }

  return {
    store,
    get,
    setEnabled(sessionId, enabled) {
      const current = get(sessionId)
      update(sessionId, { ...current, enabled })
      if (enabled) activeBlankSession = sessionId
      else if (activeBlankSession === sessionId) activeBlankSession = null
    },
    setCrew(sessionId, agentIds, teamId) {
      const current = get(sessionId)
      update(sessionId, {
        ...current,
        enabled: true,
        selectedAgentIds: [...new Set(agentIds)],
        ...teamId === undefined ? {} : { teamId },
      })
      activeBlankSession = sessionId
    },
    toggleAgent(sessionId, agentId) {
      const current = get(sessionId)
      const exists = current.selectedAgentIds.includes(agentId)
      const nextIds = exists
        ? current.selectedAgentIds.filter(id => id !== agentId)
        : [...current.selectedAgentIds, agentId]
      update(sessionId, {
        ...current,
        enabled: true,
        selectedAgentIds: nextIds,
      })
      activeBlankSession = sessionId
    },
    setActiveBlankSession(sessionId) {
      activeBlankSession = sessionId
    },
    resolveForSend(sessionId) {
      if (sessionId !== null) {
        const direct = get(sessionId)
        if (direct.enabled) return { sessionId, mode: direct }
        return undefined
      }
      if (activeBlankSession !== null) {
        const blankMode = get(activeBlankSession)
        if (blankMode.enabled) return { sessionId: activeBlankSession, mode: blankMode }
      }
      return undefined
    },
  }
}

/**
 * Resolve the Org Resident id currently bound to one Session from `org.workSessions`, if any.
 * @param org - live Org snapshot containing `workSessions`.
 * @param sessionId - active Session id.
 * @returns bound Org Resident id, or undefined when unbound.
 */
export function resolveBoundLeadResidentId(org: OrgSnapshot, sessionId: SessionId): string | undefined {
  for (const row of org.workSessions) {
    if (row.status === 'closed') continue
    if (row.sessionId !== sessionId && row.id !== sessionId) continue
    const bound = (row.agent ?? row.agentId)?.trim()
    if (bound !== undefined && bound.length > 0) return bound
  }
  return undefined
}

/**
 * Format an orchestration directive prefix when sending a user message with Swarm Mode enabled.
 * Excludes the Lead Session's own Org Resident id so the coordinator never delegates to itself.
 * @param userText - raw prompt entered in the composer.
 * @param mode - active Swarm Mode configuration for the session.
 * @param org - live Org snapshot used to resolve selected agent display names and roles.
 * @param leadResidentId - optional Org Resident id bound to the current Lead Session, excluded from the worker roster.
 * @returns augmented prompt instructing the Lead to coordinate the real Org agents via Swarm tools.
 */
export function buildSwarmPromptDirective(
  userText: string,
  mode: SwarmSessionMode,
  org: OrgSnapshot,
  leadResidentId?: string,
): string {
  const activeAgents = org.people.filter(
    person => person.kind === 'agent'
      && person.status !== 'retired'
      && (leadResidentId === undefined || person.id !== leadResidentId),
  )
  const roleById = new Map(org.roles.map(role => [role.id, role]))
  const chosen = mode.selectedAgentIds.length > 0
    ? activeAgents.filter(agent => mode.selectedAgentIds.includes(agent.id))
    : mode.teamId !== undefined
      ? activeAgents.filter(agent => roleById.get(agent.roleId ?? '')?.team === mode.teamId)
      : activeAgents

  const crewEntries = chosen.map((agent) => {
    const role = roleById.get(agent.roleId ?? '')
    return `${agent.name} (resident_id="${agent.id}"${role !== undefined ? `, role="${role.name}"` : ''})`
  })
  const crewLine = crewEntries.length > 0 ? crewEntries.join(', ') : 'Specialized Workers'

  const delegationRule = chosen.length > 0
    ? 'Delegate directly to the listed OTHER Org Resident agents by passing their resident_id and display_name, or spawn distinct specialized workers. Never spawn yourself or reuse your own resident_id/display_name.'
    : 'Spawn distinct specialized worker teammates with concise role names (never spawn yourself or reuse your own resident_id/display_name).'

  return `[Swarm Mode · Crew: ${crewLine}]\nCoordinate this request as a multi-agent swarm using dispatch_swarm_wave, handoff_teammate, and record_team_insight. ${delegationRule}\n\n${userText}`
}
