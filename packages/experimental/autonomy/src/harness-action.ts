/**
 * Decides the permission questions of command-line agents by the rules that apply to the Session's own tools.
 * @module @moonweaveai/orsus-experimental-autonomy/harness-action
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { SessionId } from '@moonweaveai/orsus-session'
import type { ApprovalRiskLevel, ApprovalRiskTier } from '@moonweaveai/orsus-user-approval'
import type { HarnessActionDecision, HarnessActionInput, HarnessActionRequest } from './harness-action-types.ts'
import { contextualReviewerOf, workerReviewerOf } from './reviewer.ts'
import type {
  ContextualRiskReviewer, OutsideInfluence, PermissionMode, RiskAssessment, RiskAssessmentInput, RiskPolicyDecision, ShellSegmentAssessment,
} from './risk-policy.ts'
import type { AutonomyServiceImpl } from './service.ts'
import { similarScopeOf, similarScopeOfAll, type SimilarScope } from './similar.ts'
import { workSessionScopeKey } from './smart-policy-storage.ts'
import type { AnswerOwner, StandingAnswers } from './standing-answers.ts'

/** What the tool gate provides for these decisions. */
export interface HarnessActionPorts {
  readonly ctx: Context
  readonly service: AutonomyServiceImpl
  readonly standingAnswers: StandingAnswers
  /** Permission mode of the Session. */
  modeOf(agent: Agent): PermissionMode
  /** Whose lasting answers apply. */
  ownerOf(agent: Agent, writeRoots: readonly string[]): AnswerOwner
  /** Risk shown on the card. */
  shownRisk(decision: RiskPolicyDecision, similar: SimilarScope | undefined): {
    readonly riskTier: ApprovalRiskTier
    readonly riskLevel: ApprovalRiskLevel
  }
}

/** The Orsus tool calls that have the same effect as the action. */
function equivalentCalls(request: HarnessActionRequest): readonly Pick<RiskAssessmentInput, 'toolName' | 'arguments'>[] {
  const { action, harnessId, toolName } = request
  switch (action.kind) {
    case 'command': return [{
      toolName: 'bash',
      arguments: { command: action.command, ...(action.cwd === undefined ? {} : { workdir: action.cwd }) },
    }]
    case 'write': return action.paths.map(path => ({ toolName: 'write', arguments: { file_path: path } }))
    case 'read': return action.paths.map(path => ({ toolName: 'str_replace_editor', arguments: { command: 'view', path } }))
    case 'fetch': return [{ toolName: 'web_fetch', arguments: { url: action.url } }]
    case 'other': return [{ toolName: `${harnessId}:${toolName}`, arguments: action.input }]
  }
}

function reviewArguments(action: HarnessActionInput): unknown {
  const { kind, ...rest } = action
  return kind === 'other' ? action.input ?? {} : rest
}

/**
 * The answer when nothing can rate an action: a person decides it one time.
 * @param riskReason - why it was not rated, shown on the card.
 * @returns a high-risk question whose answer is not kept.
 */
export function askWithoutRules(riskReason: string): HarnessActionDecision {
  return {
    action: 'ask',
    details: { riskTier: 3, riskLevel: 'high', riskReason, freshApproval: true },
    remember: () => Promise.resolve(),
  }
}

/** Who a question is asked for, and what the rules read about it. */
interface Subject {
  readonly sessionId: SessionId
  readonly mode: PermissionMode
  readonly writeRoots: readonly string[]
  /** Set when text from outside may have reached what the command-line agent works on. */
  readonly outside: OutsideInfluence | undefined
  /** Whose lasting answers apply. */
  readonly owner: AnswerOwner
  /** The evaluator asks a reviewer only for a call that names an Agent. */
  readonly agent: Agent
  reviewer(): ContextualRiskReviewer | undefined
  /** How the reviewer is told who asks. */
  readonly who: string
}

function sessionSubject(request: Extract<HarnessActionRequest, { readonly agent: Agent }>, ports: HarnessActionPorts): Subject {
  const { agent } = request
  const { ctx, service } = ports
  const roots = new Set([request.cwd, ctx.workingDirectory.get(agent.session), agent.session.header.cwd])
  const writeRoots = [...roots].filter(root => root !== undefined)
  // Text from outside that the Session read may have reached the task that the command-line agent works on.
  const taint = (ctx as { get?: (key: string) => { isTainted?(session: Agent['session']): boolean } | undefined }).get?.('taint')
  const influenced = taint?.isTainted?.(agent.session) ?? service.turnInputTrust(agent.session) === 'untrusted'
  return {
    sessionId: agent.id,
    mode: ports.modeOf(agent),
    writeRoots,
    outside: influenced ? { sink: 'external-write' } : undefined,
    owner: ports.ownerOf(agent, writeRoots),
    agent,
    reviewer: () => contextualReviewerOf(ctx, service, request.pendingInput),
    who: 'which works for this Session',
  }
}

/** Without a Session nothing from outside is known, and the lasting answers are those of work in the run's folder. */
function workerSubject(request: Extract<HarnessActionRequest, { readonly run: object }>, ports: HarnessActionPorts): Subject {
  const { run, cwd } = request
  const sessionId = SessionId(run.id)
  const writeRoots = cwd === undefined ? [] : [cwd]
  return {
    sessionId,
    mode: run.permissionMode,
    writeRoots,
    outside: undefined,
    owner: { kind: 'work', scopeKey: workSessionScopeKey(sessionId, run.folder === undefined ? writeRoots : [run.folder]) },
    // Stands in for the Session's Agent; the reviewer of a worker never reads it.
    agent: { id: sessionId } as Agent,
    reviewer: () => workerReviewerOf(ports.ctx, run.task),
    who: 'which a person started',
  }
}

/** Calls of {@link equivalentCalls} that open or change one file each. */
const FILE_CALLS: ReadonlySet<string> = new Set(['write', 'str_replace_editor'])

/** One file of an action as a part of the whole. */
function filePart(
  { input, assessment }: { readonly input: RiskAssessmentInput; readonly assessment: RiskAssessment },
): ShellSegmentAssessment {
  const { tier, impactScope, rule, reason, usesInternet, protectedPath } = assessment
  return {
    raw: input.toolName, command: input.toolName, tier, impactScope, rule, reason, usesInternet,
    ...protectedPath === undefined ? {} : { protectedPath },
    ...tier === 2 && impactScope === 'config-mutation' ? { everyday: true } : {},
  }
}

/**
 * Decide one action.
 * @param request - the question, for an agent's Session or for a run without one.
 * @param ports - what the tool gate provides.
 * @returns the decision; it never rejects.
 */
export async function decideHarnessAction(request: HarnessActionRequest, ports: HarnessActionPorts): Promise<HarnessActionDecision> {
  const { action } = request
  const { ctx, service, standingAnswers } = ports
  try {
    const subject = request.run === undefined ? sessionSubject(request, ports) : workerSubject(request, ports)
    const { sessionId, mode, writeRoots, outside, owner } = subject
    const [first, ...others] = equivalentCalls(request)
      .map((call) => {
        const input: RiskAssessmentInput = { ...call, writeRoots }
        const assessment = service.riskPolicy.assess(input)
        return { input, assessment, similar: similarScopeOf(call.toolName, call.arguments, assessment, writeRoots, outside !== undefined) }
      })
      .toSorted((left, right) => right.assessment.tier - left.assessment.tier)
    if (first === undefined) {
      return mode === 'full'
        ? { action: 'allow', reason: 'The Session has full access.', origin: { source: 'policy' } }
        : { action: 'deny', reason: `'${request.toolName}' names no file.` }
    }
    // Full access runs everything but what the safety floor asks about.
    if (mode === 'full' && !first.assessment.rule.startsWith('safety-floor:')) {
      return { action: 'allow', reason: 'The Session has full access.', origin: { source: 'policy' } }
    }
    // The action runs as a whole, so its most dangerous part rates it, the reviewer reads about every part, and a lasting
    // answer must cover every part.
    const rated: { readonly assessment: RiskAssessment; readonly similar: SimilarScope | undefined } = {
      assessment: first.assessment.shellSegments !== undefined || !FILE_CALLS.has(first.input.toolName)
        ? first.assessment
        : { ...first.assessment, shellSegments: [first, ...others].map(filePart) },
      similar: similarScopeOfAll([first.similar, ...others.map(({ similar }) => similar)]),
    }
    const decision = await service.riskPolicy.evaluate({
      sessionId,
      mode,
      input: first.input,
      rated,
      agent: subject.agent,
      externalAction: {
        name: request.toolName,
        description: `The command-line agent '${request.harnessId}', ${subject.who}, asks: ${request.reason}`,
        arguments: reviewArguments(action),
        cwd: request.cwd,
      },
      reviewer: mode === 'auto' ? subject.reviewer() : undefined,
      outside,
      standing: similar => standingAnswers.find(owner, sessionId, similar),
      signal: request.signal,
    })
    if (decision.action === 'deny') return { action: 'deny', reason: decision.reason }
    if (decision.action === 'allow') {
      const by = decision.standing?.grantedBy
      return {
        action: 'allow',
        reason: decision.reason,
        origin: decision.standing === undefined
          ? { source: decision.source === 'auto-review' ? 'auto-review' : 'auto-policy' }
          : { source: 'allowance', ...(by === undefined ? {} : { by }) },
      }
    }
    const { similar } = decision
    return {
      action: 'ask',
      details: {
        displayReason: decision.displayReason,
        ...ports.shownRisk(decision, similar),
        riskReason: decision.reason,
        impactScope: decision.impactScope,
        matchedRule: decision.rule,
        ...(similar === undefined ? { freshApproval: true } : { capability: request.toolName, similar: similar.text }),
      },
      async remember(scope, grantedBy) {
        if (similar === undefined) return
        await standingAnswers.remember({
          owner, sessionId, toolName: request.toolName, similar, scope,
          grantedBy, approvalRef: `harness:${request.harnessId}`,
        })
      },
    }
  } catch (error: unknown) {
    ctx.logger.warn(`autonomy: rating an action of '${request.harnessId}' failed: ${String(error)}`)
    return askWithoutRules('The risk of this action could not be determined.')
  }
}
