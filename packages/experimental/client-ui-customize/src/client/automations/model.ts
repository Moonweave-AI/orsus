/** The rule editor's state, its conversion to and from stored rules, and the rule described in words. */
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { cronProblem, REPLY_DRAFT_CHANNEL } from '@moonweaveai/orsus-experimental-automations/types'
import type { AutomationDraft, AutomationItem, ReplyGroup } from '../controller.ts'
import type { CustomizeKey, CustomizeT } from '../locales.ts'
import { localText, type AutomationConnection, type ConnectionOperation } from './apps.ts'

/** A JSON object as stored rules carry their trigger, conditions, and actions. */
export type JsonRecord = Readonly<Record<string, JsonValue>>

/** What kind of thing starts a rule. */
export type TriggerType = 'schedule' | 'integration' | 'chat' | 'webhook' | 'record' | 'other'

/** Schedule rhythm of the editor. */
export type Frequency = 'daily' | 'weekly' | 'interval' | 'cron'

/** Workspace events the editor offers. */
export const RECORD_EVENTS = ['record.created', 'record.status.changed', 'record.due', 'mention'] as const

/** One workspace event. */
export type RecordEvent = typeof RECORD_EVENTS[number]

/** The When section. Fields of other types keep their values while the member switches. */
export interface TriggerForm {
  readonly type: TriggerType
  readonly frequency: Frequency
  /** Weekdays of a weekly schedule; 0 is Sunday. */
  readonly days: readonly number[]
  /** `HH:MM`. */
  readonly time: string
  readonly minutes: string
  readonly cron: string
  readonly connection: string
  readonly trigger: string
  readonly channel: string
  readonly hook: string
  readonly event: RecordEvent
  /** Stored trigger of a kind the editor cannot edit. */
  readonly raw?: JsonRecord | undefined
}

/** Comparisons the editor offers. */
export const CONDITION_OPS = ['equals', 'not-equals', 'contains', 'greater', 'less'] as const

/** One comparison. */
export type ConditionOp = typeof CONDITION_OPS[number]

/** One row of the Only if section. */
export interface ConditionRow {
  readonly field: string
  readonly op: ConditionOp
  readonly value: string
}

/** One step of the Then section. `raw` keeps stored fields the editor does not show. */
export type ActionForm =
  | {
    readonly kind: 'ask-resident'
    readonly agent: string
    readonly instruction: string
    /** Title of the page the agent adds its results to. */
    readonly page?: string | undefined
    readonly raw?: JsonRecord | undefined
  }
  | { readonly kind: 'notify'; readonly text: string; readonly raw?: JsonRecord | undefined }
  | { readonly kind: 'app-call'; readonly connection: string; readonly operation: string; readonly input: JsonRecord }
  | { readonly kind: 'http'; readonly method: string; readonly url: string; readonly body: string; readonly raw?: JsonRecord | undefined }
  | { readonly kind: 'mcp-call'; readonly server: string; readonly tool: string; readonly args: string }
  | { readonly kind: 'keep'; readonly raw: JsonRecord }

/** A step kind a member can choose. */
export type ActionKind = Exclude<ActionForm['kind'], 'keep'>

/** Kinds offered for a new step, the common ones first. */
export const ACTION_CHOICES: readonly ActionKind[] = ['ask-resident', 'app-call', 'notify', 'http', 'mcp-call']

/** Everything the editor holds. */
export interface RuleForm {
  readonly title: string
  readonly project: string
  readonly overlap: 'skip' | 'queue' | 'allow'
  readonly notify: boolean
  readonly trigger: TriggerForm
  readonly conditions: readonly ConditionRow[]
  /** True when the stored conditions cannot be shown as rows; they are then left as they are. */
  readonly conditionsKept: boolean
  readonly actions: readonly ActionForm[]
}

const BLANK_TRIGGER: TriggerForm = {
  type: 'schedule', frequency: 'weekly', days: [1], time: '09:00', minutes: '60', cron: '0 9 * * 1',
  connection: '', trigger: '', channel: '', hook: '', event: 'record.created',
}

/**
 * A blank step of one kind.
 * @param kind - step kind.
 * @param agent - agent preselected for `ask-resident`.
 * @returns the step.
 */
export function blankAction(kind: ActionKind, agent = ''): ActionForm {
  switch (kind) {
    case 'ask-resident': return { kind, agent, instruction: '' }
    case 'notify': return { kind, text: '' }
    case 'app-call': return { kind, connection: '', operation: '', input: {} }
    case 'http': return { kind, method: 'POST', url: '', body: '' }
    case 'mcp-call': return { kind, server: '', tool: '', args: '{}' }
  }
}

/**
 * An empty rule.
 * @param agent - agent preselected for the first step.
 * @returns the form of a new rule.
 */
export function emptyForm(agent = ''): RuleForm {
  return {
    title: '', project: '', overlap: 'skip', notify: true, trigger: BLANK_TRIGGER, conditions: [], conditionsKept: false,
    actions: [blankAction(agent === '' ? 'notify' : 'ask-resident', agent)],
  }
}

const str = (value: unknown, fallback = ''): string => typeof value === 'string' ? value : fallback
const isRecord = (value: unknown): value is JsonRecord => typeof value === 'object' && value !== null && !Array.isArray(value)
const clock = (minute: number): string => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`

/**
 * Read a stored trigger into the When section.
 * @param spec - stored trigger; absent for a rule read without one.
 * @param cadence - stored label, used when there is no trigger.
 * @returns the section.
 */
export function triggerFormOf(spec: JsonRecord | undefined, cadence = ''): TriggerForm {
  if (spec === undefined) {
    if (cadence.startsWith('webhook:')) return { ...BLANK_TRIGGER, type: 'webhook', hook: cadence.slice(8) }
    return { ...BLANK_TRIGGER, type: 'other', raw: { kind: cadence } }
  }
  const kind = str(spec['kind'])
  if (kind === 'schedule') {
    if (typeof spec['everyMinutes'] === 'number') {
      return { ...BLANK_TRIGGER, frequency: 'interval', minutes: String(spec['everyMinutes']) }
    }
    if (typeof spec['cron'] === 'string') return { ...BLANK_TRIGGER, frequency: 'cron', cron: spec['cron'] }
    const weekly = spec['weekly']
    if (isRecord(weekly) && Array.isArray(weekly['days'])) {
      const days = weekly['days'].filter((day): day is number => typeof day === 'number')
      const minute = typeof weekly['minute'] === 'number' ? weekly['minute'] : 540
      return { ...BLANK_TRIGGER, frequency: days.length === 7 ? 'daily' : 'weekly', days, time: clock(minute) }
    }
  }
  if (kind === 'integration') {
    return { ...BLANK_TRIGGER, type: 'integration', connection: str(spec['connection']), trigger: str(spec['trigger']) }
  }
  if (kind === 'chat.message') return { ...BLANK_TRIGGER, type: 'chat', channel: str(spec['channel']) }
  if (kind === 'webhook') return { ...BLANK_TRIGGER, type: 'webhook', hook: str(spec['hook']) }
  const event = RECORD_EVENTS.find(candidate => candidate === kind)
  // Extra event filters, such as a status pair, are kept by leaving the trigger unchanged.
  if (event !== undefined) return { ...BLANK_TRIGGER, type: 'record', event }
  return { ...BLANK_TRIGGER, type: 'other', raw: spec }
}

const PROPERTY_TO_OP: Readonly<Record<string, ConditionOp>> = {
  eq: 'equals', neq: 'not-equals', contains: 'contains', gt: 'greater', lt: 'less',
}
const OP_TO_PROPERTY: Readonly<Record<ConditionOp, string>> = {
  equals: 'eq', 'not-equals': 'neq', contains: 'contains', greater: 'gt', less: 'lt',
}

function rowOf(node: unknown): ConditionRow | undefined {
  if (!isRecord(node)) return undefined
  const value = node['value']
  const text = typeof value === 'number' ? String(value) : str(value)
  if (node['kind'] === 'event') {
    const op = CONDITION_OPS.find(candidate => candidate === node['op'])
    return op === undefined ? undefined : { field: str(node['field']), op, value: text }
  }
  if (node['kind'] === 'property') {
    const op = PROPERTY_TO_OP[str(node['op'])]
    return op === undefined ? undefined : { field: str(node['propertyId']), op, value: text }
  }
  return undefined
}

/**
 * Read stored conditions into rows.
 * @param node - stored condition tree; absent or an empty group means none.
 * @returns the rows, or `kept` when the tree cannot be shown as a flat list that all must pass.
 */
export function conditionRowsOf(node: JsonRecord | undefined): { readonly rows: readonly ConditionRow[]; readonly kept: boolean } {
  if (node === undefined || Object.keys(node).length === 0) return { rows: [], kept: false }
  const nodes = node['kind'] === 'all' && Array.isArray(node['of']) ? node['of'] : [node]
  const rows = nodes.map(rowOf)
  return rows.every(row => row !== undefined) ? { rows, kept: false } : { rows: [], kept: true }
}

/**
 * Read one stored action.
 * @param action - stored action.
 * @returns the step; kinds the editor cannot edit are kept verbatim.
 */
export function actionFormOf(action: JsonRecord): ActionForm {
  switch (action['kind']) {
    case 'ask-resident':
      return {
        kind: 'ask-resident', agent: str(action['resident']), instruction: str(action['instruction']),
        ...(str(action['page']) === '' ? {} : { page: str(action['page']) }), raw: action,
      }
    case 'notify': return { kind: 'notify', text: str(action['text']), raw: action }
    case 'app-call':
      return {
        kind: 'app-call', connection: str(action['connection']), operation: str(action['operation']),
        input: isRecord(action['input']) ? action['input'] : {},
      }
    case 'http':
      return { kind: 'http', method: str(action['method'], 'POST'), url: str(action['url']), body: str(action['body']), raw: action }
    case 'mcp-call':
      return {
        kind: 'mcp-call', server: str(action['server']), tool: str(action['tool']),
        args: JSON.stringify(action['args'] ?? {}, null, 2),
      }
    default: return { kind: 'keep', raw: action }
  }
}

/**
 * The editor state of a stored rule.
 * @param item - stored rule.
 * @returns its form.
 */
export function formOf(item: AutomationItem): RuleForm {
  const { rows, kept } = conditionRowsOf(item.conditions)
  return {
    title: item.title,
    project: item.project ?? '',
    overlap: item.overlap,
    notify: item.notify,
    trigger: triggerFormOf(item.triggerSpec, item.cadence),
    conditions: rows,
    conditionsKept: kept,
    actions: item.actions === undefined || item.actions.length === 0
      ? [blankAction('ask-resident', item.owner)]
      : item.actions.map(actionFormOf),
  }
}

const unchanged = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/**
 * Take a newer rule into a form without losing what the member changed. The trigger's kind and source stay with the
 * conditions, which name their fields. Steps are taken one by one unless the member added or removed one.
 * @param base - form the member's changes are measured from.
 * @param current - form as the member has it.
 * @param next - newer form.
 * @returns `next` with the member's changes.
 */
export function mergeForm(base: RuleForm, current: RuleForm, next: RuleForm): RuleForm {
  const changed = <T extends object>(from: T, to: T): Partial<T> => {
    const out: Partial<T> = {}
    for (const key of Object.keys(to) as (keyof T)[]) if (!unchanged(from[key], to[key])) out[key] = to[key]
    return out
  }
  const { trigger: _trigger, actions: _actions, conditions: _conditions, conditionsKept: _kept, ...plain } =
    changed(base, current)
  const trigger = changed(base.trigger, current.trigger)
  const tied = !unchanged(base.conditions, current.conditions)
    || trigger.type !== undefined || trigger.connection !== undefined || trigger.trigger !== undefined
  const { type, connection, trigger: event } = current.trigger
  const actions = current.actions.length !== base.actions.length
    ? current.actions
    : Array.from({ length: Math.max(base.actions.length, next.actions.length) }, (_, at) =>
      unchanged(base.actions[at], current.actions[at]) ? next.actions[at] : current.actions[at])
      .filter(action => action !== undefined)
  return {
    ...next,
    ...plain,
    trigger: { ...next.trigger, ...trigger, ...(tied ? { type, connection, trigger: event } : {}) },
    ...(tied ? { conditions: current.conditions, conditionsKept: current.conditionsKept } : {}),
    actions,
  }
}

function minuteOf(time: string): number | undefined {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim())
  if (match === null) return undefined
  const hour = Number(match[1])
  const minute = Number(match[2])
  return hour < 24 && minute < 60 ? hour * 60 + minute : undefined
}

/**
 * The stored trigger of the When section.
 * @param form - section state.
 * @returns the trigger, or undefined while a required value is missing or unreadable.
 */
export function triggerSpecOf(form: TriggerForm): JsonRecord | undefined {
  switch (form.type) {
    case 'schedule': {
      if (form.frequency === 'interval') {
        const minutes = Number(form.minutes)
        return Number.isInteger(minutes) && minutes >= 1 ? { kind: 'schedule', everyMinutes: minutes } : undefined
      }
      if (form.frequency === 'cron') {
        const cron = form.cron.trim()
        return cron !== '' && cronProblem(cron) === undefined ? { kind: 'schedule', cron } : undefined
      }
      const minute = minuteOf(form.time)
      const days = form.frequency === 'daily' ? [0, 1, 2, 3, 4, 5, 6] : [...form.days].toSorted((a, b) => a - b)
      return minute === undefined || days.length === 0 ? undefined : { kind: 'schedule', weekly: { days, minute } }
    }
    case 'integration':
      return form.connection === '' || form.trigger === ''
        ? undefined
        : { kind: 'integration', connection: form.connection, trigger: form.trigger }
    case 'chat': return form.channel.trim() === '' ? { kind: 'chat.message' } : { kind: 'chat.message', channel: form.channel.trim() }
    case 'webhook': return form.hook.trim() === '' ? undefined : { kind: 'webhook', hook: form.hook.trim() }
    case 'record': return form.event === 'record.due' ? { kind: 'record.due', leadMinutes: 60 } : { kind: form.event }
    case 'other': return form.raw
  }
}

const DAY_KEYS = ['sunShort', 'monShort', 'tueShort', 'wedShort', 'thuShort', 'friShort', 'satShort'] as const satisfies readonly CustomizeKey[]

/** Weekday copy keys in stored order, Sunday first. */
export const WEEKDAY_KEYS: readonly CustomizeKey[] = DAY_KEYS

/** Weekday names inside a sentence, Sunday first. */
export const WEEKDAY_WORDS = ['au.day.0', 'au.day.1', 'au.day.2', 'au.day.3', 'au.day.4', 'au.day.5', 'au.day.6'] as const satisfies readonly CustomizeKey[]

/** The wording the Host stores beside a trigger. It is also what the Host parses when no trigger is sent. */
function cadenceOf(form: TriggerForm): string {
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  switch (form.type) {
    case 'schedule':
      if (form.frequency === 'interval') return `Every ${form.minutes}m`
      if (form.frequency === 'cron') return form.cron.trim()
      if (form.frequency === 'daily') return `Daily ${form.time}`
      return `${[...form.days].toSorted((a, b) => a - b).map(day => names[day]).join(', ')} ${form.time}`
    case 'integration': return `integration:${form.trigger}`
    case 'chat': return form.channel.trim() === '' ? 'chat.message' : `chat.message:${form.channel.trim()}`
    case 'webhook': return `webhook:${form.hook.trim()}`
    case 'record': return form.event
    case 'other': return str(form.raw?.['kind'], 'event')
  }
}

/**
 * The stored conditions of the rows.
 * @param rows - rows.
 * @param type - trigger type: workspace events compare record properties, every other trigger compares event values.
 * @returns the condition tree; an empty group passes every time.
 */
export function conditionsOf(rows: readonly ConditionRow[], type: TriggerType): JsonRecord {
  const nodes: JsonRecord[] = rows.map(row => type === 'record'
    ? { kind: 'property', propertyId: row.field, op: OP_TO_PROPERTY[row.op], value: row.value }
    : {
      kind: 'event', field: row.field, op: row.op,
      value: (row.op === 'greater' || row.op === 'less') && row.value.trim() !== '' && Number.isFinite(Number(row.value))
        ? Number(row.value)
        : row.value,
    })
  const [first] = nodes
  return nodes.length === 1 && first !== undefined ? first : { kind: 'all', of: nodes }
}

function parsedObject(text: string): JsonRecord | undefined {
  try {
    const value = JSON.parse(text.trim() === '' ? '{}' : text) as JsonValue
    return isRecord(value) ? value : undefined
  } catch (_error) {
    // Unreadable JSON is reported beside the field; the step is not saved until it parses.
    return undefined
  }
}

/** Initial token limit for a new step, also offered for explicit repair of older one-token steps. */
export const NEW_STEP_TOKENS = 2_000_000

/**
 * The stored action of one step.
 * @param action - step.
 * @returns the action. Unreadable MCP arguments become an empty object; {@link problemsOf} refuses them first.
 */
export function actionSpecOf(action: ActionForm): JsonRecord {
  switch (action.kind) {
    case 'ask-resident': {
      const { page: _page, ...raw } = action.raw ?? {}
      const page = action.page?.trim() ?? ''
      return {
        autonomyCap: 4, budgetCap: NEW_STEP_TOKENS, ...raw,
        kind: 'ask-resident', resident: action.agent, instruction: action.instruction.trim(), ...(page === '' ? {} : { page }),
      }
    }
    case 'notify': return { to: [], ...action.raw, kind: 'notify', text: action.text.trim() }
    case 'app-call': return { kind: 'app-call', connection: action.connection, operation: action.operation, input: action.input }
    case 'http': {
      const { body: _body, ...raw } = action.raw ?? {}
      return {
        ...raw, kind: 'http', method: action.method, url: action.url.trim(),
        ...(action.body.trim() === '' ? {} : { body: action.body.trim() }),
      }
    }
    case 'mcp-call':
      return { kind: 'mcp-call', server: action.server.trim(), tool: action.tool.trim(), args: parsedObject(action.args) ?? {} }
    case 'keep': return action.raw
  }
}

/**
 * Property names a JSON Schema requires.
 * @param schema - JSON Schema object or other JSON value.
 * @returns string entries of `schema.required`, or an empty list when absent or malformed.
 */
export function requiredOf(schema: JsonValue): readonly string[] {
  if (!isRecord(schema) || !Array.isArray(schema['required'])) return []
  return schema['required'].filter((name): name is string => typeof name === 'string')
}

/**
 * Find the operation an app step uses.
 * @param action - step.
 * @param connections - connected accounts.
 * @returns the connection and operation, each undefined when it is not there.
 */
export function operationOf(
  action: { readonly connection: string; readonly operation: string },
  connections: readonly AutomationConnection[],
): { readonly connection: AutomationConnection | undefined; readonly operation: ConnectionOperation | undefined } {
  const connection = connections.find(candidate => candidate.id === action.connection)
  return { connection, operation: connection?.operations.find(candidate => candidate.id === action.operation) }
}

/**
 * Read the source group of a reply draft trigger.
 * @param form - the current trigger.
 * @returns the selected stable group id, empty while unselected, or undefined for an ordinary rule.
 */
export function replyGroupOf(form: TriggerForm): string | undefined {
  return form.type === 'chat' && form.channel.startsWith(REPLY_DRAFT_CHANNEL)
    ? form.channel.slice(REPLY_DRAFT_CHANNEL.length) : undefined
}

/** One thing a form still needs. */
export interface Problem {
  readonly key: CustomizeKey
  readonly params?: Readonly<Record<string, string>>
}

/**
 * What still has to be filled in before a rule can be saved.
 * @param form - editor state.
 * @param connections - connected accounts.
 * @param groups - groups visible to the current member.
 * @returns the missing things; empty when the rule can be saved.
 */
export function problemsOf(
  form: RuleForm, connections: readonly AutomationConnection[], groups: readonly ReplyGroup[] = [],
): readonly Problem[] {
  const out: Problem[] = []
  const need = (key: CustomizeKey, params?: Problem['params']): void => {
    out.push(params === undefined ? { key } : { key, params })
  }
  if (form.title.trim() === '') need('au.miss.name')
  const trigger = form.trigger
  const replyGroup = replyGroupOf(trigger)
  if (replyGroup !== undefined) {
    const group = groups.find(candidate => candidate.id === replyGroup)
    const step = form.actions[0]
    if (group === undefined || replyGroup.trim() === '') need('au.miss.replyGroup')
    else if (form.actions.length !== 1 || step?.kind !== 'ask-resident' || !group.members.includes(step.agent)) need('au.miss.replyAgent')
  }
  if (triggerSpecOf(trigger) === undefined) {
    if (trigger.type === 'integration') need(trigger.connection === '' ? 'au.miss.connection' : 'au.miss.change')
    else need(trigger.type === 'webhook' ? 'au.miss.hook' : 'au.miss.schedule')
  } else if (trigger.type === 'integration' && !connections.some(candidate => candidate.id === trigger.connection)) {
    need('au.miss.connection')
  }
  if (!form.conditionsKept && form.conditions.some(row => row.field.trim() === '' || row.value.trim() === '')) need('au.miss.condition')
  if (form.actions.length === 0) need('au.miss.step')
  for (const action of form.actions) {
    switch (action.kind) {
      case 'ask-resident':
        if (action.agent === '') need('au.miss.agent')
        if (action.raw?.['budgetCap'] !== undefined && (!Number.isSafeInteger(action.raw['budgetCap']) || Number(action.raw['budgetCap']) < 1)) need('au.budget')
        if (action.instruction.trim() === '') need('au.miss.instruction')
        break
      case 'notify':
        if (action.text.trim() === '') need('au.miss.instruction')
        break
      case 'app-call': {
        const { connection, operation } = operationOf(action, connections)
        if (connection === undefined) need('au.miss.connection')
        else if (operation === undefined) need('au.miss.operation')
        else {
          for (const field of requiredOf(operation.input)) {
            const value = action.input[field]
            if (value === undefined || value === '') need('au.miss.input', { field })
          }
        }
        break
      }
      case 'http':
        if (!/^https?:\/\/.+/i.test(action.url.trim())) need('au.miss.url')
        break
      case 'mcp-call':
        if (action.server.trim() === '' || action.tool.trim() === '' || parsedObject(action.args) === undefined) need('au.miss.tool')
        break
      case 'keep': break
    }
  }
  return out.filter((problem, index) => out.findIndex(other => other.key === problem.key && other.params?.['field'] === problem.params?.['field']) === index)
}

/**
 * The steps that reach outside Orsus or change something, which the member approves when saving.
 * @param actions - steps.
 * @param connections - connected accounts.
 * @returns those steps; an app operation that only reads is not one of them.
 */
export function outsideActions(actions: readonly ActionForm[], connections: readonly AutomationConnection[]): readonly ActionForm[] {
  return actions.filter((action) => {
    if (action.kind === 'http' || action.kind === 'mcp-call') return true
    if (action.kind === 'keep') return action.raw['kind'] === 'a2a-call'
    return action.kind === 'app-call' && operationOf(action, connections).operation?.effect !== 'read'
  })
}

/**
 * Turn a filled form into the fields the Host stores. For an edit, a section the member did not change is left out,
 * so that stored details the editor cannot show survive.
 * @param form - filled form without {@link problemsOf}.
 * @param item - rule being edited; undefined for a new rule.
 * @param connections - connected accounts.
 * @returns the draft.
 */
export function draftOf(form: RuleForm, item: AutomationItem | undefined, connections: readonly AutomationConnection[]): AutomationDraft {
  const before = item === undefined ? undefined : formOf(item)
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
  const triggerKept = before !== undefined && same(before.trigger, form.trigger)
  const actionsKept = before !== undefined && same(before.actions, form.actions)
  const conditionsKept = form.conditionsKept
    || (before !== undefined && same(before.conditions, form.conditions) && before.trigger.type === form.trigger.type)
    || (before === undefined && form.conditions.length === 0)
  const specs = form.actions.map((action) => {
    const spec = actionSpecOf(action)
    return replyGroupOf(form.trigger) === undefined ? spec : { ...spec, autonomyCap: spec['autonomyCap'] === 0 ? 0 : 1 }
  })
  const asked = form.actions.find(action => action.kind === 'ask-resident')
  const told = form.actions.find(action => action.kind === 'notify')
  const instruction = asked?.instruction.trim() ?? told?.text.trim() ?? ''
  const spec = triggerSpecOf(form.trigger)
  return {
    kind: form.trigger.type === 'schedule' ? 'schedule' : 'automation',
    title: form.title.trim(),
    cadence: triggerKept && item !== undefined ? item.cadence : cadenceOf(form.trigger),
    overlap: form.overlap,
    notify: form.notify,
    ...(form.project === '' ? {} : { project: form.project }),
    ...(actionsKept ? {} : {
      actions: specs,
      ...(asked === undefined ? {} : { owner: asked.agent }),
      ...(instruction === '' ? {} : { instruction }),
    }),
    ...(triggerKept || spec === undefined ? {} : { triggerSpec: spec }),
    ...(conditionsKept ? {} : { conditions: conditionsOf(form.conditions, form.trigger.type) }),
    approveExternal: outsideActions(form.actions, connections).length > 0,
  }
}

/** What the word builders need to name things. */
export interface Names {
  readonly t: CustomizeT
  readonly connections: readonly AutomationConnection[]
  readonly agents: readonly { readonly id: string; readonly name: string; readonly avatar?: string | undefined }[]
  readonly groups?: readonly ReplyGroup[] | undefined
}

/**
 * A cron expression in words for the common rhythms; any other expression is shown as it is.
 * @param cron - five-field expression.
 * @param t - copy.
 * @returns a short phrase.
 */
function cronWords(cron: string, t: CustomizeT): string {
  const [minute = '', hour = '', day = '', month = '', weekday = '', ...rest] = cron.trim().split(/\s+/)
  const other = t('au.w.cron', { cron })
  if (rest.length > 0 || month !== '*') return other
  const every = /^\*\/(\d+)$/
  const minutes = every.exec(minute)
  if (minutes !== null && hour === '*' && day === '*' && weekday === '*') return t('au.w.interval', { n: minutes[1] ?? '' })
  if (!/^\d{1,2}$/.test(minute)) return other
  const hours = every.exec(hour)
  if (hours !== null && minute === '0' && day === '*' && weekday === '*') return t('au.w.hours', { n: hours[1] ?? '' })
  if (!/^\d{1,2}$/.test(hour)) return other
  const time = `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`
  if (/^\d{1,2}$/.test(day) && weekday === '*') return t('au.w.monthly', { day, time })
  if (day !== '*') return other
  if (weekday === '*') return t('au.w.daily', { time })
  if (weekday === '1-5') return t('au.w.workdays', { time })
  const days = weekday.split(',').flatMap((value) => {
    const key = /^[0-7]$/.test(value) ? WEEKDAY_WORDS[Number(value) % 7] : undefined
    return key === undefined ? [] : [t(key)]
  })
  return days.length === weekday.split(',').length ? t('au.w.weekly', { days: days.join(t('au.w.list')), time }) : other
}

/**
 * When a rule starts, in words.
 * @param form - When section.
 * @param names - copy and names.
 * @returns a short phrase.
 */
export function triggerWords(form: TriggerForm, names: Names): string {
  const { t, connections } = names
  switch (form.type) {
    case 'schedule': {
      if (form.frequency === 'interval') return form.minutes === '1' ? t('au.w.everyMinute') : t('au.w.interval', { n: form.minutes })
      if (form.frequency === 'cron') return cronWords(form.cron, t)
      if (form.frequency === 'daily') return t('au.w.daily', { time: form.time })
      const days = [...form.days].toSorted((a, b) => a - b).flatMap((day) => {
        const key = WEEKDAY_WORDS[day]
        return key === undefined ? [] : [t(key)]
      })
      return t('au.w.weekly', { days: days.join(t('au.w.list')), time: form.time })
    }
    case 'integration': {
      const connection = connections.find(candidate => candidate.id === form.connection)
      const change = connection?.triggers.find(candidate => candidate.id === form.trigger)
      if (connection === undefined) return t('au.starts.integration')
      return t('au.w.changeIn', { connection: connection.label, change: change === undefined ? form.trigger : localText(change.title) })
    }
    case 'chat': {
      const groupId = replyGroupOf(form)
      if (groupId !== undefined) {
        if (groupId === '') return t('au.w.message')
        const groupName = names.groups?.find(candidate => candidate.id === groupId)?.name || t('au.miss.replyGroup')
        return t('au.w.messageIn', { channel: groupName })
      }
      return form.channel === '' ? t('au.w.message') : t('au.w.messageIn', { channel: form.channel })
    }
    case 'webhook': return t('au.w.webhook', { hook: form.hook })
    case 'record': return t(`au.event.${form.event}`)
    case 'other': return str(form.raw?.['kind'], t('au.starts.other'))
  }
}

/**
 * One step in words.
 * @param action - step.
 * @param names - copy and names.
 * @returns a short phrase.
 */
export function actionWords(action: ActionForm, names: Names): string {
  const { t, connections, agents } = names
  switch (action.kind) {
    case 'ask-resident': {
      const agent = agents.find(candidate => candidate.id === action.agent)?.name
        ?? t(action.agent === '' ? 'au.w.unset' : 'au.w.unavailableAgent')
      return t('au.w.ask', { agent })
    }
    case 'notify': return t('au.w.notify')
    case 'app-call': {
      const { connection, operation } = operationOf(action, connections)
      return t('au.w.app', {
        connection: connection?.label ?? t('au.w.unset'),
        operation: operation === undefined ? (action.operation === '' ? t('au.w.unset') : action.operation) : localText(operation.title),
      })
    }
    case 'http': return t('au.w.http', { url: action.url === '' ? t('au.w.unset') : action.url })
    case 'mcp-call': return t('au.w.mcp', { server: action.server, tool: action.tool })
    case 'keep': return t('au.w.keep', { kind: str(action.raw['kind']) })
  }
}

/**
 * Start a phrase that stands on its own line with a capital.
 * @param phrase - words that may also continue a sentence.
 * @returns the same words with the first letter in capitals.
 */
export function sentenceStart(phrase: string): string {
  return phrase.charAt(0).toLocaleUpperCase() + phrase.slice(1)
}

/**
 * The conditions in words.
 * @param form - editor state.
 * @param names - copy and names.
 * @returns the phrase, or an empty string without conditions.
 */
export function conditionWords(form: RuleForm, names: Names): string {
  const { t, connections } = names
  if (form.conditions.length === 0) return ''
  const change = connections.find(candidate => candidate.id === form.trigger.connection)
    ?.triggers.find(candidate => candidate.id === form.trigger.trigger)
  const parts = form.conditions.map((row) => {
    const field = change?.fields[row.field]
    return `${field === undefined ? row.field : localText(field)} ${t(`au.op.${row.op}`)} “${row.value}”`
  })
  return t('au.w.only', { conditions: parts.join(t('au.w.and')) })
}

/** Display order of the list. */
export type ListOrder = 'created' | 'name' | 'name-desc' | 'last' | 'runs'

/** Grouping of the list. */
export type ListGroup = 'team' | 'none' | 'owner' | 'starts' | 'state'

/** Result of a rule's latest run as the list filters it. */
export type LastResult = 'ok' | 'failed' | 'never'

/** The five filters. */
export const FILTERS = ['team', 'owner', 'starts', 'last', 'runs'] as const

/** One filter. */
export type FilterName = typeof FILTERS[number]

/** Chosen value of each active filter. An empty team means no team. */
export type Filters = Readonly<Partial<Record<FilterName, string>>>

/** Facts of one rule that the list filters, orders, and groups by. */
export interface RuleFactsView {
  readonly team: string
  readonly owner: string
  readonly starts: TriggerType
  readonly last: { readonly at: number; readonly outcome: string } | undefined
  readonly runs30d: number
}

/** The window "runs in the last 30 days" counts, in milliseconds. */
export const MONTH_MS = 30 * 24 * 60 * 60 * 1000

/**
 * The facts of one rule.
 * @param item - rule.
 * @param now - current time.
 * @returns the facts; the Host's counters win over the kept history.
 */
export function factsOf(item: AutomationItem, now: number): RuleFactsView {
  const newest = item.history.reduce<AutomationItem['history'][number] | undefined>(
    (found, run) => found === undefined || run.at > found.at ? run : found, undefined,
  )
  return {
    team: item.team ?? '',
    owner: item.owner,
    starts: triggerFormOf(item.triggerSpec, item.cadence).type,
    last: item.lastRun ?? (newest === undefined ? undefined : { at: newest.at, outcome: newest.outcome ?? (newest.status === 'ok' ? 'succeeded' : 'failed') }),
    runs30d: item.runs30d ?? item.history.filter(run => run.at >= now - MONTH_MS).length,
  }
}

/**
 * Map one rule's facts to the string bucket matched by a list filter.
 * @param facts - precomputed rule facts.
 * @param filter - filter dimension to evaluate.
 * @returns `'0'`/`'1-9'`/`'10+'` for `runs`, `'ok'`/`'failed'`/`'never'` for `last`, or the matching fact field.
 */
export function filterValueOf(facts: RuleFactsView, filter: FilterName): string {
  if (filter === 'team') return facts.team
  if (filter === 'owner') return facts.owner
  if (filter === 'starts') return facts.starts
  if (filter === 'runs') return facts.runs30d === 0 ? '0' : facts.runs30d < 10 ? '1-9' : '10+'
  if (facts.last === undefined) return 'never'
  return ['failed', 'partial', 'denied'].includes(facts.last.outcome) ? 'failed' : 'ok'
}

/**
 * Apply every active filter and the search text, then order.
 * @param items - rules of the current tab.
 * @param options - filters, order, text, and whether switched-off rules show.
 * @param now - current time.
 * @returns the rules to show.
 */
export function visibleRules(
  items: readonly AutomationItem[],
  options: { readonly filters: Filters; readonly order: ListOrder; readonly showOff: boolean; readonly query: string },
  now: number,
): readonly AutomationItem[] {
  const needle = options.query.trim().toLowerCase()
  const rows = items.filter((item) => {
    if (!options.showOff && !item.on) return false
    if (needle !== '' && !item.title.toLowerCase().includes(needle)) return false
    const facts = factsOf(item, now)
    return FILTERS.every(filter => options.filters[filter] === undefined || options.filters[filter] === filterValueOf(facts, filter))
  })
  switch (options.order) {
    case 'name': return rows.toSorted((a, b) => a.title.localeCompare(b.title))
    case 'name-desc': return rows.toSorted((a, b) => b.title.localeCompare(a.title))
    case 'last': return rows.toSorted((a, b) => (factsOf(b, now).last?.at ?? 0) - (factsOf(a, now).last?.at ?? 0))
    case 'runs': return rows.toSorted((a, b) => factsOf(b, now).runs30d - factsOf(a, now).runs30d)
    case 'created': return rows.toSorted((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
  }
}

/**
 * Collect non-empty form fields keyed by slot (`days`, `time`, `connection`, `trigger`, `channel`, `hook`,
 * `agent:<step>`, `operation:<step>`, `input:<step>:<field>`).
 * @param form - rule editor form state.
 * @returns map from slot key to non-empty string value, with non-string app inputs JSON-encoded.
 */
export function fieldValues(form: RuleForm): ReadonlyMap<string, string> {
  const out = new Map<string, string>()
  const put = (key: string, value: string): void => { if (value !== '') out.set(key, value) }
  const trigger = form.trigger
  if (trigger.type === 'schedule') {
    if (trigger.frequency === 'weekly') put('days', [...trigger.days].toSorted((a, b) => a - b).join(','))
    if (trigger.frequency === 'daily' || trigger.frequency === 'weekly') put('time', trigger.time)
    if (trigger.frequency === 'interval') put('time', trigger.minutes)
    if (trigger.frequency === 'cron') put('time', trigger.cron)
  }
  if (trigger.type === 'integration') { put('connection', trigger.connection); put('trigger', trigger.trigger) }
  if (trigger.type === 'chat') put('channel', trigger.channel)
  if (trigger.type === 'webhook') put('hook', trigger.hook)
  form.actions.forEach((action, at) => {
    if (action.kind === 'ask-resident') put(`agent:${at}`, action.agent)
    if (action.kind === 'app-call') {
      put(`operation:${at}`, action.operation)
      for (const [field, value] of Object.entries(action.input)) put(`input:${at}:${field}`, typeof value === 'string' ? value : JSON.stringify(value))
    }
  })
  return out
}

/**
 * Drop every id an agent named that does not exist, so that it is left open for the member.
 * @param form - drafted rule.
 * @param connections - connected accounts.
 * @param agents - agents.
 * @returns the rule with unknown connections, changes, operations, and agents emptied.
 */
export function withoutUnknown(
  form: RuleForm, connections: readonly AutomationConnection[], agents: readonly { readonly id: string }[],
): RuleForm {
  const connection = connections.find(candidate => candidate.id === form.trigger.connection)
  return {
    ...form,
    trigger: {
      ...form.trigger,
      connection: connection?.id ?? '',
      trigger: connection?.triggers.some(change => change.id === form.trigger.trigger) === true ? form.trigger.trigger : '',
    },
    actions: form.actions.map((action) => {
      if (action.kind === 'ask-resident') return { ...action, agent: agents.some(agent => agent.id === action.agent) ? action.agent : '' }
      if (action.kind !== 'app-call') return action
      const found = operationOf(action, connections)
      if (found.connection === undefined) return { ...action, connection: '', operation: '', input: {} }
      return found.operation === undefined ? { ...action, operation: '', input: {} } : action
    }),
  }
}
