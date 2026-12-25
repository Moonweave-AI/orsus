/**
 * Pure domain models and selectors for agent-window Automations, Customize, and `automation_create` cards.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/agent-window/model
 */
import type { ToolCallOwnerProps } from '@moonweaveai/orsus-client-ui-tool/client'
import type { DirectoryView } from '@moonweaveai/orsus-experimental-integrations'
import type { ConnectionView } from '@moonweaveai/orsus-experimental-integrations/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { AutomationHistoryEntry, AutomationItem, CustomizeModel } from '../controller.ts'
import type { CustomizeKey, CustomizeT } from '../locales.ts'
import { connectionsOf, type AutomationConnection } from '../automations/apps.ts'
import {
  actionWords, conditionWords, emptyForm, formOf, operationOf, outsideActions, triggerWords,
  type JsonRecord, type Names, type RuleForm, type TriggerType,
} from '../automations/model.ts'
import { ruleWords, toneOf, whenWords } from '../automations/summary.tsx'
import type { AgentWindowT } from './locales.ts'

/** Minimal workspace `person` record fields needed to resolve a Session's agent and settings. */
export interface WindowPersonLike {
  readonly id: string
  readonly kind?: string | undefined
  readonly name: string
  readonly status?: string | undefined
  readonly model?: string | undefined
  readonly prompt?: string | undefined
  readonly autonomy?: 'ask' | 'auto' | 'full' | null | undefined
  readonly self?: boolean | undefined
  readonly spaceRole?: string | undefined
}

/** Minimal work `session` entity linking a product Session to a resident agent. */
export interface WindowWorkSessionLike {
  readonly id: string
  readonly sessionId?: string | undefined
  readonly agent?: string | undefined
}

/** Minimal `message` entity linking a direct-chat run's Session id to a resident agent. */
export interface WindowMessageLike {
  readonly id: string
  readonly runs?: Readonly<Record<string, string>> | undefined
}

/** Resolved agent identity for an agent window. */
export interface WindowAgentInfo {
  /** Resident agent entity id when the Session belongs to a workspace resident. */
  readonly agentId?: string | undefined
  /** Display name shown in section headers and actions. */
  readonly agentName: string
  /** True when `agentId` names an active resident agent whose profile can hold defaults. */
  readonly isResident: boolean
  /** Matched workspace person entity when available. */
  readonly person?: WindowPersonLike | undefined
  /** Matched work session entity id when one tracks this product Session. */
  readonly workSessionId?: string | undefined
}

/**
 * Resolve which agent runs in a Session window across normal Sessions, resident Sessions, and direct chats.
 * @param input - Session id, workspace records, optional conversation agent name, and fallback label.
 * @returns the resolved agent identity.
 */
export function resolveWindowAgent(input: {
  readonly sessionId: string
  readonly people: readonly WindowPersonLike[]
  readonly workSessions: readonly WindowWorkSessionLike[]
  readonly messages?: readonly WindowMessageLike[] | undefined
  readonly observedName?: string | undefined
  readonly fallbackName: string
}): WindowAgentInfo {
  const { sessionId, people, workSessions, messages = [], observedName, fallbackName } = input
  const agents = people.filter(person => person.kind === 'agent' && person.status !== 'retired')
  const byId = new Map(agents.map(person => [person.id, person]))

  const workSession = workSessions.find(row => row.sessionId === sessionId || row.id === sessionId)
  if (workSession?.agent !== undefined) {
    const matched = byId.get(workSession.agent)
    if (matched !== undefined) {
      return {
        agentId: matched.id,
        agentName: matched.name,
        isResident: true,
        person: matched,
        workSessionId: workSession.id,
      }
    }
  }

  for (const msg of messages) {
    if (msg.runs === undefined) continue
    for (const [residentId, runSessionId] of Object.entries(msg.runs)) {
      if (runSessionId === sessionId) {
        const matched = byId.get(residentId)
        if (matched !== undefined) {
          return { agentId: matched.id, agentName: matched.name, isResident: true, person: matched }
        }
      }
    }
  }

  if (sessionId.startsWith('resident-')) {
    const candidateId = sessionId.slice('resident-'.length)
    const matched = byId.get(candidateId)
    if (matched !== undefined) {
      return { agentId: matched.id, agentName: matched.name, isResident: true, person: matched }
    }
  }

  const trimmedObserved = observedName?.trim()
  if (trimmedObserved !== undefined && trimmedObserved !== '') {
    const byName = agents.find(agent => agent.name === trimmedObserved)
    if (byName !== undefined) {
      return { agentId: byName.id, agentName: byName.name, isResident: true, person: byName }
    }
    return { agentName: trimmedObserved, isResident: false }
  }

  return { agentName: fallbackName, isResident: false }
}

function ruleTargetsSession(rule: AutomationItem, sessionId: string, workSessionId: string | undefined): boolean {
  const originSession = rule.origin?.sessionId
  if (originSession !== undefined && (originSession === sessionId || (workSessionId !== undefined && originSession === workSessionId))) {
    return true
  }
  for (const action of rule.actions ?? []) {
    const targetSession = action['sessionId']
    if (typeof targetSession === 'string' && (targetSession === sessionId || targetSession === workSessionId)) {
      return true
    }
  }
  return false
}

function ruleBelongsToAgent(rule: AutomationItem, agentId: string): boolean {
  if (rule.origin?.residentId === agentId || rule.owner === agentId) return true
  for (const action of rule.actions ?? []) {
    if (action['kind'] === 'ask-resident' && action['resident'] === agentId) return true
    if (action['kind'] === 'assign' && action['agentId'] === agentId) return true
  }
  return false
}

/** Automations partitioned for one Session window. */
export interface WindowAutomationsPartition {
  /** Rules created in or acting directly in this Session. */
  readonly inSession: readonly AutomationItem[]
  /** Other rules owned by, created by, or invoking this Session's resident agent. */
  readonly alsoRuns: readonly AutomationItem[]
}

/**
 * Partition workspace automations into `"In this session"` and `"<agent> also runs"`.
 * @param automations - all workspace schedules and event automations.
 * @param sessionId - active product Session id.
 * @param workSessionId - optional work-session entity id paired with `sessionId`.
 * @param agentId - optional resident agent id.
 * @returns the two disjoint automation groups.
 */
export function partitionWindowAutomations(
  automations: readonly AutomationItem[],
  sessionId: string,
  workSessionId: string | undefined,
  agentId: string | undefined,
): WindowAutomationsPartition {
  const inSession: AutomationItem[] = []
  const alsoRuns: AutomationItem[] = []
  for (const rule of automations) {
    if (ruleTargetsSession(rule, sessionId, workSessionId)) {
      inSession.push(rule)
    } else if (agentId !== undefined && ruleBelongsToAgent(rule, agentId)) {
      alsoRuns.push(rule)
    }
  }
  return { inSession, alsoRuns }
}

/**
 * Determine whether the signed-in member may modify a rule.
 * @param rule - target automation rule.
 * @param model - current Customize model carrying `viewer` and `selfId`.
 * @returns true when the member is not a viewer and owns or may edit the rule.
 */
export function canEditRule(rule: AutomationItem, model: Pick<CustomizeModel, 'viewer' | 'selfId'>): boolean {
  if (model.viewer === true) return false
  if (rule.authorizer !== undefined && model.selfId !== undefined && rule.authorizer !== model.selfId) return false
  return true
}

/**
 * Return the latest run entry when the rule's most recent execution failed.
 * @param rule - automation item with run history and Host summary counters.
 * @returns the failed latest run entry, or undefined when the latest run did not fail.
 */
export function latestFailedRun(rule: AutomationItem): AutomationHistoryEntry | undefined {
  const newest = rule.history.reduce<AutomationHistoryEntry | undefined>(
    (found, entry) => (found === undefined || entry.at > found.at ? entry : found),
    undefined,
  )
  if (rule.lastRun !== undefined) {
    if (toneOf(rule.lastRun.outcome) !== 'danger') return undefined
    return newest ?? {
      id: `${rule.id}:last`,
      at: rule.lastRun.at,
      status: 'failed',
      outcome: rule.lastRun.outcome,
      by: rule.owner,
    }
  }
  if (newest === undefined) return undefined
  return toneOf(newest.outcome ?? newest.status) === 'danger' ? newest : undefined
}

/**
 * Build a prepared question containing a failed run's facts for the Session's message box.
 * @param input - rule, failed run, translators, naming context, and reference clock.
 * @returns localized plain-text draft placed into the composer without sending.
 */
export function buildFailureInvestigationDraft(input: {
  readonly rule: AutomationItem
  readonly run: AutomationHistoryEntry
  readonly t: AgentWindowT
  readonly customizeT: CustomizeT
  readonly connections: readonly AutomationConnection[]
  readonly agents: readonly { readonly id: string; readonly name: string }[]
  readonly now: number
}): string {
  const { rule, run, t, customizeT, connections, agents, now } = input
  const sentence = ruleWords(rule, { t: customizeT, connections, agents })
  const when = whenWords(run.at, customizeT, now)
  const reasonPart = run.reason !== undefined && run.reason.trim() !== ''
    ? t('au.investigateReason', { reason: run.reason.trim() })
    : ''
  const failedSteps = (run.receipts ?? [])
    .filter(receipt => toneOf(receipt.status) === 'danger')
    .map(receipt => (receipt.detail !== undefined && receipt.detail.trim() !== ''
      ? `${receipt.kind} (${receipt.detail.trim()})`
      : receipt.kind))
  const stepPart = failedSteps.length > 0
    ? t('au.investigateStep', { steps: failedSteps.join(', ') })
    : ''
  return t('au.investigateDraft', {
    title: rule.title,
    rule: sentence,
    when,
    detail: `${reasonPart}${stepPart}`,
  })
}

/**
 * Adapt a full integrations `DirectoryView` into `AutomationConnection` entries for rule sentences and outside-action checks.
 * @param directory - loaded integrations directory, if available.
 * @returns joined automation connections.
 */
export function connectionsOfDirectory(directory: DirectoryView | undefined): readonly AutomationConnection[] {
  if (directory === undefined) return []
  return connectionsOf({
    apps: directory.apps.map(app => ({
      id: app.id,
      name: app.name,
      family: app.family,
      operations: app.operations.map(op => ({
        id: op.id,
        title: op.title,
        effect: op.effect,
        input: op.input,
      })),
      triggers: app.triggers.map(tr => ({
        id: tr.id,
        title: tr.title,
        fields: tr.fields,
      })),
    })),
    connections: directory.connections.map(conn => ({
      id: conn.id,
      app: conn.app,
      label: conn.label,
    })),
  })
}

/** Display metadata of one connected app row in the Customize tab. */
export interface CustomizeAppRowView {
  readonly id: string
  readonly name: string
  readonly mark?: string | undefined
  readonly subtitle: string
  readonly enabled: boolean
}

/**
 * Project connected accounts and the active Session selection into Customize tab app rows.
 * @param directory - loaded integrations directory.
 * @param selectedIds - Session or agent connection selection (`undefined` means all connections are active).
 * @param t - agent-window translator.
 * @returns display rows in directory order.
 */
export function buildCustomizeAppRows(
  directory: DirectoryView,
  selectedIds: readonly string[] | undefined,
  t: AgentWindowT,
): readonly CustomizeAppRowView[] {
  const selectedSet = selectedIds === undefined ? undefined : new Set(selectedIds)
  return directory.connections.map((conn: ConnectionView) => {
    const app = directory.apps.find(candidate => candidate.id === conn.app)
    const catalogue = directory.catalogue.find(entry => entry.app === conn.app)
    const mark = app?.mark ?? catalogue?.mark
    const enabled = selectedSet === undefined || selectedSet.has(conn.id)
    const subtitle = !enabled
      ? t('cu.apps.off')
      : conn.scope !== undefined && conn.scope.length > 0
        ? conn.scope.join(', ')
        : conn.account.trim() !== ''
          ? t('cu.apps.allAccount', { account: conn.account })
          : t('cu.apps.allDefault')
    return {
      id: conn.id,
      name: conn.label.trim() !== '' ? conn.label : (app?.name ?? conn.app),
      ...(mark === undefined ? {} : { mark }),
      subtitle,
      enabled,
    }
  })
}

/** One pill in the 3-part `trigger -> condition/source -> result` flow of an `automation_create` card. */
export interface FlowPart {
  readonly kind: 'trigger' | 'condition' | 'action'
  readonly text: string
  readonly triggerType?: TriggerType | undefined
  readonly appMark?: string | undefined
  readonly appName?: string | undefined
}

/** Complete view model of an `automation_create` chat card. */
export interface AutomationCardModel {
  readonly phase: 'setting-up' | 'ready' | 'deleted' | 'error' | 'stopped'
  readonly ruleId?: string | undefined
  readonly title: string
  readonly liveRule?: AutomationItem | undefined
  readonly form: RuleForm
  readonly flow: readonly FlowPart[]
  readonly running: boolean
  readonly hasRunBefore: boolean
  readonly outsideCount: number
  readonly errorText?: string | undefined
}

const isJsonRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function readRuleIdFromResult(props: Extract<ToolCallOwnerProps, { readonly phase: 'result' }>): {
  readonly id?: string | undefined
  readonly running?: boolean | undefined
  readonly text?: string | undefined
} {
  const meta = props.block.meta
  const metaId = typeof meta === 'object' && meta !== null && 'ruleId' in meta && typeof meta.ruleId === 'string' && meta.ruleId !== ''
    ? meta.ruleId
    : undefined
  const firstText = props.block.content.find(part => part.type === 'text')
  const rawText = firstText?.type === 'text' ? firstText.text : undefined
  if (rawText !== undefined) {
    try {
      const parsed = JSON.parse(rawText) as JsonValue
      if (isJsonRecord(parsed)) {
        const parsedId = typeof parsed['id'] === 'string' && parsed['id'] !== '' ? parsed['id'] : undefined
        const running = typeof parsed['running'] === 'boolean'
          ? parsed['running']
          : typeof parsed['on'] === 'boolean'
            ? parsed['on']
            : undefined
        return { id: metaId ?? parsedId, running, text: rawText }
      }
    } catch (_error) {
      // Plain-text error outputs are kept verbatim for `errorText`.
    }
  }
  return { id: metaId, text: rawText }
}

function appBadgeOf(
  connectionId: string,
  directory: DirectoryView | undefined,
): { readonly appMark?: string | undefined; readonly appName?: string | undefined } {
  if (directory === undefined || connectionId === '') return {}
  const conn = directory.connections.find(item => item.id === connectionId)
  if (conn === undefined) return {}
  const app = directory.apps.find(item => item.id === conn.app)
  const cat = directory.catalogue.find(item => item.app === conn.app)
  const mark = app?.mark ?? cat?.mark
  return {
    ...(mark === undefined ? {} : { appMark: mark }),
    appName: app?.name ?? conn.label,
  }
}

function buildFlowParts(
  form: RuleForm,
  names: Names,
  directory: DirectoryView | undefined,
  t: AgentWindowT,
): readonly FlowPart[] {
  const triggerText = triggerWords(form.trigger, names)
  const triggerApp = form.trigger.type === 'integration' ? appBadgeOf(form.trigger.connection, directory) : {}
  const first: FlowPart = {
    kind: 'trigger',
    text: triggerText,
    triggerType: form.trigger.type,
    ...triggerApp,
  }

  const condText = conditionWords(form, names)
  const secondText = condText !== ''
    ? condText
    : form.trigger.type === 'integration' && form.trigger.connection !== ''
      ? (names.connections.find(item => item.id === form.trigger.connection)?.label ?? t('card.anyEvent'))
      : form.trigger.type === 'chat' && form.trigger.channel !== ''
        ? form.trigger.channel
        : t('card.anyEvent')
  const second: FlowPart = {
    kind: 'condition',
    text: secondText,
    ...(condText === '' && form.trigger.type === 'integration' ? triggerApp : {}),
  }

  const firstAction = form.actions[0]
  const actionText = form.actions.length === 0
    ? names.t('au.w.unset')
    : form.actions.map(action => actionWords(action, names)).join(` ${names.t('au.w.then')} `)
  const actionApp = firstAction?.kind === 'app-call'
    ? appBadgeOf(firstAction.connection, directory)
    : firstAction?.kind === 'mcp-call' && firstAction.server !== ''
      ? { appName: firstAction.server }
      : {}
  const third: FlowPart = {
    kind: 'action',
    text: actionText,
    ...actionApp,
  }

  return [first, second, third]
}

function formFromArgs(props: ToolCallOwnerProps, fallbackTitle: string): RuleForm {
  const args = props.block.args
  const title = args.text('name')?.trim() || fallbackTitle
  const rawTrigger = args.value('trigger')
  const rawConditions = args.value('conditions')
  const rawActions = args.value('actions')
  const triggerSpec = isJsonRecord(rawTrigger) ? rawTrigger : undefined
  const conditions = isJsonRecord(rawConditions) ? rawConditions : undefined
  const actions = Array.isArray(rawActions) ? rawActions.filter(isJsonRecord) : undefined
  if (triggerSpec === undefined && actions === undefined) {
    return { ...emptyForm(), title }
  }
  return formOf({
    kind: triggerSpec?.['kind'] === 'schedule' ? 'schedule' : 'automation',
    id: '',
    title,
    owner: '',
    cadence: '',
    on: false,
    overlap: 'skip',
    notify: true,
    history: [],
    ...(triggerSpec === undefined ? {} : { triggerSpec }),
    ...(conditions === undefined ? {} : { conditions }),
    ...(actions === undefined ? {} : { actions }),
  })
}

/**
 * Derive the live view model for an `automation_create` tool call card.
 * @param input - tool phase props, current workspace model, integrations directory, and translators.
 * @returns replay-safe card model joined with the rule's present state in `CustomizeModel`.
 */
export function deriveAutomationCardModel(input: {
  readonly props: ToolCallOwnerProps
  readonly model: CustomizeModel
  readonly directory?: DirectoryView | undefined
  readonly t: AgentWindowT
  readonly customizeT: CustomizeT
}): AutomationCardModel {
  const { props, model, directory, t, customizeT } = input
  const connections = connectionsOfDirectory(directory)
  const agents = model.agents.map(agent => ({ id: agent.id, name: agent.name }))
  const names: Names = { t: customizeT, connections, agents }
  const draftedForm = formFromArgs(props, t('card.fallbackName'))

  if (props.phase === 'preparing' || props.phase === 'start') {
    return {
      phase: 'setting-up',
      title: draftedForm.title,
      form: draftedForm,
      flow: buildFlowParts(draftedForm, names, directory, t),
      running: false,
      hasRunBefore: false,
      outsideCount: outsideActions(draftedForm.actions, connections).length,
    }
  }

  if (props.block.error?.code === 'interrupted') {
    return {
      phase: 'stopped',
      title: draftedForm.title,
      form: draftedForm,
      flow: buildFlowParts(draftedForm, names, directory, t),
      running: false,
      hasRunBefore: false,
      outsideCount: outsideActions(draftedForm.actions, connections).length,
    }
  }

  const parsedResult = readRuleIdFromResult(props)
  if (props.block.isError) {
    const fallbackErr = props.block.error !== undefined
      ? `${props.block.error.name}: ${props.block.error.code}`
      : t('card.errorFallback')
    return {
      phase: 'error',
      title: draftedForm.title,
      form: draftedForm,
      flow: buildFlowParts(draftedForm, names, directory, t),
      running: false,
      hasRunBefore: false,
      outsideCount: outsideActions(draftedForm.actions, connections).length,
      errorText: parsedResult.text?.trim() || fallbackErr,
    }
  }

  const ruleId = parsedResult.id
  const liveRule = ruleId === undefined ? undefined : model.automations.find(item => item.id === ruleId)
  const settledReady = model.status === 'ready' && model.rulesPending !== true
  if (liveRule === undefined && ruleId !== undefined && settledReady) {
    return {
      phase: 'deleted',
      ruleId,
      title: draftedForm.title,
      form: draftedForm,
      flow: buildFlowParts(draftedForm, names, directory, t),
      running: false,
      hasRunBefore: false,
      outsideCount: outsideActions(draftedForm.actions, connections).length,
    }
  }

  const activeForm = liveRule === undefined ? draftedForm : formOf(liveRule)
  const running = liveRule !== undefined ? liveRule.on : (parsedResult.running === true)
  const hasRunBefore = liveRule !== undefined && (liveRule.history.length > 0 || liveRule.lastRun !== undefined)
  // Ignore read-only app operations when counting steps requiring standing approval.
  const outsideCount = outsideActions(activeForm.actions, connections).filter((action) => {
    if (action.kind !== 'app-call') return true
    return operationOf(action, connections).operation?.effect !== 'read'
  }).length

  return {
    phase: 'ready',
    ...(ruleId === undefined ? {} : { ruleId }),
    title: liveRule?.title ?? activeForm.title,
    ...(liveRule === undefined ? {} : { liveRule }),
    form: activeForm,
    flow: buildFlowParts(activeForm, names, directory, t),
    running,
    hasRunBefore,
    outsideCount,
  }
}

/**
 * Format the outcome of `testAutomation` into a localized dry-run sentence.
 * @param customizeT - Customize namespace translator.
 * @param value - JSON payload returned by `testAutomation`.
 * @returns plain-language summary noting what would run and that nothing was sent.
 */
export function formatDryRunResult(customizeT: CustomizeT, value: unknown): string {
  const result = isJsonRecord(value) ? value : {}
  const rawSteps = result['wouldRun']
  const steps = Array.isArray(rawSteps) ? rawSteps.filter((step): step is string => typeof step === 'string') : []
  const passed = result['conditionsPassed'] !== false && result['matched'] !== false && steps.length > 0
  const base = !passed
    ? customizeT('au.dry.skip')
    : customizeT('au.dry.run', {
      steps: steps.map(step => customizeT(`au.act.${step}` as CustomizeKey)).join(customizeT('au.w.list')),
    })
  return result['needsApproval'] === true ? `${base} ${customizeT('au.dry.approval')}` : base
}
