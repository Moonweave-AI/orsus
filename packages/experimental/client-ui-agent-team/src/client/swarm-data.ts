/** Unified Org + Swarm view-model derived from live `workspaceStore` Org entities and `agentTeam` projections. */

import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {
  SwarmAgentState,
  SwarmHandoffSnapshot,
  SwarmInsightSnapshot,
  SwarmSpanSnapshot,
  SwarmStateTransitionSnapshot,
  SwarmWaveSnapshot,
  TeamHandoffId,
  TeamInsightId,
  TeamMemberProjection,
  TeamProjection,
  TeamSpanId,
  TeamTaskId,
  TeamTaskView,
  TeamWaveId,
} from '@moonweaveai/orsus-experimental-agent-team/client'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import { en, type NS, type TeamKey } from './locales.ts'
import {
  EMPTY_ORG_SNAPSHOT,
  type OrgGoalRecord,
  type OrgGroupWaveRecord,
  type OrgPersonRecord,
  type OrgRoleRecord,
  type OrgRunRecord,
  type OrgSnapshot,
  type OrgWaitingItem,
} from './org-swarm-store.ts'
import type {
  SwarmHistoryHandoffRecord,
  SwarmHistorySpanRecord,
  SwarmHistoryStateTransitionRecord,
  SwarmHistoryTaskEventRecord,
  SwarmHistoryWaveRecord,
  SwarmTimelineState,
} from './swarm-timeline-store.ts'

/** All 15 Affect-UI swarm workbench view identifiers. */
export type SwarmViewId =
  | 'lanes'
  | 'waterfall'
  | 'metro'
  | 'loop'
  | 'state'
  | 'crew'
  | 'fleet'
  | 'graph'
  | 'org'
  | 'tree'
  | 'handoff'
  | 'memory'
  | 'overlap'
  | 'queue'
  | 'flame'

/** Categorized top-level pill groups organizing the 15 views. */
export type SwarmViewGroupId = 'liveFlow' | 'topologyCrew' | 'contextControl'

/** Metadata for one categorized view group. */
export interface SwarmViewGroup {
  readonly id: SwarmViewGroupId
  readonly labelKey: TeamKey
  readonly views: readonly { readonly id: SwarmViewId; readonly labelKey: TeamKey }[]
}

/** Ordered registry of the 3 groups and all 15 Affect-UI views. */
export const SWARM_VIEW_GROUPS: readonly SwarmViewGroup[] = [
  {
    id: 'liveFlow',
    labelKey: 'group.liveFlow',
    views: [
      { id: 'lanes', labelKey: 'view.lanes' },
      { id: 'waterfall', labelKey: 'view.waterfall' },
      { id: 'metro', labelKey: 'view.metro' },
      { id: 'loop', labelKey: 'view.loop' },
      { id: 'state', labelKey: 'view.state' },
    ],
  },
  {
    id: 'topologyCrew',
    labelKey: 'group.topologyCrew',
    views: [
      { id: 'crew', labelKey: 'view.crew' },
      { id: 'fleet', labelKey: 'view.fleet' },
      { id: 'graph', labelKey: 'view.graph' },
      { id: 'org', labelKey: 'view.org' },
      { id: 'tree', labelKey: 'view.tree' },
    ],
  },
  {
    id: 'contextControl',
    labelKey: 'group.contextControl',
    views: [
      { id: 'handoff', labelKey: 'view.handoff' },
      { id: 'memory', labelKey: 'view.memory' },
      { id: 'overlap', labelKey: 'view.overlap' },
      { id: 'queue', labelKey: 'view.queue' },
      { id: 'flame', labelKey: 'view.flame' },
    ],
  },
]

/** Flat ordered list of all 15 view identifiers. */
export const ALL_SWARM_VIEW_IDS: readonly SwarmViewId[] = SWARM_VIEW_GROUPS.flatMap(
  group => group.views.map(view => view.id),
)

/** Live status overlaid onto a durable member or Org Resident row. */
export type LiveMemberStatus = 'running' | 'inactive' | 'provisioning' | 'failed'

/** Originating product surface for a Swarm Observatory wave, run, or session. */
export type SwarmSourceKind = 'session' | 'group' | 'task' | 'goal'

/** Elicitation gate waiting on a human participant to confirm or respond to a collaboration step. */
export interface HumanGateWaitInfo {
  readonly waveId: string
  readonly stepId: string
  readonly humanPrompt?: string
}

/** One tool/capability grant visible on an agent card or Memory Graph spoke. */
export interface SwarmToolGrant {
  readonly id: string
  readonly label: string
  readonly access: 'read' | 'write' | 'ask'
}

/** Human owner / coordinator read from the workspace Org store. */
export interface SwarmHumanOwner {
  readonly id: string
  readonly kind?: 'human' | 'agent'
  readonly name: string
  readonly title?: string
  readonly teamsOwned: readonly string[]
  readonly waitingCount: number
}

/** Org team summary projected directly from `workspaceStore` `team` & `role` kinds. */
export interface SwarmOrgTeam {
  readonly id: string
  readonly name: string
  readonly purpose: string
  readonly ownerId?: string
  readonly ownerName?: string
  readonly memberIds: readonly string[]
  readonly roleCount: number
  readonly vacantCount: number
}

/** Unified Org + Swarm agent node consumed across all 15 Affect-UI views. */
export interface SwarmAgentNode {
  /** SessionId when backed by a live/historical Swarm member, or `org:<residentId>` when idle in Org. */
  readonly id: SessionId
  /** Real navigable SessionId when this agent has a Swarm session. */
  readonly sessionId?: SessionId
  /** Canonical Org Resident ID when linked to an Org agent. */
  readonly residentId?: string
  /** Protocol/target slug (e.g. `lead`, `nova`, `api-worker`). */
  readonly name: string
  /** Human/CJK display name (canonical Org name when linked, otherwise `name`). */
  readonly displayName: string
  /** Stable `open-bot-avatar` seed matching `组织与智能体`. */
  readonly avatarSeed: string
  readonly role: 'lead' | 'teammate'
  readonly roleTitle?: string
  readonly description?: string
  readonly teamId?: string
  readonly teamName?: string
  readonly ownerId?: string
  readonly ownerName?: string
  readonly phase: TeamMemberProjection['phase']
  readonly status: LiveMemberStatus
  readonly machineState: SwarmAgentState
  readonly loopPhase: 'plan' | 'act' | 'observe' | 'reflect'
  readonly iteration: number
  readonly model?: string
  readonly error?: string
  readonly assignedTasks: readonly TeamTaskView[]
  readonly waitingItems: readonly OrgWaitingItem[]
  readonly tools: readonly SwarmToolGrant[]
  readonly tokenIn: number
  readonly tokenOut: number
  readonly contextFillRatio: number
  readonly fromOrg: boolean
  readonly inActiveSwarm: boolean
  /** Actor category distinguishing AI agents from human participants in mixed collaboration waves. */
  readonly actorKind?: 'agent' | 'human'
  /** Present when a human actor is currently paused on a confirmation / elicitation gate. */
  readonly waitingHumanGate?: HumanGateWaitInfo
}

/** Write-scope matrix cell linking an agent to a workspace prefix. */
export interface ScopeOverlapEntry {
  readonly scope: string
  readonly owners: readonly string[]
  readonly taskIds: readonly TeamTaskId[]
  readonly conflict: boolean
}

/** Unified Org & Swarm summary counts identical to `组织与智能体`. */
export interface SwarmOrgCounts {
  readonly members: number
  readonly teams: number
  readonly agents: number
  readonly activeRuns: number
}

/** Trace span enriched with optional client-side end estimation and human-gate metadata. */
export interface NormalizedSwarmSpan extends SwarmSpanSnapshot {
  /**
   * True when `endMs` was estimated from a subsequent boundary or token-proportional bound
   * because the recorded span lacked an explicit end timestamp.
   */
  readonly estimatedEnd?: boolean
  /** Actor category for mixed agent/human collaboration waves. */
  readonly actorKind?: 'agent' | 'human'
  /** Step-level collaboration status when distinct from span status (e.g. `'input-required'` for human gates). */
  readonly stepStatus?: 'running' | 'ok' | 'error' | 'input-required'
  /** Present when this span represents a human elicitation gate awaiting confirmation. */
  readonly waitingHumanGate?: HumanGateWaitInfo
}

/** Selectable cross-surface Swarm wave, task/goal run, or work session entry. */
export interface CrossSurfaceSwarmEntry {
  /** Stable unique entry id (e.g. `group:<groupId>`, `run:<runId>`, `session:<sessionId>`). */
  readonly id: string
  /** Originating product surface kind. */
  readonly sourceKind: SwarmSourceKind
  /** Originating entity id (group id, task/goal id, or session id). */
  readonly sourceId: string
  /** Human-readable label for selector pills and headers. */
  readonly sourceLabel: string
  /** Optional wave identifier for `dsh:open-swarm-wave` matching. */
  readonly waveId?: string
  /** Optional Messages group identifier for `dsh:open-swarm-wave` matching. */
  readonly groupId?: string
  /** Optional task/goal run identifier for `dsh:open-swarm-wave` matching. */
  readonly runId?: string
  /** True when the entry currently has an active running or awaiting-human-gate step. */
  readonly running: boolean
  /** True when at least one human confirmation gate is currently waiting. */
  readonly hasHumanGate: boolean
  /** Most recent timestamp in epoch milliseconds for recency ordering. */
  readonly updatedAt: number
  /** Full normalized Swarm view-model projected for this entry. */
  readonly model: SwarmViewModel
}

/** Existing work-session Swarm projection passed into {@link synthesizeCrossSurfaceSwarmData}. */
export interface ExistingSwarmSessionInput {
  readonly sessionId: SessionId
  readonly title: string
  readonly team: TeamProjection
  readonly liveRunning?: ReadonlyMap<SessionId, boolean>
  readonly liveModels?: ReadonlyMap<SessionId, string>
  readonly running?: boolean
  readonly updatedAt?: number
}

/** Complete normalized view-model consumed by all 15 Affect-UI views. */
export interface SwarmViewModel {
  readonly isPreview: boolean
  readonly owners: readonly SwarmHumanOwner[]
  readonly orgTeams: readonly SwarmOrgTeam[]
  readonly orgRoles: readonly OrgRoleRecord[]
  readonly agents: readonly SwarmAgentNode[]
  readonly tasks: readonly TeamTaskView[]
  readonly waves: readonly SwarmWaveSnapshot[]
  readonly spans: readonly NormalizedSwarmSpan[]
  readonly handoffs: readonly SwarmHandoffSnapshot[]
  readonly insights: readonly SwarmInsightSnapshot[]
  readonly stateTransitions: readonly SwarmStateTransitionSnapshot[]
  readonly scopeMatrix: readonly ScopeOverlapEntry[]
  readonly conflictCount: number
  readonly totalTokens: number
  readonly timeBounds: { readonly minMs: number; readonly maxMs: number; readonly spanMs: number }
  /** Earliest known span/event timestamp on the projected swarm timeline. */
  readonly timelineStartMs: number
  /** Latest known span/event timestamp on the projected swarm timeline. */
  readonly timelineEndMs: number
  /** True when this swarm has recorded spans and zero active runs (historical/completed session). */
  readonly sessionEnded: boolean
  readonly orgCounts: SwarmOrgCounts
  /** Optional originating product surface for cross-surface Swarm Observatory entries. */
  readonly sourceKind?: SwarmSourceKind
  /** Optional originating entity identifier on the source surface. */
  readonly sourceId?: string
  /** Optional display title of the originating group, session, task, or goal. */
  readonly sourceLabel?: string
  /** Optional collaboration wave identifier for reverse jump matching. */
  readonly waveId?: string
  /** Selectable cross-surface entries (Messages group waves, task/goal runs, and sessions). */
  readonly crossSurfaceEntries?: readonly CrossSurfaceSwarmEntry[]
}

/** Alias of {@link SwarmViewModel} for cross-surface dashboard consumers. */
export type SwarmDashboardData = SwarmViewModel

/** Options for {@link deriveUnifiedSwarmModel}. */
export interface DeriveUnifiedSwarmOptions {
  readonly team?: TeamProjection | undefined
  readonly org?: OrgSnapshot | undefined
  readonly liveRunning?: ReadonlyMap<SessionId, boolean> | undefined
  readonly liveModels?: ReadonlyMap<SessionId, string> | undefined
  readonly filterTeamId?: string | undefined
  readonly filterAgentIds?: readonly string[] | undefined
  readonly activeRunCount?: number | undefined
  readonly isPreview?: boolean | undefined
  readonly t?: TranslateNS<typeof NS> | undefined
  readonly sourceKind?: SwarmSourceKind | undefined
  readonly sourceId?: string | undefined
  readonly sourceLabel?: string | undefined
  readonly includeCrossSurface?: boolean | undefined
}

function scopesOverlap(left: string, right: string): boolean {
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`)
}

function normalizeKey(value: string | undefined): string {
  return value?.trim().toLowerCase() ?? ''
}

function extractConciseRoleTitle(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim() ?? ''
  if (trimmed.length === 0) return undefined
  const isAsciiSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/iu.test(trimmed)
  const head = isAsciiSlug ? trimmed : (trimmed.split(/[：:—\-]/u)[0]?.trim() || trimmed)
  if (head.length === 0) return undefined
  return head.length <= 24 ? head : head.slice(0, 24).trimEnd()
}

/**
 * Clamp and summarize overly long legacy span labels so Flame Graph and Waterfall stay compact.
 * @param raw - raw span label string.
 * @param maxChars - maximum character length before truncating with ellipsis.
 * @returns concise single-line span label.
 */
export function summarizeSpanLabel(raw: string, maxChars = 48): string {
  const collapsed = raw.replace(/\s+/gu, ' ').trim()
  if (collapsed.length <= maxChars) return collapsed
  const boundary = collapsed.search(/[。；;!\n]|(?:\.\s)/u)
  const candidate = boundary > 0 && boundary <= maxChars ? collapsed.slice(0, boundary).trim() : collapsed
  if (candidate.length <= maxChars) return candidate
  return `${candidate.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
}

function toolsFromPerms(perms: OrgPersonRecord['perms']): SwarmToolGrant[] {
  if (perms === undefined) return []
  const out: SwarmToolGrant[] = []
  for (const [pluginId, level] of Object.entries(perms)) {
    if (level === 'off') continue
    const short = pluginId
      .replace(/^@moonweaveai\/orsus-(?:experimental-)?(?:tool-)?/u, '')
      .replace(/^mcp:/u, 'mcp:')
    out.push({ id: pluginId, label: short, access: level })
  }
  return out
}

function statusFromOrgPerson(person: OrgPersonRecord): LiveMemberStatus {
  if (person.paused === true) return 'inactive'
  if (person.state === 'working' || person.state === 'thinking') return 'running'
  if (person.state === 'blocked') return 'failed'
  return 'inactive'
}

function machineStateFromOrgPerson(person: OrgPersonRecord): SwarmAgentState {
  if ((person.waiting?.length ?? 0) > 0 || person.state === 'waiting') return 'waiting'
  if (person.state === 'working') return 'executing'
  if (person.state === 'thinking') return 'planning'
  if (person.state === 'blocked') return 'error'
  return 'idle'
}

function deriveMachineState(
  memberName: string,
  displayName: string,
  allowRawNameMatch: boolean,
  status: LiveMemberStatus,
  transitions: readonly SwarmStateTransitionSnapshot[],
  assignedTasks: readonly TeamTaskView[],
  waitingItems: readonly OrgWaitingItem[],
  memberSpans: readonly SwarmSpanSnapshot[],
  participatedInCompletedWave: boolean,
  sessionEnded: boolean,
): SwarmAgentState {
  if (waitingItems.length > 0) return 'waiting'
  if (status === 'failed') return 'error'

  let lastTransition: SwarmStateTransitionSnapshot | undefined
  for (let i = transitions.length - 1; i >= 0; i -= 1) {
    const entry = transitions[i]
    if (entry !== undefined && (entry.agentName === displayName || (allowRawNameMatch && entry.agentName === memberName))) {
      lastTransition = entry
      break
    }
  }

  if (status === 'inactive') {
    if (lastTransition?.to === 'error' || memberSpans.some(span => span.status === 'error')) return 'error'
    if (lastTransition?.to === 'done') return 'done'
    if (assignedTasks.length > 0 && assignedTasks.every(task => task.status === 'completed')) return 'done'
    if (memberSpans.some(span => span.status === 'ok') || participatedInCompletedWave) return 'done'
    if (!sessionEnded && assignedTasks.some(task => task.status === 'pending' && !task.ready)) return 'waiting'
    if (sessionEnded && (memberSpans.length > 0 || assignedTasks.length > 0)) return 'done'
    if (lastTransition !== undefined && !sessionEnded) return lastTransition.to
    return 'idle'
  }

  if (lastTransition !== undefined && lastTransition.to !== 'done' && lastTransition.to !== 'idle') {
    return lastTransition.to
  }
  if (status === 'provisioning') return 'planning'
  return 'executing'
}

function deriveLoopPhase(state: SwarmAgentState): 'plan' | 'act' | 'observe' | 'reflect' {
  switch (state) {
    case 'planning':
    case 'idle':
      return 'plan'
    case 'executing':
    case 'handoff':
      return 'act'
    case 'waiting':
      return 'observe'
    case 'verifying':
    case 'done':
    case 'error':
      return 'reflect'
  }
}

/**
 * Derive one unified {@link SwarmViewModel} combining live workspace Org entities
 * (`people`, `teams`, `roles`, Inbox waiting items) with an optional active `agentTeam` projection.
 * @param options - optional live team projection, Org snapshot, live running/model maps, and scope filters.
 * @returns unified view-model powering all 15 Affect-UI views.
 */
export function deriveUnifiedSwarmModel(options: DeriveUnifiedSwarmOptions): SwarmViewModel {
  const team = options.team
  const org = options.org ?? EMPTY_ORG_SNAPSHOT
  const liveRunning = options.liveRunning ?? new Map<SessionId, boolean>()
  const liveModels = options.liveModels ?? new Map<SessionId, string>()
  const isPreview = options.isPreview ?? false

  const { activePeople, orgAgents, peopleById, rolesById, teamsById, owners, orgTeams } = deriveOrgSummaryStructures(org)

  // Map each Org agent to its role, team, and human owner.
  const orgAgentMeta = (agent: OrgPersonRecord) => {
    const role = agent.roleId === undefined ? org.roles.find(r => r.holder === agent.id) : rolesById.get(agent.roleId)
    const orgTeam = role === undefined ? undefined : teamsById.get(role.team)
    const owner = orgTeam?.owner === undefined ? undefined : peopleById.get(orgTeam.owner)
    return { role, orgTeam, owner }
  }

  const tasks = team?.tasks ?? []
  const waves = team?.waves ?? []
  const transitions = team?.stateTransitions ?? []
  const handoffs = team?.handoffs ?? []
  const insights = team?.insights ?? []

  const rawSpans: readonly SwarmSpanSnapshot[] = team?.spans !== undefined && team.spans.length > 0
    ? team.spans
    : tasks.map((task, idx) => ({
      id: `derived-span-${task.id}` as TeamSpanId,
      agentId: task.ownerName ?? 'lead',
      agentName: task.ownerName ?? 'lead',
      kind: task.ownerName === undefined || task.ownerName === 'lead' ? 'orchestrator' : 'worker',
      label: task.subject,
      startMs: idx * 1200,
      endMs: idx * 1200 + 900,
      durationMs: 900,
      tokenIn: 400 + idx * 120,
      tokenOut: 180 + idx * 60,
      status: task.status === 'completed' ? 'ok' : 'running',
      depth: task.ownerName === undefined || task.ownerName === 'lead' ? 0 : 1,
    }))
  const baseSpans: readonly SwarmSpanSnapshot[] = rawSpans.map((span) => {
    const label = summarizeSpanLabel(span.label)
    return label === span.label ? span : { ...span, label }
  })

  const workSessionAgentById = new Map<string, string>()
  for (const row of org.workSessions) {
    if (row.status === 'closed') continue
    const boundAgent = row.agent ?? row.agentId
    if (boundAgent === undefined || boundAgent.trim().length === 0) continue
    if (row.sessionId !== undefined && row.sessionId.length > 0) {
      workSessionAgentById.set(row.sessionId, boundAgent)
    }
    workSessionAgentById.set(row.id, boundAgent)
  }

  const matchedOrgAgentIds = new Set<string>()
  const findExactOrgAgentForMember = (
    member: TeamMemberProjection,
    respectClaimed = true,
  ): OrgPersonRecord | undefined => {
    const available = (candidate: OrgPersonRecord): boolean => !respectClaimed || !matchedOrgAgentIds.has(candidate.id)
    if (member.residentId !== undefined) {
      const exact = orgAgents.find(a => available(a) && a.id === member.residentId)
      if (exact !== undefined) return exact
    }
    const boundFromSession = workSessionAgentById.get(member.id)
    if (boundFromSession !== undefined) {
      const bySession = orgAgents.find(a => available(a) && a.id === boundFromSession)
      if (bySession !== undefined) return bySession
    }
    const targetName = normalizeKey(member.name)
    const targetDisplay = normalizeKey(member.displayName)
    return orgAgents.find(a => available(a) && (
      normalizeKey(a.id) === targetName
      || normalizeKey(a.name) === targetName
      || (targetDisplay.length > 0 && normalizeKey(a.name) === targetDisplay)
    ))
  }

  const leadMember = team?.members.find(member => member.role === 'lead')

  let leadOrgAgent: OrgPersonRecord | undefined
  if (leadMember !== undefined) {
    leadOrgAgent = findExactOrgAgentForMember(leadMember, true)
    if (leadOrgAgent !== undefined) matchedOrgAgentIds.add(leadOrgAgent.id)
  }

  const leadExplicitDisplay = leadMember?.displayName !== undefined
    && leadMember.displayName.trim().toLowerCase() !== 'lead'
    ? leadMember.displayName
    : undefined
  const resolvedLeadDisplay = leadExplicitDisplay
    ?? leadOrgAgent?.name
    ?? (leadMember?.name === 'lead' ? 'Coordinator' : leadMember?.name)
  const normLeadId = normalizeKey(leadOrgAgent?.id ?? leadMember?.residentId)
  const normLeadDisplay = normalizeKey(resolvedLeadDisplay)
  const subagentRoleLabel = options.t?.('swarm.subagentRole') ?? en['swarm.subagentRole']

  interface ResolvedMemberEntry {
    readonly member: TeamMemberProjection
    readonly matchedOrg: OrgPersonRecord | undefined
    readonly displayName: string
    readonly residentId: string | undefined
    readonly avatarSeed: string
    readonly roleTitle: string | undefined
    readonly teamId: string | undefined
    readonly teamName: string | undefined
    readonly ownerId: string | undefined
    readonly ownerName: string | undefined
    readonly disambiguated: boolean
  }

  const usedDisplayNames = new Set<string>()
  if (normLeadDisplay.length > 0) usedDisplayNames.add(normLeadDisplay)
  const displayNameByMemberId = new Map<string, string>()
  const memberAliasByRawRef = new Map<string, string>()
  const resolvedEntries: ResolvedMemberEntry[] = []
  const disambiguatedEntries: ResolvedMemberEntry[] = []
  let disambiguatedWorkerIndex = 0

  const pushMatchedMemberEntry = (
    member: NonNullable<DeriveUnifiedSwarmOptions['team']>['members'][number],
    matchedOrg: OrgPersonRecord | undefined,
    displayName: string,
  ): void => {
    const meta = matchedOrg === undefined ? undefined : orgAgentMeta(matchedOrg)
    const residentId = member.residentId ?? matchedOrg?.id
    const avatarSeed = member.avatarSeed ?? residentId ?? member.name
    const roleTitle = member.roleTitle ?? meta?.role?.name
    const teamId = member.teamId ?? meta?.orgTeam?.id
    const teamName = member.teamName ?? meta?.orgTeam?.name
    const ownerId = member.ownerId ?? meta?.owner?.id
    const ownerName = meta?.owner?.name ?? (ownerId === undefined ? undefined : peopleById.get(ownerId)?.name)
    displayNameByMemberId.set(member.id, displayName)
    resolvedEntries.push({
      member,
      matchedOrg,
      displayName,
      residentId,
      avatarSeed,
      roleTitle,
      teamId,
      teamName,
      ownerId,
      ownerName,
      disambiguated: false,
    })
  }

  if (team !== undefined) {
    for (const member of team.members) {
      if (member.role === 'lead') {
        /* v8 ignore next -- a lead-role member implies resolvedLeadDisplay is defined; the fallback satisfies the type. */
        pushMatchedMemberEntry(member, leadOrgAgent, resolvedLeadDisplay ?? 'Coordinator')
        continue
      }

      const matchedOrg = findExactOrgAgentForMember(member, true)
      if (matchedOrg !== undefined) matchedOrgAgentIds.add(matchedOrg.id)

      const normResId = normalizeKey(member.residentId)
      const normDisplay = normalizeKey(member.displayName)
      const normName = normalizeKey(member.name)
      const normNameSpaces = normalizeKey(member.name.replace(/-/gu, ' '))
      const collidesWithLead = (normLeadId.length > 0 && normResId === normLeadId)
        || (normLeadDisplay.length > 0 && (
          normDisplay === normLeadDisplay
          || normName === normLeadDisplay
          || normNameSpaces === normLeadDisplay
        ))
      const collidesWithClaimedOrg = matchedOrg === undefined
        && member.residentId !== undefined
        && matchedOrgAgentIds.has(member.residentId)

      if (collidesWithLead || collidesWithClaimedOrg) {
        disambiguatedWorkerIndex += 1
        const fromDescription = extractConciseRoleTitle(member.description)
        let baseCandidate = fromDescription !== undefined && normalizeKey(fromDescription) !== normLeadDisplay
          ? fromDescription
          : undefined
        if (baseCandidate === undefined) {
          const ownedTask = tasks.find(task =>
            task.ownerName === member.name
            || (member.displayName !== undefined && task.ownerName === member.displayName))
          const fromTask = extractConciseRoleTitle(ownedTask?.subject)
          if (fromTask !== undefined && normalizeKey(fromTask) !== normLeadDisplay) {
            baseCandidate = fromTask
          }
        }
        const rawCandidate = baseCandidate ?? `Worker ${disambiguatedWorkerIndex}`
        let uniqueDisplay = rawCandidate
        let suffix = 2
        while (usedDisplayNames.has(normalizeKey(uniqueDisplay))) {
          uniqueDisplay = `${rawCandidate} ${suffix}`
          suffix += 1
        }
        usedDisplayNames.add(normalizeKey(uniqueDisplay))
        displayNameByMemberId.set(member.id, uniqueDisplay)
        if (normName.length > 0 && normName !== 'lead' && normName !== normLeadDisplay) {
          memberAliasByRawRef.set(member.name, uniqueDisplay)
        }
        const entry: ResolvedMemberEntry = {
          member,
          matchedOrg: undefined,
          displayName: uniqueDisplay,
          residentId: undefined,
          avatarSeed: `member:${member.id}`,
          roleTitle: subagentRoleLabel,
          teamId: undefined,
          teamName: undefined,
          ownerId: undefined,
          ownerName: undefined,
          disambiguated: true,
        }
        resolvedEntries.push(entry)
        disambiguatedEntries.push(entry)
        continue
      }

      const explicitDisplay = member.displayName !== undefined && member.displayName.trim().toLowerCase() !== 'lead'
        ? member.displayName
        : undefined
      const displayName = explicitDisplay ?? matchedOrg?.name ?? member.name
      usedDisplayNames.add(normalizeKey(displayName))
      pushMatchedMemberEntry(member, matchedOrg, displayName)
    }
  }

  const matchDisambiguatedByText = (text: string | undefined): ResolvedMemberEntry | undefined => {
    const trimmed = text?.trim() ?? ''
    if (trimmed.length === 0 || disambiguatedEntries.length === 0) return undefined
    const normText = trimmed.toLowerCase()
    const textRole = normalizeKey(extractConciseRoleTitle(trimmed))
    return disambiguatedEntries.find((entry) => {
      const normEntryDisplay = normalizeKey(entry.displayName)
      if (normEntryDisplay.length > 0 && (normText.includes(normEntryDisplay) || textRole === normEntryDisplay)) {
        return true
      }
      const desc = entry.member.description?.trim().toLowerCase() ?? ''
      if (desc.length >= 4 && (normText.includes(desc) || (normText.length >= 4 && desc.includes(normText)))) {
        return true
      }
      return false
    })
  }

  const fallbackLeadDisplay = resolvedLeadDisplay
    ?? (team === undefined ? orgAgents[0]?.name : undefined)
  const mapLeadOrAlias = (raw: string): string => {
    if (fallbackLeadDisplay !== undefined && raw.trim().toLowerCase() === 'lead') return fallbackLeadDisplay
    return memberAliasByRawRef.get(raw) ?? raw
  }

  const normalizedTasks: readonly TeamTaskView[] = tasks.map((task) => {
    if (task.ownerName === undefined) return task
    const aliased = memberAliasByRawRef.get(task.ownerName)
    if (aliased !== undefined) return { ...task, ownerName: aliased }
    if (fallbackLeadDisplay !== undefined && task.ownerName.trim().toLowerCase() === 'lead') {
      return { ...task, ownerName: fallbackLeadDisplay }
    }
    if (normLeadDisplay.length > 0 && normalizeKey(task.ownerName) === normLeadDisplay && disambiguatedEntries.length > 0) {
      const matched = matchDisambiguatedByText(task.subject) ?? matchDisambiguatedByText(task.description)
      if (matched !== undefined) return { ...task, ownerName: matched.displayName }
    }
    return task
  })

  const taskOwnerById = new Map<TeamTaskId, string>()
  for (const task of normalizedTasks) {
    if (task.ownerName !== undefined) taskOwnerById.set(task.id, task.ownerName)
  }

  const normalizedSpans: readonly SwarmSpanSnapshot[] = baseSpans.map((span) => {
    const byId = displayNameByMemberId.get(span.agentId)
    if (byId !== undefined) {
      return span.agentName === byId ? span : { ...span, agentName: byId }
    }
    const aliased = memberAliasByRawRef.get(span.agentName)
    if (aliased !== undefined) return { ...span, agentName: aliased }
    if (fallbackLeadDisplay !== undefined && span.agentName.trim().toLowerCase() === 'lead') {
      return { ...span, agentName: fallbackLeadDisplay }
    }
    if (
      span.kind === 'worker'
      && normLeadDisplay.length > 0
      && normalizeKey(span.agentName) === normLeadDisplay
      && disambiguatedEntries.length > 0
    ) {
      const matched = matchDisambiguatedByText(span.label) ?? disambiguatedEntries[0]
      if (matched !== undefined) return { ...span, agentName: matched.displayName }
    }
    return span
  })

  let fallbackHandoffDisambigIdx = 0
  const normalizedHandoffs: readonly SwarmHandoffSnapshot[] = handoffs.map((handoff) => {
    const fromAgent = mapLeadOrAlias(handoff.fromAgent)
    let toAgent = mapLeadOrAlias(handoff.toAgent)
    if (normalizeKey(fromAgent) === normalizeKey(toAgent) && disambiguatedEntries.length > 0) {
      const fromTask = handoff.taskId === undefined ? undefined : taskOwnerById.get(handoff.taskId)
      if (fromTask !== undefined && normalizeKey(fromTask) !== normalizeKey(fromAgent)) {
        toAgent = fromTask
      } else {
        const byObjective = matchDisambiguatedByText(handoff.packet.objective)
        if (byObjective !== undefined) {
          toAgent = byObjective.displayName
        } else {
          const picked = disambiguatedEntries[fallbackHandoffDisambigIdx % disambiguatedEntries.length]
          fallbackHandoffDisambigIdx += 1
          if (picked !== undefined) toAgent = picked.displayName
        }
      }
    }
    if (fromAgent === handoff.fromAgent && toAgent === handoff.toAgent) return handoff
    return { ...handoff, fromAgent, toAgent }
  })

  const normalizedWaves: readonly SwarmWaveSnapshot[] = waves.map((wave) => {
    const parentAgent = mapLeadOrAlias(wave.parentAgent)
    const waveTaskOwners = wave.taskIds
      .map(id => taskOwnerById.get(id))
      .filter((owner): owner is string => owner !== undefined && normalizeKey(owner) !== normLeadDisplay)
    let waveCursor = 0
    const nextMembers = wave.memberNames.map((raw) => {
      const aliased = memberAliasByRawRef.get(raw)
      if (aliased !== undefined) return aliased
      if (normLeadDisplay.length > 0 && normalizeKey(raw) === normLeadDisplay && disambiguatedEntries.length > 0) {
        const replacement = waveTaskOwners[waveCursor]
          ?? disambiguatedEntries[waveCursor % disambiguatedEntries.length]?.displayName
        waveCursor += 1
        if (replacement !== undefined) return replacement
      }
      return raw
    })
    return { ...wave, parentAgent, memberNames: [...new Set(nextMembers)] }
  })

  const normalizedTransitions: readonly SwarmStateTransitionSnapshot[] = transitions.map((entry) => {
    const mapped = mapLeadOrAlias(entry.agentName)
    return mapped === entry.agentName ? entry : { ...entry, agentName: mapped }
  })

  const normalizedInsights: readonly SwarmInsightSnapshot[] = insights.map((insight) => {
    const mapped = mapLeadOrAlias(insight.authorAgent)
    return mapped === insight.authorAgent ? insight : { ...insight, authorAgent: mapped }
  })

  const memberStatuses: LiveMemberStatus[] = resolvedEntries.map((entry) => {
    const running = liveRunning.get(entry.member.id) === true
    return entry.member.phase === 'active'
      ? (running ? 'running' : 'inactive')
      : entry.member.phase
  })

  const anySwarmMemberActive = memberStatuses.some(status => status === 'running' || status === 'provisioning')
  const isLiveRun = (options.activeRunCount === undefined ? true : options.activeRunCount > 0)
    && (team !== undefined ? anySwarmMemberActive : orgAgents.some(a => statusFromOrgPerson(a) === 'running'))

  // Compute durable latest timestamps across the session and per member (never using Date.now()).
  let sessionEndMs = 0
  const bumpSessionEnd = (candidate: number | undefined): void => {
    if (candidate !== undefined && Number.isFinite(candidate) && candidate > sessionEndMs) {
      sessionEndMs = candidate
    }
  }
  for (const span of normalizedSpans) {
    bumpSessionEnd(span.endMs)
    if (span.durationMs !== undefined) bumpSessionEnd(span.startMs + span.durationMs)
    bumpSessionEnd(span.startMs)
  }
  for (const wave of normalizedWaves) {
    bumpSessionEnd(wave.endedAt)
    bumpSessionEnd(wave.startedAt)
  }
  for (const handoff of normalizedHandoffs) bumpSessionEnd(handoff.timestamp)
  for (const insight of normalizedInsights) bumpSessionEnd(insight.timestamp)
  for (const tr of normalizedTransitions) bumpSessionEnd(tr.timestamp)

  const matchesResolvedEntry = (entry: ResolvedMemberEntry, agentId: string | undefined, agentName: string): boolean =>
    (agentId !== undefined && entry.member.id === agentId)
    || entry.displayName === agentName
    || (!entry.disambiguated && entry.member.name === agentName)

  const memberLastEventMs = new Map<SessionId, number>()
  const bumpMemberEnd = (id: SessionId, candidate: number | undefined): void => {
    if (candidate === undefined || !Number.isFinite(candidate)) return
    const prev = memberLastEventMs.get(id) ?? 0
    if (candidate > prev) memberLastEventMs.set(id, candidate)
  }
  for (const entry of resolvedEntries) {
    const id = entry.member.id
    for (const span of normalizedSpans) {
      if (!matchesResolvedEntry(entry, span.agentId, span.agentName)) continue
      bumpMemberEnd(id, span.endMs)
      if (span.durationMs !== undefined) bumpMemberEnd(id, span.startMs + span.durationMs)
      bumpMemberEnd(id, span.startMs)
    }
    for (const tr of normalizedTransitions) {
      if (matchesResolvedEntry(entry, undefined, tr.agentName)) bumpMemberEnd(id, tr.timestamp)
    }
    for (const ho of normalizedHandoffs) {
      if (matchesResolvedEntry(entry, undefined, ho.fromAgent) || matchesResolvedEntry(entry, undefined, ho.toAgent)) {
        bumpMemberEnd(id, ho.timestamp)
      }
    }
    for (const insight of normalizedInsights) {
      if (matchesResolvedEntry(entry, undefined, insight.authorAgent)) bumpMemberEnd(id, insight.timestamp)
    }
  }

  const findEarliestSubsequentBoundaryMs = (
    startMs: number,
    ownerEntry: ResolvedMemberEntry | undefined,
    agentName: string,
  ): number | undefined => {
    let earliest = Number.POSITIVE_INFINITY
    const consider = (ts: number | undefined): void => {
      if (ts !== undefined && Number.isFinite(ts) && ts > startMs && ts < earliest) {
        earliest = ts
      }
    }
    for (const candidate of normalizedSpans) {
      if (candidate.kind === 'synthesis' || candidate.kind === 'orchestrator') {
        consider(candidate.startMs)
      }
    }
    for (const wave of normalizedWaves) {
      consider(wave.startedAt)
    }
    for (const tr of normalizedTransitions) {
      if (tr.to !== 'done' && tr.to !== 'error' && tr.to !== 'idle') continue
      const matches = ownerEntry !== undefined
        ? matchesResolvedEntry(ownerEntry, undefined, tr.agentName)
        : tr.agentName === agentName
      if (matches) consider(tr.timestamp)
    }
    return Number.isFinite(earliest) ? earliest : undefined
  }

  // Self-heal stale running/unbounded spans whenever the swarm session ended or the owning agent is inactive.
  const clampedSpans: readonly NormalizedSwarmSpan[] = normalizedSpans.map((span) => {
    const ownerIdx = resolvedEntries.findIndex(entry => matchesResolvedEntry(entry, span.agentId, span.agentName))
    const ownerEntry = ownerIdx >= 0 ? resolvedEntries[ownerIdx] : undefined
    const ownerStatus = ownerIdx >= 0 ? memberStatuses[ownerIdx] : undefined
    const ownerWaiting = (ownerEntry?.matchedOrg?.waiting?.length ?? 0) > 0
    const ownerInactive = ownerStatus !== undefined
      && ownerStatus !== 'running'
      && ownerStatus !== 'provisioning'
      && !ownerWaiting
    const shouldClamp = !isLiveRun || ownerInactive

    if (shouldClamp && (span.status === 'running' || span.endMs === undefined)) {
      const clampedStatus = ownerStatus === 'failed'
        ? 'error'
        : (span.status === 'error' ? 'error' : 'ok')
      const memberEnd = ownerEntry === undefined ? 0 : (memberLastEventMs.get(ownerEntry.member.id) ?? 0)
      let clampedEndMs: number
      let estimatedEnd = false
      if (span.endMs !== undefined && span.endMs > span.startMs) {
        clampedEndMs = span.endMs
      } else if (span.durationMs !== undefined && span.durationMs > 0) {
        clampedEndMs = span.startMs + span.durationMs
      } else if (memberEnd > span.startMs) {
        clampedEndMs = memberEnd
      } else {
        estimatedEnd = true
        const subsequentBoundary = findEarliestSubsequentBoundaryMs(span.startMs, ownerEntry, span.agentName)
        if (subsequentBoundary !== undefined) {
          clampedEndMs = subsequentBoundary
        } else {
          const tokenEstimateMs = Math.max(1_200, Math.min(15_000, Math.round((span.tokenIn + span.tokenOut) * 18)))
          const sessionBudgetMs = sessionEndMs > span.startMs
            ? Math.min(15_000, Math.max(1_200, sessionEndMs - span.startMs))
            : 15_000
          clampedEndMs = span.startMs + Math.min(tokenEstimateMs, sessionBudgetMs)
        }
      }
      const clampedDurationMs = Math.max(1, clampedEndMs - span.startMs)
      return {
        ...span,
        status: clampedStatus,
        endMs: clampedEndMs,
        durationMs: clampedDurationMs,
        ...estimatedEnd ? { estimatedEnd: true } : {},
      }
    }
    if (span.endMs !== undefined && span.durationMs === undefined) {
      return { ...span, durationMs: Math.max(1, span.endMs - span.startMs) }
    }
    return span
  })

  let minMs = Number.POSITIVE_INFINITY
  let maxMs = 0
  for (const span of clampedSpans) {
    if (span.startMs < minMs) minMs = span.startMs
    const end = span.endMs ?? (span.startMs + (span.durationMs ?? 800))
    if (end > maxMs) maxMs = end
  }
  if (!Number.isFinite(minMs)) {
    minMs = 0
    maxMs = 1_000
  }
  const timelineStartMs = minMs
  const timelineEndMs = Math.max(timelineStartMs + 1, maxMs)
  const spanMs = Math.max(1, timelineEndMs - timelineStartMs)
  const sessionEnded = !isLiveRun && clampedSpans.length > 0

  const clampedWaves: readonly SwarmWaveSnapshot[] = normalizedWaves.map((wave) => {
    if (isLiveRun || wave.status !== 'running') return wave
    const waveFailed = clampedSpans.some(
      span => span.status === 'error' && wave.memberNames.includes(span.agentName),
    )
    return {
      ...wave,
      status: waveFailed ? 'failed' : 'completed',
      endedAt: wave.endedAt ?? Math.max(wave.startedAt + 1, timelineEndMs),
    }
  })

  const agents: SwarmAgentNode[] = []

  for (let idx = 0; idx < resolvedEntries.length; idx += 1) {
    const entry = resolvedEntries[idx]
    const status = memberStatuses[idx]
    if (entry === undefined || status === undefined) continue
    const {
      member,
      matchedOrg,
      displayName,
      residentId,
      avatarSeed,
      roleTitle,
      teamId,
      teamName,
      ownerId,
      ownerName,
      disambiguated,
    } = entry
    const allowRawName = !disambiguated
    const assignedTasks = normalizedTasks.filter(task =>
      task.ownerName === displayName
      || (allowRawName && task.ownerName === member.name))
    const memberSpans = clampedSpans.filter(span =>
      span.agentId === member.id
      || span.agentName === displayName
      || (allowRawName && span.agentName === member.name))
    const participatedInCompletedWave = clampedWaves.some(wave =>
      wave.status === 'completed'
      && (
        wave.parentAgent === displayName
        || wave.memberNames.includes(displayName)
        || (allowRawName && (wave.parentAgent === member.name || wave.memberNames.includes(member.name)))
      ))
    const tokenIn = memberSpans.reduce((sum, span) => sum + span.tokenIn, 0)
    const tokenOut = memberSpans.reduce((sum, span) => sum + span.tokenOut, 0)
    const waitingItems = matchedOrg?.waiting ?? []
    const machineState = deriveMachineState(
      member.name,
      displayName,
      allowRawName,
      status,
      normalizedTransitions,
      assignedTasks,
      waitingItems,
      memberSpans,
      participatedInCompletedWave,
      sessionEnded,
    )
    const memberTransitions = normalizedTransitions.filter(tr =>
      tr.agentName === displayName || (allowRawName && tr.agentName === member.name))
    const iteration = Math.max(1, memberSpans.length, memberTransitions.length)
    const model = liveModels.get(member.id) ?? member.model ?? matchedOrg?.model
    const contextFillRatio = Math.min(0.96, (tokenIn + tokenOut) / 32_000)
    const tools = toolsFromPerms(matchedOrg?.perms)

    agents.push({
      id: member.id,
      sessionId: member.id,
      ...residentId === undefined ? {} : { residentId },
      name: member.name,
      displayName,
      avatarSeed,
      role: member.role,
      ...roleTitle === undefined ? {} : { roleTitle },
      ...member.description === undefined ? {} : { description: member.description },
      ...teamId === undefined ? {} : { teamId },
      ...teamName === undefined ? {} : { teamName },
      ...ownerId === undefined ? {} : { ownerId },
      ...ownerName === undefined ? {} : { ownerName },
      phase: member.phase,
      status,
      machineState,
      loopPhase: deriveLoopPhase(machineState),
      iteration,
      ...model === undefined ? {} : { model },
      ...member.error === undefined ? {} : { error: member.error },
      assignedTasks,
      waitingItems,
      tools,
      tokenIn,
      tokenOut,
      contextFillRatio,
      fromOrg: matchedOrg !== undefined,
      inActiveSwarm: true,
    })
  }

  // Merge remaining canonical Org Resident agents so Swarm always reflects the real Org roster.
  for (const [idx, orgAgent] of orgAgents.entries()) {
    if (matchedOrgAgentIds.has(orgAgent.id)) continue
    const { role, orgTeam, owner } = orgAgentMeta(orgAgent)
    const status = statusFromOrgPerson(orgAgent)
    const machineState = machineStateFromOrgPerson(orgAgent)
    const waitingItems = orgAgent.waiting ?? []
    const isLeadCandidate = team === undefined && idx === 0

    agents.push({
      id: `org:${orgAgent.id}` as SessionId,
      residentId: orgAgent.id,
      name: orgAgent.id,
      displayName: orgAgent.name,
      avatarSeed: orgAgent.id,
      role: isLeadCandidate ? 'lead' : 'teammate',
      ...role === undefined ? {} : { roleTitle: role.name },
      ...orgTeam === undefined ? {} : { teamId: orgTeam.id, teamName: orgTeam.name },
      ...owner === undefined ? {} : { ownerId: owner.id, ownerName: owner.name },
      phase: 'active',
      status,
      machineState,
      loopPhase: deriveLoopPhase(machineState),
      iteration: 1,
      ...orgAgent.model === undefined ? {} : { model: orgAgent.model },
      assignedTasks: [],
      waitingItems,
      tools: toolsFromPerms(orgAgent.perms),
      tokenIn: 0,
      tokenOut: 0,
      contextFillRatio: 0,
      fromOrg: true,
      inActiveSwarm: false,
    })
  }

  // Apply optional Team or Agent scope filter for Observatory navigation.
  const scopedAgents = agents.filter((agent) => {
    if (options.filterTeamId !== undefined && agent.teamId !== options.filterTeamId) return false
    if (options.filterAgentIds !== undefined && options.filterAgentIds.length > 0) {
      const idHit = agent.residentId !== undefined && options.filterAgentIds.includes(agent.residentId)
      const nameHit = options.filterAgentIds.includes(agent.name) || options.filterAgentIds.includes(agent.id)
      if (!idHit && !nameHit) return false
    }
    return true
  })

  const finalAgents = scopedAgents.length > 0 || (options.filterTeamId === undefined && (options.filterAgentIds?.length ?? 0) === 0)
    ? scopedAgents
    : agents

  const scopeSet = new Set<string>()
  for (const task of normalizedTasks) {
    for (const scope of task.writeScopes) scopeSet.add(scope)
  }
  const allScopes = [...scopeSet].sort()
  const scopeMatrix: ScopeOverlapEntry[] = allScopes.map((scope) => {
    const touching = normalizedTasks.filter(task => task.writeScopes.some(candidate => scopesOverlap(candidate, scope)))
    const ownersForScope = [...new Set(touching.map(task => mapLeadOrAlias(task.ownerName ?? 'lead')))]
    const taskIds = touching.map(task => task.id)
    const activeTouching = touching.filter(task => task.status !== 'completed')
    const conflict = ownersForScope.length > 1
      || (activeTouching.length > 1 && touching.some(task => task.writeScopeWarnings.length > 0))
    return { scope, owners: ownersForScope, taskIds, conflict }
  })

  const conflictCount = scopeMatrix.filter(entry => entry.conflict).length
  const totalTokens = clampedSpans.reduce((sum, span) => sum + span.tokenIn + span.tokenOut, 0)

  const orgCounts: SwarmOrgCounts = {
    members: org.connected ? activePeople.length : finalAgents.length,
    teams: org.teams.length,
    agents: org.connected ? orgAgents.length : finalAgents.length,
    activeRuns: options.activeRunCount
      ?? (team !== undefined
        ? finalAgents.filter(agent => agent.inActiveSwarm && agent.status === 'running').length
        : finalAgents.filter(agent => agent.status === 'running').length),
  }

  const resolvedSourceKind: SwarmSourceKind | undefined = options.sourceKind
    ?? (!isPreview && team !== undefined ? 'session' : undefined)
  const resolvedSourceId: string | undefined = options.sourceId
    ?? (!isPreview && team !== undefined ? (leadMember?.id ?? finalAgents[0]?.sessionId ?? finalAgents[0]?.id) : undefined)
  const resolvedSourceLabel: string | undefined = options.sourceLabel
    ?? (!isPreview && team !== undefined ? (resolvedLeadDisplay ?? options.t?.('page.runSessionFallback') ?? en['page.runSessionFallback']) : undefined)

  const baseModel: SwarmViewModel = {
    isPreview,
    owners,
    orgTeams,
    orgRoles: org.roles,
    agents: finalAgents,
    tasks: normalizedTasks,
    waves: clampedWaves,
    spans: clampedSpans,
    handoffs: normalizedHandoffs,
    insights: normalizedInsights,
    stateTransitions: normalizedTransitions,
    scopeMatrix,
    conflictCount,
    totalTokens,
    timeBounds: { minMs: timelineStartMs, maxMs: timelineEndMs, spanMs },
    timelineStartMs,
    timelineEndMs,
    sessionEnded,
    orgCounts,
    ...resolvedSourceKind === undefined ? {} : { sourceKind: resolvedSourceKind },
    ...resolvedSourceId === undefined ? {} : { sourceId: resolvedSourceId },
    ...resolvedSourceLabel === undefined ? {} : { sourceLabel: resolvedSourceLabel },
  }

  if (!isPreview && options.includeCrossSurface !== false) {
    const externalEntries = synthesizeCrossSurfaceSwarmData(org, undefined, options.t)
    if (externalEntries.length > 0) {
      const currentEntry: CrossSurfaceSwarmEntry[] = team !== undefined
        && resolvedSourceKind !== undefined
        && resolvedSourceId !== undefined
        ? [{
          id: `${resolvedSourceKind}:${resolvedSourceId}`,
          sourceKind: resolvedSourceKind,
          sourceId: resolvedSourceId,
          sourceLabel: resolvedSourceLabel ?? resolvedSourceId,
          running: isLiveRun,
          hasHumanGate: finalAgents.some(agent => agent.waitingHumanGate !== undefined),
          updatedAt: timelineEndMs,
          model: baseModel,
        }]
        : []
      return {
        ...baseModel,
        crossSurfaceEntries: [...currentEntry, ...externalEntries],
      }
    }
  }

  return baseModel
}

function deriveOrgSummaryStructures(org: OrgSnapshot): {
  readonly activePeople: readonly OrgPersonRecord[]
  readonly orgAgents: readonly OrgPersonRecord[]
  readonly peopleById: ReadonlyMap<string, OrgPersonRecord>
  readonly rolesById: ReadonlyMap<string, OrgRoleRecord>
  readonly teamsById: ReadonlyMap<string, OrgSnapshot['teams'][number]>
  readonly owners: readonly SwarmHumanOwner[]
  readonly orgTeams: readonly SwarmOrgTeam[]
} {
  const activePeople = org.people.filter(person => person.status !== 'retired')
  const humanPeople = activePeople.filter(person => person.kind === 'human')
  const orgAgents = activePeople.filter(person => person.kind === 'agent')
  const peopleById = new Map(activePeople.map(person => [person.id, person]))
  const rolesById = new Map(org.roles.map(role => [role.id, role]))
  const teamsById = new Map(org.teams.map(item => [item.id, item]))

  const owners: SwarmHumanOwner[] = humanPeople
    .filter(human => org.teams.some(item => item.owner === human.id) || human.title !== undefined || humanPeople.length <= 3)
    .map((human) => {
      const owned = org.teams.filter(item => item.owner === human.id)
      const ownedTeamIds = new Set(owned.map(item => item.id))
      const waitingCount = orgAgents.reduce((sum, agent) => {
        const role = agent.roleId === undefined ? org.roles.find(r => r.holder === agent.id) : rolesById.get(agent.roleId)
        const belongs = role !== undefined && ownedTeamIds.has(role.team)
        return sum + (belongs ? (agent.waiting?.length ?? 0) : 0)
      }, 0)
      return {
        id: human.id,
        kind: human.kind,
        name: human.name,
        ...human.title === undefined ? {} : { title: human.title },
        teamsOwned: owned.map(item => item.name),
        waitingCount,
      }
    })

  const orgTeams: SwarmOrgTeam[] = org.teams.map((orgTeam) => {
    const teamRoles = org.roles.filter(role => role.team === orgTeam.id)
    const holderIds = teamRoles
      .map(role => role.holder)
      .filter((id): id is string => id !== undefined && peopleById.has(id))
    const owner = orgTeam.owner === undefined ? undefined : peopleById.get(orgTeam.owner)
    return {
      id: orgTeam.id,
      name: orgTeam.name,
      purpose: orgTeam.purpose,
      ...orgTeam.owner === undefined ? {} : { ownerId: orgTeam.owner },
      ...owner === undefined ? {} : { ownerName: owner.name },
      memberIds: [...new Set(holderIds)],
      roleCount: teamRoles.length,
      vacantCount: teamRoles.filter(role => role.holder === undefined).length,
    }
  })

  return { activePeople, orgAgents, peopleById, rolesById, teamsById, owners, orgTeams }
}

function recordGroupActorStatus(
  actorId: string,
  stepStatus: 'running' | 'ok' | 'error' | 'input-required',
  waitingHumanGate: HumanGateWaitInfo | undefined,
  actorGateById: Map<string, HumanGateWaitInfo>,
  actorStatusById: Map<string, LiveMemberStatus>,
  actorStateById: Map<string, SwarmAgentState>,
  preserveHigherPriority: boolean,
): void {
  if (waitingHumanGate !== undefined) {
    actorGateById.set(actorId, waitingHumanGate)
    actorStatusById.set(actorId, 'running')
    actorStateById.set(actorId, 'waiting')
  } else if (stepStatus === 'running') {
    actorStatusById.set(actorId, 'running')
    if (!preserveHigherPriority || actorStateById.get(actorId) !== 'waiting') {
      actorStateById.set(actorId, 'executing')
    }
  } else if (stepStatus === 'error') {
    if (!preserveHigherPriority || actorStatusById.get(actorId) !== 'running') {
      actorStatusById.set(actorId, 'failed')
    }
    if (!preserveHigherPriority || actorStateById.get(actorId) !== 'waiting') {
      actorStateById.set(actorId, 'error')
    }
  } else {
    if (!preserveHigherPriority || actorStatusById.get(actorId) === undefined) {
      actorStatusById.set(actorId, 'inactive')
    }
    if (!preserveHigherPriority || actorStateById.get(actorId) === undefined) {
      actorStateById.set(actorId, 'done')
    }
  }
}

function normalizeStepStatus(
  raw: string | undefined,
  actorKind: 'agent' | 'human',
  hasHumanPrompt: boolean,
): 'running' | 'ok' | 'error' | 'input-required' {
  const lowered = raw?.trim().toLowerCase() ?? 'running'
  if (lowered === 'input-required' || lowered === 'waiting_human' || lowered === 'awaiting_human') {
    return 'input-required'
  }
  if (actorKind === 'human' && (lowered === 'waiting' || lowered === 'pending') && hasHumanPrompt) {
    return 'input-required'
  }
  if (lowered === 'error' || lowered === 'failed' || lowered === 'stopped' || lowered === 'canceled') {
    return 'error'
  }
  if (lowered === 'ok' || lowered === 'done' || lowered === 'completed' || lowered === 'confirmed') {
    return 'ok'
  }
  return 'running'
}

const MAX_CACHED_START_ANCHORS = 128
const firstSeenStartMs = new Map<string, number>()
const completedStartAnchorKeys = new Set<string>()

function pruneStartAnchors(): void {
  if (firstSeenStartMs.size <= MAX_CACHED_START_ANCHORS) return
  for (const key of completedStartAnchorKeys) {
    firstSeenStartMs.delete(key)
    completedStartAnchorKeys.delete(key)
    if (firstSeenStartMs.size <= MAX_CACHED_START_ANCHORS) return
  }
  while (firstSeenStartMs.size > MAX_CACHED_START_ANCHORS) {
    const oldest = firstSeenStartMs.keys().next().value
    if (oldest === undefined) break
    firstSeenStartMs.delete(oldest)
  }
}

function resolveAnchoredStartMs(
  key: string,
  explicitStartMs: number | undefined,
  fallbackMs?: number,
): number {
  if (explicitStartMs !== undefined && Number.isFinite(explicitStartMs)) {
    firstSeenStartMs.set(key, explicitStartMs)
    pruneStartAnchors()
    return explicitStartMs
  }
  const cached = firstSeenStartMs.get(key)
  if (cached !== undefined) return cached
  const initial = fallbackMs !== undefined && Number.isFinite(fallbackMs) ? fallbackMs : Date.now()
  firstSeenStartMs.set(key, initial)
  pruneStartAnchors()
  return initial
}

function projectGroupWaveEntry(
  group: OrgGroupWaveRecord,
  org: OrgSnapshot,
  meta: ReturnType<typeof deriveOrgSummaryStructures>,
): CrossSurfaceSwarmEntry {
  const wave = group.activeWave
  const waveId = wave?.waveId ?? wave?.id ?? `wave-${group.id}`
  const typingSet = new Set(group.typingAgents ?? [])
  const waveAnchorKey = `wave:${group.id}:${waveId}`
  const usedAnchorKeys: string[] = [waveAnchorKey]
  const firstActivityStartedAt = group.liveActivities
    ?.map(item => (item as { readonly startedAt?: number }).startedAt)
    .find((ts): ts is number => ts !== undefined && Number.isFinite(ts))
  const explicitBaseMs = wave?.startedAt
    ?? firstActivityStartedAt
    ?? group.handoffs?.find(item => item.timestamp !== undefined)?.timestamp
  const fallbackBaseMs = resolveAnchoredStartMs(waveAnchorKey, explicitBaseMs)

  const spans: NormalizedSwarmSpan[] = []
  const actorOrder: string[] = []
  const actorKindById = new Map<string, 'agent' | 'human'>()
  const actorNameById = new Map<string, string>()
  const actorGateById = new Map<string, HumanGateWaitInfo>()
  const actorStatusById = new Map<string, LiveMemberStatus>()
  const actorStateById = new Map<string, SwarmAgentState>()

  const registerActor = (
    actorId: string,
    explicitKind?: 'agent' | 'human',
    explicitName?: string,
  ): 'agent' | 'human' => {
    const person = meta.peopleById.get(actorId)
    const resolvedKind: 'agent' | 'human' = explicitKind ?? actorKindById.get(actorId) ?? (person?.kind === 'human' ? 'human' : 'agent')
    if (!actorOrder.includes(actorId)) actorOrder.push(actorId)
    actorKindById.set(actorId, resolvedKind)
    const resolvedName = explicitName?.trim() || person?.name || actorNameById.get(actorId) || actorId
    actorNameById.set(actorId, resolvedName)
    return resolvedKind
  }

  const waveSteps = wave?.steps ?? []
  for (const [idx, step] of waveSteps.entries()) {
    const stepId = step.stepId ?? step.id ?? `step-${idx + 1}`
    const actorId = step.assigneeId ?? step.actorId ?? step.agentId ?? step.assigneeName ?? step.actorName ?? step.agentName ?? group.lead ?? `actor-${idx + 1}`
    const explicitName = step.assigneeName ?? step.actorName ?? step.agentName
    const actorKind = registerActor(actorId, step.assigneeKind ?? step.actorKind, explicitName)
    const displayName = actorNameById.get(actorId) ?? actorId
    const prompt = step.humanPrompt ?? step.prompt
    const stepStatus = normalizeStepStatus(step.status, actorKind, prompt !== undefined)
    const waitingHumanGate: HumanGateWaitInfo | undefined = stepStatus === 'input-required'
      ? { waveId, stepId, ...prompt === undefined ? {} : { humanPrompt: prompt } }
      : undefined
    const startMs = step.startMs ?? step.startedAt ?? (fallbackBaseMs + idx * 1_500)
    const rawEndMs = step.endMs ?? step.endedAt
    const durationMs = step.durationMs ?? (rawEndMs !== undefined && rawEndMs >= startMs ? Math.max(1, rawEndMs - startMs) : (stepStatus === 'ok' ? 1_200 : 1_500))
    const endMs = rawEndMs ?? (stepStatus === 'ok' || stepStatus === 'error' ? startMs + durationMs : undefined)
    const spanKind = step.kind ?? (actorKind === 'human' ? 'handoff' : (actorId === group.lead || idx === 0 ? 'orchestrator' : 'worker'))
    const spanLabel = summarizeSpanLabel(step.label ?? step.title ?? step.objective ?? step.summary ?? prompt ?? displayName)

    spans.push({
      id: `grp-${group.id}-${stepId}` as TeamSpanId,
      agentId: `group:${group.id}:${actorId}`,
      agentName: displayName,
      kind: spanKind,
      label: spanLabel,
      startMs,
      ...endMs === undefined ? {} : { endMs },
      durationMs,
      tokenIn: step.tokenIn ?? 0,
      tokenOut: step.tokenOut ?? 0,
      status: stepStatus === 'input-required' ? 'running' : stepStatus,
      depth: actorId === group.lead || idx === 0 ? 0 : 1,
      actorKind,
      stepStatus,
      ...waitingHumanGate === undefined ? {} : { waitingHumanGate },
    })

    recordGroupActorStatus(
      actorId,
      stepStatus,
      waitingHumanGate,
      actorGateById,
      actorStatusById,
      actorStateById,
      true,
    )
  }

  const activities = group.liveActivities ?? []
  for (const [idx, act] of activities.entries()) {
    const actorId = act.actorId ?? act.agentId ?? act.agent ?? act.agentName ?? act.actorName ?? `activity-actor-${idx + 1}`
    const actorKind = registerActor(actorId, act.actorKind, act.agentName ?? act.actorName)
    const displayName = actorNameById.get(actorId) ?? actorId
    const hasStepSpan = spans.some(span => span.agentId === `group:${group.id}:${actorId}`)
    if (hasStepSpan) continue
    const prompt = act.humanPrompt
    const rawActivityStatus = act.status ?? (act.phase === 'waiting-approval' ? 'input-required' : act.phase !== undefined ? 'running' : undefined)
    const stepStatus = normalizeStepStatus(rawActivityStatus, actorKind, prompt !== undefined)
    const actWaveId = act.waveId ?? waveId
    const actStepId = act.stepId ?? act.id ?? `activity-${idx + 1}`
    const waitingHumanGate: HumanGateWaitInfo | undefined = stepStatus === 'input-required'
      ? { waveId: actWaveId, stepId: actStepId, ...prompt === undefined ? {} : { humanPrompt: prompt } }
      : undefined
    const actAnchorKey = `${actWaveId}:${actorId}`
    usedAnchorKeys.push(actAnchorKey)
    const explicitStartedAt = (act as { readonly startedAt?: number }).startedAt
    const startMs = resolveAnchoredStartMs(
      actAnchorKey,
      explicitStartedAt,
      stepStatus === 'ok' || stepStatus === 'error' ? fallbackBaseMs + idx * 1_000 : undefined,
    )

    spans.push({
      id: `grp-${group.id}-act-${actStepId}` as TeamSpanId,
      agentId: `group:${group.id}:${actorId}`,
      agentName: displayName,
      kind: actorKind === 'human' ? 'handoff' : 'worker',
      label: summarizeSpanLabel(act.label ?? act.stepTitle ?? act.currentToolLabel ?? act.summary ?? prompt ?? displayName),
      startMs,
      durationMs: 1_200,
      tokenIn: 0,
      tokenOut: 0,
      status: stepStatus === 'input-required' ? 'running' : stepStatus,
      depth: 1,
      actorKind,
      stepStatus,
      ...waitingHumanGate === undefined ? {} : { waitingHumanGate },
    })

    recordGroupActorStatus(
      actorId,
      stepStatus,
      waitingHumanGate,
      actorGateById,
      actorStatusById,
      actorStateById,
      false,
    )
  }

  const rawHandoffs = group.handoffs ?? []
  const handoffs: SwarmHandoffSnapshot[] = rawHandoffs.map((ho, idx) => {
    registerActor(ho.from)
    registerActor(ho.to)
    const fromName = actorNameById.get(ho.from) ?? ho.from
    const toName = actorNameById.get(ho.to) ?? ho.to
    return {
      id: (ho.id ?? ho.threadId ?? `grp-${group.id}-ho-${idx + 1}`) as TeamHandoffId,
      fromAgent: fromName,
      toAgent: toName,
      timestamp: ho.timestamp ?? (fallbackBaseMs + idx * 1_000),
      packet: {
        objective: ho.objective ?? ho.summary ?? `${fromName} → ${toName}`,
        constraints: [],
        keyFacts: [],
        artifactPaths: [],
        tokenBudget: 0,
        compressionRatio: 1,
      },
    }
  })

  for (const typingId of typingSet) {
    registerActor(typingId)
    actorStatusById.set(typingId, 'running')
    if (actorStateById.get(typingId) !== 'waiting') actorStateById.set(typingId, 'executing')
  }

  if (actorOrder.length === 0) {
    for (const memberId of group.members ?? []) {
      registerActor(memberId)
    }
  }

  let minMs = Number.POSITIVE_INFINITY
  let maxMs = 0
  for (const span of spans) {
    if (span.startMs < minMs) minMs = span.startMs
    const end = span.endMs ?? (span.startMs + (span.durationMs ?? 1_000))
    if (end > maxMs) maxMs = end
  }
  for (const ho of handoffs) {
    if (ho.timestamp < minMs) minMs = ho.timestamp
    if (ho.timestamp > maxMs) maxMs = ho.timestamp
  }
  if (!Number.isFinite(minMs)) {
    minMs = fallbackBaseMs
    maxMs = fallbackBaseMs + 1_000
  }
  const timelineStartMs = minMs
  const timelineEndMs = Math.max(timelineStartMs + 1, maxMs)
  const spanMs = Math.max(1, timelineEndMs - timelineStartMs)

  const hasHumanGate = actorGateById.size > 0
  const isRunningWave = hasHumanGate
    || spans.some(span => span.status === 'running')
    || typingSet.size > 0
    || wave?.status === 'running'
    || wave?.status === 'input-required'
  if (isRunningWave) {
    for (const key of usedAnchorKeys) completedStartAnchorKeys.delete(key)
  } else {
    for (const key of usedAnchorKeys) completedStartAnchorKeys.add(key)
    pruneStartAnchors()
  }
  const sessionEnded = !isRunningWave && spans.length > 0

  const agents: SwarmAgentNode[] = actorOrder.map((actorId, idx) => {
    const person = meta.peopleById.get(actorId)
    const actorKind = actorKindById.get(actorId) ?? (person?.kind === 'human' ? 'human' : 'agent')
    const displayName = actorNameById.get(actorId) ?? actorId
    const role = person?.roleId === undefined
      ? org.roles.find(r => r.holder === person?.id)
      : meta.rolesById.get(person.roleId)
    const orgTeam = role === undefined ? undefined : meta.teamsById.get(role.team)
    const owner = orgTeam?.owner === undefined ? undefined : meta.peopleById.get(orgTeam.owner)
    const gate = actorGateById.get(actorId)
    const status: LiveMemberStatus = actorStatusById.get(actorId)
      ?? (typingSet.has(actorId) ? 'running' : 'inactive')
    const machineState: SwarmAgentState = actorStateById.get(actorId)
      ?? (gate !== undefined ? 'waiting' : status === 'running' ? 'executing' : 'done')
    const agentSpans = spans.filter(span => span.agentId === `group:${group.id}:${actorId}`)
    const tokenIn = agentSpans.reduce((sum, span) => sum + span.tokenIn, 0)
    const tokenOut = agentSpans.reduce((sum, span) => sum + span.tokenOut, 0)

    return {
      id: `group:${group.id}:${actorId}` as SessionId,
      ...person !== undefined ? { residentId: person.id } : {},
      name: actorId,
      displayName,
      avatarSeed: person?.id ?? actorId,
      role: actorId === group.lead || idx === 0 ? 'lead' : 'teammate',
      ...role !== undefined
        ? { roleTitle: role.name }
        : (person?.title !== undefined ? { roleTitle: person.title } : {}),
      ...orgTeam === undefined ? {} : { teamId: orgTeam.id, teamName: orgTeam.name },
      ...owner === undefined ? {} : { ownerId: owner.id, ownerName: owner.name },
      phase: status === 'failed' ? 'failed' : 'active',
      status,
      machineState,
      loopPhase: deriveLoopPhase(machineState),
      iteration: Math.max(1, agentSpans.length),
      ...person?.model === undefined ? {} : { model: person.model },
      assignedTasks: [],
      waitingItems: actorKind === 'agent' ? (person?.waiting ?? []) : [],
      tools: actorKind === 'agent' ? toolsFromPerms(person?.perms) : [],
      tokenIn,
      tokenOut,
      contextFillRatio: Math.min(0.96, (tokenIn + tokenOut) / 32_000),
      fromOrg: person !== undefined,
      inActiveSwarm: true,
      actorKind,
      ...gate === undefined ? {} : { waitingHumanGate: gate },
    }
  })

  const waves: SwarmWaveSnapshot[] = wave === undefined
    ? []
    : [{
      id: waveId as TeamWaveId,
      label: wave.label ?? wave.title ?? wave.summary ?? group.name,
      status: isRunningWave ? 'running' : (wave.status === 'failed' || wave.status === 'error' ? 'failed' : 'completed'),
      taskIds: [],
      memberNames: agents.map(agent => agent.displayName),
      parentAgent: actorNameById.get(wave.lead ?? group.lead ?? actorOrder[0] ?? '') ?? group.name,
      startedAt: timelineStartMs,
      ...isRunningWave ? {} : { endedAt: wave.endedAt ?? timelineEndMs },
    }]

  const totalTokens = spans.reduce((sum, span) => sum + span.tokenIn + span.tokenOut, 0)
  const model: SwarmViewModel = {
    isPreview: false,
    owners: meta.owners,
    orgTeams: meta.orgTeams,
    orgRoles: org.roles,
    agents,
    tasks: [],
    waves,
    spans,
    handoffs,
    insights: [],
    stateTransitions: [],
    scopeMatrix: [],
    conflictCount: 0,
    totalTokens,
    timeBounds: { minMs: timelineStartMs, maxMs: timelineEndMs, spanMs },
    timelineStartMs,
    timelineEndMs,
    sessionEnded,
    orgCounts: {
      members: org.connected ? meta.activePeople.length : agents.length,
      teams: org.teams.length,
      agents: org.connected ? meta.orgAgents.length : agents.filter(agent => agent.actorKind !== 'human').length,
      activeRuns: isRunningWave ? 1 : 0,
    },
    sourceKind: 'group',
    sourceId: group.id,
    sourceLabel: group.name,
    waveId,
  }

  return {
    id: `group:${group.id}`,
    sourceKind: 'group',
    sourceId: group.id,
    sourceLabel: group.name,
    waveId,
    groupId: group.id,
    running: isRunningWave,
    hasHumanGate,
    updatedAt: timelineEndMs,
    model,
  }
}

function projectRunEntry(
  run: OrgRunRecord,
  goalById: ReadonlyMap<string, OrgGoalRecord>,
  goalByProject: ReadonlyMap<string, OrgGoalRecord>,
  org: OrgSnapshot,
  meta: ReturnType<typeof deriveOrgSummaryStructures>,
): CrossSurfaceSwarmEntry | undefined {
  const matchedGoal = run.goal !== undefined
    ? goalById.get(run.goal)
    : (run.project !== undefined ? goalByProject.get(run.project) : undefined)
  const isGoalRun = run.goal !== undefined || (run.task === undefined && matchedGoal !== undefined)
  const isTaskRun = run.task !== undefined
  const loweredStatus = run.status.trim().toLowerCase()
  const isRunning = loweredStatus === 'running' || loweredStatus === 'planned'
  if (!isTaskRun && !isGoalRun && !isRunning) return undefined

  const sourceKind: SwarmSourceKind = isGoalRun ? 'goal' : 'task'
  const sourceId = isGoalRun ? (run.goal ?? matchedGoal?.id ?? run.id) : (run.task ?? run.id)
  const sourceLabel = run.title

  const person = meta.peopleById.get(run.agent)
  const actorKind: 'agent' | 'human' = person?.kind === 'human' ? 'human' : 'agent'
  const displayName = person?.name ?? run.agent
  const role = person?.roleId === undefined
    ? org.roles.find(r => r.holder === person?.id)
    : meta.rolesById.get(person.roleId)
  const orgTeam = role === undefined ? undefined : meta.teamsById.get(role.team)
  const owner = orgTeam?.owner === undefined ? undefined : meta.peopleById.get(orgTeam.owner)
  const memberStatus: LiveMemberStatus = loweredStatus === 'running'
    ? 'running'
    : loweredStatus === 'planned'
      ? 'provisioning'
      : loweredStatus === 'stopped' || loweredStatus === 'failed'
        ? 'failed'
        : 'inactive'
  const machineState: SwarmAgentState = loweredStatus === 'running'
    ? 'executing'
    : loweredStatus === 'planned'
      ? 'planning'
      : loweredStatus === 'stopped' || loweredStatus === 'failed'
        ? 'error'
        : 'done'

  const runAnchorKey = `run:${run.id}`
  const startMs = resolveAnchoredStartMs(runAnchorKey, run.startedAt)
  if (isRunning) {
    completedStartAnchorKeys.delete(runAnchorKey)
  } else {
    completedStartAnchorKeys.add(runAnchorKey)
    pruneStartAnchors()
  }
  const endMs = run.endedAt ?? (isRunning ? undefined : startMs + 2_000)
  const durationMs = endMs !== undefined && endMs >= startMs ? Math.max(1, endMs - startMs) : 1_500
  const timelineStartMs = startMs
  const timelineEndMs = Math.max(timelineStartMs + 1, endMs ?? (startMs + durationMs))
  const spanMs = Math.max(1, timelineEndMs - timelineStartMs)

  const agentNodeId = (run.session ?? `run:${run.id}:${run.agent}`) as SessionId
  const taskView: TeamTaskView = {
    id: (run.task ?? run.id) as TeamTaskId,
    revision: 1,
    subject: run.title,
    description: matchedGoal?.title ?? run.title,
    status: isRunning ? 'in_progress' : 'completed',
    ownerName: displayName,
    blockedBy: [],
    writeScopes: [],
    ready: !isRunning,
    writeScopeWarnings: [],
  }
  const span: NormalizedSwarmSpan = {
    id: `run-span-${run.id}` as TeamSpanId,
    agentId: agentNodeId,
    agentName: displayName,
    kind: 'worker',
    label: summarizeSpanLabel(run.title),
    startMs,
    ...endMs === undefined ? {} : { endMs },
    durationMs,
    tokenIn: 0,
    tokenOut: 0,
    status: isRunning ? 'running' : (memberStatus === 'failed' ? 'error' : 'ok'),
    depth: 0,
    actorKind,
  }
  const agentNode: SwarmAgentNode = {
    id: agentNodeId,
    ...run.session === undefined ? {} : { sessionId: run.session as SessionId },
    ...person !== undefined ? { residentId: person.id } : {},
    name: run.agent,
    displayName,
    avatarSeed: person?.id ?? run.agent,
    role: 'lead',
    ...role === undefined ? {} : { roleTitle: role.name },
    ...orgTeam === undefined ? {} : { teamId: orgTeam.id, teamName: orgTeam.name },
    ...owner === undefined ? {} : { ownerId: owner.id, ownerName: owner.name },
    phase: memberStatus === 'failed' ? 'failed' : (memberStatus === 'provisioning' ? 'provisioning' : 'active'),
    status: memberStatus,
    machineState,
    loopPhase: deriveLoopPhase(machineState),
    iteration: 1,
    ...person?.model === undefined ? {} : { model: person.model },
    assignedTasks: [taskView],
    waitingItems: actorKind === 'agent' ? (person?.waiting ?? []) : [],
    tools: actorKind === 'agent' ? toolsFromPerms(person?.perms) : [],
    tokenIn: 0,
    tokenOut: 0,
    contextFillRatio: 0,
    fromOrg: person !== undefined,
    inActiveSwarm: true,
    actorKind,
  }

  const model: SwarmViewModel = {
    isPreview: false,
    owners: meta.owners,
    orgTeams: meta.orgTeams,
    orgRoles: org.roles,
    agents: [agentNode],
    tasks: [taskView],
    waves: [],
    spans: [span],
    handoffs: [],
    insights: [],
    stateTransitions: [],
    scopeMatrix: [],
    conflictCount: 0,
    totalTokens: 0,
    timeBounds: { minMs: timelineStartMs, maxMs: timelineEndMs, spanMs },
    timelineStartMs,
    timelineEndMs,
    sessionEnded: !isRunning,
    orgCounts: {
      members: org.connected ? meta.activePeople.length : 1,
      teams: org.teams.length,
      agents: org.connected ? meta.orgAgents.length : (actorKind === 'agent' ? 1 : 0),
      activeRuns: isRunning ? 1 : 0,
    },
    sourceKind,
    sourceId,
    sourceLabel,
  }

  return {
    id: `run:${run.id}`,
    sourceKind,
    sourceId,
    sourceLabel,
    runId: run.id,
    running: isRunning,
    hasHumanGate: false,
    updatedAt: timelineEndMs,
    model,
  }
}

/**
 * Synthesize selectable cross-surface Swarm entries across Messages group collaboration waves
 * (`sourceKind: 'group'`), Task/Goal runs (`sourceKind: 'task' | 'goal'`), and Work Sessions
 * (`sourceKind: 'session'`).
 * @param orgSnapshot - live workspace Org snapshot including optional `groups`, `runs`, and `goals`.
 * @param existingSessionsData - optional work-session Swarm projections to include alongside Org surfaces.
 * @param t - optional localized translator bound to `agent-team`.
 * @returns ordered array of {@link CrossSurfaceSwarmEntry} ready for SwarmWorkbench selection and rendering.
 */
export function synthesizeCrossSurfaceSwarmData(
  orgSnapshot: OrgSnapshot,
  existingSessionsData?: readonly ExistingSwarmSessionInput[],
  t?: TranslateNS<typeof NS>,
): readonly CrossSurfaceSwarmEntry[] {
  const entries: CrossSurfaceSwarmEntry[] = []
  const meta = deriveOrgSummaryStructures(orgSnapshot)

  // 1. Messages Group Waves (`activeWave`, `liveActivities`, or `handoffs`).
  for (const group of orgSnapshot.groups ?? []) {
    const hasWaveActivity = group.activeWave !== undefined
      || (group.liveActivities?.length ?? 0) > 0
      || (group.handoffs?.length ?? 0) > 0
    if (!hasWaveActivity) continue
    entries.push(projectGroupWaveEntry(group, orgSnapshot, meta))
  }

  // 2. Task / Goal Runs (`run` entities linked to tasks, goals, or active work).
  const goalById = new Map<string, OrgGoalRecord>()
  const goalByProject = new Map<string, OrgGoalRecord>()
  for (const goal of orgSnapshot.goals ?? []) {
    goalById.set(goal.id, goal)
    for (const projectId of goal.projects ?? []) {
      if (!goalByProject.has(projectId)) goalByProject.set(projectId, goal)
    }
  }
  for (const run of orgSnapshot.runs ?? []) {
    const projected = projectRunEntry(run, goalById, goalByProject, orgSnapshot, meta)
    if (projected !== undefined) entries.push(projected)
  }

  // 3. Work Sessions (`agentTeam` projections).
  for (const session of existingSessionsData ?? []) {
    const model = deriveUnifiedSwarmModel({
      team: session.team,
      org: orgSnapshot,
      liveRunning: session.liveRunning,
      liveModels: session.liveModels,
      activeRunCount: session.running === true ? 1 : 0,
      isPreview: false,
      t,
      sourceKind: 'session',
      sourceId: session.sessionId,
      sourceLabel: session.title,
      includeCrossSurface: false,
    })
    entries.push({
      id: `session:${session.sessionId}`,
      sourceKind: 'session',
      sourceId: session.sessionId,
      sourceLabel: session.title,
      running: session.running ?? !model.sessionEnded,
      hasHumanGate: model.agents.some(agent => agent.waitingHumanGate !== undefined),
      updatedAt: session.updatedAt ?? model.timelineEndMs,
      model,
    })
  }

  return entries.toSorted((left, right) => {
    if (left.hasHumanGate !== right.hasHumanGate) return left.hasHumanGate ? -1 : 1
    if (left.running !== right.running) return left.running ? -1 : 1
    return right.updatedAt - left.updatedAt
  })
}

/**
 * Resolve one {@link SwarmAgentNode} by protocol name, resident id, display name, or the `'lead'` role alias.
 * @param model - unified Swarm view-model.
 * @param nameOrId - agent protocol name, resident id, display name, or `'lead'`.
 * @returns matching agent node, or undefined when none matches.
 */
export function resolveSwarmAgent(model: SwarmViewModel, nameOrId: string): SwarmAgentNode | undefined {
  const direct = model.agents.find(a => a.name === nameOrId || a.residentId === nameOrId || a.displayName === nameOrId)
  if (direct !== undefined) return direct
  if (nameOrId.trim().toLowerCase() === 'lead') {
    return model.agents.find(a => a.role === 'lead') ?? model.agents[0]
  }
  return undefined
}

/**
 * Derive a normalized {@link SwarmViewModel} from one durable `TeamProjection`,
 * optional live turn statuses and models, and optional live Org snapshot.
 * @param team - durable `agentTeam` projection for one Lead Session.
 * @param liveRunning - optional map of SessionId to live running flag.
 * @param liveModels - optional map of SessionId to selected model name.
 * @param isPreview - whether this model represents an explicit simulated wave preview.
 * @param org - optional live workspace Org snapshot for canonical identity binding.
 * @param t - optional localized translator for fallback worker role labels.
 * @returns normalized model consumed by all 15 Affect-UI views.
 */
export function deriveSwarmViewModel(
  team: TeamProjection,
  liveRunning: ReadonlyMap<SessionId, boolean> = new Map(),
  liveModels: ReadonlyMap<SessionId, string> = new Map(),
  isPreview = false,
  org?: OrgSnapshot,
  t?: TranslateNS<typeof NS>,
): SwarmViewModel {
  return deriveUnifiedSwarmModel({
    team,
    org,
    liveRunning,
    liveModels,
    isPreview,
    t,
  })
}

/**
 * Construct an opt-in simulated live wave preview populated strictly with the workspace's
 * REAL Org agents and human owners (never invented strangers) so users can inspect telemetry-rich
 * views like Flame, Lanes, and Waterfall before launching their first live Swarm run.
 * @param t - localized translation function bound to the `agent-team` namespace.
 * @param org - live workspace Org snapshot supplying real agent names, seeds, models, and owners.
 * @returns a simulated {@link SwarmViewModel} with `isPreview: true`.
 */
export function buildPreviewSwarmModel(
  t: TranslateNS<typeof NS>,
  org: OrgSnapshot = EMPTY_ORG_SNAPSHOT,
): SwarmViewModel {
  const baseTime = Date.now() - 12 * 60_000
  const realOrgAgents = org.people.filter(person => person.kind === 'agent' && person.status !== 'retired')

  const leadAgent = realOrgAgents[0]
  const workerA = realOrgAgents[1]
  const workerB = realOrgAgents[2]

  const leadId = (leadAgent ? `org:${leadAgent.id}` : 'preview-lead') as SessionId
  const leadName = leadAgent?.id ?? 'lead'
  const leadDisplay = leadAgent?.name ?? t('role.lead')

  const workerAId = (workerA ? `org:${workerA.id}` : 'preview-worker-1') as SessionId
  const workerAName = workerA?.id ?? (leadAgent ? `${leadAgent.id}-branch-1` : 'branch-1')
  const workerADisplay = workerA?.name ?? (leadAgent ? `${leadAgent.name} · ${t('preview.slot1')}` : t('preview.slot1'))

  const workerBId = (workerB ? `org:${workerB.id}` : 'preview-worker-2') as SessionId
  const workerBName = workerB?.id ?? (leadAgent ? `${leadAgent.id}-branch-2` : 'branch-2')
  const workerBDisplay = workerB?.name ?? (leadAgent ? `${leadAgent.name} · ${t('preview.slot2')}` : t('preview.slot2'))

  const task1 = 'task-1' as TeamTaskId
  const task2 = 'task-2' as TeamTaskId
  const task3 = 'task-3' as TeamTaskId
  const spanRoot = 'span-orch-1' as TeamSpanId
  const spanA = 'span-work-1' as TeamSpanId
  const spanB = 'span-work-2' as TeamSpanId
  const spanHandoff = 'span-ho-1' as TeamSpanId
  const spanTool = 'span-tool-1' as TeamSpanId
  const spanSynth = 'span-synth-1' as TeamSpanId

  const workerAModel = workerA?.model ?? leadAgent?.model
  const workerBModel = workerB?.model ?? leadAgent?.model

  const members: TeamMemberProjection[] = [
    {
      id: leadId,
      name: leadName,
      role: 'lead',
      phase: 'active',
      displayName: leadDisplay,
      ...leadAgent === undefined ? {} : { residentId: leadAgent.id, avatarSeed: leadAgent.id },
      ...leadAgent?.model === undefined ? {} : { model: leadAgent.model },
    },
    {
      id: workerAId,
      name: workerAName,
      role: 'teammate',
      phase: 'active',
      displayName: workerADisplay,
      ...workerA === undefined
        ? (leadAgent === undefined ? {} : { avatarSeed: `${leadAgent.id}-1` })
        : { residentId: workerA.id, avatarSeed: workerA.id },
      ...workerAModel === undefined ? {} : { model: workerAModel },
    },
    {
      id: workerBId,
      name: workerBName,
      role: 'teammate',
      phase: 'active',
      displayName: workerBDisplay,
      ...workerB === undefined
        ? (leadAgent === undefined ? {} : { avatarSeed: `${leadAgent.id}-2` })
        : { residentId: workerB.id, avatarSeed: workerB.id },
      ...workerBModel === undefined ? {} : { model: workerBModel },
    },
  ]

  const projection: TeamProjection = {
    members,
    tasks: [
      {
        id: task1,
        revision: 2,
        subject: t('preview.task1Subject'),
        description: t('preview.task1Desc'),
        status: 'in_progress',
        ownerName: workerAName,
        blockedBy: [],
        writeScopes: ['packages/experimental/agent-team', 'packages/shared/schema.ts'],
        ready: false,
        writeScopeWarnings: ['write scopes overlap with task-3'],
      },
      {
        id: task2,
        revision: 2,
        subject: t('preview.task2Subject'),
        description: t('preview.task2Desc'),
        status: 'completed',
        ownerName: workerBName,
        blockedBy: [],
        writeScopes: ['packages/experimental/client-ui-agent-team'],
        ready: false,
        writeScopeWarnings: [],
      },
      {
        id: task3,
        revision: 1,
        subject: t('preview.task3Subject'),
        description: t('preview.task3Desc'),
        status: 'pending',
        ownerName: leadName,
        blockedBy: [task1, task2],
        writeScopes: ['packages/shared/schema.ts', 'packages/client/ui-theme'],
        ready: false,
        writeScopeWarnings: ['write scopes overlap with task-1'],
      },
    ],
    waves: [
      {
        id: 'wave-1' as TeamWaveId,
        label: t('preview.wave1'),
        status: 'running',
        taskIds: [task1, task2],
        memberNames: [workerAName, workerBName],
        parentAgent: leadName,
        startedAt: baseTime,
      },
      {
        id: 'wave-2' as TeamWaveId,
        label: t('preview.wave2'),
        status: 'queued',
        taskIds: [task3],
        memberNames: [leadName],
        parentAgent: leadName,
        startedAt: baseTime + 420_000,
      },
    ],
    spans: [
      {
        id: spanRoot,
        agentId: leadId,
        agentName: leadName,
        kind: 'orchestrator',
        label: t('preview.spanOrchestrator'),
        startMs: baseTime,
        endMs: baseTime + 110_000,
        durationMs: 1_120,
        tokenIn: 1_420,
        tokenOut: 540,
        status: 'ok',
        depth: 0,
      },
      {
        id: spanA,
        parentSpanId: spanRoot,
        agentId: workerAId,
        agentName: workerAName,
        kind: 'worker',
        label: t('preview.spanApi'),
        startMs: baseTime + 90_000,
        endMs: baseTime + 520_000,
        durationMs: 4_180,
        tokenIn: 3_850,
        tokenOut: 1_920,
        status: 'running',
        depth: 1,
      },
      {
        id: spanB,
        parentSpanId: spanRoot,
        agentId: workerBId,
        agentName: workerBName,
        kind: 'worker',
        label: t('preview.spanUi'),
        startMs: baseTime + 110_000,
        endMs: baseTime + 430_000,
        durationMs: 3_150,
        tokenIn: 4_120,
        tokenOut: 2_680,
        status: 'ok',
        depth: 1,
      },
      {
        id: spanHandoff,
        parentSpanId: spanB,
        agentId: workerBId,
        agentName: workerBName,
        kind: 'handoff',
        label: t('preview.spanHandoff'),
        startMs: baseTime + 430_000,
        endMs: baseTime + 475_000,
        durationMs: 450,
        tokenIn: 780,
        tokenOut: 210,
        status: 'ok',
        depth: 2,
      },
      {
        id: spanTool,
        parentSpanId: spanA,
        agentId: workerAId,
        agentName: workerAName,
        kind: 'tool',
        label: t('preview.spanTool'),
        startMs: baseTime + 480_000,
        endMs: baseTime + 640_000,
        durationMs: 1_650,
        tokenIn: 1_940,
        tokenOut: 890,
        status: 'ok',
        depth: 2,
      },
      {
        id: spanSynth,
        parentSpanId: spanRoot,
        agentId: leadId,
        agentName: leadName,
        kind: 'synthesis',
        label: t('preview.spanSynth'),
        startMs: baseTime + 640_000,
        endMs: baseTime + 720_000,
        durationMs: 900,
        tokenIn: 1_680,
        tokenOut: 720,
        status: 'ok',
        depth: 0,
      },
    ],
    handoffs: [
      {
        id: 'handoff-1' as TeamHandoffId,
        fromAgent: leadName,
        toAgent: workerAName,
        timestamp: baseTime + 88_000,
        taskId: task1,
        packet: {
          objective: t('preview.handoff1Obj'),
          constraints: [t('preview.handoff1Constraint1'), t('preview.handoff1Constraint2')],
          keyFacts: [t('preview.handoff1Fact1'), t('preview.handoff1Fact2')],
          artifactPaths: ['packages/experimental/agent-team/src/roster.ts', 'packages/experimental/agent-team/src/org-bridge.ts'],
          tokenBudget: 4_000,
          compressionRatio: 0.84,
          droppedNoiseSummary: t('preview.handoff1Noise'),
        },
      },
      {
        id: 'handoff-2' as TeamHandoffId,
        fromAgent: workerBName,
        toAgent: leadName,
        timestamp: baseTime + 435_000,
        taskId: task3,
        packet: {
          objective: t('preview.handoff2Obj'),
          constraints: [t('preview.handoff2Constraint1')],
          keyFacts: [t('preview.handoff2Fact1')],
          artifactPaths: ['packages/experimental/client-ui-agent-team/src/client/SwarmWorkbench.tsx'],
          tokenBudget: 3_000,
          compressionRatio: 0.91,
          droppedNoiseSummary: t('preview.handoff2Noise'),
        },
      },
    ],
    insights: [
      {
        id: 'insight-1' as TeamInsightId,
        key: 'org.unified-identity',
        kind: 'decision',
        summary: t('preview.insight1Summary'),
        authorAgent: workerAName,
        confidence: 0.96,
        tags: ['org', 'swarm'],
        linksTo: ['schema.shared-contention'],
        timestamp: baseTime + 210_000,
        revision: 1,
      },
      {
        id: 'insight-2' as TeamInsightId,
        key: 'ui.locale-routing',
        kind: 'fact',
        summary: t('preview.insight2Summary'),
        authorAgent: workerBName,
        confidence: 0.99,
        tags: ['i18n', 'ui'],
        linksTo: ['artifact.gate-report'],
        timestamp: baseTime + 320_000,
        revision: 1,
      },
      {
        id: 'insight-3' as TeamInsightId,
        key: 'artifact.gate-report',
        kind: 'artifact',
        summary: t('preview.insight3Summary'),
        authorAgent: leadName,
        confidence: 0.94,
        tags: ['verify', 'ci'],
        linksTo: ['org.unified-identity'],
        timestamp: baseTime + 540_000,
        revision: 1,
      },
      {
        id: 'insight-4' as TeamInsightId,
        key: 'schema.shared-contention',
        kind: 'risk',
        summary: t('preview.insight4Summary'),
        authorAgent: leadName,
        confidence: 0.88,
        tags: ['scope', 'dag'],
        linksTo: ['org.unified-identity', 'artifact.gate-report'],
        timestamp: baseTime + 590_000,
        revision: 2,
      },
    ],
    stateTransitions: [
      { agentName: leadName, from: 'idle', to: 'planning', timestamp: baseTime, reason: t('preview.reasonPlan') },
      { agentName: leadName, from: 'planning', to: 'executing', timestamp: baseTime + 80_000, reason: t('preview.reasonExec') },
      { agentName: workerAName, from: 'idle', to: 'executing', timestamp: baseTime + 90_000, reason: t('preview.reasonExec') },
      { agentName: workerBName, from: 'executing', to: 'handoff', timestamp: baseTime + 430_000, reason: t('preview.reasonHandoff') },
      { agentName: workerBName, from: 'handoff', to: 'done', timestamp: baseTime + 475_000, reason: t('preview.reasonVerify') },
      { agentName: leadName, from: 'executing', to: 'verifying', timestamp: baseTime + 640_000, reason: t('preview.reasonVerify') },
    ],
  }

  const liveRunning = new Map<SessionId, boolean>([
    [leadId, true],
    [workerAId, true],
    [workerBId, false],
  ])
  return deriveUnifiedSwarmModel({
    team: projection,
    org,
    liveRunning,
    isPreview: true,
    activeRunCount: 1,
  })
}

const VALID_AGENT_STATES = new Set<SwarmAgentState>([
  'idle',
  'planning',
  'executing',
  'handoff',
  'waiting',
  'verifying',
  'done',
  'error',
])

function coerceSwarmAgentState(raw: string): SwarmAgentState {
  const lowered = raw.trim().toLowerCase()
  if (VALID_AGENT_STATES.has(lowered as SwarmAgentState)) return lowered as SwarmAgentState
  if (lowered === 'running' || lowered === 'working' || lowered === 'active') return 'executing'
  if (lowered === 'thinking') return 'planning'
  if (lowered === 'input-required' || lowered === 'blocked') return 'waiting'
  if (lowered === 'completed' || lowered === 'ok' || lowered === 'stopped') return 'done'
  if (lowered === 'failed') return 'error'
  return 'idle'
}

function mapHistorySpanKind(kind: SwarmHistorySpanRecord['kind']): NormalizedSwarmSpan['kind'] {
  switch (kind) {
    case 'orchestrator':
    case 'worker':
    case 'tool':
    case 'handoff':
    case 'synthesis':
      return kind
    case 'human':
      return 'orchestrator'
    case 'bus':
      return 'handoff'
    case 'run':
      return 'worker'
    case 'insight':
      return 'synthesis'
  }
}

function mapHistorySpanStatus(status: SwarmHistorySpanRecord['status']): NormalizedSwarmSpan['status'] {
  switch (status) {
    case 'running':
    case 'ok':
    case 'error':
      return status
    case 'waiting':
      return 'running'
    case 'stopped':
      return 'ok'
  }
}

function mapHistoryWaveStatus(status: string): SwarmWaveSnapshot['status'] {
  const lowered = status.trim().toLowerCase()
  if (lowered === 'queued' || lowered === 'todo' || lowered === 'pending') return 'queued'
  if (lowered === 'running' || lowered === 'in_progress' || lowered === 'input-required' || lowered === 'verifying') return 'running'
  if (lowered === 'failed' || lowered === 'error') return 'failed'
  return 'completed'
}

function mapHistoryTaskStatus(status: string): TeamTaskView['status'] {
  const lowered = status.trim().toLowerCase()
  if (lowered === 'completed' || lowered === 'done' || lowered === 'ok') return 'completed'
  if (lowered === 'in_progress' || lowered === 'running' || lowered === 'verifying') return 'in_progress'
  return 'pending'
}

function convertHistorySpan(
  record: SwarmHistorySpanRecord,
  playheadMs: number | null,
): NormalizedSwarmSpan {
  const baseEnd = record.endMs
  const isActiveAtPlayhead = playheadMs !== null
    && record.startMs <= playheadMs
    && (baseEnd === undefined || baseEnd > playheadMs)
  const effectiveEnd = isActiveAtPlayhead
    ? playheadMs
    : baseEnd
  const durationMs = effectiveEnd !== undefined && effectiveEnd >= record.startMs
    ? Math.max(1, effectiveEnd - record.startMs)
    : Math.max(1, record.durationMs ?? 1)

  return {
    id: record.id as TeamSpanId,
    ...record.parentSpanId === undefined ? {} : { parentSpanId: record.parentSpanId as TeamSpanId },
    agentId: record.agentId,
    agentName: record.agentName,
    kind: mapHistorySpanKind(record.kind),
    label: summarizeSpanLabel(record.label),
    startMs: record.startMs,
    ...effectiveEnd === undefined ? {} : { endMs: effectiveEnd },
    durationMs,
    tokenIn: record.tokenIn,
    tokenOut: record.tokenOut,
    status: isActiveAtPlayhead ? 'running' : mapHistorySpanStatus(record.status),
    depth: record.depth,
    ...record.kind === 'human' ? { actorKind: 'human' as const } : {},
  }
}

function convertHistoryWave(record: SwarmHistoryWaveRecord): SwarmWaveSnapshot {
  return {
    id: record.id as TeamWaveId,
    label: record.label || record.sourceLabel || record.id,
    status: mapHistoryWaveStatus(record.status),
    taskIds: (record.taskIds ?? []).map(id => id as TeamTaskId),
    memberNames: [...(record.memberNames ?? [])],
    parentAgent: record.coordinatorAgentId ?? record.memberNames?.[0] ?? 'lead',
    startedAt: record.startedAt,
    ...record.endedAt === undefined ? {} : { endedAt: record.endedAt },
    ...record.summary === undefined ? {} : { summary: record.summary },
  }
}

function convertHistoryHandoff(record: SwarmHistoryHandoffRecord): SwarmHandoffSnapshot {
  return {
    id: record.id as TeamHandoffId,
    fromAgent: record.fromAgent,
    toAgent: record.toAgent,
    timestamp: record.timestamp,
    ...record.taskId === undefined ? {} : { taskId: record.taskId as TeamTaskId },
    packet: {
      objective: record.objective,
      constraints: [],
      keyFacts: [],
      artifactPaths: [...(record.artifactPaths ?? [])],
      tokenBudget: record.tokenBudget ?? 0,
      compressionRatio: record.compressionRatio ?? 0,
    },
  }
}

function convertHistoryTransition(record: SwarmHistoryStateTransitionRecord): SwarmStateTransitionSnapshot {
  return {
    agentName: record.agentName,
    from: coerceSwarmAgentState(record.from),
    to: coerceSwarmAgentState(record.to),
    timestamp: record.timestamp,
    ...record.reason === undefined ? {} : { reason: record.reason },
  }
}

function materializeTasksFromHistoryEvents(
  events: readonly SwarmHistoryTaskEventRecord[],
  fromMs: number | null,
  cutoffMs: number | null,
): readonly TeamTaskView[] {
  const latestByTaskId = new Map<string, SwarmHistoryTaskEventRecord>()
  for (const event of events) {
    if (cutoffMs !== null && event.timestamp > cutoffMs) continue
    if (fromMs !== null && event.timestamp < fromMs && latestByTaskId.has(event.taskId)) continue
    const prev = latestByTaskId.get(event.taskId)
    if (prev === undefined || event.revision > prev.revision || (event.revision === prev.revision && event.timestamp >= prev.timestamp)) {
      latestByTaskId.set(event.taskId, event)
    }
  }
  const tasks: TeamTaskView[] = []
  for (const record of latestByTaskId.values()) {
    const blockedBy = (record.blockedBy ?? []).map(id => id as TeamTaskId)
    const status = mapHistoryTaskStatus(record.status)
    tasks.push({
      id: record.taskId as TeamTaskId,
      revision: record.revision,
      subject: record.subject,
      description: '',
      status,
      ...record.ownerId === undefined ? {} : { ownerName: record.ownerId },
      blockedBy,
      writeScopes: [...(record.writeScopes ?? [])],
      ready: status === 'pending' && blockedBy.length === 0,
      writeScopeWarnings: [],
    })
  }
  return tasks
}

function buildScopeMatrixFromTasks(tasks: readonly TeamTaskView[]): {
  readonly scopeMatrix: readonly ScopeOverlapEntry[]
  readonly conflictCount: number
} {
  const scopeEntries = new Map<string, { owners: Set<string>; taskIds: Set<TeamTaskId>; activeOwners: Set<string> }>()
  for (const task of tasks) {
    for (const rawScope of task.writeScopes) {
      const scope = rawScope.trim()
      if (scope.length === 0) continue
      const existing = scopeEntries.get(scope) ?? {
        owners: new Set<string>(),
        taskIds: new Set<TeamTaskId>(),
        activeOwners: new Set<string>(),
      }
      existing.taskIds.add(task.id)
      if (task.ownerName !== undefined && task.ownerName.length > 0) {
        existing.owners.add(task.ownerName)
        if (task.status !== 'completed') existing.activeOwners.add(task.ownerName)
      }
      scopeEntries.set(scope, existing)
    }
  }
  const scopes = [...scopeEntries.keys()]
  const scopeMatrix: ScopeOverlapEntry[] = []
  let conflictCount = 0
  for (const scope of scopes) {
    const entry = scopeEntries.get(scope)
    if (entry === undefined) continue
    let conflict = entry.activeOwners.size > 1
    if (!conflict && entry.activeOwners.size > 0) {
      for (const otherScope of scopes) {
        if (otherScope === scope || !scopesOverlap(scope, otherScope)) continue
        const other = scopeEntries.get(otherScope)
        if (other === undefined) continue
        for (const owner of other.activeOwners) {
          if (!entry.activeOwners.has(owner)) {
            conflict = true
            break
          }
        }
        if (conflict) break
      }
    }
    if (conflict) conflictCount += 1
    scopeMatrix.push({
      scope,
      owners: [...entry.owners],
      taskIds: [...entry.taskIds],
      conflict,
    })
  }
  return { scopeMatrix, conflictCount }
}

interface PreindexedHistoryWindow {
  readonly baseModel: SwarmViewModel
  readonly isHistorical: boolean
  readonly wavesRef: readonly SwarmHistoryWaveRecord[]
  readonly handoffsRef: readonly SwarmHistoryHandoffRecord[]
  readonly transitionsRef: readonly SwarmHistoryStateTransitionRecord[]
  readonly taskEventsRef: readonly SwarmHistoryTaskEventRecord[]
  readonly sortedSpans: readonly NormalizedSwarmSpan[]
  readonly sortedSpanEnds: Float64Array
  readonly sortedWaves: readonly SwarmWaveSnapshot[]
  readonly sortedHandoffs: readonly SwarmHandoffSnapshot[]
  readonly sortedTransitions: readonly SwarmStateTransitionSnapshot[]
  readonly sortedTaskEvents: readonly SwarmHistoryTaskEventRecord[]
}

interface OrgLookupCache {
  readonly peopleById: ReadonlyMap<string, OrgPersonRecord>
  readonly peopleByName: ReadonlyMap<string, OrgPersonRecord>
  readonly rolesById: ReadonlyMap<string, OrgRoleRecord>
  readonly teamsById: ReadonlyMap<string, OrgSnapshot['teams'][number]>
}

const preindexedHistoryCache = new WeakMap<readonly SwarmHistorySpanRecord[], PreindexedHistoryWindow>()
const orgLookupCache = new WeakMap<OrgSnapshot, OrgLookupCache>()

function getOrgLookups(org: OrgSnapshot): OrgLookupCache {
  const cached = orgLookupCache.get(org)
  if (cached !== undefined) return cached
  const next: OrgLookupCache = {
    peopleById: new Map(org.people.map(person => [person.id, person])),
    peopleByName: new Map(org.people.map(person => [normalizeKey(person.name), person])),
    rolesById: new Map(org.roles.map(role => [role.id, role])),
    teamsById: new Map(org.teams.map(team => [team.id, team])),
  }
  orgLookupCache.set(org, next)
  return next
}

function lowerBoundTime<T>(items: readonly T[], targetMs: number, timeOf: (item: T) => number): number {
  let lo = 0
  let hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    const item = items[mid]
    if (item !== undefined && timeOf(item) < targetMs) lo = mid + 1
    else hi = mid
  }
  return lo
}

function upperBoundTime<T>(items: readonly T[], targetMs: number, timeOf: (item: T) => number): number {
  let lo = 0
  let hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    const item = items[mid]
    if (item !== undefined && timeOf(item) <= targetMs) lo = mid + 1
    else hi = mid
  }
  return lo
}

function getPreindexedHistoryWindow(
  baseModel: SwarmViewModel,
  history: SwarmTimelineState,
  isHistorical: boolean,
): PreindexedHistoryWindow {
  const cached = preindexedHistoryCache.get(history.spans)
  if (
    cached !== undefined
    && cached.baseModel === baseModel
    && cached.isHistorical === isHistorical
    && cached.wavesRef === history.waves
    && cached.handoffsRef === history.handoffs
    && cached.transitionsRef === history.stateTransitions
    && cached.taskEventsRef === history.taskEvents
  ) {
    return cached
  }

  // Build and sort merged arrays ONCE per fetched window so 16ms RAF playhead ticks avoid O(N log N) sorts.
  const spanMap = new Map<string, NormalizedSwarmSpan>()
  for (const record of history.spans) {
    const converted = convertHistorySpan(record, null)
    spanMap.set(converted.id, converted)
  }
  if (!isHistorical) {
    for (const liveSpan of baseModel.spans) spanMap.set(liveSpan.id, liveSpan)
  } else {
    for (const liveSpan of baseModel.spans) {
      if (!spanMap.has(liveSpan.id)) spanMap.set(liveSpan.id, liveSpan)
    }
  }
  const sortedSpans = [...spanMap.values()].sort((a, b) => a.startMs - b.startMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const sortedSpanEnds = new Float64Array(sortedSpans.length)
  for (let i = 0; i < sortedSpans.length; i += 1) {
    const span = sortedSpans[i]
    if (span === undefined) continue
    sortedSpanEnds[i] = span.endMs ?? (span.startMs + (span.durationMs ?? 0))
  }

  const waveMap = new Map<string, SwarmWaveSnapshot>()
  for (const record of history.waves) {
    const wave = convertHistoryWave(record)
    waveMap.set(wave.id, wave)
  }
  for (const liveWave of baseModel.waves) {
    if (!isHistorical || !waveMap.has(liveWave.id)) waveMap.set(liveWave.id, liveWave)
  }
  const sortedWaves = [...waveMap.values()].sort((a, b) => a.startedAt - b.startedAt)

  const handoffMap = new Map<string, SwarmHandoffSnapshot>()
  for (const record of history.handoffs) {
    const ho = convertHistoryHandoff(record)
    handoffMap.set(ho.id, ho)
  }
  for (const liveHo of baseModel.handoffs) {
    if (!isHistorical || !handoffMap.has(liveHo.id)) handoffMap.set(liveHo.id, liveHo)
  }
  const sortedHandoffs = [...handoffMap.values()].sort((a, b) => a.timestamp - b.timestamp)

  const transitionKeys = new Set<string>()
  const sortedTransitions: SwarmStateTransitionSnapshot[] = []
  const addTransition = (tr: SwarmStateTransitionSnapshot): void => {
    const key = `${tr.agentName}|${tr.from}|${tr.to}|${tr.timestamp}`
    if (transitionKeys.has(key)) return
    transitionKeys.add(key)
    sortedTransitions.push(tr)
  }
  for (const record of history.stateTransitions) addTransition(convertHistoryTransition(record))
  for (const liveTr of baseModel.stateTransitions) addTransition(liveTr)
  sortedTransitions.sort((a, b) => a.timestamp - b.timestamp)

  const sortedTaskEvents = [...history.taskEvents].sort((a, b) => a.timestamp - b.timestamp || a.revision - b.revision)

  const built: PreindexedHistoryWindow = {
    baseModel,
    isHistorical,
    wavesRef: history.waves,
    handoffsRef: history.handoffs,
    transitionsRef: history.stateTransitions,
    taskEventsRef: history.taskEvents,
    sortedSpans,
    sortedSpanEnds,
    sortedWaves,
    sortedHandoffs,
    sortedTransitions,
    sortedTaskEvents,
  }
  preindexedHistoryCache.set(history.spans, built)
  return built
}

/**
 * Seamlessly merge durable SQLite Swarm history (`querySwarmTimeline`) into a live {@link SwarmViewModel}
 * using pre-indexed sorted arrays and binary-search slicing so 16ms playhead scrubbing runs without re-sorting.
 * @param baseModel - live unified model derived from active sessions and Org entities.
 * @param history - reactive timeline state from {@link SwarmTimelineController}.
 * @param org - live workspace Org snapshot used to enrich historical agents with canonical avatars/roles.
 * @returns merged view-model filtered to the active historical window or live view.
 */
export function mergeSwarmHistoryIntoModel(
  baseModel: SwarmViewModel,
  history: SwarmTimelineState | undefined,
  org: OrgSnapshot = EMPTY_ORG_SNAPSHOT,
): SwarmViewModel {
  if (history === undefined || baseModel.isPreview) return baseModel
  const hasHistoryRecords = history.waves.length > 0
    || history.spans.length > 0
    || history.handoffs.length > 0
    || history.stateTransitions.length > 0
    || history.taskEvents.length > 0
  const isHistorical = history.preset !== 'live' || history.playheadMs !== null
  if (!hasHistoryRecords && !isHistorical) return baseModel

  const fromMs = isHistorical ? history.windowFromMs : null
  const cutoffMs = history.playheadMs ?? (isHistorical ? history.windowToMs : null)
  const indexed = getPreindexedHistoryWindow(baseModel, history, isHistorical)

  // 1. Slice pre-sorted spans in O(log N + K) without re-sorting
  const spanStop = cutoffMs !== null
    ? upperBoundTime(indexed.sortedSpans, cutoffMs, span => span.startMs)
    : indexed.sortedSpans.length
  const mergedSpans: NormalizedSwarmSpan[] = []
  const playheadMs = history.playheadMs
  for (let i = 0; i < spanStop; i += 1) {
    const span = indexed.sortedSpans[i]
    if (span === undefined) continue
    const spanEnd = indexed.sortedSpanEnds[i] ?? span.startMs
    if (fromMs !== null && spanEnd < fromMs) continue
    if (
      playheadMs !== null
      && span.startMs <= playheadMs
      && (span.endMs === undefined || span.endMs > playheadMs)
    ) {
      mergedSpans.push({
        ...span,
        endMs: playheadMs,
        durationMs: Math.max(1, playheadMs - span.startMs),
        status: 'running',
      })
    } else {
      mergedSpans.push(span)
    }
  }

  // 2. Slice pre-sorted waves via binary search upper bound
  const waveStop = cutoffMs !== null
    ? upperBoundTime(indexed.sortedWaves, cutoffMs, wave => wave.startedAt)
    : indexed.sortedWaves.length
  const mergedWaves: SwarmWaveSnapshot[] = []
  for (let i = 0; i < waveStop; i += 1) {
    const wave = indexed.sortedWaves[i]
    if (wave === undefined) continue
    const waveEnd = wave.endedAt ?? wave.startedAt
    if (fromMs !== null && waveEnd < fromMs && wave.startedAt < fromMs) continue
    mergedWaves.push(wave)
  }

  // 3. Slice pre-sorted handoffs in O(log N) via lower/upper binary search
  const hoStart = fromMs !== null ? lowerBoundTime(indexed.sortedHandoffs, fromMs, ho => ho.timestamp) : 0
  const hoStop = cutoffMs !== null
    ? upperBoundTime(indexed.sortedHandoffs, cutoffMs, ho => ho.timestamp)
    : indexed.sortedHandoffs.length
  const mergedHandoffs = hoStart < hoStop ? indexed.sortedHandoffs.slice(hoStart, hoStop) : []

  // 4. Slice pre-sorted state transitions in O(log N) via lower/upper binary search
  const trStart = fromMs !== null ? lowerBoundTime(indexed.sortedTransitions, fromMs, tr => tr.timestamp) : 0
  const trStop = cutoffMs !== null
    ? upperBoundTime(indexed.sortedTransitions, cutoffMs, tr => tr.timestamp)
    : indexed.sortedTransitions.length
  const mergedTransitions = trStart < trStop ? indexed.sortedTransitions.slice(trStart, trStop) : []

  // 5. Materialize task views from binary-searched task event prefix
  const taskStop = cutoffMs !== null
    ? upperBoundTime(indexed.sortedTaskEvents, cutoffMs, ev => ev.timestamp)
    : indexed.sortedTaskEvents.length
  const taskSlice = taskStop < indexed.sortedTaskEvents.length
    ? indexed.sortedTaskEvents.slice(0, taskStop)
    : indexed.sortedTaskEvents
  const historicalTasks = materializeTasksFromHistoryEvents(taskSlice, fromMs, cutoffMs)
  const taskMap = new Map<string, TeamTaskView>()
  for (const task of historicalTasks) taskMap.set(task.id, task)
  if (!isHistorical || taskMap.size === 0) {
    for (const liveTask of baseModel.tasks) taskMap.set(liveTask.id, liveTask)
  }
  const mergedTasks = [...taskMap.values()]

  // 6. Materialize and enrich agents referenced by historical telemetry
  const { peopleById, peopleByName, rolesById, teamsById } = getOrgLookups(org)

  const agentList: SwarmAgentNode[] = [...baseModel.agents]
  const agentLookup = new Map<string, number>()
  const registerAgentIndex = (agent: SwarmAgentNode, idx: number): void => {
    agentLookup.set(agent.id, idx)
    if (agent.residentId !== undefined) agentLookup.set(agent.residentId, idx)
    agentLookup.set(normalizeKey(agent.name), idx)
    agentLookup.set(normalizeKey(agent.displayName), idx)
  }
  agentList.forEach((agent, idx) => { registerAgentIndex(agent, idx) })

  const ensureAgent = (rawId: string, rawName: string, isHuman = false): number => {
    const byId = agentLookup.get(rawId)
    if (byId !== undefined) return byId
    const byName = agentLookup.get(normalizeKey(rawName))
    if (byName !== undefined) return byName
    const person = peopleById.get(rawId) ?? peopleByName.get(normalizeKey(rawName))
    const role = person?.roleId === undefined ? org.roles.find(r => r.holder === person?.id) : rolesById.get(person.roleId)
    const orgTeam = role === undefined ? undefined : teamsById.get(role.team)
    const displayName = person?.name ?? (rawName || rawId)
    const conciseRoleTitle = extractConciseRoleTitle(role?.name ?? person?.title)
    const node: SwarmAgentNode = {
      id: (person?.id ? `org:${person.id}` : rawId) as SessionId,
      ...person === undefined ? {} : { residentId: person.id },
      name: rawName || rawId,
      displayName,
      avatarSeed: person?.avatar ?? person?.id ?? rawId,
      role: agentList.length === 0 ? 'lead' : 'teammate',
      ...conciseRoleTitle === undefined ? {} : { roleTitle: conciseRoleTitle },
      ...orgTeam === undefined ? {} : { teamId: orgTeam.id, teamName: orgTeam.name },
      phase: 'active',
      status: 'inactive',
      machineState: 'done',
      loopPhase: 'reflect',
      iteration: 1,
      ...person?.model === undefined ? {} : { model: person.model },
      assignedTasks: [],
      waitingItems: [],
      tools: toolsFromPerms(person?.perms),
      tokenIn: 0,
      tokenOut: 0,
      contextFillRatio: 0,
      fromOrg: person !== undefined,
      inActiveSwarm: true,
      ...isHuman || person?.kind === 'human' ? { actorKind: 'human' as const } : {},
    }
    const idx = agentList.length
    agentList.push(node)
    registerAgentIndex(node, idx)
    return idx
  }

  // Group spans, tasks, and transitions per agent in a single O(N) pass
  const spansByAgentIdx = new Map<number, NormalizedSwarmSpan[]>()
  const tokensByAgentIdx = new Map<number, { tokenIn: number; tokenOut: number }>()
  for (const span of mergedSpans) {
    const idx = ensureAgent(span.agentId, span.agentName, span.actorKind === 'human')
    const bucket = spansByAgentIdx.get(idx) ?? []
    bucket.push(span)
    spansByAgentIdx.set(idx, bucket)
    const tok = tokensByAgentIdx.get(idx) ?? { tokenIn: 0, tokenOut: 0 }
    tok.tokenIn += span.tokenIn
    tok.tokenOut += span.tokenOut
    tokensByAgentIdx.set(idx, tok)
  }

  for (const ho of mergedHandoffs) {
    ensureAgent(ho.fromAgent, ho.fromAgent)
    ensureAgent(ho.toAgent, ho.toAgent)
  }

  const tasksByAgentIdx = new Map<number, TeamTaskView[]>()
  for (const task of mergedTasks) {
    if (task.ownerName === undefined || task.ownerName.length === 0) continue
    const idx = ensureAgent(task.ownerName, task.ownerName)
    const bucket = tasksByAgentIdx.get(idx) ?? []
    bucket.push(task)
    tasksByAgentIdx.set(idx, bucket)
  }

  const lastTransitionByAgentIdx = new Map<number, SwarmStateTransitionSnapshot>()
  for (const tr of mergedTransitions) {
    const idx = agentLookup.get(normalizeKey(tr.agentName))
    if (idx !== undefined) lastTransitionByAgentIdx.set(idx, tr)
  }

  let totalTokens = 0
  let runningAgentsAtPlayhead = 0
  const mergedAgents: SwarmAgentNode[] = agentList.map((agent, idx) => {
    const agentSpans = spansByAgentIdx.get(idx) ?? []
    const agentTasks = tasksByAgentIdx.get(idx) ?? (isHistorical ? [] : agent.assignedTasks)
    const tok = tokensByAgentIdx.get(idx)
    const tokenIn = tok !== undefined ? Math.max(tok.tokenIn, isHistorical ? 0 : agent.tokenIn) : (isHistorical ? 0 : agent.tokenIn)
    const tokenOut = tok !== undefined ? Math.max(tok.tokenOut, isHistorical ? 0 : agent.tokenOut) : (isHistorical ? 0 : agent.tokenOut)
    totalTokens += tokenIn + tokenOut
    const hasRunningSpan = agentSpans.some(span => span.status === 'running')
    const hasErrorSpan = agentSpans.some(span => span.status === 'error')
    const lastTr = lastTransitionByAgentIdx.get(idx)

    let status = agent.status
    let machineState = agent.machineState
    if (isHistorical) {
      if (hasRunningSpan) {
        status = 'running'
        machineState = lastTr !== undefined && lastTr.to !== 'done' && lastTr.to !== 'idle' ? lastTr.to : 'executing'
        runningAgentsAtPlayhead += 1
      } else if (hasErrorSpan || lastTr?.to === 'error') {
        status = 'failed'
        machineState = 'error'
      } else if (agentSpans.length > 0 || agentTasks.length > 0 || lastTr?.to === 'done') {
        status = 'inactive'
        machineState = lastTr !== undefined && history.playheadMs !== null ? lastTr.to : 'done'
      } else {
        status = 'inactive'
        machineState = 'idle'
      }
    }

    return {
      ...agent,
      status,
      machineState,
      loopPhase: deriveLoopPhase(machineState),
      assignedTasks: agentTasks,
      tokenIn,
      tokenOut,
      contextFillRatio: Math.min(1, (tokenIn + tokenOut) / 128_000),
      inActiveSwarm: agent.inActiveSwarm || agentSpans.length > 0 || agentTasks.length > 0,
    }
  })

  // 7. Recompute scope matrix & timeline bounds
  const { scopeMatrix, conflictCount } = mergedTasks.length > 0
    ? buildScopeMatrixFromTasks(mergedTasks)
    : { scopeMatrix: baseModel.scopeMatrix, conflictCount: baseModel.conflictCount }

  let minMs = Number.POSITIVE_INFINITY
  let maxMs = Number.NEGATIVE_INFINITY
  for (const span of mergedSpans) {
    if (span.startMs < minMs) minMs = span.startMs
    const end = span.endMs ?? (span.startMs + (span.durationMs ?? 0))
    if (end > maxMs) maxMs = end
  }
  if (fromMs !== null && Number.isFinite(fromMs)) {
    minMs = Number.isFinite(minMs) ? Math.min(minMs, fromMs) : fromMs
  }
  if (cutoffMs !== null && Number.isFinite(cutoffMs)) {
    maxMs = Number.isFinite(maxMs) ? Math.max(maxMs, cutoffMs) : cutoffMs
  }
  if (!Number.isFinite(minMs)) minMs = baseModel.timelineStartMs
  if (!Number.isFinite(maxMs)) maxMs = Math.max(minMs + 1, baseModel.timelineEndMs)
  const spanMs = Math.max(1, maxMs - minMs)

  return {
    ...baseModel,
    agents: mergedAgents,
    tasks: mergedTasks,
    waves: mergedWaves,
    spans: mergedSpans,
    handoffs: mergedHandoffs,
    stateTransitions: mergedTransitions,
    scopeMatrix,
    conflictCount,
    totalTokens: Math.max(totalTokens, isHistorical ? 0 : baseModel.totalTokens),
    timeBounds: { minMs, maxMs, spanMs },
    timelineStartMs: minMs,
    timelineEndMs: maxMs,
    sessionEnded: isHistorical ? true : baseModel.sessionEnded,
    orgCounts: {
      ...baseModel.orgCounts,
      agents: Math.max(baseModel.orgCounts.agents, mergedAgents.length),
      activeRuns: isHistorical ? runningAgentsAtPlayhead : baseModel.orgCounts.activeRuns,
    },
  }
}
