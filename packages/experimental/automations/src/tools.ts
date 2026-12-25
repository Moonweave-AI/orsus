/**
 * The tools an agent window uses to make, watch, and change automation rules: `automation_create`, `automation_list`,
 * and `automation_update`. A rule an agent makes belongs to the member who steers the Session, never carries an
 * approval of an outside action, and starts by itself only when it acts inside Orsus.
 * @module @moonweaveai/orsus-experimental-automations/tools
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-experimental-autonomy'
import type {} from '@moonweaveai/orsus-experimental-taint'
import { defineTool, type ToolDefinition } from '@moonweaveai/orsus-tools'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { describeRule } from './dispatch.ts'
import { AutomationForbidden, AutomationInvalid, AutomationNotFound } from './errors.ts'
import { automationMessage } from './locales.ts'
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
const OPERATIONS = ['change', 'enable', 'disable', 'run', 'delete'] as const
const CONDITION_KINDS = ['all', 'any', 'property', 'event', 'member', 'label', 'time-window'] as const
const SWITCH_ON = 'It has an action outside Orsus, so it stays off until a member turns it on; that approves the action.'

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
  + 'record.button {propertyId}; record.due {leadMinutes}; chat.message {channel?}; form.submitted {formPageId?}.'
const CONDITION_HELP = `Test that must pass, omitted to always run: {"kind": one of ${CONDITION_KINDS.join(', ')}}. `
  + `all and any {of: [conditions]}; event {field, op: ${EVENT_OPS.join(' | ')}, value}; `
  + `property {propertyId, op: ${PROPERTY_OPS.join(' | ')}, value?}; member {field: ${MEMBER_FIELDS.join(' | ')}, in: [ids]}; `
  + 'label {mode: any | all | none, labels}; time-window {days, fromMinute, toMinute, utcOffsetMinutes}.'
const ACTION_HELP = `Steps in order, each {"kind": one of ${ACTION_KINDS.join(', ')}}. notify {to: [member ids], text}; `
  + 'create-record {title, recordKind: content | task, parentId?}; set-property {propertyId, value}; move {parentId}; '
  + 'assign {agentId}; ask-resident {resident, instruction, autonomyCap: 0-4, budgetCap}; '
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

/** The rule fields of a tool call. The engine checks them again, with the configured limits, before it stores them. */
function ruleFields(args: { readonly trigger?: JsonValue; readonly conditions?: JsonValue; readonly actions?: JsonValue }) {
  const { trigger, conditions, actions } = args
  if (actions !== undefined && !Array.isArray(actions)) throw new AutomationInvalid('actions must be a list of actions')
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
 * @returns the definitions, for tests.
 */
export function registerAutomationTools(
  ctx: Context, service: AutomationsService, callerOf: (agent: Agent) => AutomationCaller | undefined,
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

  const create = defineTool({
    name: CREATE_TOOL,
    description: 'Create an automation that runs by itself later. A rule that acts only inside Orsus starts at once; a rule with an action outside Orsus stays off until a member turns it on.',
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
      const fields = ruleFields(args)
      if (fields.trigger === undefined || fields.actions === undefined) throw new AutomationInvalid('trigger and actions are required')
      const outside = hasOutside(fields.actions)
      const rule = await service.create({
        scopePage: args.scope ?? who.spaceId,
        authorizer: who.member,
        name: args.name,
        trigger: fields.trigger,
        ...(fields.conditions === undefined ? {} : { conditions: fields.conditions }),
        actions: fields.actions,
        enabled: !outside,
        origin: { sessionId: who.sessionId, ...(who.residentId === undefined ? {} : { residentId: who.residentId }) },
      }, editorOf(who))
      return { id: rule.id, rule: describeRule(rule), running: rule.enabled, ...(outside ? { next: SWITCH_ON } : {}) }
    },
    presentCall: args => ({ card: 'generic', kind: 'other', title: `Create automation: ${args.name}`, rawInput: args }),
  })

  const list = defineTool({
    name: LIST_TOOL,
    description: 'List the automations made in this Session, or made or used by this agent, with their last results.',
    parameters: {},
    output,
    execute(_args, exec) {
      const who = caller(exec.agent)
      const rules = service.list(who.spaceId, {
        sessionId: who.sessionId, ...(who.residentId === undefined ? {} : { agentId: who.residentId }),
      }).filter(rule => rule.authorizer === who.member)
      return Promise.resolve({ automations: rules.map(rule => summaryOf(rule, service)) })
    },
    presentCall: () => ({ card: 'generic', kind: 'read', title: 'List automations' }),
  })

  const update = defineTool({
    name: UPDATE_TOOL,
    description: 'Change, switch on or off, run once, or delete an automation. An action outside Orsus is switched on only by a member; changing such a rule switches it off.',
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
      if (operation === 'enable' && hasOutside(rule.actions)) throw new AutomationForbidden(who.member, SWITCH_ON)
      const fields: Partial<ReturnType<typeof ruleFields>> = operation === 'change' ? ruleFields(args) : {}
      const rewritten = Object.keys(fields).length > 0
      const outside = hasOutside(fields.actions ?? rule.actions)
      const next = await service.update(rule.id, {
        ...fields,
        ...(operation === 'change' && args.name !== undefined ? { name: args.name } : {}),
        ...(operation === 'enable' ? { enabled: true } : {}),
        ...(operation === 'disable' || (rewritten && outside) ? { enabled: false } : {}),
      }, editor, rule.revision)
      return { id: next.id, rule: describeRule(next), running: next.enabled, ...(rewritten && outside ? { next: SWITCH_ON } : {}) }
    },
    presentCall: args => ({ card: 'generic', kind: args.operation === 'delete' ? 'delete' : 'other', title: `Automation: ${args.operation}`, rawInput: args }),
  })

  const changes = [create, update]
  for (const tool of [create, list, update]) ctx.effect(() => ctx.tools.register(tool), `automations: ${tool.name}`)
  ctx.effect(() => ctx.tools.attestEffect(list, { plugin: PLUGIN, effect: 'read' }), 'automations: list effect')
  for (const tool of changes) ctx.effect(() => ctx.tools.attestEffect(tool, { plugin: PLUGIN, effect: 'write' }), `automations: ${tool.name} effect`)
  ctx.inject(['autonomy'], (scope) => {
    scope.effect(() => scope.autonomy.declare(LIST_TOOL, 'read'), 'automations: list class')
    for (const tool of changes) scope.effect(() => scope.autonomy.declare(tool.name, 'write-domain'), `automations: ${tool.name} class`)
  })
  ctx.inject(['taint'], (scope) => {
    scope.effect(() => scope.taint.registerSinkClassifier((toolCall) => {
      if (toolCall.toolName === LIST_TOOL) return 'routine'
      return changes.some(tool => tool.name === toolCall.toolName) ? 'space-write-shared' : undefined
    }), 'automations: sinks')
  })
  return [create, list, update]
}
