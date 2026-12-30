/**
 * Unified execution envelope resolver (`ctx.executionEnvelope`): single source of truth for Space identity,
 * calling actor (human or Resident, inherited across subagent delegation chains), Space root directory,
 * originating entity reference, and effective autonomy authority.
 * @module @moonweaveai/orsus-experimental-workspace-domain/execution-envelope
 */

import type { Context } from '@moonweaveai/cordis'
import { residentBindingForSession } from '@moonweaveai/orsus-experimental-resident'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { Session } from '@moonweaveai/orsus-session'
import type { ToolRunContext } from '@moonweaveai/orsus-tools'
import type {} from '@moonweaveai/orsus-experimental-space-peer-auth'
import type {} from '@moonweaveai/orsus-space'
import type {} from '@moonweaveai/orsus-typert-protocol'
import { localDayOf } from '@moonweaveai/orsus-util-time'
import type { WorkspaceActor } from './types.ts'

/** Originating entity reference that launched the current turn or delegated session. */
export interface ExecutionOriginRef {
  readonly kind: 'session' | 'task' | 'run' | 'automation'
  readonly id: string
}

/** Resolved execution envelope for one agent, session, or host tool invocation. */
export interface ExecutionEnvelope {
  /** Canonical Space identifier (`$local` normalized to the active local Space UUID). */
  readonly spaceId: string
  /** Calling actor in `spaceId`. */
  readonly actor: WorkspaceActor
  /** Canonical Space root directory when mounted or known, otherwise null. */
  readonly rootDir: string | null
  /** Mounted Workspace identifier when bound, otherwise null. */
  readonly workspaceId: string | null
  /** Executing Session identifier when invoked from a Session or Agent. */
  readonly sessionId?: string | undefined
  /** Direct parent Session identifier for delegated subagent sessions. */
  readonly parentSessionId?: string | undefined
  /** Delegation depth (0 for root sessions, >= 1 for subagents). */
  readonly delegationDepth: number
  /** Execution origin category. */
  readonly origin: 'main' | 'subagent' | 'system'
  /** Optional originating session, task, run, or automation reference. */
  readonly originRef?: ExecutionOriginRef | undefined
  /** Effective mutation authority for this execution. */
  readonly authority: 'full' | 'ask' | 'read-only'
}

/** Input options for {@link ExecutionEnvelopeService.resolve}. */
export interface ResolveEnvelopeOptions {
  /** Executing agent when called inside a tool or system-prompt hook. */
  readonly agent?: ToolRunContext['agent'] | undefined
  /** Explicit session identifier when no live agent handle is passed. */
  readonly sessionId?: string | undefined
  /** Optional explicit Space identifier override from tool arguments. */
  readonly requestedSpaceId?: string | undefined
}

/** Recorded delegation lineage entry for one session. */
export interface SessionLineageEntry {
  readonly parentSessionId?: string | undefined
  readonly spaceId?: string | undefined
  readonly residentId?: string | undefined
  readonly depth: number
}

interface OptionalSpaceRootPort {
  peek?(spaceId: string): { readonly rootDir: string; readonly workspaceId?: string } | undefined
  resolveDirSync?(spaceId: string): string | undefined
  starterOfSession?(sessionId: string): string | undefined
  spaceOfSession?(sessionId: string): string | undefined
}

interface OptionalWorkspaceCommsPort {
  boundResidentId?(sessionId: string): string | undefined
}

interface OptionalWorkingDirectoryPort {
  get?(session: unknown): string | null | undefined
}

interface OptionalSandboxPolicyPort {
  resolve?(input: { readonly session: unknown }): { readonly mode?: string } | undefined
}

interface OptionalAgentTeamsPort {
  tryMembership?(target: unknown): { readonly orgIdentity?: { readonly residentId?: unknown } } | undefined
}

interface ExecutionEnvelopeEventBus {
  on(event: 'agent/created', listener: (payload: { readonly agent?: { readonly id?: string; readonly session?: Session } }) => void): () => void
  on(event: 'session/prepare-agent-use', listener: (payload: { readonly session?: Session; readonly parentSessionId?: string }) => void): () => void
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Unified Space, actor, root directory, lineage, and authority envelope resolver. */
    executionEnvelope: ExecutionEnvelopeService
  }
}

const MAX_LINEAGE_ENTRIES = 2048
const MAX_LINEAGE_DEPTH = 16
const FULL_LEVEL = 3

function isBlankOrLiteralNull(value: unknown): boolean {
  if (typeof value !== 'string') return true
  const normalized = value.trim().toLowerCase()
  return normalized === '' || normalized === 'null' || normalized === 'undefined'
}

function readOptionalService(ctx: Context, key: string): unknown {
  return (ctx as { get(serviceKey: string): unknown }).get(key)
}

function contextEventSpaceId(data: object | null | undefined): string | undefined {
  if (data === null || data === undefined || !('spaceId' in data) || typeof data.spaceId !== 'string') return undefined
  return isBlankOrLiteralNull(data.spaceId) ? undefined : data.spaceId.trim()
}

function readParentSessionId(session: Session | undefined): string | undefined {
  if (session === undefined) return undefined
  const header = session.header as { readonly parentSession?: unknown; readonly parentSessionId?: unknown }
  for (const candidate of [header.parentSession, header.parentSessionId]) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim()
  }
  return undefined
}

function readDelegationDepth(session: Session | undefined): number {
  if (session === undefined) return 0
  const raw = session.header.delegationDepth
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 0
}

/**
 * Resolves the authoritative {@link ExecutionEnvelope} for any main agent, delegated subagent, or host call.
 * Indexes parent-child session lineage as agents spawn so subagents automatically inherit their parent's
 * Space, Resident identity, and canonical Space root directory.
 */
export class ExecutionEnvelopeService {
  private readonly lineage = new Map<string, SessionLineageEntry>()

  /** @param ctx - Host Cordis context. */
  constructor(private readonly ctx: Context) {}

  /**
   * Subscribe to session and agent creation events to maintain parent-child lineage.
   * @returns disposer removing all event listeners.
   */
  start(): () => void {
    const bus = this.ctx as Context & ExecutionEnvelopeEventBus
    const unsubs: (() => void)[] = []

    unsubs.push(bus.on('agent/created', (payload) => {
      const session = payload.agent?.session
      if (session !== undefined) this.captureSession(session)
    }))

    unsubs.push(bus.on('session/prepare-agent-use', (payload) => {
      const session = payload.session
      if (session !== undefined) this.captureSession(session, payload.parentSessionId)
    }))

    return () => {
      for (const unsub of unsubs) unsub()
    }
  }

  /**
   * Record or update delegation lineage metadata for a session.
   * @param sessionId - child or root session identifier.
   * @param entry - lineage fields to merge.
   */
  recordLineage(sessionId: string, entry: SessionLineageEntry): void {
    if (this.lineage.size >= MAX_LINEAGE_ENTRIES && !this.lineage.has(sessionId)) {
      const oldest = this.lineage.keys().next().value
      if (oldest !== undefined) this.lineage.delete(oldest)
    }
    const existing = this.lineage.get(sessionId)
    this.lineage.set(sessionId, {
      parentSessionId: entry.parentSessionId ?? existing?.parentSessionId,
      spaceId: entry.spaceId ?? existing?.spaceId,
      residentId: entry.residentId ?? existing?.residentId,
      depth: Math.max(entry.depth, existing?.depth ?? 0),
    })
  }

  /**
   * Normalize a raw Space identifier, expanding `$local` / `local` aliases to the active default Space UUID.
   * @param rawSpaceId - candidate Space identifier.
   * @returns canonical Space identifier, or undefined when blank or literal null.
   */
  normalizeSpaceId(rawSpaceId: string | undefined): string | undefined {
    if (rawSpaceId === undefined || isBlankOrLiteralNull(rawSpaceId)) return undefined
    const trimmed = rawSpaceId.trim()
    if (trimmed === '$local' || trimmed === 'local') {
      return this.defaultSpaceId() ?? trimmed
    }
    return trimmed
  }

  /**
   * Resolve the default active Space identifier from `ctx.spaceRegistry`.
   * When an authenticated peer principal, explicit preferred principal, or signed-in account is known,
   * prefers an active Space where that principal is an active member before falling back to the first active Space.
   * @param preferredPrincipalId - optional principal id whose active Space membership takes priority.
   * @returns active non-archived Space identifier, or undefined when no Spaces exist.
   */
  defaultSpaceId(preferredPrincipalId?: string): string | undefined {
    const spaces = this.ctx.spaceRegistry.listSpaces()
    const active = spaces.filter(space => !space.archived && !space.deleted)
    const unarchived = active.length > 0 ? active : spaces.filter(space => !space.archived)
    const pool = unarchived.length > 0 ? unarchived : spaces
    if (pool.length === 0) return undefined

    const peer = this.authenticatedPeerMember()
    if (peer?.spaceId !== undefined && pool.some(space => space.id === peer.spaceId)) {
      const members = this.ctx.spaceRegistry.listMembers(peer.spaceId)
      if (members.some(member => member.principalId === peer.principalId && member.status === 'active')) {
        return peer.spaceId
      }
    }

    const account = this.ctx.spaceRegistry.getAccountScope()
    const accountPrincipal = account.mode === 'account' ? account.principalId : undefined
    const candidates = [peer?.principalId, preferredPrincipalId, accountPrincipal]
      .filter((id): id is string => id !== undefined && id !== '')
    for (const principalId of candidates) {
      const memberSpaces = pool.filter(space =>
        this.ctx.spaceRegistry.listMembers(space.id)
          .some(member => member.principalId === principalId && member.status === 'active'))
      if (memberSpaces.length === 0) continue
      const owned = memberSpaces.find(space =>
        this.ctx.spaceRegistry.listMembers(space.id)
          .some(member => member.principalId === principalId && member.role === 'owner' && member.status === 'active'))
      return (owned ?? memberSpaces[0])?.id
    }

    return pool[0]?.id
  }

  /**
   * Resolve the full {@link ExecutionEnvelope} for a tool call, agent prompt, or session.
   * @param options - agent handle, session id, and optional explicit Space id override.
   * @returns canonical execution envelope.
   */
  resolve(options: ResolveEnvelopeOptions = {}): ExecutionEnvelope {
    const agent = options.agent
    const sessionsStore = this.ctx.get('sessions')
    const session: Session | undefined = agent?.session
      ?? (options.sessionId === undefined ? undefined : sessionsStore?.get(options.sessionId as never))
    const sessionId = agent !== undefined ? String(agent.id) : (session !== undefined ? String(session.id) : options.sessionId)
    if (session !== undefined) this.captureSession(session)

    const chain = this.walkChain(session, sessionId)
    const explicitSpace = this.normalizeSpaceId(options.requestedSpaceId)
    const residentId = this.resolveResidentId(agent, chain)
    const chainSpace = this.resolveChainSpaceId(chain)

    let spaceId: string | undefined
    let actor: WorkspaceActor
    if (residentId !== undefined) {
      const resident = this.ctx.residents.get(ResidentId(residentId))
      const residentSpace = this.normalizeSpaceId(resident?.charter.personaPage.spaceId)
      spaceId = explicitSpace ?? chainSpace ?? residentSpace ?? this.defaultSpaceId()
      if (spaceId === undefined) throw new Error('No active workspace Space is available for this agent.')
      const forMember = agent === undefined && session === undefined ? undefined : this.resolveForMember(spaceId, chain)
      // Nobody who left the Space acts through an old Session, also when its agent has its own profile.
      if (forMember !== undefined && this.ctx.spaceRegistry.hasLeftSpace(spaceId, forMember)) {
        throw new Error(`The member who started this Session is not an active member of workspace Space '${spaceId}'.`)
      }
      actor = {
        kind: 'agent',
        id: residentId,
        spaceId,
        ...(forMember === undefined || forMember === residentId ? {} : { forMember }),
      }
    } else {
      const starterHint = this.chainStarterHint(chain)
      spaceId = explicitSpace ?? chainSpace ?? this.defaultSpaceId(starterHint)
      if (spaceId === undefined) throw new Error('No active workspace Space is available.')
      const activeMembers = this.ctx.spaceRegistry.listMembers(spaceId).filter(member => member.status === 'active')
      const account = this.ctx.spaceRegistry.getAccountScope()
      const peer = this.authenticatedPeerMember()
      const starter = this.sessionStarterIn(spaceId, chain, chainSpace)
      // The agent of a Session acts with the rights of the member who started it. Without that record a signed-in
      // account or authenticated peer is the person at this computer: the Space's owner never stands in for them.
      const actingId = starter ?? peer?.principalId ?? (account.mode === 'account' ? account.principalId : undefined)
      const principal = actingId !== undefined
        ? activeMembers.find(member => member.principalId === actingId)
        : activeMembers.find(member => member.role === 'owner')
          ?? activeMembers.find(member => member.role === 'admin')
          ?? activeMembers.find(member => member.role === 'member')
          ?? activeMembers[0]
      if (principal === undefined) throw new Error(`No active member found in workspace Space '${spaceId}'.`)
      actor = { kind: 'human', id: principal.principalId, spaceId }
    }

    const spaceRoot = readOptionalService(this.ctx, 'spaceRoot') as OptionalSpaceRootPort | undefined
    const peekedRoot = spaceRoot?.peek?.(spaceId)
    const workingDir = readOptionalService(this.ctx, 'workingDirectory') as OptionalWorkingDirectoryPort | undefined
    const sessionCwd = session === undefined ? undefined : (workingDir?.get?.(session) ?? session.header.cwd ?? undefined)
    const rootDir = peekedRoot?.rootDir
      ?? spaceRoot?.resolveDirSync?.(spaceId)
      ?? (typeof sessionCwd === 'string' && sessionCwd.trim() !== '' ? sessionCwd.trim() : null)
    const workspaceId = peekedRoot?.workspaceId ?? this.ctx.spaceRegistry.getSpace(spaceId)?.mountWorkspaceId ?? null

    const parentSessionId = readParentSessionId(session)
      ?? (sessionId === undefined ? undefined : this.lineage.get(sessionId)?.parentSessionId)
    const headerDepth = readDelegationDepth(session)
    const recordedDepth = sessionId === undefined ? 0 : (this.lineage.get(sessionId)?.depth ?? 0)
    const delegationDepth = Math.max(headerDepth, recordedDepth, parentSessionId === undefined ? 0 : 1)
    const isSubagent = session?.header.origin === 'subagent' || delegationDepth > 0
    const origin: ExecutionEnvelope['origin'] = isSubagent ? 'subagent' : (agent !== undefined || session !== undefined ? 'main' : 'system')
    const authority = this.resolveAuthority(actor, session)

    return {
      spaceId,
      actor,
      rootDir,
      workspaceId,
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(parentSessionId === undefined ? {} : { parentSessionId }),
      delegationDepth,
      origin,
      ...(sessionId === undefined ? {} : { originRef: { kind: 'session' as const, id: sessionId } }),
      authority,
    }
  }

  /**
   * Build a compact anchor prompt for delegated subagents so they inherit Space context without duplicating
   * the parent session's full goal/project/task snapshot.
   * @param envelope - resolved subagent execution envelope.
   * @returns compact anchor context string, or empty string if the Space is archived or missing.
   */
  formatSubagentAnchor(envelope: ExecutionEnvelope): string {
    const space = this.ctx.spaceRegistry.getSpace(envelope.spaceId)
    if (space === undefined || space.archived) return ''
    const today = localDayOf(Date.now())
    const payload = {
      space: { id: space.id, title: space.title, rootDir: envelope.rootDir },
      actor: envelope.actor,
      delegationDepth: envelope.delegationDepth,
      ...(envelope.parentSessionId === undefined ? {} : { parentSessionId: envelope.parentSessionId }),
      todayUtcDay: today,
      todayIso: new Date(today * 86_400_000).toISOString().slice(0, 10),
    }
    return `Delegated Space execution anchor: ${JSON.stringify(payload)}`
  }

  private captureSession(session: Session, explicitParentId?: string): void {
    const id = String(session.id)
    const parentSessionId = explicitParentId ?? readParentSessionId(session)
    const parentEntry = parentSessionId === undefined ? undefined : this.lineage.get(parentSessionId)
    const directSpace = this.directSessionSpaceId(session, id)
    const directResident = this.directSessionResidentId(session)
    const headerDepth = readDelegationDepth(session)
    const depth = headerDepth > 0
      ? headerDepth
      : parentSessionId !== undefined
        ? (parentEntry?.depth ?? 0) + 1
        : 0
    this.recordLineage(id, {
      parentSessionId,
      spaceId: directSpace ?? parentEntry?.spaceId,
      residentId: directResident ?? parentEntry?.residentId,
      depth,
    })
  }

  private walkChain(
    startSession: Session | undefined,
    startId: string | undefined,
  ): readonly { readonly id: string; readonly session?: Session }[] {
    const sessionsStore = this.ctx.get('sessions')
    const result: { readonly id: string; readonly session?: Session }[] = []
    const visited = new Set<string>()
    let currentId = startSession !== undefined ? String(startSession.id) : startId
    let currentSession = startSession

    for (let hop = 0; hop < MAX_LINEAGE_DEPTH && currentId !== undefined; hop += 1) {
      if (visited.has(currentId)) break
      visited.add(currentId)
      const resolvedSession = currentSession ?? sessionsStore?.get(currentId as never)
      result.push(resolvedSession === undefined ? { id: currentId } : { id: currentId, session: resolvedSession })
      const nextParentId = readParentSessionId(resolvedSession) ?? this.lineage.get(currentId)?.parentSessionId
      currentId = nextParentId
      currentSession = undefined
    }
    return result
  }

  private resolveResidentId(
    agent: ToolRunContext['agent'],
    chain: readonly { readonly id: string; readonly session?: Session }[],
  ): string | undefined {
    const sessionsStore = this.ctx.get('sessions')
    const bindings = this.ctx.get('residentBindings')
    const comms = readOptionalService(this.ctx, 'workspaceComms') as OptionalWorkspaceCommsPort | undefined
    for (const node of chain) {
      if (bindings !== undefined && node.session !== undefined) {
        try {
          const bound = residentBindingForSession(bindings, node.session, id => sessionsStore?.get(id))
          if (bound !== undefined) return bound.residentId
        } catch (_walkError: unknown) {
          const direct = bindings.boundResidentId(node.session.id)
          if (direct !== undefined) return direct
        }
      } else if (bindings !== undefined) {
        const direct = bindings.boundResidentId(node.id as never)
        if (direct !== undefined) return direct
      }
      const commsBound = comms?.boundResidentId?.(node.id)
      if (typeof commsBound === 'string' && commsBound.trim() !== '') return commsBound.trim()
      const recorded = this.lineage.get(node.id)?.residentId
      if (recorded !== undefined) return recorded
    }

    if (agent !== undefined) {
      const teamService = readOptionalService(this.ctx, 'agentTeams') as OptionalAgentTeamsPort | undefined
      if (typeof teamService?.tryMembership === 'function') {
        try {
          const membership = teamService.tryMembership(agent)
          const rawId = membership?.orgIdentity?.residentId
          if (typeof rawId === 'string' && rawId.trim() !== '') return rawId.trim()
        } catch (_teamError: unknown) {
          // Optional team membership lookup failed; fall through to resident threads.
        }
      }
    }

    const residents = this.ctx.get('residents')
    if (residents !== undefined && typeof residents.list === 'function' && typeof residents.threads === 'function') {
      const chainIds = new Set(chain.map(node => node.id))
      for (const resident of residents.list()) {
        if (residents.threads(resident.id).some(thread => chainIds.has(String(thread.sessionId)))) {
          return resident.id
        }
      }
    }
    return undefined
  }

  private resolveChainSpaceId(chain: readonly { readonly id: string; readonly session?: Session }[]): string | undefined {
    for (const node of chain) {
      const direct = this.directSessionSpaceId(node.session, node.id)
      if (direct !== undefined) return direct
      const recorded = this.normalizeSpaceId(this.lineage.get(node.id)?.spaceId)
      if (recorded !== undefined) return recorded
    }
    return undefined
  }

  private authenticatedPeerMember(): { readonly principalId: string; readonly spaceId?: string } | undefined {
    const invocation = this.ctx.root.reflect.props['invocation']?.type === 'accessor'
      ? this.ctx.invocation
      : this.ctx.get('invocation')
    const peer = invocation?.peer
    if (peer === undefined) return undefined
    const verified = this.ctx.get('verifiedSpaceMember')?.(peer)
    if (verified !== undefined) {
      return { principalId: String(verified.principalId), spaceId: String(verified.spaceId) }
    }
    const principal = peer.principal as { readonly principalId?: unknown }
    if (typeof principal.principalId === 'string' && principal.principalId.trim() !== '') {
      return { principalId: principal.principalId.trim() }
    }
    return undefined
  }

  private chainStarterHint(chain: readonly { readonly id: string }[]): string | undefined {
    const spaceRoot = readOptionalService(this.ctx, 'spaceRoot') as OptionalSpaceRootPort | undefined
    for (const node of chain) {
      const starter = spaceRoot?.starterOfSession?.(node.id)?.trim()
      if (starter !== undefined && starter !== '') return starter
    }
    return undefined
  }

  private directSessionSpaceId(session: Session | undefined, sessionId: string): string | undefined {
    const workSet = this.ctx.spaceRegistry.getSessionWorkSet(sessionId)
    if (workSet !== undefined) return this.normalizeSpaceId(workSet.spaceId)
    if (session !== undefined) {
      // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
      const events = session.snapshotEvents()
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index]
        const type: string | undefined = event?.type
        if (event !== undefined && type === 'space/context') {
          const spaceId = contextEventSpaceId(event.data)
          if (spaceId !== undefined) return this.normalizeSpaceId(spaceId)
        }
      }
    }
    const spaceRoot = readOptionalService(this.ctx, 'spaceRoot') as OptionalSpaceRootPort | undefined
    const boundSpace = spaceRoot?.spaceOfSession?.(sessionId)
    return boundSpace === undefined ? undefined : this.normalizeSpaceId(boundSpace)
  }

  private directSessionResidentId(session: Session): string | undefined {
    const bindings = this.ctx.get('residentBindings')
    const direct = bindings?.boundResidentId(session.id)
    if (direct !== undefined) return String(direct)
    const comms = readOptionalService(this.ctx, 'workspaceComms') as OptionalWorkspaceCommsPort | undefined
    const commsBound = comms?.boundResidentId?.(String(session.id))
    return typeof commsBound === 'string' && commsBound.trim() !== '' ? commsBound.trim() : undefined
  }

  /**
   * Name the member an agent's write is for, only where a record says so: the member who started the Session or a
   * parent of it, the member who authorised its work set, or the only person of the Space.
   * @param spaceId - Space the write runs in.
   * @param agent - writing agent; without one nothing is named.
   * @returns that member's principal id, or undefined when no record names one.
   */
  memberBehind(spaceId: string, agent: ToolRunContext['agent'] | undefined): string | undefined {
    if (agent === undefined) return undefined
    return this.resolveForMember(spaceId, this.walkChain(agent.session, String(agent.id)))
  }

  /**
   * The member who started a Session or a parent of it, whose rights its agent has.
   * @param spaceId - Space the agent acts in.
   * @param chain - the Session and its parents.
   * @param sessionSpace - Space the Session belongs to, when recorded.
   * @returns the starter's principal id; undefined when none is recorded or the id belongs to no member, as before an account was linked.
   * @throws Error when the starter left `spaceId`, or belongs to the Session's own Space but not to `spaceId`.
   */
  private sessionStarterIn(
    spaceId: string,
    chain: readonly { readonly id: string }[],
    sessionSpace: string | undefined,
  ): string | undefined {
    const spaceRoot = readOptionalService(this.ctx, 'spaceRoot') as OptionalSpaceRootPort | undefined
    const registry = this.ctx.spaceRegistry
    // A Session opened for a comment mention records its member only as the authorizer of its work set.
    const authorizer = (id: string): string | undefined => {
      const by = registry.getSessionWorkSet(id)?.authorizedBy
      const kind = by === undefined || by === null ? undefined : registry.getPrincipal(by)?.kind
      return kind === 'local-user' || kind === 'account' ? by ?? undefined : undefined
    }
    const starter = chain.map(node => spaceRoot?.starterOfSession?.(node.id)?.trim()).find(id => id !== undefined && id !== '')
      ?? chain.map(node => authorizer(node.id)).find(id => id !== undefined)
    if (starter === undefined) return undefined
    const membership = registry.listMembers(spaceId).find(member => member.principalId === starter)
    if (membership?.status === 'active') return starter
    const belongsElsewhere = sessionSpace !== undefined && sessionSpace !== spaceId && !registry.isLocalOwnerPrincipal(starter)
      && registry.listMembers(sessionSpace).some(member => member.principalId === starter)
    if (membership !== undefined || belongsElsewhere || registry.hasLeftSpace(spaceId, starter)) {
      throw new Error(`The member who started this Session is not an active member of workspace Space '${spaceId}'.`)
    }
    return undefined
  }

  private resolveForMember(
    spaceId: string,
    chain: readonly { readonly id: string; readonly session?: Session }[],
  ): string | undefined {
    const spaceRoot = readOptionalService(this.ctx, 'spaceRoot') as OptionalSpaceRootPort | undefined
    for (const node of chain) {
      const starter = spaceRoot?.starterOfSession?.(node.id)
      if (typeof starter === 'string' && starter.trim() !== '') return starter.trim()
    }
    const registry = this.ctx.spaceRegistry
    const people = registry.listMembers(spaceId).filter((member) => {
      const kind = registry.getPrincipal(member.principalId)?.kind
      return member.status === 'active' && (kind === 'local-user' || kind === 'account')
    })
    for (const node of chain) {
      // A ledger alias such as `owner` matches no member and names nobody here.
      const authorizer = registry.getSessionWorkSet(node.id)?.authorizedBy
      if (authorizer === undefined || authorizer === null) continue
      // A guest or a member who left stays the one named: the only other person must not stand in for them.
      if (people.some(person => person.principalId === authorizer) || registry.hasLeftSpace(spaceId, authorizer)) return authorizer
    }
    const members = people.filter(person => person.role !== 'guest')
    return members.length === 1 ? members[0]?.principalId : undefined
  }

  private resolveAuthority(actor: WorkspaceActor, session: Session | undefined): ExecutionEnvelope['authority'] {
    if (actor.kind === 'human') {
      const member = this.ctx.spaceRegistry.listMembers(actor.spaceId)
        .find(row => row.principalId === actor.id && row.status === 'active')
      if (member === undefined || member.role === 'guest') return 'read-only'
      return 'full'
    }
    const resident = this.ctx.residents.get(ResidentId(actor.id))
    if (resident === undefined || resident.state !== 'active') return 'read-only'
    if (this.ctx.get('autonomyCaps')?.capOf(ResidentId(actor.id)) !== undefined) return 'ask'
    if (session !== undefined) {
      const sandboxPolicy = readOptionalService(this.ctx, 'sandboxPolicy') as OptionalSandboxPolicyPort | undefined
      if (sandboxPolicy?.resolve?.({ session })?.mode === 'danger-full-access') return 'full'
    }
    return resident.charter.autonomy['write-domain'] >= FULL_LEVEL ? 'full' : 'ask'
  }
}
