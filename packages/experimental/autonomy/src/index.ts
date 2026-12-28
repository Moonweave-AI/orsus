/**
 * Resident tool authorization and inbox drafts.
 * @module @moonweaveai/orsus-experimental-autonomy
 */

import { createHash } from 'node:crypto'
import { FiberState, type Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import type {} from '@moonweaveai/orsus-api-session-controller/types'
import { HumanInboxProvider, needsOneTimeDecision, organizationApprovers, wakeAfterApproval } from '@moonweaveai/orsus-experimental-human-inbox'
import { residentBindingForSession } from '@moonweaveai/orsus-experimental-resident'
import type {} from '@moonweaveai/orsus-session-projection'
import type {} from '@moonweaveai/orsus-storage-domain'
import type { PrincipalId, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { endsSessionGrants, type Session } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-working-directory'
import { createContinuationWaker } from './continuation-wake.ts'
import { AllowanceController } from './allowance-controller.ts'
import { AutonomyAllowances, matcherCovers } from './allowances.ts'
import { AutonomyCaps } from './caps.ts'
import { autonomyCapDomainMigration, autonomyCapDomainSpec } from './caps-schema.ts'
import { DEFAULT_MERGE_DEPLOY_PATTERNS } from './classifier.ts'
import { STAGE2_ACTION_CLASSES, STAGE2_ACTION_POLICIES } from './action-classes.ts'
import { AutonomyConfigInvalid, AutonomyPolicySeatMissing } from './errors.ts'
import type { AllowanceMatcher } from './allowance-types.ts'
import { approvalWaitKey, registerAutonomyEnforcement } from './enforcement.ts'
import { createHumanInboxPort } from './inbox.ts'
import { residentInputTrustProjection } from './input-trust.ts'
import type { RiskAuditEntry, RiskRule } from './risk-policy.ts'
import { PRESET_OF_PERMISSION } from './trigger-permission.ts'
import { AutonomyServiceImpl } from './service.ts'
import {
  DEFAULT_DURABLE_RISK_AUDIT_MAX,
  DurableRiskAuditStore,
  WorkAllowanceStore,
  smartPolicyDomainSpec,
} from './smart-policy-storage.ts'
import { MEMORY_CONFIRMATION_SECTION, type AutonomyService } from './types.ts'

export * from './action-classes.ts'
export * from './allowance-controller.ts'
export * from './allowance-scope.ts'
export * from './allowance-schema.ts'
export * from './allowance-types.ts'
export * from './allowances.ts'
export * from './caps-schema.ts'
export * from './caps-types.ts'
export * from './caps.ts'
export * from './classifier.ts'
export * from './continuation-wake.ts'
export * from './enforcement.ts'
export * from './errors.ts'
export * from './inbox.ts'
export * from './input-trust.ts'
export * from './risk-policy.ts'
export * from './service.ts'
export * from './smart-policy-storage.ts'
export * from './types.ts'

/** Cordis plugin name. */
export const name = 'autonomy'

/** Services the gate needs before it starts. */
export const inject = [
  'tools', 'sessions', 'storageDomain', 'residentBindings', 'residentCharters', 'residentControls', 'residents', 'workingDirectory',
]

/** Deployment settings of the autonomy gate. */
export interface Config {
  /** Case-insensitive regular expressions; a shell command matching one is `merge-deploy`. */
  mergeDeployPatterns: string[]
  /** Principals that receive drafts and reports of a resident whose charter escalation names no human. */
  fallbackApprovers: string[]
  /** Longest JSON text of a call's arguments stored in a draft or report body; longer text is truncated. */
  maxArgumentChars: number
  /**
   * Longest JSON text of a call's arguments a human can approve. An approval item carries the whole text,
   * so a longer call is refused instead of being approved unseen.
   */
  maxApprovalArgumentChars: number
  /** Refused calls in a row after which a run that a trigger started, such as an automation rule's, ends. */
  maxRefusalsInRow: number
  /**
   * Whether a prompt the Host owner submits in a resident's own thread lifts the untrusted-input limit for
   * that turn, while the Session log holds no unverified input. When false, only a Host producer that calls
   * `noteInput` lifts it.
   */
  verifyHumanPrompts: boolean
  /** Minutes a `session` allowance lasts at most, so a Session left open does not hold one forever. */
  sessionAllowanceMinutes: number
  /** Seconds between sweeps that record expired allowances and delete old ended ones. */
  allowanceSweepSeconds: number
  /** Days an ended allowance stays listed before the sweep deletes it. */
  allowanceRetentionDays: number
  /** Minutes an inbox item that holds a suspended unattended activation waits for a decision before it expires. */
  continuationTtlMinutes: number
  /** Static `allow` / `ask` / `deny` glob/prefix rules applied by the unified 4-tier smart risk policy engine. */
  riskRules: RiskRule[]
}

/** Settings as written in cordis.yml; absent fields take the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

/** Loader config. */
export const Config: z<ConfigInput, Config> = z.object({
  mergeDeployPatterns: z.array(z.string().min(1)).default([...DEFAULT_MERGE_DEPLOY_PATTERNS]),
  fallbackApprovers: z.array(z.string().min(1)).default([]),
  maxArgumentChars: z.number().step(1).min(16).default(2000),
  maxApprovalArgumentChars: z.number().step(1).min(16).default(100_000),
  maxRefusalsInRow: z.number().step(1).min(1).default(5),
  verifyHumanPrompts: z.boolean().default(false),
  sessionAllowanceMinutes: z.number().step(1).min(1).default(480),
  allowanceSweepSeconds: z.number().step(1).min(1).default(60),
  allowanceRetentionDays: z.number().step(1).min(1).default(30),
  continuationTtlMinutes: z.number().step(1).min(1).default(1440),
  riskRules: z.array(z.object({
    id: z.string().min(1),
    effect: z.union(['allow', 'ask', 'deny'] as const).required(),
    tool: z.string().min(1).required(),
    pattern: z.string().min(1),
    reason: z.string().min(1),
  })).default([]),
})

/** Same-process dependencies of an autonomy plugin built by {@link createAutonomyPlugin}. */
export interface AutonomyPluginOptions {
  /** Time source of cap timestamps. */
  readonly clock: Clock
}

/** A Cordis plugin object serving `ctx.autonomy` and `ctx.autonomyCaps`. */
export interface AutonomyPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Services the gate needs before it starts. */
  readonly inject: typeof inject
  /** Loader config. */
  readonly Config: typeof Config
  /**
   * Start the gate.
   * @param ctx - host context.
   * @param config - validated settings.
   * @returns after the services are provided.
   */
  apply(ctx: Context, config: Config): Promise<void>
}

/**
 * Build the autonomy plugin over an explicit clock; the module itself is the plugin over `systemClock`.
 * @param options - same-process dependencies.
 * @returns a plugin object with the module's name, inject list, and Config.
 */
export function createAutonomyPlugin(options: AutonomyPluginOptions): AutonomyPlugin {
  return { name, inject, Config, apply: (ctx, config) => start(ctx, config, options) }
}

/**
 * Provide `ctx.autonomy` and `ctx.autonomyCaps`, and install resident tool policy.
 * @param ctx - host context.
 * @param config - validated settings.
 * @returns after the caps domain is open, the tool policy is installed, and the services are provided.
 * @throws AutonomyConfigInvalid when a `mergeDeployPatterns` entry is not a valid regular expression.
 * @throws AutonomyPolicySeatMissing when the resident plugin did not mount `residentToolPolicy`.
 */
export const apply = (ctx: Context, config: Config): Promise<void> =>
  start(ctx, config, { clock: systemClock })

/** The part of `ctx.permissionPresets` a chosen permission needs; the plugin is optional. */
interface PresetFace {
  current(session: Session): string | undefined
  set(session: Session, name: string): void
}

/** How much a permission mode holds back: a lower number holds back more. */
function strictness(mode: string): number {
  return mode === 'ask' ? 0 : mode === 'auto' ? 1 : 2
}

function start(ctx: Context, config: Config, options: AutonomyPluginOptions): Promise<void> {
  for (const pattern of config.mergeDeployPatterns) {
    try {
      new RegExp(pattern, 'i')
    } catch (error) {
      throw new AutonomyConfigInvalid(pattern, error)
    }
  }
  if (ctx.get('residentToolPolicy') === undefined) throw new AutonomyPolicySeatMissing()
  return startPolicy(ctx, config, options)
}

async function startPolicy(ctx: Context, config: Config, options: AutonomyPluginOptions): Promise<void> {
  const policy = await ctx.inject(['residentToolPolicy'], policyCtx => mount(policyCtx, config, options))
  if (policy.state !== FiberState.ACTIVE) throw new AutonomyPolicySeatMissing()
}

function mountedWorkspacePath(ctx: Context, spaceId: string): string | undefined {
  const space = ctx.get('spaceRegistry')?.getSpace(spaceId)
  const workspaceId = space?.mountWorkspaceId
  if (workspaceId == null) return undefined
  const raw: unknown = ctx.get('workspaceRegistry' as string)
  if (typeof raw !== 'object' || raw === null || !('get' in raw) || typeof raw.get !== 'function') return undefined
  const ws: unknown = (raw.get as (id: string) => unknown)(workspaceId)
  if (typeof ws !== 'object' || ws === null || !('path' in ws) || typeof ws.path !== 'string' || ws.path.length === 0) {
    return undefined
  }
  return ws.path
}

function parseArgumentsJson(raw: string | undefined): unknown {
  if (raw === undefined) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

/** Matcher of exactly the call whose arguments text is complete JSON; undefined for a truncated or missing text. */
function exactMatcherOf(argumentsJson: string | undefined): AllowanceMatcher | undefined {
  const args = parseArgumentsJson(argumentsJson)
  return args === undefined
    ? undefined
    : { kind: 'arguments', sha256: createHash('sha256').update(JSON.stringify(args)).digest('hex') }
}

async function mount(ctx: Context, config: Config, options: AutonomyPluginOptions): Promise<void> {
  const seat = ctx.residentToolPolicy
  const domain = await ctx.storageDomain.open(autonomyCapDomainSpec, autonomyCapDomainMigration)
  if (ctx.get('residentToolPolicy') !== seat) {
    await domain.close()
    return
  }
  const smartPolicyDomain = await ctx.storageDomain.open(smartPolicyDomainSpec)
  if (ctx.get('residentToolPolicy') !== seat) {
    await smartPolicyDomain.close()
    await domain.close()
    return
  }
  const riskAuditStore = new DurableRiskAuditStore(smartPolicyDomain, DEFAULT_DURABLE_RISK_AUDIT_MAX)
  const workAllowances = new WorkAllowanceStore(smartPolicyDomain, () => options.clock.now().getTime())
  const caps = new AutonomyCaps({
    domain,
    clock: options.clock,
    resident: id => ctx.residents.get(id),
    boundResident: session => ctx.residentBindings.boundResidentId(session),
    verifyEditor: (id, approval) => ctx.residentControls.verifyEditor(id, approval),
  })
  /** When the latest job started in each Session that a machine starts again. */
  const jobStarts = new Map<SessionId, number>()
  const allowances = new AutonomyAllowances({
    domain,
    clock: options.clock,
    resident: id => ctx.residents.get(id),
    boundResident: session => ctx.residentBindings.boundResidentId(session),
    sessionLifetimeMs: config.sessionAllowanceMinutes * 60_000,
    retentionMs: config.allowanceRetentionDays * 86_400_000,
    notify: (change) => { ctx.emit('autonomy/allowance-changed', change) },
  })
  const service = new AutonomyServiceImpl(
    config.mergeDeployPatterns,
    session => ctx.sessions.get(session.id) === session,
    resident => caps.capOf(resident),
    // A delegated child takes its prompt from the parent Agent, so only the resident's own thread qualifies.
    session => config.verifyHumanPrompts && session.header.parentSession === undefined
      && session.header.origin !== 'subagent' && ctx.residentBindings.boundResidentId(session.id) !== undefined,
    // Without the projection registry nothing shows that the log is clean, so no prompt verifies.
    session => ctx.get('sessionProjections')?.stateOf(session, 'residentInputTrust')?.unverified !== false,
    id => ctx.sessions.get(id),
    {
      rules: config.riskRules,
      maxGlobalAuditEntries: DEFAULT_DURABLE_RISK_AUDIT_MAX,
      initialAuditEntries: riskAuditStore.entries(),
      retainAuditsOnDispose: true,
      now: () => options.clock.now().getTime(),
      onAudit: (entry) => {
        riskAuditStore.record(entry)
        ctx.emit('autonomy/risk-audited', entry)
      },
    },
    (session, permission) => {
      const presets = (ctx as { get?: (key: string) => PresetFace | undefined }).get?.('permissionPresets')
      if (presets === undefined) return
      // A turn already running keeps a stricter permission; the trigger then queued for later is set when it is delivered next.
      const held = Object.entries(PRESET_OF_PERMISSION).find(([, preset]) => preset === presets.current(session))?.[0]
      if (service.turnToken(session) !== undefined && held !== undefined && strictness(held) < strictness(permission)) return
      try {
        presets.set(session, PRESET_OF_PERMISSION[permission])
      } catch (error: unknown) {
        ctx.logger.warn(`autonomy: the chosen permission was not set on '${session.id}': ${String(error)}`)
      }
    },
  )
  // Waits for the Space services; hosts without them serve no Remote.
  ctx.plugin(AllowanceController, { workAnswers: workAllowances })
  ctx.effect(function* () {
    yield () => domain.close()
    yield () => smartPolicyDomain.close()
    yield () => riskAuditStore.dispose()
    yield () => workAllowances.dispose()
    yield () => caps.dispose()
    yield () => allowances.dispose()
    const sweep = options.clock.setInterval(() => allowances.sweep().then(() => undefined, (error: unknown) => {
      ctx.logger.warn(`autonomy: allowance sweep failed: ${String(error)}`)
    }), config.allowanceSweepSeconds * 1000)
    yield () => { options.clock.clearInterval(sweep) }
    for (const actionClass of STAGE2_ACTION_CLASSES) {
      yield service.registerActionClass(actionClass, STAGE2_ACTION_POLICIES[actionClass])
    }
    yield service.registerWriteScope((agent, charter) => {
      const roots = new Set<string>([ctx.workingDirectory.get(agent.session)])
      const mounted = mountedWorkspacePath(ctx, charter.personaPage.spaceId)
      if (mounted !== undefined) roots.add(mounted)
      return [...roots]
    })
    const activeWaits = new Set<string>()
    yield ctx.inject(['humanInbox', 'residents'], (inboxCtx) => {
      const recipients = (resident: ResidentId): readonly PrincipalId[] => {
        const view = inboxCtx.residents.get(resident)
        if (view === undefined) return []
        const humans = view.charter.escalation.flatMap(member => member.kind === 'human' ? [member.principal] : [])
        if (humans.length > 0) return humans
        if (config.fallbackApprovers.length > 0) return []
        const registry = ctx.get('spaceRegistry')
        const active = registry === undefined
          ? []
          : registry.listMembers(view.charter.personaPage.spaceId).filter(member => member.status === 'active')
        const spaceOwners = active.filter(member => member.role === 'owner').map(member => member.principalId)
        const spaceAdmins = active.filter(member => member.role === 'admin').map(member => member.principalId)
        return [...new Set([...spaceOwners, ...spaceAdmins, ...organizationApprovers(ctx)])]
      }
      const spaceOf = (resident: ResidentId): string | undefined => {
        const raw = inboxCtx.residents.get(resident)?.charter.personaPage.spaceId.trim()
        if (raw !== undefined && raw !== '' && raw !== '$local') return raw
        const spaces = ctx.get('spaceRegistry')?.listSpaces()
        return spaces?.find(space => !space.deleted && space.lifecycle === 'active' && !space.archived)?.id ?? spaces?.[0]?.id
      }
      const disposePort = service.registerInbox(
        createHumanInboxPort(inboxCtx.humanInbox, recipients, config.fallbackApprovers, config.maxArgumentChars, {
          now: () => options.clock.now().getTime(), ttlMs: config.continuationTtlMinutes * 60_000,
        }, spaceOf),
      )
      const pendingConfirmations = new Set<Promise<void>>()
      const waker = createContinuationWaker(ctx, inboxCtx.humanInbox, { now: () => options.clock.now().getTime() })
      // When a human approves a resident tool approval or draft asynchronously after its wait ended (or session went idle),
      // grant the allowance/credit FIRST, then actively wake the idle originating session to continue.
      const disposeAsyncCredits = inboxCtx.humanInbox.onChange((change) => {
        if (change.type !== 'decided' || change.item.state !== 'approved') return
        if (change.item.from.kind !== 'agent' || change.item.mirrored === true) return
        if (change.item.section === 'workspace-action') return
        const decision = change.item.decision
        if (decision === undefined || decision.by.kind !== 'human') return
        const confirmedFact = change.item.section === MEMORY_CONFIRMATION_SECTION ? change.item.basis.facts?.[0] : undefined
        if (confirmedFact !== undefined) {
          const work = service.applyMemoryConfirmation({
            residentId: change.item.from.resident,
            fact: confirmedFact,
            principal: decision.by.principal,
            itemId: change.item.id,
            at: new Date(decision.at),
          }).catch((error: unknown) => {
            ctx.logger.warn(`autonomy: applying the memory confirmation of '${change.item.id}' failed: ${String(error)}`)
          })
          pendingConfirmations.add(work)
          void work.finally(() => { pendingConfirmations.delete(work) })
          return
        }
        const residentId = change.item.from.resident
        const provider = inboxCtx.humanInbox instanceof HumanInboxProvider ? inboxCtx.humanInbox : undefined

        if (change.item.kind === 'approval' && change.item.toolCall !== undefined) {
          // A continuation admits the identical repeated call once; the approval stores no allowance, and the suspended activation resumes.
          if (change.item.continuation !== undefined) {
            waker.wake(change.item).catch((error: unknown) => {
              ctx.logger.warn(`autonomy: waking the suspended activation of '${change.item.id}' failed: ${String(error)}`)
            })
            return
          }
          // A sink call that demanded a fresh human decision never creates an asynchronous standing allowance.
          if (needsOneTimeDecision(change.item)) return
          const { sessionId, callId, toolName } = change.item.toolCall
          if (callId !== undefined && activeWaits.has(approvalWaitKey(sessionId, callId))) return
          if (provider?.wasSettledByWaiter(change.item.id) === true) return
          // An item a stored allowance approved needs no further grant: that allowance covers the repeated call.
          if (decision.storedAllowance === true) {
            wakeAfterApproval(ctx, change.item, { sessionId }).catch((error: unknown) => {
              ctx.logger.warn(`autonomy: waking idle session for '${toolName}' failed: ${String(error)}`)
            })
            return
          }
          // A request of an earlier job, decided late, cannot allow anything for the job that runs now.
          const late = change.item.createdAt < (jobStarts.get(sessionId) ?? 0)
          const scope = late && decision.scope === 'session' ? 'once' : decision.scope ?? 'once'
          void allowances.grant({
            scope,
            residentId,
            ...(scope === 'once' || scope === 'session' ? { sessionId } : {}),
            toolName,
            matcher: { kind: 'any' },
            grantedBy: decision.by.principal,
            approvalRef: change.item.id,
          }).then(
            () => wakeAfterApproval(ctx, change.item, { sessionId }),
            (error: unknown) => {
              ctx.logger.warn(`autonomy: storing asynchronous '${scope}' credit for '${toolName}' failed: ${String(error)}`)
            },
          ).catch((error: unknown) => {
            ctx.logger.warn(`autonomy: waking idle session for '${toolName}' failed: ${String(error)}`)
          })
          return
        }

        if (change.item.kind === 'draft') {
          // A draft of a high-risk call credits one repetition of exactly the drafted call.
          const oneTime = needsOneTimeDecision(change.item)
          const exact = oneTime ? exactMatcherOf(change.item.toolCall?.arguments) : undefined
          if (oneTime && exact === undefined) {
            ctx.logger.warn(`autonomy: draft '${change.item.id}' does not name its exact call, so its approval lets no call run`)
            return
          }
          const draftedTool = change.item.toolCall?.toolName
            ?? (change.item.title.startsWith('Draft: ') ? change.item.title.slice('Draft: '.length).trim() : undefined)
          const trigger = change.item.basis.trigger
          const draftSessionId = change.item.toolCall?.sessionId
            ?? (typeof trigger === 'string' && trigger.startsWith('session ')
              ? SessionId(trigger.slice('session '.length).trim())
              : undefined)
          const late = draftSessionId !== undefined && change.item.createdAt < (jobStarts.get(draftSessionId) ?? 0)
          const rawScope = decision.scope ?? (draftSessionId !== undefined ? 'session' : 'once')
          const scope = oneTime || (late && rawScope === 'session') ? 'once' : rawScope
          const grantWork = draftedTool !== undefined && draftedTool.length > 0
            ? allowances.grant({
              scope,
              residentId,
              ...(scope === 'once' || scope === 'session'
                ? (draftSessionId === undefined ? {} : { sessionId: draftSessionId })
                : {}),
              toolName: draftedTool,
              matcher: exact ?? { kind: 'any' },
              grantedBy: decision.by.principal,
              approvalRef: change.item.id,
            }).catch((error: unknown) => {
              ctx.logger.warn(`autonomy: storing draft credit for '${draftedTool}' failed: ${String(error)}`)
            })
            : Promise.resolve()
          void grantWork.then(() => wakeAfterApproval(
            ctx,
            change.item,
            draftSessionId === undefined ? undefined : { sessionId: draftSessionId },
          )).catch((error: unknown) => {
            ctx.logger.warn(`autonomy: waking idle session for approved draft '${change.item.id}' failed: ${String(error)}`)
          })
        }
      })
      // Whenever a reusable allowance is granted, immediately unblock any open approval or draft items it now covers.
      const disposeAllowanceUnblock = ctx.on('autonomy/allowance-changed', (change) => {
        if (change.kind !== 'granted' || change.allowance.scope === 'once') return
        const record = change.allowance
        // An item is recorded as decided by a member, so an allowance without a named grantor closes none.
        const grantedBy = record.grantedBy
        if (grantedBy === undefined) return
        const provider = inboxCtx.humanInbox instanceof HumanInboxProvider ? inboxCtx.humanInbox : undefined
        if (provider === undefined) return
        void provider.approveOpenMatching((item) => {
          if (item.id === record.approvalRef) return false
          if (item.from.kind !== 'agent' || item.from.resident !== record.residentId) return false
          const itemToolName = item.toolCall?.toolName
            ?? (item.kind === 'draft' && item.title.startsWith('Draft: ') ? item.title.slice('Draft: '.length).trim() : undefined)
          if (itemToolName !== record.toolName) return false
          const itemSessionId = item.toolCall?.sessionId
            ?? (typeof item.basis.trigger === 'string' && item.basis.trigger.startsWith('session ')
              ? SessionId(item.basis.trigger.slice('session '.length).trim())
              : undefined)
          if (record.sessionId !== undefined && itemSessionId !== record.sessionId) return false
          return record.matcher.kind === 'any' || matcherCovers(record.matcher, parseArgumentsJson(item.toolCall?.arguments))
        }, `covered by the stored '${record.scope}' allowance granted by ${grantedBy}`, { grantedBy }).catch((error: unknown) => {
          ctx.logger.warn(`autonomy: unblocking approvals for allowance '${record.id}' failed: ${String(error)}`)
        })
      })
      inboxCtx.effect(() => async () => {
        disposeAllowanceUnblock()
        disposeAsyncCredits()
        waker.dispose()
        disposePort()
        await Promise.allSettled([...pendingConfirmations])
      })
    }).dispose
    yield registerAutonomyEnforcement(ctx, service, {
      maxApprovalArgumentChars: config.maxApprovalArgumentChars,
      maxRefusalsInRow: config.maxRefusalsInRow,
      allowances,
      workAllowances,
      activeWaits,
    })
    yield ctx.on('tools/result', (exec) => {
      const agent = exec.agent
      if (agent === undefined) return
      let residentId: ResidentId | undefined
      try {
        residentId = residentBindingForSession(ctx.residentBindings, agent.session, id => ctx.sessions.get(id))?.residentId
      } catch (_error: unknown) {
        // An unreadable ancestor chain cannot identify an archived resident; enforcement already denied the call.
        return
      }
      if (residentId !== undefined && ctx.residents.get(residentId)?.state === 'archived') {
        ctx.emit('autonomy/archived-resident-tool-attempt', residentId, agent.session.id, exec.name)
      }
    })
    yield ctx.inject(['sessionProjections'], (projectionCtx) => {
      projectionCtx.sessionProjections.register(residentInputTrustProjection)
    }).dispose
    // Recorded whether or not prompts verify, so turning verification on does not reject earlier owner prompts.
    yield ctx.on('api-session/records-owner-prompt', (sessionId, next) => ctx.residentBindings.boundResidentId(sessionId) !== undefined || next())
    yield ctx.on('session/event', (session, event) => {
      // Before the new job's first call: what was allowed "for this session" ended with the job it was given in.
      if (endsSessionGrants(event)) {
        jobStarts.set(session.id, event.time)
        service.forgetSessionPatterns(session.id)
        workAllowances.disposeSession(session.id)
        allowances.endSession(session.id).catch((error: unknown) => {
          ctx.logger.warn(`autonomy: ending the session allowances of '${session.id}' failed: ${String(error)}`)
        })
      }
      service.observeSessionEvent(session, event)
    })
    yield ctx.on('session/disposed', (session) => {
      jobStarts.delete(session.id)
      workAllowances.disposeSession(session.id)
      service.disposeSession(session)
    })
    yield ctx.provide('autonomy', service)
    yield ctx.provide('autonomyCaps', caps)
    yield ctx.provide('autonomyAllowances', allowances)
  }, 'autonomy.policy')
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Action classification, turn context, and the inbox seam of the autonomy matrix. */
    autonomy: AutonomyService
  }

  interface Events {
    /**
     * A resident turn that carried untrusted input attempted an external send and the call was stored as an inbox draft
     * or held as an inbox approval without running. Observers must not block: the tool denial does not wait for them.
     * @param residentId - resident that attempted the send.
     * @param sessionId - calling Session id.
     * @param toolName - the drafted external-send tool.
     * @mode emit
     */
    'autonomy/untrusted-send-drafted'(residentId: ResidentId, sessionId: string, toolName: string): void
    /**
     * A Session bound to an archived resident (directly or through an ancestor) attempted a tool call through `ctx.tools`.
     * Observers must not block: the tool result does not wait for them.
     * @param residentId - archived resident the Session is bound to.
     * @param sessionId - calling Session id.
     * @param toolName - the requested tool.
     * @mode emit
     */
    'autonomy/archived-resident-tool-attempt'(residentId: ResidentId, sessionId: SessionId, toolName: string): void
    /**
     * Structured audit event emitted after the unified 4-tier smart risk policy evaluates one tool invocation.
     * Observers must not block execution.
     * @param entry - risk tier, rule, decision, impact scope, and optional contextual reviewer outcome.
     * @mode emit
     */
    'autonomy/risk-audited'(entry: RiskAuditEntry): void
  }
}
