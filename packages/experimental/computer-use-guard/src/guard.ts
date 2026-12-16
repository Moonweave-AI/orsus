/**
 * `cua/before-action` waterfall listener enforcing never-operate refusals, Full-vs-Ask
 * autonomy gating, taint and untrusted-recipient escalation, `ComputerActApprovalPayload`
 * construction with optional `hostScreen` target crops, and `screenSession` review sync.
 * @module @moonweaveai/orsus-experimental-computer-use-guard/guard
 */

import type { Context } from '@moonweaveai/cordis'
import type { CuaBeforeAction, CuaBeforeActionResult } from '@moonweaveai/orsus-cua'
import { autonomyVectorOf, residentBindingForSession } from '@moonweaveai/orsus-experimental-resident'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type {} from '@moonweaveai/orsus-experimental-screen-session'
import type {} from '@moonweaveai/orsus-experimental-taint'
import type { SessionId } from '@moonweaveai/orsus-session'
import { ApprovalRequestId, hasOpenTurn } from '@moonweaveai/orsus-user-approval'
import type { ApprovalOutcome, ComputerActApprovalPayload } from '@moonweaveai/orsus-user-approval/types'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import { assertNever } from '@moonweaveai/orsus-util-values'
import { classifyCuaAction } from './classifier.ts'
import type { ResolvedGuardConfig } from './config.ts'
import type {
  GuardActionInput,
  GuardAppIdentity,
  GuardClassification,
  HostScreenCropRequest,
  HostScreenCropService,
  SensitiveTrigger,
} from './types.ts'

/** Effective autonomy posture governing sensitive computer-use actions. */
export type GuardAutonomyMode = 'full' | 'ask'

/** Optional runtime hooks accepted by {@link registerComputerUseGuard} and {@link createComputerUseGuardPlugin}. */
export interface ComputerUseGuardOptions {
  /**
   * Optional override resolving whether an executing agent runs in `'full'` or `'ask'` autonomy.
   * Returning `undefined` falls back to the bound resident charter (`ctx.residents`) and then `config.defaultFullAutonomy`.
   */
  readonly resolveAutonomyMode?: (action: CuaBeforeAction) => GuardAutonomyMode | undefined
}

function isHostScreenCropService(value: unknown): value is HostScreenCropService {
  return typeof value === 'object'
    && value !== null
    && 'cropLatestFrame' in value
    && typeof value.cropLatestFrame === 'function'
}

function resolveAgentAutonomyMode(
  ctx: Context,
  action: CuaBeforeAction,
  config: ResolvedGuardConfig,
  options: ComputerUseGuardOptions,
): GuardAutonomyMode {
  const explicit = options.resolveAutonomyMode?.(action)
  if (explicit !== undefined) return explicit

  const residents = ctx.get('residents')
  if (residents !== undefined) {
    let residentId: ResidentId | undefined = action.residentId !== undefined && action.residentId.trim().length > 0
      ? ResidentId(action.residentId)
      : undefined
    if (residentId === undefined) {
      const bindings = ctx.get('residentBindings')
      if (bindings !== undefined) {
        try {
          const getSession = (id: SessionId) => ctx.get('sessions')?.get(id)
          residentId = residentBindingForSession(bindings, action.agent.session, getSession)?.residentId
        } catch (error: unknown) {
          ctx.logger.warn(`computer-use-guard: resident binding lookup failed: ${String(error)}`)
          return 'ask'
        }
      }
    }
    if (residentId !== undefined) {
      const resident = residents.get(residentId)
      if (resident === undefined || resident.state === 'archived') return 'ask'
      return autonomyVectorOf(resident.charter.autonomy) === 'full' ? 'full' : 'ask'
    }
  }

  return config.defaultFullAutonomy ? 'full' : 'ask'
}

function isSessionTainted(ctx: Context, action: CuaBeforeAction): boolean {
  const taint = ctx.get('taint')
  if (taint === undefined) return false
  try {
    return taint.isTainted(action.agent.session) || taint.stateOf(action.agent.session).level === 'untrusted'
  } catch (error: unknown) {
    ctx.logger.warn(`computer-use-guard: taint check failed, failing closed to ask: ${String(error)}`)
    return true
  }
}

async function resolveCropAttachmentId(ctx: Context, action: CuaBeforeAction): Promise<string | undefined> {
  const rawHostScreen: unknown = ctx.get('hostScreen' as string)
  if (isHostScreenCropService(rawHostScreen) && rawHostScreen.cropLatestFrame !== undefined) {
    const request: HostScreenCropRequest = {
      sessionId: action.agent.session.id,
      ...(action.target.bounds === undefined ? {} : { bounds: action.target.bounds }),
      ...(action.frameAttachmentId === undefined ? {} : { frameAttachmentId: action.frameAttachmentId }),
      ...(action.target.app.displayId === undefined ? {} : { displayId: action.target.app.displayId }),
    }
    try {
      const cropped = await rawHostScreen.cropLatestFrame(request)
      if (typeof cropped === 'string' && cropped.trim().length > 0) return cropped
      if (typeof cropped === 'object' && cropped.attachmentId.trim().length > 0) {
        return cropped.attachmentId
      }
    } catch (error: unknown) {
      ctx.logger.warn(`computer-use-guard: hostScreen.cropLatestFrame failed: ${String(error)}`)
    }
  }
  return action.frameAttachmentId !== undefined && action.frameAttachmentId.trim().length > 0
    ? action.frameAttachmentId
    : undefined
}

function formatAgentSummary(rawSummary: string): string {
  const trimmed = rawSummary.trim()
  if (/^agent summary:/iu.test(trimmed)) return trimmed
  return `Agent summary: ${trimmed}`
}

function buildComputerActPayload(
  action: CuaBeforeAction,
  input: GuardActionInput,
  classification: Extract<GuardClassification, { readonly kind: 'sensitive' }>,
  cropAttachmentId: string | undefined,
): ComputerActApprovalPayload {
  const app: GuardAppIdentity = input.target.app
  const appName = app.name !== undefined && app.name.trim().length > 0
    ? app.name.trim()
    : app.bundleId !== undefined && app.bundleId.trim().length > 0
      ? app.bundleId.trim()
      : app.processName !== undefined && app.processName.trim().length > 0
        ? app.processName.trim()
        : app.displayId !== undefined && app.displayId.trim().length > 0
          ? `Display ${app.displayId.trim()}`
          : 'Unknown application'

  const targetLabel = input.target.title !== undefined && input.target.title.trim().length > 0
    ? input.target.title.trim()
    : input.target.role !== undefined && input.target.role.trim().length > 0
      ? input.target.role.trim()
      : action.key !== undefined && action.key.trim().length > 0
        ? action.key.trim()
        : action.action

  const recipients = input.recipients?.filter(entry => entry.trim().length > 0)
  const fileName = input.fileName !== undefined && input.fileName.trim().length > 0
    ? input.fileName.trim()
    : undefined

  return {
    app: {
      name: appName,
      ...(app.bundleId !== undefined && app.bundleId.trim().length > 0 ? { bundleId: app.bundleId.trim() } : {}),
      ...(app.processName !== undefined && app.processName.trim().length > 0
        ? { processName: app.processName.trim() }
        : {}),
    },
    targetLabel,
    action: action.action,
    ...(action.declaredIntent === undefined ? {} : { declaredIntent: action.declaredIntent }),
    ...(cropAttachmentId === undefined ? {} : { cropAttachmentId }),
    ...(action.target.bounds === undefined ? {} : { targetBounds: action.target.bounds }),
    whatGoesOut: {
      summary: formatAgentSummary(classification.summary),
      ...(recipients !== undefined && recipients.length > 0 ? { recipients: [...recipients] } : {}),
      ...(fileName === undefined ? {} : { fileName }),
      ...(classification.recipientFromUntrustedPage === true ? { recipientFromUntrustedPage: true } : {}),
    },
  }
}

function matchedRuleOf(triggers: readonly SensitiveTrigger[]): string {
  const first = triggers[0]
  if (first === undefined) return 'computer-use-guard:sensitive'
  switch (first.kind) {
    case 'declared-intent':
      return `computer-use-guard:intent:${first.intent}`
    case 'commit-vocabulary':
      return `computer-use-guard:vocab:${first.locale}:${first.matchedTerm}`
    case 'app-rule':
      return `computer-use-guard:app-rule:${first.ruleId}`
    case 'popup-install':
      return `computer-use-guard:popup:${first.matchedTerm}`
    case 'untrusted-recipient':
      return 'computer-use-guard:untrusted-recipient'
    default:
      return assertNever(first)
  }
}

function buildApprovalReasons(
  classification: Extract<GuardClassification, { readonly kind: 'sensitive' }>,
  payload: ComputerActApprovalPayload,
  isTainted: boolean,
  config: ResolvedGuardConfig,
): { readonly reason: string; readonly riskReason: string } {
  const notes: string[] = []
  if (classification.recipientFromUntrustedPage === true) {
    notes.push(config.untrustedRecipientReason)
  }
  if (isTainted) {
    notes.push('Escalated to Ask because this turn carries untrusted screen or web content.')
  }
  const base = `${payload.app.name} — ${payload.action} "${payload.targetLabel}". ${payload.whatGoesOut.summary}`
  const riskReason = notes.length > 0 ? notes.join(' ') : `Sensitive computer action (${classification.intent}).`
  const reason = notes.length > 0 ? `${notes.join(' ')} ${base}` : base
  return { reason, riskReason }
}

function extractHumanPromptText(content: readonly { readonly type: string; readonly text?: string }[]): string | undefined {
  const parts: string[] = []
  for (const block of content) {
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim().length > 0) {
      parts.push(block.text)
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined
}

/**
 * Register the prepended `cua/before-action` waterfall listener and human-prompt observer
 * inside `ctx.effect()` so teardown releases all listeners and state cleanly.
 * @param ctx - Host Cordis context.
 * @param config - validated frozen {@link ResolvedGuardConfig}.
 * @param options - optional autonomy-mode resolver override.
 * @returns disposer that removes all registered listeners.
 */
export function registerComputerUseGuard(
  ctx: Context,
  config: ResolvedGuardConfig,
  options: ComputerUseGuardOptions = {},
): () => void {
  const latestHumanPrompt = new Map<SessionId, string>()

  const disposePromptObserver = ctx.on('session/event', (session, event) => {
    if (event.type !== 'user/message') return
    if (event.data.source.kind !== 'user') return
    const text = extractHumanPromptText(event.data.content)
    if (text !== undefined) {
      latestHumanPrompt.set(session.id, text)
    }
  })

  const disposeSessionCleanup = ctx.on('session/disposed', (session) => {
    latestHumanPrompt.delete(session.id)
  })

  const disposeGuard = ctx.on('cua/before-action', async (action, next): Promise<CuaBeforeActionResult> => {
    const baseInput: GuardActionInput = action
    const sessionPrompt = latestHumanPrompt.get(action.agent.session.id)
    const input: GuardActionInput = baseInput.userPromptText === undefined && sessionPrompt !== undefined
      ? { ...baseInput, userPromptText: sessionPrompt }
      : baseInput

    const classification = classifyCuaAction(input, config)

    switch (classification.kind) {
      case 'never':
        return {
          kind: 'refuse',
          code: classification.code,
          message: `${classification.reason} ${classification.personGuidance}`,
        }

      case 'routine':
        return await next()

      case 'sensitive': {
        const autonomyMode = resolveAgentAutonomyMode(ctx, action, config, options)
        const tainted = isSessionTainted(ctx, action)
        const untrustedRecipient = classification.recipientFromUntrustedPage === true

        if (autonomyMode === 'full' && !tainted && !untrustedRecipient) {
          const auditReason = `Full autonomy allowed sensitive CUA step (${classification.intent}): ${classification.summary}`
          const approval = ctx.get('approval')
          if (approval !== undefined && hasOpenTurn(action.agent.session)) {
            approval.record(action.agent, {
              toolName: 'cua',
              ...(action.callId === undefined ? {} : { callId: action.callId }),
              reason: auditReason,
              origin: { source: 'autonomy-level' },
            })
          }
          ctx.logger.info(`computer-use-guard: ${auditReason}`)
          return await next()
        }

        const cropAttachmentId = await resolveCropAttachmentId(ctx, action)
        const computerAct = buildComputerActPayload(action, input, classification, cropAttachmentId)
        const { reason, riskReason } = buildApprovalReasons(classification, computerAct, tainted, config)

        const approval = ctx.get('approval')
        if (approval === undefined) {
          return {
            kind: 'refuse',
            code: 'ACTION_APPROVAL_UNAVAILABLE',
            message: `CUA action requires human approval, but no approval service is available. ${reason}`,
          }
        }
        if (!hasOpenTurn(action.agent.session)) {
          return {
            kind: 'refuse',
            code: 'ACTION_APPROVAL_UNAVAILABLE',
            message: `CUA action requires human approval inside an open Session turn. ${reason}`,
          }
        }

        const requestId = ApprovalRequestId(randomUUID())
        const screenSession = ctx.get('screenSession')
        const activeScreen = screenSession?.list().find(
          snapshot => snapshot.spec.session === action.agent.session.id
            && (snapshot.state.kind === 'working' || snapshot.state.kind === 'paused'),
        )
        let enteredReview = false
        if (screenSession !== undefined && activeScreen !== undefined) {
          try {
            screenSession.enterReview(activeScreen.id, requestId)
            enteredReview = true
          } catch (error: unknown) {
            ctx.logger.warn(
              `computer-use-guard: failed to enter review on screen session '${activeScreen.id}': ${String(error)}`,
            )
          }
        }

        let outcome: ApprovalOutcome = 'unavailable'
        try {
          outcome = await approval.request({
            agent: action.agent,
            requestId,
            toolName: 'cua',
            ...(action.callId === undefined ? {} : { callId: action.callId }),
            reason,
            freshApproval: true,
            riskTier: 3,
            riskLevel: tainted || untrustedRecipient ? 'critical' : 'high',
            riskReason,
            impactScope: 'computer-use',
            matchedRule: matchedRuleOf(classification.triggers),
            ...(action.residentId === undefined ? {} : { agentId: action.residentId }),
            computerAct,
            signal: action.signal,
          })
        } catch (error: unknown) {
          ctx.logger.warn(`computer-use-guard: approval request failed: ${String(error)}`)
          outcome = 'unavailable'
        } finally {
          if (enteredReview && screenSession !== undefined && activeScreen !== undefined) {
            const current = screenSession.get(activeScreen.id)
            if (current?.state.kind === 'review' && current.state.approval === requestId) {
              try {
                screenSession.resolveReview(
                  activeScreen.id,
                  requestId,
                  outcome,
                  outcome === 'cancelled' ? { handControlToPerson: true } : undefined,
                )
              } catch (error: unknown) {
                ctx.logger.warn(
                  `computer-use-guard: failed to resolve review on screen session '${activeScreen.id}': ${String(error)}`,
                )
              }
            }
          }
        }

        switch (outcome) {
          case 'allowed-once':
            return await next()
          case 'rejected':
            return {
              kind: 'refuse',
              code: 'ACTION_APPROVAL_DENIED',
              message: `Sensitive CUA action was rejected by the human approver. ${reason}`,
            }
          case 'cancelled':
            return {
              kind: 'refuse',
              code: 'ACTION_APPROVAL_DENIED',
              message: `Sensitive CUA action approval was cancelled. ${reason}`,
            }
          case 'unavailable':
            return {
              kind: 'refuse',
              code: 'ACTION_APPROVAL_UNAVAILABLE',
              message: `Sensitive CUA action could not obtain human approval (no answerer available). ${reason}`,
            }
          default:
            return assertNever(outcome)
        }
      }

      default:
        return assertNever(classification)
    }
  }, { prepend: true })

  return () => {
    disposeGuard()
    disposeSessionCleanup()
    disposePromptObserver()
    latestHumanPrompt.clear()
  }
}
