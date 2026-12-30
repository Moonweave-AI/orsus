/**
 * Localized review-card builder converting `approval/request` and `user-questions/request` payloads
 * into calm, plain-language bar review cards without rule identifiers or error codes.
 * @module @moonweaveai/orsus-client-ui-screen-bar/review-copy
 */

import type { ApprovalRequestEvent } from '@moonweaveai/orsus-user-approval/types'
import { translateHostReview, type ScreenBarHostLocaleId } from './locales.ts'
import type {
  ScreenBarReviewCardData,
  ScreenBarReviewOption,
  ScreenBarReviewQueuePosition,
  ScreenBarReviewQuestionStep,
  ScreenBarReviewScope,
} from './types.ts'

/** Supported bar UI languages for Host-formatted review cards. */
export type ScreenBarLocale = ScreenBarHostLocaleId

/** Structural view of one `AskUserQuestionOption` consumed without coupling Host tsconfig to `user-questions`. */
export interface UserQuestionOptionLike {
  readonly label: string
  readonly description?: string
}

/** Structural view of `AskUserQuestionIntent` variants. */
export type UserQuestionIntentLike =
  | {
    readonly kind: 'app-access'
    readonly app: string
    readonly path: string
    readonly allApps: boolean
    readonly delegate?: string
  }
  | {
    readonly kind: 'plan-review'
    readonly approve: string
    readonly callId?: string
  }

/** Structural view of one `AskUserQuestionItem`. */
export interface UserQuestionItemLike {
  readonly id: string
  readonly question: string
  readonly detail?: string
  readonly header?: string
  readonly options?: readonly UserQuestionOptionLike[]
  readonly multiSelect?: boolean
  readonly intent?: UserQuestionIntentLike
}

/** Inputs used to format a localized approval review card. */
export interface BuildApprovalReviewCardInput {
  readonly id: string
  readonly request: ApprovalRequestEvent
  readonly locale: ScreenBarLocale
  readonly queue: ScreenBarReviewQueuePosition
  readonly toolArgs?: Record<string, unknown>
  readonly cropImageUrl?: string
  readonly targetCenterRatioX?: number
}

/** Inputs used to format a localized question review card. */
export interface BuildQuestionReviewCardInput {
  readonly id: string
  readonly questions: readonly UserQuestionItemLike[]
  readonly locale: ScreenBarLocale
  readonly queue: ScreenBarReviewQueuePosition
  readonly actorName?: string
  readonly isDelegated?: boolean
}

const COMMAND_TOOL_RE = /^(?:bash|shell|pwsh|powershell|exec_command|run_command|execute_command)$/iu
const EDIT_FILE_TOOL_RE = /^(?:write_file|edit_file|multi_edit|create_file|notebook_edit|apply_patch)$/iu
const DELETE_FILE_TOOL_RE = /^(?:delete_file|remove_file|rm)$/iu
const NETWORK_TOOL_RE = /^(?:web_fetch|web_search|open_url|http_request|fetch)$/iu

const AGENT_SUMMARY_PREFIX_RE = /^(?:agent\s+summary|代理摘要|摘要)\s*[:：]\s*/iu
const BRACKET_CODE_RE = /\[[A-Z][A-Z0-9_:-]{1,31}\]\s*/gu
const INLINE_RULE_ID_RE = /\(?\b(?:ruleId|rule|policy|errorCode|code)\s*[:=#]\s*[A-Z][A-Z0-9]*(?:[_.:-][A-Z0-9]+)+\b\)?/gu
/** Internal protection names with the plain words that carry the same meaning; the statement itself is never shortened. */
const PLAIN_PROTECTION_WORDS: readonly (readonly [RegExp, string])[] = [
  [/\b(?:outside\s+(?:of\s+)?(?:the\s+)?sandbox|unsandboxed)\b/giu, 'without the usual protection'],
  [/\bworkspace-write(?:\s+sandbox)?\b/giu, 'project-folder write'],
  [/\b(?:danger-)?full-access(?:\s+sandbox)?\b/giu, 'full access'],
]

/**
 * Remove agent-summary prefixes and rule identifiers from model or policy prose, and put internal protection names in
 * plain words. Every statement the person decides on stays in the text.
 * @param raw - Raw reason or summary text.
 * @returns Plain human-readable text, or `undefined` when nothing meaningful remains.
 */
export function cleanReviewText(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  let cleaned = raw
    .replace(BRACKET_CODE_RE, '')
    .replace(AGENT_SUMMARY_PREFIX_RE, '')
    .replace(INLINE_RULE_ID_RE, '')
  for (const [term, plain] of PLAIN_PROTECTION_WORDS) cleaned = cleaned.replace(term, plain)
  cleaned = cleaned.replace(/[ \t]{2,}/gu, ' ').trim()
  if (cleaned.length === 0 || /^[:;,\-–—.]+$/u.test(cleaned)) return undefined
  return cleaned
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function isHighRiskRequest(request: Pick<ApprovalRequestEvent, 'riskTier' | 'riskLevel'>): boolean {
  return request.riskTier === 3 || request.riskLevel === 'high' || request.riskLevel === 'critical'
}

function approvalScopesFor(request: ApprovalRequestEvent): readonly ScreenBarReviewScope[] {
  if (request.freshApproval === true || isHighRiskRequest(request)) {
    return ['once']
  }
  return ['once', 'session', 'always']
}

function composeComputerActTitle(
  act: NonNullable<ApprovalRequestEvent['computerAct']>,
  locale: ScreenBarLocale,
): string {
  const app = nonEmptyString(act.app.name)
  const target = nonEmptyString(act.targetLabel)
  const intent = act.declaredIntent?.toLowerCase()
  const action = act.action.toLowerCase()

  if (intent === 'send') {
    if (target !== undefined && app !== undefined) return translateHostReview(locale, 'review.sendTargetInApp', { target, app })
    if (app !== undefined) return translateHostReview(locale, 'review.sendInApp', { app })
    return translateHostReview(locale, 'review.sendGeneric')
  }
  if (intent === 'delete') {
    if (target !== undefined && app !== undefined) return translateHostReview(locale, 'review.deleteTargetInApp', { target, app })
    if (app !== undefined) return translateHostReview(locale, 'review.deleteInApp', { app })
    return translateHostReview(locale, 'review.deleteGeneric')
  }
  if (intent === 'pay') {
    return app !== undefined
      ? translateHostReview(locale, 'review.payInApp', { app })
      : translateHostReview(locale, 'review.payGeneric')
  }
  if (intent === 'install') {
    return app !== undefined
      ? translateHostReview(locale, 'review.installInApp', { app })
      : translateHostReview(locale, 'review.installGeneric')
  }
  if (intent === 'authenticate' || intent === 'credentials') {
    return app !== undefined
      ? translateHostReview(locale, 'review.signInApp', { app })
      : translateHostReview(locale, 'review.signInGeneric')
  }

  if (action.includes('click')) {
    if (target !== undefined && app !== undefined) return translateHostReview(locale, 'review.clickTargetInApp', { target, app })
    if (target !== undefined) return translateHostReview(locale, 'review.clickTarget', { target })
    return app !== undefined
      ? translateHostReview(locale, 'review.clickInApp', { app })
      : translateHostReview(locale, 'review.clickGeneric')
  }
  if (action.includes('type') || action.includes('paste') || action.includes('setvalue')) {
    if (target !== undefined && app !== undefined) return translateHostReview(locale, 'review.typeTargetInApp', { target, app })
    return app !== undefined
      ? translateHostReview(locale, 'review.typeInApp', { app })
      : translateHostReview(locale, 'review.typeGeneric')
  }
  if (action.includes('key') || action.includes('hotkey')) {
    if (target !== undefined && app !== undefined) return translateHostReview(locale, 'review.pressKeyInApp', { target, app })
    return app !== undefined
      ? translateHostReview(locale, 'review.pressInApp', { app })
      : translateHostReview(locale, 'review.pressGeneric')
  }

  if (target !== undefined && app !== undefined) return translateHostReview(locale, 'review.useTargetInApp', { target, app })
  return app !== undefined
    ? translateHostReview(locale, 'review.useInApp', { app })
    : translateHostReview(locale, 'review.useGeneric')
}

function humanizeToolName(toolName: string): string {
  const withoutMcp = toolName.replace(/^mcp__[^_]+__/u, '')
  return withoutMcp.replace(/[_-]+/gu, ' ').trim() || toolName
}

/**
 * Format an `ApprovalRequestEvent` into a localized {@link ScreenBarReviewCardData}.
 * @param input - Approval request, target locale, queue position, and optional observed tool arguments.
 * @returns Localized approval review card matching the docked bar contract.
 */
export function buildApprovalReviewCard(input: BuildApprovalReviewCardInput): ScreenBarReviewCardData {
  const { id, request, locale, queue, toolArgs, cropImageUrl, targetCenterRatioX } = input
  const scopes = approvalScopesFor(request)

  if (request.computerAct !== undefined) {
    const act = request.computerAct
    const entryTitle = composeComputerActTitle(act, locale)
    const app = nonEmptyString(act.app.name)
    const object = nonEmptyString(act.targetLabel)
    const recipients = act.whatGoesOut.recipients?.filter(entry => entry.trim().length > 0)
    const fileName = nonEmptyString(act.whatGoesOut.fileName)
    const warning = act.whatGoesOut.recipientFromUntrustedPage === true
      ? translateHostReview(locale, 'review.untrustedRecipient')
      : undefined
    const cleanedSummary = cleanReviewText(act.whatGoesOut.summary)
    const cleanedReason = cleanReviewText(request.displayReason?.[locale] ?? request.reason)
    const detailsCandidate = cleanedSummary ?? cleanedReason
    const details = detailsCandidate !== undefined && detailsCandidate !== entryTitle ? detailsCandidate : undefined

    return {
      id,
      kind: 'approval',
      title: entryTitle,
      ...(app === undefined ? {} : { app }),
      ...(object === undefined ? {} : { object }),
      ...(recipients === undefined || recipients.length === 0 ? {} : { recipients }),
      ...(fileName === undefined ? {} : { fileName }),
      ...(warning === undefined ? {} : { warning }),
      ...(details === undefined ? {} : { details }),
      scopes,
      queue,
      ...(cropImageUrl === undefined ? {} : { cropImageUrl }),
      ...(targetCenterRatioX === undefined ? {} : { targetCenterRatioX }),
    }
  }

  const args = toolArgs ?? {}
  const toolName = request.toolName
  const localizedDisplay = cleanReviewText(request.displayReason?.[locale])
  const cleanedReason = cleanReviewText(request.reason)
  const subagentApp = request.sourceSessionId !== undefined ? nonEmptyString(request.actorName) : undefined

  let cardTitle: string
  let command: string | undefined
  let object: string | undefined

  if (COMMAND_TOOL_RE.test(toolName)) {
    cardTitle = translateHostReview(locale, 'review.runCommand')
    command = nonEmptyString(args.command)
      ?? nonEmptyString(args.cmd)
      ?? cleanReviewText(request.impactScope)
    object = nonEmptyString(args.cwd) ?? nonEmptyString(args.workdir)
  } else if (EDIT_FILE_TOOL_RE.test(toolName)) {
    cardTitle = translateHostReview(locale, 'review.editFile')
    object = nonEmptyString(args.path)
      ?? nonEmptyString(args.file_path)
      ?? nonEmptyString(args.filePath)
      ?? cleanReviewText(request.impactScope)
  } else if (DELETE_FILE_TOOL_RE.test(toolName)) {
    cardTitle = translateHostReview(locale, 'review.deleteFile')
    object = nonEmptyString(args.path)
      ?? nonEmptyString(args.file_path)
      ?? cleanReviewText(request.impactScope)
  } else if (NETWORK_TOOL_RE.test(toolName) || request.capability?.toLowerCase().includes('network') === true) {
    cardTitle = translateHostReview(locale, 'review.allowInternet')
    object = nonEmptyString(args.url)
      ?? nonEmptyString(args.domain)
      ?? nonEmptyString(args.query)
      ?? cleanReviewText(request.impactScope)
  } else if (localizedDisplay !== undefined) {
    cardTitle = localizedDisplay
  } else {
    const humanTool = humanizeToolName(toolName)
    cardTitle = translateHostReview(locale, 'review.allowTool', { tool: humanTool })
    object = nonEmptyString(args.path) ?? nonEmptyString(args.url) ?? cleanReviewText(request.impactScope)
  }

  const rawDetails = localizedDisplay !== undefined && localizedDisplay !== cardTitle
    ? localizedDisplay
    : cleanedReason !== undefined && cleanedReason !== cardTitle && cleanedReason !== command
      ? cleanedReason
      : undefined

  return {
    id,
    kind: 'approval',
    title: cardTitle,
    ...(subagentApp === undefined ? {} : { app: subagentApp }),
    ...(object === undefined ? {} : { object }),
    ...(command === undefined ? {} : { command }),
    ...(rawDetails === undefined ? {} : { details: rawDetails }),
    scopes,
    queue,
  }
}

function mapAppAccessOption(option: UserQuestionOptionLike, app: string, locale: ScreenBarLocale): ScreenBarReviewOption {
  switch (option.label) {
    case 'Allow for this task':
      return {
        value: option.label,
        label: translateHostReview(locale, 'review.allowOnce'),
        placement: 'primary',
      }
    case 'Deny':
      return {
        value: option.label,
        label: translateHostReview(locale, 'review.decline'),
        placement: 'decline',
      }
    case 'Allow all apps this turn':
      return {
        value: option.label,
        label: translateHostReview(locale, 'review.allowAllAppsSession'),
        placement: 'more',
      }
    case 'Always allow':
      return {
        value: option.label,
        label: translateHostReview(locale, 'review.alwaysAllowApp', { app }),
        placement: 'more',
      }
    default:
      return {
        value: option.label,
        label: option.label,
        ...(option.description === undefined ? {} : { description: option.description }),
        placement: 'more',
      }
  }
}

function buildQuestionStep(item: UserQuestionItemLike, locale: ScreenBarLocale): ScreenBarReviewQuestionStep {
  const rawOptions = item.options ?? []
  if (item.intent?.kind === 'plan-review') {
    const approveLabel = item.intent.approve
    const options: ScreenBarReviewOption[] = rawOptions.map((opt, idx) => {
      const isApprove = opt.label === approveLabel
      const isFirstDecline = !isApprove && rawOptions.findIndex(candidate => candidate.label !== approveLabel) === idx
      return {
        value: opt.label,
        label: isApprove
          ? translateHostReview(locale, 'review.approvePlan')
          : isFirstDecline
            ? translateHostReview(locale, 'review.declinePlan')
            : opt.label,
        ...(opt.description === undefined ? {} : { description: opt.description }),
        placement: isApprove ? 'primary' : isFirstDecline ? 'decline' : 'row',
      }
    })
    return {
      id: item.id,
      title: cleanReviewText(item.question) ?? translateHostReview(locale, 'review.reviewPlan'),
      ...(item.detail === undefined ? {} : { details: item.detail }),
      multiSelect: item.multiSelect === true,
      allowCustom: true,
      options,
    }
  }

  const options: ScreenBarReviewOption[] = rawOptions.map(opt => ({
    value: opt.label,
    label: opt.label,
    ...(opt.description === undefined ? {} : { description: opt.description }),
    placement: 'row',
  }))
  const detailText = cleanReviewText(item.detail) ?? (
    item.header !== undefined && item.header.trim() !== item.question.trim()
      ? cleanReviewText(item.header)
      : undefined
  )
  return {
    id: item.id,
    title: cleanReviewText(item.question) ?? item.question,
    ...(detailText === undefined ? {} : { details: detailText }),
    multiSelect: item.multiSelect === true,
    allowCustom: true,
    options,
  }
}

/**
 * Format a `user-questions/request` batch into a localized {@link ScreenBarReviewCardData}.
 * Preserves exact option values in `option.value` while localizing known `app-access` and `plan-review` prompts.
 * @param input - Question items, target locale, queue position, and optional sub-agent attribution.
 * @returns Localized question review card matching the docked bar contract.
 */
export function buildQuestionReviewCard(input: BuildQuestionReviewCardInput): ScreenBarReviewCardData {
  const { id, questions, locale, queue, actorName, isDelegated } = input
  const first = questions[0]
  if (first === undefined) {
    return {
      id,
      kind: 'question',
      title: translateHostReview(locale, 'review.questionGeneric'),
      scopes: [],
      queue,
    }
  }

  if (first.intent?.kind === 'app-access' && questions.length === 1) {
    const intent = first.intent
    const appName = nonEmptyString(intent.app) ?? translateHostReview(locale, 'review.thisApp')
    const cardTitle = translateHostReview(locale, 'review.controlApp', { app: appName })
    const options = (first.options ?? []).map(opt => mapAppAccessOption(opt, appName, locale))
    const delegate = nonEmptyString(intent.delegate) ?? (isDelegated === true ? nonEmptyString(actorName) : undefined)
    const object = nonEmptyString(intent.path)
    const details = delegate !== undefined
      ? translateHostReview(locale, 'review.requestedByDelegate', { delegate })
      : undefined
    return {
      id,
      kind: 'question',
      title: cardTitle,
      app: appName,
      ...(object === undefined ? {} : { object }),
      ...(details === undefined ? {} : { details }),
      scopes: [],
      queue,
      questionItemId: first.id,
      allowCustom: false,
      options,
    }
  }

  const firstStep = buildQuestionStep(first, locale)
  const steps = [firstStep, ...questions.slice(1).map(item => buildQuestionStep(item, locale))]
  const subagentApp = isDelegated === true ? nonEmptyString(actorName) : undefined

  return {
    id,
    kind: 'question',
    title: firstStep.title,
    ...(subagentApp === undefined ? {} : { app: subagentApp }),
    ...(firstStep.details === undefined ? {} : { details: firstStep.details }),
    scopes: [],
    queue,
    questionItemId: firstStep.id,
    multiSelect: firstStep.multiSelect === true,
    allowCustom: firstStep.allowCustom !== false,
    options: firstStep.options,
    ...(steps.length > 1 ? { questions: steps } : {}),
  }
}
