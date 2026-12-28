/**
 * The tools an agent window uses to make, watch, and change automation rules: `automation_create`, `automation_list`,
 * `automation_update`, and `automation_nothing_new`. A rule an agent makes belongs to the member who steers the Session, never carries an
 * approval of an outside action, and stays off until a member switches it on.
 * @module @moonweaveai/orsus-experimental-automations/tools
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-experimental-autonomy'
import type {} from '@moonweaveai/orsus-experimental-taint'
import type {} from '@moonweaveai/orsus-user-approval'
import { defineTool, type PreToolDecision, type ToolDefinition } from '@moonweaveai/orsus-tools'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { DEFAULT_RUN_TOKENS, describeRule } from './dispatch.ts'
import { AutomationForbidden, AutomationInvalid, AutomationNotFound } from './errors.ts'
import { automationLocalText, automationMessage } from './locales.ts'
import { NOTHING_NEW_TOOL } from './follow.ts'
import { actionSchema, conditionSchema, triggerSchema } from './schema.ts'
import { ACTION_KINDS, AutomationId, EVENT_OPS, MEMBER_FIELDS, PROPERTY_OPS, TRIGGER_KINDS } from './types.ts'
import type { AutomationAction, AutomationRuleView, AutomationsService, AutomationTriggerInput } from './types.ts'
import { isExternal } from './validate.ts'

/** Name of the creating tool. */
export const CREATE_TOOL = 'automation_create'
/** Name of the listing tool. */
export const LIST_TOOL = 'automation_list'
/** Name of the changing tool. */
export const UPDATE_TOOL = 'automation_update'

const PLUGIN = '@moonweaveai/orsus-experimental-automations'
const OPERATIONS = ['change', 'run', 'delete'] as const
const CONDITION_KINDS = ['all', 'any', 'property', 'event', 'member', 'label', 'time-window'] as const
const SWITCH_ON = automationMessage('tool.activate')

/** Whom an agent window works for. */
export interface AutomationCaller {
  /** Member who steers the Session; the authorizer of its rules. */
  readonly member: string
  /** Space of the Session. */
  readonly spaceId: string
  readonly sessionId: string
  /** Resident of the Session, when it has one. */
  readonly residentId?: string | undefined
}

const TRIGGER_HELP = `What starts the rule: an object with "kind", one of ${TRIGGER_KINDS.join(', ')}. `
  + 'Parameters by kind: schedule {everyMinutes} or {weekly: {days: [0-6], minute: 0-1439}} or {cron}; '
  + 'integration {connection, trigger}; webhook {hook}; record.status.changed {from?, to?}; record.property.changed and '
  + 'record.button {propertyId}; record.due {leadMinutes}; chat.message {channel?}; form.submitted {formPageId?}. '
  + 'For a group reply draft, use the Answer questions template and ask the member to confirm the group and a participating agent. '
  + 'The template drafts a reply without sending it.'
const CONDITION_HELP = `Test that must pass, omitted to always run: {"kind": one of ${CONDITION_KINDS.join(', ')}}. `
  + `all and any {of: [conditions]}; event {field, op: ${EVENT_OPS.join(' | ')}, value}; `
  + `property {propertyId, op: ${PROPERTY_OPS.join(' | ')}, value?}; member {field: ${MEMBER_FIELDS.join(' | ')}, in: [ids]}; `
  + 'label {mode: any | all | none, labels}; time-window {days, fromMinute, toMinute, utcOffsetMinutes}.'
const ACTION_HELP = `Steps in order, each {"kind": one of ${ACTION_KINDS.join(', ')}}. notify {to: [member ids], text}; `
  + 'create-record {title, recordKind: content | task, parentId?}; set-property {propertyId, value}; move {parentId}; '
  + 'assign {agentId}; ask-resident {instruction, page?, resident?, permission?: "ask" | "auto", budgetCap?: tokens per run}. '
  + 'permission is "auto" (approve for me) unless the member wants to be asked; only the member can give full access, on the automation page. '
  + 'Anything an agent should do again and again (research, collecting news, writing or updating a page) is ONE ask-resident step: '
  + 'instruction holds the whole task in the member\'s own words and language, page the title of the page the result goes to. '
  + 'The agent itself searches, chooses, removes duplicates and appends; never spell such work out as http or app-call steps. '
  + 'Omit resident to use yourself, or name an agent. Example: [{"kind":"ask-resident","instruction":"Collect 5 new finance headlines","page":"Finance news"}]. '
  + 'app-call {connection, operation, input} where "{{event.<field>}}" in input takes a value of the event; '
  + 'mcp-call {server, tool, args}; http {method, url, body?}; a2a-call {peer, text, actor}.'

/** Say which field has an unknown kind and what is possible, before the engine's full check. */
function checkKind(field: string, value: unknown, kinds: readonly string[]): void {
  const kind = typeof value === 'object' && value !== null && 'kind' in value ? value.kind : undefined
  if (typeof kind !== 'string' || !kinds.includes(kind)) {
    throw new AutomationInvalid(`${field}.kind must be one of: ${kinds.join(', ')}`)
  }
}

interface Problem {
  readonly path: readonly PropertyKey[]
  readonly message: string
}

interface Parsed<T> {
  safeParse(value: unknown):
    | { readonly success: true; readonly data: T }
    | { readonly success: false; readonly error: { readonly issues: readonly Problem[] } }
}

function parse<T>(field: string, schema: Parsed<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (result.success) return result.data
  const problems = result.error.issues.map(issue => `${[field, ...issue.path.map(String)].join('.')}: ${issue.message}`)
  throw new AutomationInvalid(problems.join('; '))
}

/** A wall-clock schedule may omit its UTC offset; the engine then applies its zone. */
function parseTrigger(value: JsonValue): AutomationTriggerInput {
  checkKind('trigger', value, TRIGGER_KINDS)
  const wallClock = typeof value === 'object' && value !== null && !Array.isArray(value) && value['kind'] === 'schedule'
    && !('everyMinutes' in value) && !('utcOffsetMinutes' in value)
  if (!wallClock) return parse('trigger', triggerSchema, value)
  const parsed = parse('trigger', triggerSchema, { ...value, utcOffsetMinutes: 0 })
  if (parsed.kind !== 'schedule' || 'everyMinutes' in parsed) return parsed
  const { utcOffsetMinutes: _added, ...trigger } = parsed
  return trigger
}

/** An agent of the caller's Space, as a tool call may name it. */
export interface AutomationAgent {
  readonly id: string
  readonly name: string
}

/** Limits of an agent step that the call leaves out, the same as a new step in the editor. */
const AGENT_STEP = { autonomyCap: 4, budgetCap: DEFAULT_RUN_TOKENS } as const

/** Complete an agent step: the Session's own agent by default, a named agent by id, and the default limits. */
function agentStep(action: unknown, own: string | undefined, agents: readonly AutomationAgent[]): unknown {
  if (typeof action !== 'object' || action === null || !('kind' in action) || action.kind !== 'ask-resident') return action
  if ('permission' in action && action.permission === 'full') {
    throw new AutomationInvalid('only a person can give an automation full access; leave permission out, and the member can change it on the automation page')
  }
  const asked = 'resident' in action && typeof action.resident === 'string' && action.resident !== '' ? action.resident : undefined
  const named = asked === undefined ? undefined : agents.find(agent => agent.id === asked) ?? agents.find(agent => agent.name === asked)
  const resident = named?.id ?? asked ?? own ?? (agents.length === 1 ? agents[0]?.id : undefined)
  if (resident === undefined || (agents.length > 0 && !agents.some(agent => agent.id === resident))) {
    throw new AutomationInvalid(agents.length === 0
      ? 'this Space has no agent yet; ask the member to create one under Organisation first'
      : `name the agent that does this work as "resident"; the agents are: ${agents.map(agent => agent.name).join(', ')}`)
  }
  return { ...AGENT_STEP, ...action, resident }
}

/** The rule fields of a tool call. The engine checks them again, with the configured limits, before it stores them. */
function ruleFields(
  args: { readonly trigger?: JsonValue; readonly conditions?: JsonValue; readonly actions?: JsonValue },
  own: string | undefined, agents: readonly AutomationAgent[],
) {
  const { trigger, conditions } = args
  if (args.actions !== undefined && !Array.isArray(args.actions)) throw new AutomationInvalid('actions must be a list of actions')
  const actions = args.actions?.map(action => agentStep(action, own, agents))
  if (conditions !== undefined) checkKind('conditions', conditions, CONDITION_KINDS)
  return {
    ...(trigger === undefined ? {} : { trigger: parseTrigger(trigger) }),
    ...(conditions === undefined ? {} : { conditions: parse('conditions', conditionSchema, conditions) }),
    ...(actions === undefined ? {} : {
      actions: actions.map((action, index) => {
        checkKind(`actions[${String(index)}]`, action, ACTION_KINDS)
        return parse(`actions[${String(index)}]`, actionSchema, action)
      }),
    }),
  }
}

const hasOutside = (actions: readonly AutomationAction[]): boolean => actions.some(isExternal)

const clock = (minute: number): string => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`

/** When a rule starts, in one language. */
function whenText(trigger: AutomationTriggerInput, locale: 'en' | 'zh'): string {
  const say = (key: 'card.everyMinutes' | 'card.daily' | 'card.weekly' | 'card.cron' | 'card.event', params: Record<string, string>) =>
    automationMessage(key, params, locale)
  if (trigger.kind !== 'schedule') return say('card.event', { kind: trigger.kind })
  if ('everyMinutes' in trigger) return say('card.everyMinutes', { minutes: String(trigger.everyMinutes) })
  if ('cron' in trigger) return say('card.cron', { cron: trigger.cron })
  const { days, minute } = trigger.weekly
  if (days.length === 7) return say('card.daily', { time: clock(minute) })
  const names = automationMessage('card.days', undefined, locale)
  const list = names.split(locale === 'zh' ? '' : ',')
  return say('card.weekly', { days: days.map(day => list[day] ?? '').join(locale === 'zh' ? '、' : ', '), time: clock(minute) })
}

/** The approval card of a new rule: its name, when it starts, who works, and on what. */
function cardText(
  name: string, trigger: AutomationTriggerInput, actions: readonly AutomationAction[], agents: readonly AutomationAgent[],
): { readonly en: string; readonly zh: string } {
  const lines = (locale: 'en' | 'zh'): string => {
    const step = actions.find(action => action.kind === 'ask-resident')
    const rest = actions.length - (step === undefined ? 0 : 1)
    return [
      automationLocalText('card.title', { name })[locale],
      automationMessage('card.when', { when: whenText(trigger, locale) }, locale),
      ...(step === undefined ? [] : [
        automationMessage('card.who', { agent: agents.find(agent => agent.id === step.resident)?.name ?? step.resident }, locale),
        automationMessage('card.what', { instruction: step.instruction }, locale),
        ...(step.page === undefined ? [] : [automationMessage('card.page', { page: step.page }, locale)]),
        automationMessage(step.permission === 'ask' ? 'card.asks' : 'card.alone', {}, locale),
      ]),
      ...(rest === 0 ? [] : [automationMessage('card.also', { count: String(rest) }, locale)]),
    ].join('\n')
  }
  return { en: lines('en'), zh: lines('zh') }
}

function summaryOf(rule: AutomationRuleView, service: AutomationsService): { readonly [key: string]: JsonValue } {
  const stats = service.stats(rule.id)
  return {
    id: rule.id,
    rule: describeRule(rule),
    on: rule.enabled,
    ...(rule.unavailable === undefined ? {} : { cannotRun: rule.unavailable }),
    ...(stats.lastRun === undefined ? {} : { lastRun: { at: new Date(stats.lastRun.at).toISOString(), outcome: stats.lastRun.outcome } }),
    runsLast30Days: stats.runs30d,
  }
}

const output = {
  schema: { type: 'json' },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value, null, 1) }],
} as const

/** Keeps the rule id with the result, so a browser can draw the rule's card. */
const ruleOutput = {
  ...output,
  presentationMeta: (_args: unknown, value: unknown) => {
    const id = typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'string' ? value.id : ''
    return { ruleId: id }
  },
} as const

/**
 * Register the three tools and declare their effects.
 * @param ctx - owner; its `tools` service receives the tools.
 * @param service - automation rules.
 * @param callerOf - resolves whom an agent works for; `undefined` when that is not known.
 * @param agentsOf - agents of a Space; empty when there is no resident registry.
 * @returns the definitions, for tests.
 */
export function registerAutomationTools(
  ctx: Context, service: AutomationsService, callerOf: (agent: Agent) => AutomationCaller | undefined,
  agentsOf: (spaceId: string) => readonly AutomationAgent[] = () => [],
): readonly ToolDefinition[] {
  const caller = (agent: Agent | undefined): AutomationCaller => {
    const found = agent === undefined ? undefined : callerOf(agent)
    if (found === undefined) {
      throw new AutomationInvalid('Orsus cannot tell which member this Session works for. A member can start a Session themself.')
    }
    return found
  }
  const editorOf = (who: AutomationCaller) => ({
    principal: who.member,
    byAgent: true,
    spaceId: who.spaceId,
    sessionId: who.sessionId,
    ...(who.residentId === undefined ? {} : { residentId: who.residentId }),
  })
  const own = (who: AutomationCaller, id: string): AutomationRuleView => {
    const rule = service.get(AutomationId(id))
    if (rule === undefined) throw new AutomationNotFound(AutomationId(id))
    if (!service.list(who.spaceId).some(candidate => candidate.id === rule.id)) {
      throw new AutomationForbidden(who.member, automationMessage('space.ruleOutside'))
    }
    if (rule.authorizer !== who.member || rule.origin.kind !== 'native') {
      throw new AutomationForbidden(who.member, 'only rules of the member this Session works for can be changed')
    }
    return rule
  }

  /** Calls whose card the member is deciding; a rule of an allowed call starts switched on. */
  const asked = new Set<string>()
  const callKey = (agent: Agent, callId: string): string => `${String(agent.id)}\0${callId}`

  /**
   * Ask the member once, with the rule in words, before a rule that stays inside Orsus is saved. Where nobody can be
   * asked, or the rule acts outside Orsus, the rule is saved switched off and the member turns it on.
   */
  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    const decision = await next()
    const agent = exec.agent
    if (exec.name !== CREATE_TOOL || agent === undefined || decision.kind !== 'allow') return decision
    const approval = ctx.get('approval')
    if (approval === undefined) return decision
    const who = callerOf(agent)
    if (who === undefined) return decision
    const args: unknown = exec.arguments
    if (typeof args !== 'object' || args === null || !('name' in args) || typeof args.name !== 'string') return decision
    const input = args as Parameters<typeof ruleFields>[0]
    let fields: ReturnType<typeof ruleFields>
    try {
      fields = ruleFields(input, who.residentId, agentsOf(who.spaceId))
    } catch (error: unknown) {
      if (!(error instanceof AutomationInvalid)) throw error
      // Refused before anyone is asked: the member would approve a call that can only fail.
      return { kind: 'deny', reason: error.message, info: { name: error.name, code: error.code, reason: error.message } }
    }
    // A connected app may be written to, so such a rule is switched on by the member on its own page.
    if (fields.trigger === undefined || fields.actions === undefined || hasOutside(fields.actions)
      || fields.actions.some(action => action.kind === 'app-call')) return decision
    if (approval.effectivePolicy(agent.session) === 'never') return decision
    const card = cardText(args.name, fields.trigger, fields.actions, agentsOf(who.spaceId))
    const release = approval.requireFreshApproval(agent.session.id, exec.callId)
    const key = callKey(agent, String(exec.callId))
    asked.add(key)
    exec.signal.addEventListener('abort', release, { once: true })
    return { kind: 'ask', reason: card.en, displayReason: card }
  })

  const create = defineTool({
    name: CREATE_TOOL,
    description: 'Save an automation for the member. They see one approval card and the rule is on once they allow it; when nobody can be asked it is saved off and they press Turn on. Do not ask for details they did not request. Use this rather than a session schedule when the work repeats for an agent, writes to a page, or acts on an app.',
    parameters: {
      name: { type: 'string', required: true, description: 'Short name a member recognizes.' },
      trigger: { type: 'json', required: true, description: TRIGGER_HELP },
      conditions: { type: 'json', description: CONDITION_HELP },
      actions: { type: 'json', required: true, description: ACTION_HELP },
      scope: { type: 'string', description: 'Page whose records the rule watches. Omit for the whole Space.' },
    },
    output: ruleOutput,
    async execute(args, exec) {
      const who = caller(exec.agent)
      const fields = ruleFields(args, who.residentId, agentsOf(who.spaceId))
      if (fields.trigger === undefined || fields.actions === undefined) throw new AutomationInvalid('trigger and actions are required')
      // Reaching the body after a card means the member allowed it.
      const allowed = exec.agent !== undefined && asked.delete(callKey(exec.agent, String(exec.callId)))
      const rule = await service.create({
        scopePage: args.scope ?? who.spaceId,
        authorizer: who.member,
        name: args.name,
        trigger: fields.trigger,
        ...(fields.conditions === undefined ? {} : { conditions: fields.conditions }),
        actions: fields.actions,
        enabled: allowed,
        origin: { sessionId: who.sessionId, ...(who.residentId === undefined ? {} : { residentId: who.residentId }) },
      }, allowed ? { principal: who.member, spaceId: who.spaceId, sessionId: who.sessionId } : editorOf(who))
      return { id: rule.id, rule: describeRule(rule), running: rule.enabled, next: allowed ? 'It is on and runs by itself. Say so in one short sentence.' : SWITCH_ON }
    },
    presentCall: args => ({ card: 'generic', kind: 'other', title: `Create automation: ${args.name}`, rawInput: args }),
  })

  const list = defineTool({
    name: LIST_TOOL,
    description: 'List the automations made in this Session, or made or used by this agent, with their last results and the current residentId for ask-resident when bound.',
    parameters: {},
    output,
    execute(_args, exec) {
      const who = caller(exec.agent)
      const rules = service.list(who.spaceId, {
        sessionId: who.sessionId, ...(who.residentId === undefined ? {} : { agentId: who.residentId }),
      }).filter(rule => rule.authorizer === who.member)
      return Promise.resolve({
        ...(who.residentId === undefined ? {} : { residentId: who.residentId }),
        automations: rules.map(rule => summaryOf(rule, service)),
      })
    },
    presentCall: () => ({ card: 'generic', kind: 'read', title: 'List automations' }),
  })

  const update = defineTool({
    name: UPDATE_TOOL,
    description: 'Change or delete a disabled rule, or run an enabled internal rule once. Only members can switch rules on or off.',
    parameters: {
      id: { type: 'string', required: true, description: 'Rule id from automation_list or automation_create.' },
      operation: { type: 'string', required: true, description: `One of: ${OPERATIONS.join(', ')}.` },
      name: { type: 'string', description: 'New name, for change.' },
      trigger: { type: 'json', description: `For change. ${TRIGGER_HELP}` },
      conditions: { type: 'json', description: `For change. ${CONDITION_HELP}` },
      actions: { type: 'json', description: `For change; replaces all steps. ${ACTION_HELP}` },
    },
    output: ruleOutput,
    async execute(args, exec) {
      const who = caller(exec.agent)
      const rule = own(who, args.id)
      const editor = editorOf(who)
      if (args.operation === 'enable') throw new AutomationForbidden(who.member, SWITCH_ON)
      if (args.operation === 'disable') throw new AutomationForbidden(who.member, automationMessage('tool.pause'))
      const operation = OPERATIONS.find(item => item === args.operation)
      if (operation === undefined) throw new AutomationInvalid(`operation must be one of: ${OPERATIONS.join(', ')}`)
      if (operation === 'delete') {
        await service.remove(rule.id, editor, rule.revision)
        return { id: rule.id, deleted: true }
      }
      if (operation === 'run') {
        if (!rule.enabled) throw new AutomationForbidden(who.member, automationMessage('tool.runDisabled'))
        if (hasOutside(rule.actions)) throw new AutomationForbidden(who.member, automationMessage('tool.runOutside'))
        const run = await service.runNow(rule.id, editor, rule.revision)
        return { id: rule.id, outcome: run.outcome, actions: run.receipts.map(receipt => ({ kind: receipt.kind, status: receipt.status })) }
      }
      const next = await service.update(rule.id, {
        ...ruleFields(args, who.residentId, agentsOf(who.spaceId)),
        ...(args.name === undefined ? {} : { name: args.name }),
      }, editor, rule.revision)
      return { id: next.id, rule: describeRule(next), running: next.enabled, next: SWITCH_ON }
    },
    presentCall: args => ({ card: 'generic', kind: args.operation === 'delete' ? 'delete' : 'other', title: `Automation: ${args.operation}`, rawInput: args }),
  })

  const nothingNew = defineTool({
    name: NOTHING_NEW_TOOL,
    description: 'Report that the automation run you are working on found nothing new to write. Use it only when you checked and there is nothing to add, not when something failed.',
    parameters: {
      reason: { type: 'string', required: true, description: 'One sentence, in the language of the member, saying what you checked.' },
    },
    output,
    execute: () => Promise.resolve({ recorded: true }),
    presentCall: args => ({ card: 'generic', kind: 'other', title: args.reason, rawInput: args }),
  })
  ctx.effect(() => ctx.tools.register(nothingNew), `automations: ${NOTHING_NEW_TOOL}`)
  // It changes nothing: the report is the call itself in the Session log, so no policy asks about it.
  ctx.effect(() => ctx.tools.attestEffect(nothingNew, { plugin: PLUGIN, intrinsic: true, effect: 'read' }), 'automations: nothing-new effect')

  const changes = [create, update]
  for (const tool of [create, list, update]) ctx.effect(() => ctx.tools.register(tool), `automations: ${tool.name}`)
  ctx.effect(() => ctx.tools.attestEffect(list, { plugin: PLUGIN, effect: 'read' }), 'automations: list effect')
  for (const tool of changes) ctx.effect(() => ctx.tools.attestEffect(tool, { plugin: PLUGIN, effect: 'write' }), `automations: ${tool.name} effect`)
  ctx.inject(['autonomy'], (scope) => {
    scope.effect(() => scope.autonomy.declare(LIST_TOOL, 'read'), 'automations: list class')
    scope.effect(() => scope.autonomy.declare(NOTHING_NEW_TOOL, 'read'), 'automations: nothing-new class')
    for (const tool of changes) scope.effect(() => scope.autonomy.declare(tool.name, 'write-domain'), `automations: ${tool.name} class`)
  })
  ctx.inject(['taint'], (scope) => {
    scope.effect(() => scope.taint.registerSinkClassifier((toolCall) => {
      if (toolCall.toolName === LIST_TOOL || toolCall.toolName === NOTHING_NEW_TOOL) return 'routine'
      return changes.some(tool => tool.name === toolCall.toolName) ? 'space-write-shared' : undefined
    }), 'automations: sinks')
  })
  return [create, list, update, nothingNew]
}
