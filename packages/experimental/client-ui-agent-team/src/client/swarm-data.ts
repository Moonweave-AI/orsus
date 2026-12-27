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
  TeamMemberProjection,
  TeamProjection,
  TeamSpanId,
  TeamTaskId,
  TeamTaskView,
  TeamWaveId,
} from '@moonweaveai/orsus-experimental-agent-team/client'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import { en, type NS } from './locales.ts'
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
  /** A capability key the views translate (`content`, `terminal`, ...), else the plugin's own short name. */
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
  readonly fromOrg: boolean
  readonly inActiveSwarm: boolean
  /** Actor category distinguishing AI agents from human participants in mixed collaboration waves. */
  readonly actorKind?: 'agent' | 'human'
  /** Present when a human actor is currently paused on a confirmation / elicitation gate. */
  readonly waitingHumanGate?: HumanGateWaitInfo
  /** Set for an agent known only from the records of a team other than the open one. */
  readonly otherTeam?: true
}

/**
 * The agents a record of another team means. Names such as `lead` repeat between teams, so they count only together
 * with this list. Records of the open team have none.
 */
export interface OtherTeamAgents {
  readonly agentIds?: readonly string[]
}

/** A handoff whose two agents were looked up; an agent that is not on the page has no id. */
export interface HandoffEnds {
  readonly ends?: { readonly from: string | undefined; readonly to: string | undefined }
}

/**
 * Whether a record means an agent.
 * @param record - a span or wave of the page.
 * @param agent - the agent.
 * @param named - whether the record names the agent by id or name; this decides for records of the open team.
 * @returns true when the record belongs to the agent.
 */
export function meansAgent(record: OtherTeamAgents, agent: Pick<SwarmAgentNode, 'id' | 'otherTeam'>, named: boolean): boolean {
  return record.agentIds === undefined ? named && agent.otherTeam !== true : record.agentIds.includes(agent.id)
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

/** Trace span enriched with human-gate metadata. */
export interface NormalizedSwarmSpan extends SwarmSpanSnapshot, OtherTeamAgents {
  /** Owning session and original event category for grouping recorded work. */
  readonly recordedSession?: string
  readonly recordedKind?: SwarmHistorySpanRecord['kind']
  readonly recordedStatus?: SwarmHistorySpanRecord['status']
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
  /** Optional wave identifier for `orsus:open-swarm-wave` matching. */
  readonly waveId?: string
  /** Optional Messages group identifier for `orsus:open-swarm-wave` matching. */
  readonly groupId?: string
  /** Optional task/goal run identifier for `orsus:open-swarm-wave` matching. */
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
  readonly waves: readonly (SwarmWaveSnapshot & OtherTeamAgents)[]
  readonly spans: readonly NormalizedSwarmSpan[]
  readonly handoffs: readonly (SwarmHandoffSnapshot & HandoffEnds)[]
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

/** Plugin ids that reach the person as one capability, keyed by the capability's locale key suffix. */
const CAPABILITY_OF_PLUGIN: Readonly<Record<string, string>> = {
  'fs': 'content', 'fs-search': 'content', 'workspace-knowledge': 'content',
  'bash': 'terminal', 'pwsh': 'terminal',
  'web': 'web', 'browser-use': 'browser', 'mcp:github': 'github',
  'schedule': 'calendar', 'agent-bus': 'agents', 'memory': 'memory',
}

const ACCESS_RANK = { read: 0, ask: 1, write: 2 } as const

function toolsFromPerms(perms: OrgPersonRecord['perms']): SwarmToolGrant[] {
  if (perms === undefined) return []
  const out = new Map<string, SwarmToolGrant>()
  for (const [pluginId, level] of Object.entries(perms)) {
    if (level === 'off') continue
    const short = pluginId.replace(/^@moonweaveai\/orsus-(?:experimental-)?(?:tool-)?/u, '')
    const label = CAPABILITY_OF_PLUGIN[short] ?? short.charAt(0).toUpperCase() + short.slice(1).replaceAll('-', ' ')
    const held = out.get(label)
    if (held === undefined || ACCESS_RANK[level] > ACCESS_RANK[held.access])
      out.set(label, { id: held?.id ?? pluginId, label, access: level })
  }
  // Named capabilities lead, in one order for every agent, so a card's first tiles compare.
  const order = [...new Set(Object.values(CAPABILITY_OF_PLUGIN))]
  const rank = (grant: SwarmToolGrant): number => order.includes(grant.label) ? order.indexOf(grant.label) : order.length
  return [...out.values()].sort((a, b) => rank(a) - rank(b))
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

  const rawSpans: readonly SwarmSpanSnapshot[] = team?.spans ?? []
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
    const currentTeam = teamId === undefined ? undefined : teamsById.get(teamId)
    const teamName = currentTeam?.isDefault === true ? currentTeam.name : member.teamName ?? meta?.orgTeam?.name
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

  // A span of an ended Session or an inactive agent is closed; without a recorded end it keeps no duration.
  const clampedSpans: readonly NormalizedSwarmSpan[] = normalizedSpans.map((span) => {
    const ownerIdx = resolvedEntries.findIndex(entry =>
      entry.member.id === span.agentId
      || entry.displayName === span.agentName
      || (!entry.disambiguated && entry.member.name === span.agentName))
    const ownerStatus = ownerIdx >= 0 ? memberStatuses[ownerIdx] : undefined
    const ownerWaiting = ownerIdx >= 0 && (resolvedEntries[ownerIdx]?.matchedOrg?.waiting?.length ?? 0) > 0
    const ownerInactive = ownerStatus !== undefined
      && ownerStatus !== 'running'
      && ownerStatus !== 'provisioning'
      && !ownerWaiting
    const endMs = span.endMs ?? (span.durationMs === undefined ? undefined : span.startMs + span.durationMs)
    const durationMs = span.durationMs ?? (endMs === undefined ? undefined : Math.max(1, endMs - span.startMs))
    const closed = (!isLiveRun || ownerInactive) && (span.status === 'running' || span.endMs === undefined)
    return {
      ...span,
      ...closed ? { status: ownerStatus === 'failed' || span.status === 'error' ? 'error' as const : 'ok' as const } : {},
      ...endMs === undefined ? {} : { endMs },
      ...durationMs === undefined ? {} : { durationMs },
    }
  })

  let minMs = Number.POSITIVE_INFINITY
  let maxMs = 0
  for (const span of clampedSpans) {
    if (span.startMs < minMs) minMs = span.startMs
    const end = span.endMs ?? (span.startMs + (span.durationMs ?? 0))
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

  const finalAgents = scopedAgents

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

function projectGroupWaveEntry(
  group: OrgGroupWaveRecord,
  org: OrgSnapshot,
  meta: ReturnType<typeof deriveOrgSummaryStructures>,
): CrossSurfaceSwarmEntry {
  const wave = group.activeWave
  const waveId = wave?.waveId ?? wave?.id ?? `wave-${group.id}`
  const typingSet = new Set(group.typingAgents ?? [])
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
    const startMs = step.startMs ?? step.startedAt
    const endMs = step.endMs ?? step.endedAt
    const durationMs = step.durationMs
      ?? (startMs !== undefined && endMs !== undefined && endMs >= startMs ? Math.max(1, endMs - startMs) : undefined)
    const spanKind = step.kind ?? (actorKind === 'human' ? 'handoff' : (actorId === group.lead || idx === 0 ? 'orchestrator' : 'worker'))
    const spanLabel = summarizeSpanLabel(step.label ?? step.title ?? step.objective ?? step.summary ?? prompt ?? displayName)

    // A step without a recorded start has no place on the timeline.
    if (startMs !== undefined) {
      spans.push({
        id: `grp-${group.id}-${stepId}` as TeamSpanId,
        agentId: `group:${group.id}:${actorId}`,
        agentName: displayName,
        kind: spanKind,
        label: spanLabel,
        startMs,
        ...endMs === undefined ? {} : { endMs },
        ...durationMs === undefined ? {} : { durationMs },
        tokenIn: step.tokenIn ?? 0,
        tokenOut: step.tokenOut ?? 0,
        status: stepStatus === 'input-required' ? 'running' : stepStatus,
        depth: actorId === group.lead || idx === 0 ? 0 : 1,
        actorKind,
        stepStatus,
        ...waitingHumanGate === undefined ? {} : { waitingHumanGate },
      })
    }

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
    const startMs = (act as { readonly startedAt?: number }).startedAt
    if (startMs !== undefined) {
      spans.push({
        id: `grp-${group.id}-act-${actStepId}` as TeamSpanId,
        agentId: `group:${group.id}:${actorId}`,
        agentName: displayName,
        kind: actorKind === 'human' ? 'handoff' : 'worker',
        label: summarizeSpanLabel(act.label ?? act.stepTitle ?? act.currentToolLabel ?? act.summary ?? prompt ?? displayName),
        startMs,
        tokenIn: 0,
        tokenOut: 0,
        status: stepStatus === 'input-required' ? 'running' : stepStatus,
        depth: 1,
        actorKind,
        stepStatus,
        ...waitingHumanGate === undefined ? {} : { waitingHumanGate },
      })
    }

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
      // Zero stands for an unrecorded time.
      timestamp: ho.timestamp ?? 0,
      packet: {
        objective: ho.objective ?? ho.summary ?? `${fromName} → ${toName}`,
        constraints: [],
        keyFacts: [],
        artifactPaths: [],
        tokenBudget: 0,
        compressionRatio: 0,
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
    const end = span.endMs ?? (span.startMs + (span.durationMs ?? 0))
    if (end > maxMs) maxMs = end
  }
  for (const ho of handoffs) {
    if (ho.timestamp === 0) continue
    if (ho.timestamp < minMs) minMs = ho.timestamp
    if (ho.timestamp > maxMs) maxMs = ho.timestamp
  }
  if (!Number.isFinite(minMs)) {
    minMs = wave?.startedAt ?? wave?.updatedAt ?? 0
    maxMs = wave?.updatedAt ?? minMs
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
  const sessionEnded = !isRunningWave && (spans.length > 0 || wave !== undefined)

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
      startedAt: wave.startedAt ?? timelineStartMs,
      ...isRunningWave || wave.endedAt === undefined ? {} : { endedAt: wave.endedAt },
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

  const startMs = run.startedAt
  const endMs = run.result?.endedAt ?? run.endedAt
  const durationMs = startMs !== undefined && endMs !== undefined && endMs >= startMs ? Math.max(1, endMs - startMs) : undefined
  const timelineStartMs = startMs ?? endMs ?? 0
  const timelineEndMs = Math.max(timelineStartMs + 1, endMs ?? timelineStartMs)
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
  const spans: readonly NormalizedSwarmSpan[] = startMs === undefined
    ? []
    : [{
      id: `run-span-${run.id}` as TeamSpanId,
      agentId: agentNodeId,
      agentName: displayName,
      kind: 'worker',
      label: summarizeSpanLabel(run.title),
      startMs,
      ...endMs === undefined ? {} : { endMs },
      ...durationMs === undefined ? {} : { durationMs },
      tokenIn: 0,
      tokenOut: 0,
      status: isRunning ? 'running' : (memberStatus === 'failed' ? 'error' : 'ok'),
      depth: 0,
      actorKind,
    }]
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
    spans,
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
 * @returns ordered array of {@link CrossSurfaceSwarmEntry} for the run list of the Agent cluster page.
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

/**
 * The id a recorded team event has in the live team: the store puts `team:<session>:` in front of it.
 * Without this, an event that is both live and recorded would count twice.
 */
function liveEventId(record: { readonly source: string; readonly sessionId?: string }, id: string): string {
  const prefix = `team:${record.sessionId ?? ''}:`
  return record.source === 'team' && id.startsWith(prefix) ? id.slice(prefix.length) : id
}

/** Lead Session of the team a record belongs to, when that is not the team the page has open. */
function otherTeamOf(
  record: { readonly source: string; readonly sessionId?: string }, ownSessionId: string | undefined,
): string | undefined {
  return record.source === 'team' && record.sessionId !== ownSessionId ? record.sessionId : undefined
}

/** Task ids start at `task-1` in every team, so tasks of other teams carry their Session in the id. */
function historyTaskId(
  record: { readonly source: string; readonly sessionId?: string }, taskId: string, ownSessionId: string | undefined,
): TeamTaskId {
  const otherTeam = otherTeamOf(record, ownSessionId)
  return (otherTeam === undefined ? taskId : `${otherTeam}:${taskId}`) as TeamTaskId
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
    id: liveEventId(record, record.id) as TeamSpanId,
    ...record.parentSpanId === undefined ? {} : { parentSpanId: liveEventId(record, record.parentSpanId) as TeamSpanId },
    agentId: record.agentId,
    agentName: record.agentName,
    ...(record.sessionId === undefined ? {} : { recordedSession: record.sessionId }),
    recordedKind: record.kind,
    recordedStatus: record.status,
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

function convertHistoryWave(record: SwarmHistoryWaveRecord, ownSessionId: string | undefined): SwarmWaveSnapshot {
  return {
    id: liveEventId(record, record.id) as TeamWaveId,
    label: record.label || record.sourceLabel || record.id,
    status: mapHistoryWaveStatus(record.status),
    taskIds: (record.taskIds ?? []).map(id => historyTaskId(record, id, ownSessionId)),
    memberNames: [...(record.memberNames ?? [])],
    parentAgent: record.coordinatorAgentId ?? record.memberNames?.[0] ?? 'lead',
    startedAt: record.startedAt,
    ...record.endedAt === undefined ? {} : { endedAt: record.endedAt },
    ...record.summary === undefined ? {} : { summary: record.summary },
  }
}

function convertHistoryHandoff(record: SwarmHistoryHandoffRecord, ownSessionId: string | undefined): SwarmHandoffSnapshot {
  return {
    id: liveEventId(record, record.id) as TeamHandoffId,
    fromAgent: record.fromAgent,
    toAgent: record.toAgent,
    timestamp: record.timestamp,
    ...record.taskId === undefined ? {} : { taskId: historyTaskId(record, record.taskId, ownSessionId) },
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
  ownSessionId: string | undefined,
): readonly TeamTaskView[] {
  const latestByTaskId = new Map<TeamTaskId, SwarmHistoryTaskEventRecord>()
  for (const event of events) {
    const id = historyTaskId(event, event.taskId, ownSessionId)
    if (cutoffMs !== null && event.timestamp > cutoffMs) continue
    if (fromMs !== null && event.timestamp < fromMs && latestByTaskId.has(id)) continue
    const prev = latestByTaskId.get(id)
    if (prev === undefined || event.revision > prev.revision || (event.revision === prev.revision && event.timestamp >= prev.timestamp)) {
      latestByTaskId.set(id, event)
    }
  }
  const tasks: TeamTaskView[] = []
  for (const [id, record] of latestByTaskId) {
    if (record.status === 'deleted') continue
    const blockedBy = (record.blockedBy ?? []).map(blocker => historyTaskId(record, blocker, ownSessionId))
    const status = mapHistoryTaskStatus(record.status)
    tasks.push({
      id,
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

/** Files and folders by the tasks that write them. Agents of different teams can share a name, so their ids tell them apart. */
function buildScopeMatrixFromTasks(tasks: readonly TeamTaskView[], ownerIds: ReadonlyMap<string, string>): {
  readonly scopeMatrix: readonly ScopeOverlapEntry[]
  readonly conflictCount: number
} {
  const scopeEntries = new Map<string, { owners: Map<string, string>; taskIds: Set<TeamTaskId>; activeOwners: Set<string> }>()
  for (const task of tasks) {
    for (const rawScope of task.writeScopes) {
      const scope = rawScope.trim()
      if (scope.length === 0) continue
      const existing = scopeEntries.get(scope) ?? {
        owners: new Map<string, string>(),
        taskIds: new Set<TeamTaskId>(),
        activeOwners: new Set<string>(),
      }
      existing.taskIds.add(task.id)
      if (task.ownerName !== undefined && task.ownerName.length > 0) {
        const ownerId = ownerIds.get(task.id) ?? task.ownerName
        existing.owners.set(ownerId, task.ownerName)
        if (task.status !== 'completed') existing.activeOwners.add(ownerId)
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
      owners: [...entry.owners.values()],
      taskIds: [...entry.taskIds],
      conflict,
    })
  }
  return { scopeMatrix, conflictCount }
}

/** The member name the Host gives an agent with this display name. */
function memberNameOf(displayName: string): string {
  return displayName.trim().toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '')
}

/** Which recorded events belong on a page that shows less than the whole Space. */
export interface SwarmHistoryScope {
  /** Show only agents the live model holds; events of other agents add neither agents nor tokens. */
  readonly agentsOnly?: boolean
  /** Show only events of this Session and of its member Sessions. */
  readonly sessionId?: string
  /** Lead Session of the team the page has open, needed when the shown agents may leave out its lead. */
  readonly openSessionId?: string
  /** Teams of the Space by lead Session; their members say which agent a record of another team names. */
  readonly teams?: readonly { readonly id: string; readonly team: Pick<TeamProjection, 'members'> }[]
}

/** An agent of another team, as its trace spans name it. */
interface OtherTeamAgent {
  readonly id: string
  readonly name: string
}

interface PreindexedHistoryWindow {
  readonly baseModel: SwarmViewModel
  readonly isHistorical: boolean
  readonly sessionId: string | undefined
  readonly ownSessionId: string | undefined
  /** Lead Session of the other team that recorded a span, wave or handoff (by id) or a transition (the object). */
  readonly otherTeams: ReadonlyMap<unknown, string>
  /** The agent that a record of another team names by Session id, display name or member name. */
  readonly otherAgent: (teamSessionId: string, raw: string) => OtherTeamAgent
  readonly teams: SwarmHistoryScope['teams']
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

/** Index of the first item of a time-ordered list that `before` rejects. */
function partitionPoint<T>(items: readonly T[], before: (item: T) => boolean): number {
  let lo = 0
  let hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    const item = items[mid]
    if (item !== undefined && before(item)) lo = mid + 1
    else hi = mid
  }
  return lo
}

function lowerBoundTime<T>(items: readonly T[], targetMs: number, timeOf: (item: T) => number): number {
  return partitionPoint(items, item => timeOf(item) < targetMs)
}

function upperBoundTime<T>(items: readonly T[], targetMs: number, timeOf: (item: T) => number): number {
  return partitionPoint(items, item => timeOf(item) <= targetMs)
}

function getPreindexedHistoryWindow(
  baseModel: SwarmViewModel,
  history: SwarmTimelineState,
  isHistorical: boolean,
  { sessionId, openSessionId, teams }: SwarmHistoryScope,
): PreindexedHistoryWindow {
  const ownSessionId = sessionId ?? openSessionId
    ?? baseModel.agents.find(agent => agent.role === 'lead' && agent.sessionId !== undefined)?.sessionId
  const cached = preindexedHistoryCache.get(history.spans)
  if (
    cached !== undefined
    && cached.baseModel === baseModel
    && cached.isHistorical === isHistorical
    && cached.sessionId === sessionId
    && cached.ownSessionId === ownSessionId
    && cached.teams === teams
    && cached.wavesRef === history.waves
    && cached.handoffsRef === history.handoffs
    && cached.transitionsRef === history.stateTransitions
    && cached.taskEventsRef === history.taskEvents
  ) {
    return cached
  }

  // Build and sort merged arrays ONCE per fetched window so 16ms RAF playhead ticks avoid O(N log N) sorts.
  const memberSessions = new Set<string>(baseModel.agents.flatMap(agent => agent.sessionId ?? []))
  const inScope = (record: { readonly sessionId?: string }): boolean => sessionId === undefined
    || record.sessionId === sessionId
    || (record.sessionId !== undefined && memberSessions.has(record.sessionId))
  const otherTeams = new Map<unknown, string>()
  const markOtherTeam = (record: { readonly source: string; readonly sessionId?: string }, key: unknown): void => {
    const otherTeam = otherTeamOf(record, ownSessionId)
    if (otherTeam !== undefined) otherTeams.set(key, otherTeam)
  }
  const namedOnly = (record: SwarmHistorySpanRecord): boolean => normalizeKey(record.agentId) === normalizeKey(record.agentName)
  const teamAgents = new Map<string, OtherTeamAgent>()
  const addTeamAgent = (teamSessionId: string, agent: OtherTeamAgent, memberName: string): void => {
    for (const raw of [agent.id, agent.name, memberName]) {
      const key = `${teamSessionId}:${normalizeKey(raw)}`
      if (raw !== '' && !teamAgents.has(key)) teamAgents.set(key, agent)
    }
  }
  for (const { id, team } of teams ?? []) {
    for (const member of team.members) addTeamAgent(id, { id: member.id, name: member.displayName ?? member.name }, member.name)
  }
  // A deleted Session has no member list any more; its member names follow from the display names in its spans.
  for (const record of history.spans) {
    if (record.sessionId === undefined || namedOnly(record)) continue
    addTeamAgent(record.sessionId, { id: record.agentId, name: record.agentName }, memberNameOf(record.agentName))
  }
  const otherAgent = (teamSessionId: string, raw: string): OtherTeamAgent => {
    const key = `${teamSessionId}:${normalizeKey(raw)}`
    return teamAgents.get(key) ?? { id: normalizeKey(raw) === 'lead' ? teamSessionId : key, name: raw }
  }

  const spanMap = new Map<string, NormalizedSwarmSpan>()
  for (const record of history.spans) {
    // A work session can stay open across many turns. Its lifetime is not an invocation.
    if (!inScope(record) || (record.source === 'work-run' && record.id.startsWith('comms-session:'))) continue
    const converted = convertHistorySpan(record, null)
    markOtherTeam(record, converted.id)
    const otherTeam = otherTeams.get(converted.id)
    const named = otherTeam === undefined || !namedOnly(record) ? undefined : otherAgent(otherTeam, record.agentName)
    spanMap.set(converted.id, named === undefined ? converted : { ...converted, agentId: named.id, agentName: named.name })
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
    if (!inScope(record)) continue
    const wave = convertHistoryWave(record, ownSessionId)
    markOtherTeam(record, wave.id)
    waveMap.set(wave.id, wave)
  }
  for (const liveWave of baseModel.waves) {
    if (!isHistorical || !waveMap.has(liveWave.id)) waveMap.set(liveWave.id, liveWave)
  }
  const sortedWaves = [...waveMap.values()].sort((a, b) => a.startedAt - b.startedAt)

  const handoffMap = new Map<string, SwarmHandoffSnapshot>()
  for (const record of history.handoffs) {
    if (!inScope(record)) continue
    const ho = convertHistoryHandoff(record, ownSessionId)
    markOtherTeam(record, ho.id)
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
  for (const record of history.stateTransitions) {
    if (!inScope(record)) continue
    const transition = convertHistoryTransition(record)
    markOtherTeam(record, transition)
    addTransition(transition)
  }
  for (const liveTr of baseModel.stateTransitions) addTransition(liveTr)
  sortedTransitions.sort((a, b) => a.timestamp - b.timestamp)

  const sortedTaskEvents = history.taskEvents.filter(inScope).sort((a, b) => a.timestamp - b.timestamp || a.revision - b.revision)

  const built: PreindexedHistoryWindow = {
    baseModel,
    isHistorical,
    sessionId,
    ownSessionId,
    otherTeams,
    otherAgent,
    teams,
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
 * @param scope - which recorded events belong on the page; all of the Space when omitted.
 * @returns merged view-model filtered to the active historical window or live view.
 */
export function mergeSwarmHistoryIntoModel(
  baseModel: SwarmViewModel,
  history: SwarmTimelineState | undefined,
  org: OrgSnapshot = EMPTY_ORG_SNAPSHOT,
  scope: SwarmHistoryScope = {},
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
  const indexed = getPreindexedHistoryWindow(baseModel, history, isHistorical, scope)

  // 1. Slice pre-sorted spans in O(log N + K) without re-sorting
  const spanStop = cutoffMs !== null
    ? upperBoundTime(indexed.sortedSpans, cutoffMs, span => span.startMs)
    : indexed.sortedSpans.length
  const slicedSpans: NormalizedSwarmSpan[] = []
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
      slicedSpans.push({
        ...span,
        endMs: playheadMs,
        durationMs: Math.max(1, playheadMs - span.startMs),
        status: 'running',
      })
    } else {
      slicedSpans.push(span)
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
  const slicedHandoffs = hoStart < hoStop ? indexed.sortedHandoffs.slice(hoStart, hoStop) : []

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
  const historicalTasks = materializeTasksFromHistoryEvents(taskSlice, fromMs, cutoffMs, indexed.ownSessionId)
  const taskMap = new Map<string, TeamTaskView>()
  for (const task of historicalTasks) taskMap.set(task.id, task)
  if (!isHistorical || indexed.sortedTaskEvents.length === 0) {
    for (const liveTask of baseModel.tasks) taskMap.set(liveTask.id, liveTask)
  }
  // The open team lists all its tasks, so a recorded one it no longer lists was deleted after the last query.
  const openTeam = scope.sessionId ?? scope.openSessionId
  if (!isHistorical && openTeam !== undefined) {
    const listed = new Set<string>(baseModel.tasks.map(task => task.id))
    for (const event of taskSlice) {
      if (event.source === 'team' && event.sessionId === openTeam && !listed.has(event.taskId)) taskMap.delete(event.taskId)
    }
  }
  const otherTeamOfTask = new Map<string, string>(indexed.sortedTaskEvents.flatMap((event) => {
    const otherTeam = otherTeamOf(event, indexed.ownSessionId)
    return otherTeam === undefined ? [] : [[historyTaskId(event, event.taskId, indexed.ownSessionId), otherTeam] as const]
  }))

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

  /** Find a known agent. Names repeat between teams, so another team's event finds only Org agents by name. */
  const findAgent = (rawId: string, rawName: string, otherTeam: boolean): number | undefined => {
    const byId = agentLookup.get(rawId)
    const nameKey = normalizeKey(rawName)
    const byName = agentLookup.get(nameKey)
    if (!otherTeam) return byId ?? byName
    const holder = byId === undefined ? undefined : agentList[byId]
    if (holder !== undefined && (holder.id === rawId || holder.residentId === rawId)) return byId
    return byName !== undefined && nameKey !== 'lead' && agentList[byName]?.fromOrg === true ? byName : undefined
  }

  /** Find the agent that another team's record names by id, role or name. */
  const findInTeam = (teamSessionId: string, raw: string): number | undefined => {
    const agent = indexed.otherAgent(teamSessionId, raw)
    return findAgent(agent.id, agent.name, true) ?? findAgent(raw, raw, true)
  }

  /** Ids of the known agents that another team's record names. */
  const idsInTeam = (teamSessionId: string, names: readonly string[]): readonly string[] => [...new Set(names.flatMap((name) => {
    const idx = findInTeam(teamSessionId, name)
    return idx === undefined ? [] : agentList[idx]?.id ?? []
  }))]

  /** The agent of an event; an unknown one joins the list unless the page is limited to the agents it has. */
  const ensureAgent = (rawId: string, rawName: string, isHuman: boolean, otherTeam: boolean): number | undefined => {
    const known = findAgent(rawId, rawName, otherTeam)
    if (known !== undefined || scope.agentsOnly === true) return known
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
      fromOrg: person !== undefined,
      inActiveSwarm: true,
      ...isHuman || person?.kind === 'human' ? { actorKind: 'human' as const } : {},
      ...otherTeam && person === undefined ? { otherTeam: true as const } : {},
    }
    const idx = agentList.length
    agentList.push(node)
    // A name that is taken stays with the agent that had it first; the names of another team count only inside it.
    const names = node.otherTeam === true ? [] : [normalizeKey(node.name), normalizeKey(node.displayName)]
    for (const key of [node.id, node.residentId, ...names]) {
      if (key !== undefined && !agentLookup.has(key)) agentLookup.set(key, idx)
    }
    agentLookup.set(rawId, idx)
    return idx
  }

  // Group spans, tasks, and transitions per agent in a single O(N) pass
  const spansByAgentIdx = new Map<number, NormalizedSwarmSpan[]>()
  const tokensByAgentIdx = new Map<number, { tokenIn: number; tokenOut: number }>()
  const mergedSpans: NormalizedSwarmSpan[] = []
  for (const span of slicedSpans) {
    const ofOtherTeam = indexed.otherTeams.has(span.id)
    const idx = ensureAgent(span.agentId, span.agentName, span.actorKind === 'human', ofOtherTeam)
    const agent = idx === undefined ? undefined : agentList[idx]
    if (idx === undefined || agent === undefined) continue
    mergedSpans.push(ofOtherTeam ? { ...span, agentIds: [agent.id] } : span)
    const bucket = spansByAgentIdx.get(idx) ?? []
    bucket.push(span)
    spansByAgentIdx.set(idx, bucket)
    const tok = tokensByAgentIdx.get(idx) ?? { tokenIn: 0, tokenOut: 0 }
    tok.tokenIn += span.tokenIn
    tok.tokenOut += span.tokenOut
    tokensByAgentIdx.set(idx, tok)
  }

  // Another team's handoffs name its agents by role; its spans bring those agents in under their own ids.
  const mergedHandoffs = slicedHandoffs.flatMap((ho) => {
    const otherTeam = indexed.otherTeams.get(ho.id)
    if (otherTeam !== undefined && scope.agentsOnly === true) return []
    const [from, to] = [ho.fromAgent, ho.toAgent].map((name) => {
      const idx = otherTeam === undefined ? ensureAgent(name, name, false, false) : findInTeam(otherTeam, name)
      return idx === undefined ? undefined : agentList[idx]?.id
    })
    return otherTeam === undefined && from === undefined && to === undefined ? [] : [{ ...ho, ends: { from, to } }]
  })

  const tasksByAgentIdx = new Map<number, TeamTaskView[]>()
  const ownerIdOfTask = new Map<string, string>()
  const mergedTasks = [...taskMap.values()].map((task): TeamTaskView => {
    if (task.ownerName === undefined || task.ownerName.length === 0) return task
    const otherTeam = otherTeamOfTask.get(task.id)
    const idx = otherTeam === undefined
      ? ensureAgent(task.ownerName, task.ownerName, false, false)
      : findInTeam(otherTeam, task.ownerName)
    const owner = idx === undefined ? undefined : agentList[idx]
    if (idx === undefined || owner === undefined) return task
    ownerIdOfTask.set(task.id, owner.id)
    // Recorded tasks name their owner by Session id; the page finds and shows agents by name.
    const named = otherTeam !== undefined || task.ownerName === owner.id ? { ...task, ownerName: owner.name } : task
    const bucket = tasksByAgentIdx.get(idx) ?? []
    bucket.push(named)
    tasksByAgentIdx.set(idx, bucket)
    return named
  })

  const lastTransitionByAgentIdx = new Map<number, SwarmStateTransitionSnapshot>()
  for (const tr of mergedTransitions) {
    const otherTeam = indexed.otherTeams.get(tr)
    const idx = otherTeam === undefined ? findAgent(tr.agentName, tr.agentName, false) : findInTeam(otherTeam, tr.agentName)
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
      inActiveSwarm: agent.inActiveSwarm || agentSpans.length > 0 || agentTasks.length > 0,
    }
  })

  // 7. Recompute scope matrix & timeline bounds
  // Files a finished team once wrote to do not collide with the live team's work.
  const { scopeMatrix, conflictCount } = isHistorical || (mergedTasks.length > 0 && baseModel.tasks.length === 0)
    ? buildScopeMatrixFromTasks(mergedTasks, ownerIdOfTask)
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
    waves: mergedWaves.map((wave) => {
      const otherTeam = indexed.otherTeams.get(wave.id)
      return otherTeam === undefined ? wave : { ...wave, agentIds: idsInTeam(otherTeam, [wave.parentAgent, ...wave.memberNames]) }
    }),
    spans: mergedSpans,
    handoffs: mergedHandoffs,
    stateTransitions: mergedTransitions,
    scopeMatrix,
    conflictCount,
    totalTokens: Math.max(totalTokens, isHistorical || scope.agentsOnly === true ? 0 : baseModel.totalTokens),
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
