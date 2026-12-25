/** Unified browser store bridging live `workspaceStore` Org entities with per-session Swarm mode and Observatory scope. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { createSnapshotStore, type ObservableSnapshot, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type {} from '@moonweaveai/orsus-client-ui-space/client'
import type { WorkspaceSpaceScope } from '@moonweaveai/orsus-client-ui-workspace/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { WorkspaceState } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { sameSet } from '@moonweaveai/orsus-util-values'

/** Window custom event dispatched by `Org.tsx` / `PersonPeek` to launch or inspect a Swarm for Org members. */
export const LAUNCH_ORG_SWARM_EVENT = 'orsus:launch-org-swarm'

/** Window custom event dispatched by Messages or other surfaces to focus a wave, group, or run in Swarm Observatory. */
export const OPEN_SWARM_WAVE_EVENT = 'orsus:open-swarm-wave'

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
  /** The signed-in member of this window. */
  readonly self?: boolean
  /** Space membership role of a human; `guest` may only read. */
  readonly spaceRole?: string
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
  /** True for the team designated by the Space's default-team record. */
  readonly isDefault?: boolean
  /** Client locale key projected for a default team with a provisioning name. */
  readonly nameKey?: 'team.default'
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
  /** Swarm Mode the Host stores for this Session. */
  readonly swarmMode?: { readonly enabled: boolean; readonly selectedAgentIds?: readonly string[]; readonly teamId?: string }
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

/** Result summary recorded when an agent run finishes. */
export interface OrgRunResultRecord {
  readonly endedAt: number
  readonly summary?: string
  readonly files?: readonly { readonly path: string; readonly added?: number; readonly deleted?: number }[]
  readonly filesTotal?: number
  readonly tests?: {
    readonly passed: number
    readonly failed: number
    readonly skipped: number
    readonly command?: string
  }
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
  readonly result?: OrgRunResultRecord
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

/** Canonical `task` entity fields the cluster queue reads. */
export interface OrgTaskRecord {
  readonly id: string
  readonly title: string
  readonly status: string
  readonly prio?: number
  readonly assignee?: string | null
  readonly project?: string
  readonly due?: number | null
  readonly desc?: string
  readonly sessionId?: string
  readonly blocked?: boolean
  readonly blockedBy?: readonly string[]
  readonly trashed?: boolean
  readonly archived?: boolean
  /** Hand-made place in the queue, lowest first. */
  readonly queueRank?: number
}

/** Canonical `block` entity fields the cluster page reads: agent runs planned on the calendar. */
export interface OrgPlannedBlockRecord {
  readonly id: string
  readonly title: string
  readonly day: number
  readonly from: number
  readonly to: number
  readonly who: string | null
  readonly kind: string
  readonly state?: string
  readonly run?: string
}

/** Canonical `project` entity fields the cluster queue reads. */
export interface OrgProjectRecord {
  readonly id: string
  readonly name?: string
  readonly hue?: string
  readonly status: string
  readonly lead?: string | null
  readonly description?: string
}

/** Canonical `inbox` entity fields projected from `workspaceStore` while the cluster page is visible. */
export interface OrgInboxQuestionOption {
  readonly label: string
  readonly description?: string
}

/** One question inside an `inbox` entity. */
export interface OrgInboxQuestion {
  readonly id: string
  readonly question: string
  readonly header?: string
  readonly detail?: string
  readonly options?: readonly OrgInboxQuestionOption[]
  readonly multiSelect?: boolean
}

/** Open or settled `inbox` entity read on the cluster page. */
export interface OrgInboxRecord {
  readonly id: string
  readonly kind: 'approval' | 'question' | 'decision' | 'review' | 'mention' | 'failure' | 'info'
  readonly agent?: string
  readonly title: string
  readonly consequence?: string
  readonly body?: string
  readonly status: 'open' | 'allowed' | 'denied' | 'resolved' | 'withdrawn'
  readonly at?: number
  readonly risk?: { readonly level: string; readonly note?: string }
  readonly questions?: readonly OrgInboxQuestion[]
  readonly task?: string
  readonly project?: string
  readonly toolCall?: { readonly toolName?: string; readonly sessionId?: string }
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
  readonly tasks?: readonly OrgTaskRecord[]
  readonly blocks?: readonly OrgPlannedBlockRecord[]
  readonly projects?: readonly OrgProjectRecord[]
  readonly inbox?: readonly OrgInboxRecord[]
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

/** Active Space isolation context consumed by Swarm Observatory to filter runs and workspaces. */
export interface SwarmSpaceScope {
  /** Active Space identifier, or null when Space isolation is inactive. */
  readonly activeSpaceId: string | null
  /** Display name of the active Space, when the settings page publishes it. */
  readonly name?: string | undefined
  /** Session IDs explicitly bound to the active Space. */
  readonly boundSessionIds: ReadonlySet<SessionId>
  /** Session IDs explicitly bound to other Spaces (strictly hidden). */
  readonly foreignSessionIds: ReadonlySet<SessionId>
  /** Directory paths of Workspaces mounted to the active Space. */
  readonly allowedWorkspacePaths: readonly string[]
  /** Directory paths of Workspaces mounted to other Spaces. */
  readonly foreignWorkspacePaths: readonly string[]
}

/** Unscoped baseline Space context when no Space service is active. */
export const EMPTY_SWARM_SPACE_SCOPE: SwarmSpaceScope = Object.freeze({
  activeSpaceId: null,
  boundSessionIds: new Set<SessionId>(),
  foreignSessionIds: new Set<SessionId>(),
  allowedWorkspacePaths: [],
  foreignWorkspacePaths: [],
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

const VOLATILE_SWARM_KEYS = new Set<string>([
  'partialText',
  'updatedAt',
  'messages',
  'lastMessageAt',
  'unreadCount',
])

const LIVE_REFRESH_COALESCE_MS = 1_000

const valueFingerprintCache = new WeakMap<object, string>()
const snapshotFingerprintCache = new WeakMap<OrgSnapshot, string>()
const structuralFingerprintCache = new WeakMap<OrgSnapshot, string>()

function fingerprintValue(value: unknown): string {
  if (value === null) return 'n'
  if (value === undefined) return 'u'
  if (typeof value === 'string') return `s:${value.length}:${value}`
  if (typeof value === 'number') return `d:${String(value)}`
  if (typeof value === 'boolean') return value ? 'b:1' : 'b:0'
  if (typeof value !== 'object') return ''
  const target = value
  const cached = valueFingerprintCache.get(target)
  if (cached !== undefined) return cached
  let out: string
  if (Array.isArray(target)) {
    const parts = new Array<string>(target.length)
    for (let i = 0; i < target.length; i += 1) {
      parts[i] = fingerprintValue(target[i])
    }
    out = `[${parts.join(',')}]`
  } else {
    const record = target as Readonly<Record<string, unknown>>
    const keys = Object.keys(record).sort()
    const parts: string[] = []
    for (const key of keys) {
      if (VOLATILE_SWARM_KEYS.has(key)) continue
      const entry = record[key]
      if (entry === undefined) continue
      parts.push(`${key}=${fingerprintValue(entry)}`)
    }
    out = `{${parts.join(';')}}`
  }
  valueFingerprintCache.set(target, out)
  return out
}

function sameFingerprintedList(left: readonly unknown[], right: readonly unknown[]): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  return fingerprintValue(left) === fingerprintValue(right)
}

function orgSnapshotFingerprint(snapshot: OrgSnapshot): string {
  const cached = snapshotFingerprintCache.get(snapshot)
  if (cached !== undefined) return cached
  const fp = [
    snapshot.connected ? '1' : '0',
    fingerprintValue(snapshot.people),
    fingerprintValue(snapshot.teams),
    fingerprintValue(snapshot.roles),
    fingerprintValue(snapshot.workSessions),
    fingerprintValue(snapshot.groups ?? []),
    fingerprintValue(snapshot.runs ?? []),
    fingerprintValue(snapshot.goals ?? []),
    fingerprintValue(snapshot.tasks ?? []),
    fingerprintValue(snapshot.blocks ?? []),
    fingerprintValue(snapshot.projects ?? []),
    fingerprintValue(snapshot.inbox ?? []),
  ].join('|')
  snapshotFingerprintCache.set(snapshot, fp)
  return fp
}

/**
 * Revision- and fingerprint-cached equality check for {@link OrgSnapshot} ignoring volatile streaming fields
 * (`partialText`, `updatedAt`, and Messages-only chat fields) so 8Hz token streaming never
 * triggers redundant Swarm Observatory re-renders or deep tree walks on unchanged slices.
 * @param prev - previously published Org snapshot.
 * @param next - newly projected Org snapshot.
 * @returns `true` when Swarm-relevant data has an identical fingerprint.
 */
export function sameOrgSnapshot(prev: OrgSnapshot, next: OrgSnapshot): boolean {
  if (prev === next) return true
  if (prev.connected !== next.connected) return false
  if (
    prev.people === next.people
    && prev.teams === next.teams
    && prev.roles === next.roles
    && prev.workSessions === next.workSessions
    && (prev.groups ?? []) === (next.groups ?? [])
    && (prev.runs ?? []) === (next.runs ?? [])
    && (prev.goals ?? []) === (next.goals ?? [])
    && (prev.tasks ?? []) === (next.tasks ?? [])
    && (prev.blocks ?? []) === (next.blocks ?? [])
    && (prev.projects ?? []) === (next.projects ?? [])
    && (prev.inbox ?? []) === (next.inbox ?? [])
  ) {
    return true
  }
  return orgSnapshotFingerprint(prev) === orgSnapshotFingerprint(next)
}

function groupStructureSignature(groups: readonly OrgGroupWaveRecord[] | undefined): string {
  if (groups === undefined || groups.length === 0) return ''
  return groups.map((group) => {
    const wave = group.activeWave
    const waveSig = wave === undefined
      ? ''
      : `${wave.waveId ?? wave.id ?? ''}:${wave.status ?? ''}:${(wave.steps ?? []).map(step =>
        `${step.stepId ?? step.id ?? ''}:${step.status ?? ''}`).join(',')}`
    const actSig = (group.liveActivities ?? []).map(act =>
      `${act.actorId ?? act.agentId ?? act.agent ?? ''}:${act.status ?? ''}:${act.waveId ?? ''}:${act.stepId ?? act.id ?? ''}`).join(',')
    const hoSig = String(group.handoffs?.length ?? 0)
    return `${group.id}|${group.name}|${waveSig}|${actSig}|${hoSig}`
  }).join(';')
}

function structuralOrgFingerprint(snapshot: OrgSnapshot): string {
  const cached = structuralFingerprintCache.get(snapshot)
  if (cached !== undefined) return cached
  const fp = [
    snapshot.connected ? '1' : '0',
    fingerprintValue(snapshot.people),
    fingerprintValue(snapshot.teams),
    fingerprintValue(snapshot.roles),
    fingerprintValue(snapshot.workSessions),
    fingerprintValue(snapshot.runs ?? []),
    fingerprintValue(snapshot.goals ?? []),
    fingerprintValue(snapshot.tasks),
    fingerprintValue(snapshot.blocks),
    fingerprintValue(snapshot.projects),
    fingerprintValue(snapshot.inbox),
    groupStructureSignature(snapshot.groups),
  ].join('|')
  structuralFingerprintCache.set(snapshot, fp)
  return fp
}

function isStructuralOrgChange(prev: OrgSnapshot, next: OrgSnapshot): boolean {
  if (prev.connected !== next.connected) return true
  if (!sameFingerprintedList(prev.people, next.people)) return true
  if (!sameFingerprintedList(prev.teams, next.teams)) return true
  if (!sameFingerprintedList(prev.roles, next.roles)) return true
  if (!sameFingerprintedList(prev.workSessions, next.workSessions)) return true
  if (!sameFingerprintedList(prev.runs ?? [], next.runs ?? [])) return true
  if (!sameFingerprintedList(prev.goals ?? [], next.goals ?? [])) return true
  return structuralOrgFingerprint(prev) !== structuralOrgFingerprint(next)
}

function stripVolatileGroup(group: OrgGroupWaveRecord): OrgGroupWaveRecord {
  const activeWave = group.activeWave === undefined
    ? undefined
    : (() => {
      const { updatedAt: _dropWaveUpdatedAt, ...restWave } = group.activeWave
      return restWave
    })()
  const liveActivities = group.liveActivities?.map((act): OrgGroupLiveActivityRecord => {
    const clean: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(act)) {
      if (key === 'partialText' || key === 'updatedAt') continue
      clean[key] = value
    }
    return clean
  })
  return {
    id: group.id,
    name: group.name,
    ...group.kind === undefined ? {} : { kind: group.kind },
    ...group.members === undefined ? {} : { members: group.members },
    ...group.lead === undefined ? {} : { lead: group.lead },
    ...activeWave === undefined ? {} : { activeWave },
    ...liveActivities === undefined ? {} : { liveActivities },
    ...group.handoffs === undefined ? {} : { handoffs: group.handoffs },
    ...group.typingAgents === undefined ? {} : { typingAgents: group.typingAgents },
  }
}

function asArray(items: readonly unknown[] | undefined): readonly unknown[] {
  return Array.isArray(items) ? items : []
}

function snapshotFromWorkspaceState(state: WorkspaceState): OrgSnapshot {
  const kinds = state.kinds as Readonly<Record<string, { readonly items?: readonly unknown[] } | undefined>>
  const people = asArray(kinds['person']?.items) as readonly OrgPersonRecord[]
  const rawGroups = asArray(kinds['group']?.items) as readonly OrgGroupWaveRecord[]
  return {
    people,
    teams: asArray(kinds['team']?.items) as readonly OrgTeamRecord[],
    roles: asArray(kinds['role']?.items) as readonly OrgRoleRecord[],
    workSessions: asArray(kinds['session']?.items) as readonly OrgWorkSessionRecord[],
    groups: rawGroups.map(stripVolatileGroup),
    runs: asArray(kinds['run']?.items) as readonly OrgRunRecord[],
    goals: asArray(kinds['goal']?.items) as readonly OrgGoalRecord[],
    tasks: asArray(kinds['task']?.items) as readonly OrgTaskRecord[],
    blocks: asArray(kinds['block']?.items) as readonly OrgPlannedBlockRecord[],
    projects: asArray(kinds['project']?.items) as readonly OrgProjectRecord[],
    inbox: asArray(kinds['inbox']?.items) as readonly OrgInboxRecord[],
    connected: state.link !== 'closed' && state.link !== 'reconnecting',
  }
}

/**
 * Supply localized organization team names to the Swarm view model.
 * @param org - workspace snapshot.
 * @param defaultTeamLabel - translated label for the Host's team display key.
 * @returns the view snapshot, with localized names where the Host supplied a key.
 */
export function withLocalizedTeamNames(org: OrgSnapshot, defaultTeamLabel: string): OrgSnapshot {
  if (!org.teams.some(team => team.nameKey !== undefined)) return org
  return {
    ...org,
    teams: org.teams.map(team => team.nameKey === undefined ? team : { ...team, name: defaultTeamLabel }),
  }
}

/** Options configuring eager vs visibility-gated kind loading in {@link createOrgSnapshotStore}. */
export interface OrgSnapshotStoreOptions {
  /** Defer loading page-only kinds (`run`, `task`, `inbox`, `group`, `goal`, `project`) until the cluster page is visible. */
  readonly deferPageKinds?: boolean
}

const orgStoreFlushers = new WeakMap<SnapshotStore<OrgSnapshot>, () => void>()

/**
 * Flush any coalesced `workspaceStore` update into {@link store} synchronously.
 * @param store - Org snapshot store created by {@link createOrgSnapshotStore}.
 */
export function flushOrgSnapshotStore(store: SnapshotStore<OrgSnapshot>): void {
  orgStoreFlushers.get(store)?.()
}

/**
 * Create a reactive Org snapshot store that automatically connects to `ctx.workspaceStore`
 * whenever it is mounted, without adding a hard static dependency on `workspaceStore`.
 * Volatile streaming fields (`partialText`, `updatedAt`) are stripped before deep equality gating,
 * and non-structural live updates are coalesced to at most 1 Hz.
 * @param ctx - Client Cordis context.
 * @param options - Optional loading behavior overrides.
 * @returns reactive {@link SnapshotStore} of live Org entities.
 */
export function createOrgSnapshotStore(
  ctx: ClientContext,
  options?: OrgSnapshotStoreOptions,
): SnapshotStore<OrgSnapshot> {
  const orgStore = createSnapshotStore<OrgSnapshot>(EMPTY_ORG_SNAPSHOT)

  ctx.inject(['workspaceStore' as never], (scope) => {
    const ws = (scope as { get?: (name: string) => DuckWorkspaceStore | undefined }).get?.('workspaceStore')
    if (ws === undefined || typeof ws.getSnapshot !== 'function' || typeof ws.subscribe !== 'function') return

    let lastPeopleRef: readonly OrgPersonRecord[] | undefined
    let lastEmitAt = 0
    let pendingTimer: ReturnType<typeof setTimeout> | undefined

    const clearPendingTimer = (): void => {
      if (pendingTimer !== undefined) {
        clearTimeout(pendingTimer)
        pendingTimer = undefined
      }
    }

    const commit = (next: OrgSnapshot): void => {
      clearPendingTimer()
      if (next.people !== lastPeopleRef) {
        lastPeopleRef = next.people
        kit.syncAgentLooks(next.people)
      }
      lastEmitAt = Date.now()
      orgStore.set(next)
    }

    const sync = (immediate = false): void => {
      const next = snapshotFromWorkspaceState(ws.getSnapshot())
      const prev = orgStore.getSnapshot()
      if (sameOrgSnapshot(prev, next)) return
      if (immediate || isStructuralOrgChange(prev, next)) {
        commit(next)
        return
      }
      const elapsed = Date.now() - lastEmitAt
      if (elapsed >= LIVE_REFRESH_COALESCE_MS) {
        commit(next)
        return
      }
      if (pendingTimer === undefined) {
        pendingTimer = setTimeout(() => {
          pendingTimer = undefined
          const latest = snapshotFromWorkspaceState(ws.getSnapshot())
          if (!sameOrgSnapshot(orgStore.getSnapshot(), latest)) {
            commit(latest)
          }
        }, LIVE_REFRESH_COALESCE_MS - elapsed)
      }
    }

    scope.effect(() => {
      orgStoreFlushers.set(orgStore, () => { sync(true) })
      sync(true)
      if (typeof ws.load === 'function') {
        void ws.load('person').catch(() => undefined)
        void ws.load('team').catch(() => undefined)
        void ws.load('role').catch(() => undefined)
        void ws.load('session').catch(() => undefined)
        if (options?.deferPageKinds !== true) {
          void ws.load('group').catch(() => undefined)
          void ws.load('run').catch(() => undefined)
          void ws.load('goal').catch(() => undefined)
          void ws.load('task').catch(() => undefined)
          void ws.load('project').catch(() => undefined)
        }
      }
      const unsub = ws.subscribe(() => { sync(false) })
      return () => {
        orgStoreFlushers.delete(orgStore)
        clearPendingTimer()
        unsub()
        orgStore.set(EMPTY_ORG_SNAPSHOT)
      }
    }, 'client-ui-agent-team: workspaceStore bridge')
  })

  return orgStore
}

interface DuckWorkspacesListHolder {
  readonly list?: {
    getSnapshot(): { readonly items: readonly { readonly workspaceId: string; readonly path?: string }[] }
    subscribe(listener: () => void): () => void
  }
  getSnapshot?(): { readonly items: readonly { readonly workspaceId: string; readonly path?: string }[] }
}

interface DuckUiWorkspaceWithScope {
  readonly spaceScope?: {
    getSnapshot(): WorkspaceSpaceScope
    subscribe(listener: () => void): () => void
  }
}

function sameStringArray(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false
  }
  return true
}

function sameSwarmSpaceScope(prev: SwarmSpaceScope, next: SwarmSpaceScope): boolean {
  if (prev === next) return true
  return prev.activeSpaceId === next.activeSpaceId
    && prev.name === next.name
    && sameSet(prev.boundSessionIds, next.boundSessionIds)
    && sameSet(prev.foreignSessionIds, next.foreignSessionIds)
    && sameStringArray(prev.allowedWorkspacePaths, next.allowedWorkspacePaths)
    && sameStringArray(prev.foreignWorkspacePaths, next.foreignWorkspacePaths)
}

/**
 * Create a reactive Space isolation store combining `ctx.uiSpaceMembers`, `ctx.uiSpaceMemberAccess`,
 * `ctx.uiWorkspace.spaceScope`, and `ctx.workspaces`, invoking `onSpaceSwitch` immediately whenever the
 * active Space switches from one Space to another.
 * @param ctx - Client Cordis context.
 * @param onSpaceSwitch - optional callback fired when `activeSpaceId` transitions from Space A to Space B.
 * @returns reactive {@link SnapshotStore} of {@link SwarmSpaceScope}.
 */
export function createSwarmSpaceScopeStore(
  ctx: ClientContext,
  onSpaceSwitch?: (nextSpaceId: string | null, previousSpaceId: string | null) => void,
): SnapshotStore<SwarmSpaceScope> {
  const scopeStore = createSnapshotStore<SwarmSpaceScope>(EMPTY_SWARM_SPACE_SCOPE)
  let lastSpaceId: string | null = null

  const readWorkspaceItems = (): readonly { readonly workspaceId: string; readonly path?: string }[] => {
    const raw = (ctx as { get?: (name: string) => DuckWorkspacesListHolder | undefined }).get?.('workspaces')
    return raw?.list?.getSnapshot().items ?? raw?.getSnapshot?.().items ?? []
  }

  const readWorkspaceSpaceScope = (): WorkspaceSpaceScope | undefined => {
    const uiWorkspace = (ctx as { get?: (name: string) => DuckUiWorkspaceWithScope | undefined }).get?.('uiWorkspace')
    return uiWorkspace?.spaceScope?.getSnapshot()
  }

  const compute = (): SwarmSpaceScope => {
    const membersSpaceId = ctx.get('uiSpaceMembers')?.getSnapshot().spaceId ?? null
    const wsScope = readWorkspaceSpaceScope()
    const activeSpaceId = membersSpaceId ?? wsScope?.activeSpaceId ?? null
    const name = (ctx as { get?: (name: string) => ObservableSnapshot<string | null> | undefined }).get?.('uiSpaceName')?.getSnapshot() ?? undefined
    if (activeSpaceId === null && wsScope === undefined && name === undefined) return EMPTY_SWARM_SPACE_SCOPE

    const boundSessionIds = wsScope?.boundSessionIds ?? new Set<SessionId>()
    const foreignSessionIds = wsScope?.foreignSessionIds ?? new Set<SessionId>()
    const allowedWorkspacePaths: string[] = []
    const foreignWorkspacePaths: string[] = []
    if (wsScope !== undefined) {
      for (const item of readWorkspaceItems()) {
        const path = item.path?.trim()
        if (path === undefined || path === '') continue
        const wsId = item.workspaceId as never
        if (wsScope.allowedWorkspaceIds.has(wsId) && !wsScope.foreignWorkspaceIds.has(wsId)) {
          allowedWorkspacePaths.push(path)
        } else if (wsScope.foreignWorkspaceIds.has(wsId)) {
          foreignWorkspacePaths.push(path)
        }
      }
    }
    return {
      activeSpaceId,
      ...name === undefined ? {} : { name },
      boundSessionIds,
      foreignSessionIds,
      allowedWorkspacePaths,
      foreignWorkspacePaths,
    }
  }

  const sync = (): void => {
    const next = compute()
    const prevSpaceId = lastSpaceId
    const spaceChanged = next.activeSpaceId !== prevSpaceId
    if (spaceChanged) {
      lastSpaceId = next.activeSpaceId
    }
    if (!sameSwarmSpaceScope(scopeStore.getSnapshot(), next)) {
      scopeStore.set(next)
    }
    if (spaceChanged && prevSpaceId !== null) {
      onSpaceSwitch?.(next.activeSpaceId, prevSpaceId)
    }
  }

  ctx.effect(() => {
    sync()
    const uiWorkspace = (ctx as { get?: (name: string) => DuckUiWorkspaceWithScope | undefined }).get?.('uiWorkspace')
    const stopWorkspaceScope = uiWorkspace?.spaceScope?.subscribe(sync)
    return () => { stopWorkspaceScope?.() }
  }, 'client-ui-agent-team: uiWorkspace spaceScope bridge')

  ctx.inject(['uiSpaceMembers'], (scope) => {
    scope.effect(() => {
      sync()
      return scope.uiSpaceMembers.subscribe(sync)
    }, 'client-ui-agent-team: uiSpaceMembers bridge')
  })

  ctx.inject(['uiSpaceMemberAccess'], (scope) => {
    scope.effect(() => {
      sync()
      return scope.uiSpaceMemberAccess.subscribe(sync)
    }, 'client-ui-agent-team: uiSpaceMemberAccess bridge')
  })

  ctx.inject(['uiSpaceName' as never], (scope) => {
    const name = (scope as { get?: (name: string) => ObservableSnapshot<string | null> | undefined }).get?.('uiSpaceName')
    if (typeof name?.subscribe !== 'function') return
    scope.effect(() => {
      sync()
      return name.subscribe(sync)
    }, 'client-ui-agent-team: space name bridge')
  })

  ctx.inject(['workspaces' as never], (scope) => {
    const raw = (scope as { get?: (name: string) => DuckWorkspacesListHolder | undefined }).get?.('workspaces')
    const list = raw?.list
    if (typeof list?.subscribe !== 'function') return
    scope.effect(() => {
      sync()
      return list.subscribe(sync)
    }, 'client-ui-agent-team: workspaces list bridge')
  })

  return scopeStore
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
  /**
   * Take over the mode the Host stores for a Session, unless this window already has one.
   * @returns whether the stored mode was taken.
   */
  adopt(sessionId: SessionId, stored: NonNullable<OrgWorkSessionRecord['swarmMode']>): boolean
  /** Set selected Org agent ids (empty = Auto Org Crew); without a team id the crew is not limited to a team. */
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
    adopt(sessionId, stored) {
      if (!stored.enabled || store.getSnapshot()[sessionId] !== undefined) return false
      update(sessionId, {
        ...DEFAULT_SWARM_SESSION_MODE,
        enabled: true,
        selectedAgentIds: [...stored.selectedAgentIds ?? []],
        ...stored.teamId === undefined ? {} : { teamId: stored.teamId },
      })
      return true
    },
    setCrew(sessionId, agentIds, teamId) {
      const { teamId: _replaced, ...current } = get(sessionId)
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
