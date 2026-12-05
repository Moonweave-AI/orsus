import { createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId } from '@moonweaveai/dsh-llm'
import { Session, SessionId, type SessionEvent } from '@moonweaveai/dsh-session'
import { NotificationId } from '@moonweaveai/dsh-experimental-intervention'
import { WatchdogIncidentId, type WatchdogIncident } from '@moonweaveai/dsh-experimental-watchdog/types'
import type { SessionTrace } from '@moonweaveai/dsh-experimental-bench'
import type { Clock } from '@moonweaveai/dsh-util-time'
import {
  ApprovalDecisionId,
  EvalCaseId,
  HarnessLearningError,
  LearningProposalId,
  PublishedVersionId,
  type HarnessLearningErrorCode,
  type HumanApprovalDecision,
  type LearningProposal,
  type LearningProposalDraft,
  type NegativeFeedbackRecord,
  type ProposalEdit,
  type PublishedVersion,
} from '../src/index.ts'

/** Extract the structured error code from a rejected promise. */
export async function rejectedCode(promise: Promise<unknown>): Promise<HarnessLearningErrorCode | undefined> {
  try {
    await promise
    return undefined
  } catch (error: unknown) {
    if (error instanceof HarnessLearningError) return error.code
    throw error
  }
}

/** Deterministic test clock returning a fixed instant. */
export function fixedClock(epochMs = 1_700_000_000_000): Clock {
  return {
    now: () => new Date(epochMs),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => { clearTimeout(handle) },
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (handle) => { clearInterval(handle) },
  }
}

/** Builds realistic recorded Session traces using real `Session` events. */
export class LearningTraceBuilder {
  readonly session: Session
  private readonly events: SessionEvent[] = []
  private calls = 0
  private step = 0

  constructor(id: string) {
    this.session = Session.create(SessionId(id))
    this.events.push(this.session.append('turn/start', { turn: 1 }))
  }

  user(text: string): this {
    this.events.push(this.session.append(
      'user/message',
      createUserMessage({ content: [{ type: 'text', text }] }),
      { surfaceOp: 'append' },
    ))
    return this
  }

  assistant(costUsd?: number): this {
    this.step += 1
    this.events.push(this.session.append('step/start', { turn: 1, step: this.step }))
    this.events.push(this.session.append('assistant/message', {
      turn: 1,
      step: this.step,
      stream: [],
      message: createAssistantMessage({
        content: [{ type: 'text', text: 'response' }],
        source: { provider: 'p', model: 'm' },
      }),
      usage: { inputTokens: 100, outputTokens: 50, ...(costUsd === undefined ? {} : { costUsd }) },
    }, { surfaceOp: 'append' }))
    return this
  }

  toolCall(name: string, args: unknown, result: { error?: string | true; text?: string } = {}): this {
    this.calls += 1
    const callId = ToolCallId(`call-${this.calls}`)
    this.step += 1
    this.events.push(this.session.append('tool/call', {
      turn: 1,
      step: this.step,
      callId,
      name,
      arguments: typeof args === 'string' ? args : JSON.stringify(args),
    }))
    const failed = result.error !== undefined
    this.events.push(this.session.append('tool/result', {
      turn: 1,
      step: this.step,
      message: createToolResultMessage({
        callId,
        content: [{ type: 'text', text: result.text ?? (failed ? 'tool failed' : 'ok') }],
        isError: failed,
      }),
      ...(typeof result.error === 'string' ? { error: { name: 'ToolError', code: result.error } } : {}),
    }, { surfaceOp: 'append' }))
    return this
  }

  trace(): SessionTrace {
    return { sessionId: this.session.id, events: this.events }
  }
}

export function sampleNegativeFeedback(overrides: Partial<NegativeFeedbackRecord> = {}): NegativeFeedbackRecord {
  return {
    notificationId: NotificationId('notif-1'),
    sessionId: 'sess-notify-1',
    title: 'Low-priority update',
    body: 'Minor status ping during focus block',
    verdict: 'dismiss',
    recordedAt: 1_700_000_100_000,
    ...overrides,
  }
}

export function sampleWatchdogIncident(overrides: Partial<WatchdogIncident> = {}): WatchdogIncident {
  return {
    id: WatchdogIncidentId('wd-inc-1'),
    rule: 'loop-repeat-threshold',
    evidence: { repeats: 5, tool: 'web_fetch' },
    action: 'cancel-turn',
    target: 'sess-wd-1',
    createdAt: 1_700_000_200_000,
    ...overrides,
  }
}

export function sampleSkillEdit(overrides: Partial<ProposalEdit> = {}): ProposalEdit {
  return {
    targetKind: 'skill',
    targetName: 'triage-bugs',
    targetPath: 'skills/triage-bugs/SKILL.md',
    baseVersion: '1.0.0',
    proposedVersion: '1.1.0',
    description: 'Stop retrying failing grep calls and check test fixtures first.',
    content: '# Triage Bugs\n\nInspect test fixtures before retrying failing search commands.\n',
    diff: '+Inspect test fixtures before retrying failing search commands.',
    ...overrides,
  }
}

export function sampleProposalDraft(overrides: Partial<LearningProposalDraft> = {}): LearningProposalDraft {
  return {
    title: 'Improve triage-bugs skill error recovery',
    rationale: 'Successful trajectories inspect fixtures instead of repeating failing tool calls.',
    targetEvalCaseIds: [EvalCaseId('eval-1')],
    edits: [sampleSkillEdit()],
    ...overrides,
  }
}

export function sampleProposal(overrides: Partial<LearningProposal> = {}): LearningProposal {
  return {
    ...sampleProposalDraft(),
    id: LearningProposalId('prop-1'),
    createdAt: 1_700_000_000_000,
    ...overrides,
  }
}

export function sampleApproval(overrides: Partial<HumanApprovalDecision> = {}): HumanApprovalDecision {
  return {
    id: ApprovalDecisionId('appr-1'),
    verdict: 'approved',
    reviewer: 'owner-alice',
    decidedAt: 1_700_000_300_000,
    ...overrides,
  }
}

export function samplePublishedVersion(overrides: Partial<PublishedVersion> = {}): PublishedVersion {
  return {
    id: PublishedVersionId('skill:triage-bugs@1.0.0'),
    targetKind: 'skill',
    targetName: 'triage-bugs',
    targetPath: 'skills/triage-bugs/SKILL.md',
    version: '1.0.0',
    description: 'Initial triage-bugs skill.',
    content: '# Triage Bugs\n\nInitial version.\n',
    digest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
    proposalId: LearningProposalId('prop-0'),
    approvalId: ApprovalDecisionId('appr-0'),
    approvedBy: 'owner-alice',
    publishedAt: 1_699_000_000_000,
    ...overrides,
  }
}
