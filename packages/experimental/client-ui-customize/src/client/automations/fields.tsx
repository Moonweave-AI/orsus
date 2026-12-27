/** The editable parts of a rule: its trigger, its conditions, one step, and the exact content a member approves. */
import type { ReactNode } from 'react'
import { Plug, Plus, X } from 'lucide-react'
import { Button, Dialog, IconButton, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { escapeBidiControls } from '../app-views/fields.ts'
import { REPLY_DRAFT_CHANNEL } from '@moonweaveai/orsus-experimental-automations/types'
import type { AutomationItem, Outcome, ReplyGroup } from '../controller.ts'
import type { CustomizeKey, CustomizeT } from '../locales.ts'
import { localText, type AppsModel, type LocalPair } from './apps.ts'
import { HookSecret } from './HookSecret.tsx'
import { SchemaForm } from './SchemaForm.tsx'
import {
  ACTION_CHOICES, CONDITION_OPS, RECORD_EVENTS, WEEKDAY_KEYS, actionSpecOf, actionWords, blankAction, operationOf, outsideActions,
  replyGroupOf, sentenceStart,
  type ActionForm, type ActionKind, type ConditionRow, type Frequency, type Names, type RuleForm, type TriggerForm, type TriggerType,
} from './model.ts'
import css from '../Automations.module.css'

const { Chip, PersonPicker, Segmented, SelectMenu } = kit

/** Weekday order of the chips, Monday first. */
const WEEK = [1, 2, 3, 4, 5, 6, 0]

interface AgentChoice {
  readonly id: string
  readonly name: string
  readonly avatar?: string | undefined
}

/** Where the member goes to connect an app. */
export function openPlugins(): void {
  window.location.hash = '#/plugins'
}

/** Address of this Orsus as the browser sees it. */
export function originUrl(): string {
  return window.location.origin === 'null' ? '' : window.location.origin
}

/** A labelled property row. */
export function Row({ label, children }: { readonly label: string; readonly children: ReactNode }): ReactNode {
  return (
    <div className={css.field}>
      <span className={css.fieldName}>{label}</span>
      <div className={css.fieldBody}>{children}</div>
    </div>
  )
}

/** The fields of the trigger. */
export function When({ t, form, item, apps, groups = [], disabled, onChange, onHookSecret }: {
  readonly t: CustomizeT
  readonly form: TriggerForm
  readonly groups?: readonly ReplyGroup[] | undefined
  readonly item: AutomationItem | undefined
  readonly apps: AppsModel
  readonly disabled: boolean
  readonly onChange: (patch: Partial<TriggerForm>) => void
  /** Create or replace the secret of this Space's webhooks. */
  readonly onHookSecret: (renew: boolean) => Promise<Outcome>
}): ReactNode {
  const replyGroup = replyGroupOf(form)
  if (replyGroup !== undefined) {
    return (
      <Row label={t('au.replyGroup')}>
        <SelectMenu<string> ariaLabel={t('au.replyGroup')} disabled={disabled || groups.length === 0} value={replyGroup}
          options={[{ id: '', label: t('au.miss.replyGroup') }, ...groups.map(group => ({ id: group.id, label: group.name || t('au.miss.replyGroup') }))]}
          onChange={(id) => { onChange({ channel: REPLY_DRAFT_CHANNEL + id }) }} />
        <p className={css.note}>{t('au.replyHint')}</p>
      </Row>
    )
  }
  // A stored rule stays a schedule or an event rule: the Host keeps the two apart.
  const types: readonly TriggerType[] = item === undefined
    ? ['schedule', 'integration', 'chat', 'webhook', 'record']
    : item.kind === 'schedule' ? ['schedule'] : ['integration', 'chat', 'webhook', 'record']
  const offered = types.includes(form.type) ? types : [...types, form.type]
  const connections = apps.connections.filter(connection => connection.triggers.length > 0)
  const connection = apps.connections.find(candidate => candidate.id === form.connection)
  const endpoint = `${originUrl()}/api/automations/webhooks/${form.hook.trim() === '' ? 'hook' : form.hook.trim()}`
  return (
    <>
      <Row label={t('au.triggerType')}>
        <SelectMenu<TriggerType> ariaLabel={t('au.triggerType')} disabled={disabled} value={form.type}
          options={offered.map(type => ({ id: type, label: t(`au.starts.${type}`) }))} onChange={(type) => { onChange({ type }) }} />
      </Row>
      {form.type === 'schedule' && (
        <>
          <Row label={t('au.freq')}>
            <Segmented<Frequency> aria-label={t('au.freq')} value={form.frequency} onChange={(frequency) => { if (!disabled) onChange({ frequency }) }}
              items={(['daily', 'weekly', 'interval', 'cron'] as const).map(id => ({ id, label: t(`au.freq.${id}`) }))} />
          </Row>
          {form.frequency === 'weekly' && (
            <Row label={t('au.days')}>
              <div className={css.chips} role="group" aria-label={t('au.days')}>
                {WEEK.map((day) => {
                  const key = WEEKDAY_KEYS[day]
                  return key === undefined ? null : (
                    <Chip key={day} on={form.days.includes(day)} onClick={() => {
                      if (disabled) return
                      onChange({ days: form.days.includes(day) ? form.days.filter(other => other !== day) : [...form.days, day] })
                    }}>{t(key)}</Chip>
                  )
                })}
              </div>
            </Row>
          )}
          {(form.frequency === 'daily' || form.frequency === 'weekly') && (
            <Row label={t('au.time')}>
              <input type="time" className={css.input} data-size="short" aria-label={t('au.time')} disabled={disabled} value={form.time} onChange={(event) => { onChange({ time: event.target.value }) }} />
            </Row>
          )}
          {form.frequency === 'interval' && (
            <Row label={t('au.minutes')}>
              <input type="number" min={1} className={css.input} data-size="short" aria-label={t('au.minutes')} disabled={disabled} value={form.minutes} onChange={(event) => { onChange({ minutes: event.target.value }) }} />
            </Row>
          )}
          {form.frequency === 'cron' && (
            <Row label={t('au.cron')}>
              <input className={css.input} aria-label={t('au.cron')} disabled={disabled} value={form.cron} onChange={(event) => { onChange({ cron: event.target.value }) }} />
            </Row>
          )}
        </>
      )}
      {form.type === 'integration' && (
        apps.status === 'loading' ? <div className={css.skLine} role="status" aria-label={t('au.appsLoading')} />
          : apps.status !== 'ready' ? <p className={css.note}>{t('au.appsUnavailable')}</p>
            : (
              <>
                {connection === undefined && connections.length === 0 ? (
                  <div className={css.notice} data-v="info">
                    <span className={css.grow}>{t('au.needsConnection')}</span>
                    <Button variant="secondary" size="sm" icon={<Plug size={14} />} onClick={openPlugins}>{t('au.connectApp')}</Button>
                  </div>
                ) : (
                  <Row label={t('au.connection')}>
                    <SelectMenu ariaLabel={t('au.connection')} disabled={disabled} placeholder={t('au.chooseConnection')} value={form.connection}
                      options={connections.map(candidate => ({ id: candidate.id, label: candidate.label, sub: candidate.appName }))}
                      onChange={(id) => { onChange({ connection: id, trigger: connections.find(candidate => candidate.id === id)?.triggers.some(change => change.id === form.trigger) === true ? form.trigger : '' }) }} />
                  </Row>
                )}
                {connection !== undefined && (
                  <Row label={t('au.change')}>
                    <SelectMenu ariaLabel={t('au.change')} disabled={disabled} placeholder={t('au.chooseChange')} value={form.trigger}
                      options={connection.triggers.map(change => ({ id: change.id, label: localText(change.title) }))}
                      onChange={(trigger) => { onChange({ trigger }) }} />
                  </Row>
                )}
              </>
            )
      )}
      {form.type === 'chat' && (
        <Row label={t('au.channel')}>
          <input className={css.input} aria-label={t('au.channel')} disabled={disabled} value={form.channel} onChange={(event) => { onChange({ channel: event.target.value }) }} />
          <p className={css.note}>{t('au.channelHint')}</p>
        </Row>
      )}
      {form.type === 'webhook' && (
        <>
          <Row label={t('au.hook')}>
            <input className={css.input} aria-label={t('au.hook')} disabled={disabled} value={form.hook} onChange={(event) => { onChange({ hook: event.target.value }) }} />
          </Row>
          <HookSecret t={t} address={endpoint} hint={t('au.hook.hint')} disabled={disabled} onCreate={onHookSecret} />
        </>
      )}
      {form.type === 'record' && (
        <Row label={t('au.recordEvent')}>
          <SelectMenu<typeof RECORD_EVENTS[number]> ariaLabel={t('au.recordEvent')} disabled={disabled} value={form.event}
            options={RECORD_EVENTS.map(event => ({ id: event, label: t(`au.event.${event}`) }))} onChange={(event) => { onChange({ event }) }} />
        </Row>
      )}
      {form.type === 'other' && <p className={css.note}>{t('au.otherTrigger', { kind: typeof form.raw?.['kind'] === 'string' ? form.raw['kind'] : '' })}</p>}
    </>
  )
}

/** The values conditions can test: the change's event values, or the record fields of a workspace event. */
function conditionFields(
  t: CustomizeT, form: TriggerForm, events: Readonly<Record<string, LocalPair>>,
): readonly { id: string; label: string }[] | undefined {
  if (form.type === 'integration') return Object.entries(events).map(([id, title]) => ({ id, label: localText(title) }))
  if (form.type === 'record') {
    return [['$title', 'au.field.title'], ['$status', 'au.field.status'], ['$assignee', 'au.field.assignee']].map(
      ([id, key]) => ({ id: id as string, label: t(key as CustomizeKey) }),
    )
  }
  return form.type === 'chat' ? [{ id: 'text', label: t('au.field.text') }] : undefined
}

/** The condition rows. */
export function OnlyIf({ t, form, events, disabled, onChange }: {
  readonly t: CustomizeT
  readonly form: RuleForm
  readonly events: Readonly<Record<string, LocalPair>>
  readonly disabled: boolean
  readonly onChange: (patch: Partial<RuleForm>) => void
}): ReactNode {
  if (form.trigger.type === 'schedule') return null
  const fields = conditionFields(t, form.trigger, events)
  const set = (index: number, patch: Partial<ConditionRow>): void => {
    onChange({ conditions: form.conditions.map((row, at) => at === index ? { ...row, ...patch } : row) })
  }
  return (
    <>
      {form.conditionsKept ? (
        <div className={css.notice}>
          <span className={css.grow}>{t('au.conditionsKept')}</span>
          {!disabled && <Button variant="secondary" size="sm" onClick={() => { onChange({ conditionsKept: false, conditions: [] }) }}>{t('au.replaceConditions')}</Button>}
        </div>
      ) : (
        <>
          {form.conditions.length === 0 && <p className={css.note}>{t('au.noConditions')}</p>}
          {form.conditions.map((row, index) => (
            <div key={index} className={css.condition}>
              {fields === undefined ? (
                <input className={css.input} aria-label={t('au.field')} disabled={disabled} value={row.field} onChange={(event) => { set(index, { field: event.target.value }) }} />
              ) : (
                <SelectMenu ariaLabel={t('au.field')} disabled={disabled} value={row.field} options={[...fields]} onChange={(field) => { set(index, { field }) }} />
              )}
              <SelectMenu<ConditionRow['op']> ariaLabel={t('au.operator')} disabled={disabled} value={row.op}
                options={CONDITION_OPS.map(op => ({ id: op, label: t(`au.op.${op}`) }))} onChange={(op) => { set(index, { op }) }} />
              <input className={css.input} aria-label={t('au.value')} disabled={disabled} value={row.value} onChange={(event) => { set(index, { value: event.target.value }) }} />
              {!disabled && (
                <IconButton icon={X} label={t('au.removeCondition')} onClick={() => { onChange({ conditions: form.conditions.filter((_, at) => at !== index) }) }} />
              )}
            </div>
          ))}
          {!disabled && (
            <div>
              <Button variant="ghost" size="sm" icon={<Plus size={14} />} onClick={() => {
                onChange({ conditions: [...form.conditions, { field: fields?.[0]?.id ?? '', op: 'equals', value: '' }] })
              }}>{t('au.addCondition')}</Button>
            </div>
          )}
        </>
      )}
    </>
  )
}

/** The fields of one step. */
export function Step({ t, action, index, agents, apps, events, disabled, draftOnly, removable, onChange, onRemove }: {
  readonly t: CustomizeT
  readonly action: ActionForm
  readonly index: number
  readonly agents: readonly AgentChoice[]
  readonly apps: AppsModel
  readonly events: Readonly<Record<string, LocalPair>>
  readonly disabled: boolean
  readonly draftOnly?: boolean
  readonly removable: boolean
  readonly onChange: (next: ActionForm) => void
  readonly onRemove: () => void
}): ReactNode {
  let body: ReactNode = null
  if (action.kind === 'ask-resident') {
    const budget = actionSpecOf(action)['budgetCap']
    body = (
      <>
        <Row label={t('au.agent')}>
          {agents.length === 0 ? <p className={css.note}>{t('au.noAgents')}</p> : (
            <PersonPicker ariaLabel={t('au.agent')} value={action.agent === '' ? null : action.agent}
              people={agents.map(agent => ({ id: agent.id, name: agent.name, kind: 'agent' as const, ...(agent.avatar === undefined ? {} : { avatar: agent.avatar }) }))}
              onChange={(picked) => { if (picked !== null && !disabled) onChange({ ...action, agent: picked }) }} />
          )}
        </Row>
        <Row label={t('au.budget')}>
          <input type="number" min={1} className={css.input} data-size="short" aria-label={t('au.budget')} disabled={disabled}
            value={typeof budget === 'number' && budget !== 0 ? budget : ''}
            onChange={(event) => { onChange({ ...action, raw: { ...action.raw, budgetCap: Number(event.target.value) } }) }} />
        </Row>
        <Row label={t('au.instruction')}>
          <textarea className={css.area} rows={3} aria-label={t('au.instruction')} disabled={disabled} value={action.instruction} onChange={(event) => { onChange({ ...action, instruction: event.target.value }) }} />
        </Row>
        <Row label={t('au.page')}>
          <input className={css.input} aria-label={t('au.page')} placeholder={t('au.pageHint')} disabled={disabled} value={action.page ?? ''}
            onChange={(event) => { onChange({ ...action, page: event.target.value }) }} />
        </Row>
      </>
    )
  } else if (action.kind === 'notify') {
    body = (
      <Row label={t('au.message')}>
        <textarea className={css.area} rows={2} aria-label={t('au.message')} disabled={disabled} value={action.text} onChange={(event) => { onChange({ ...action, text: event.target.value }) }} />
      </Row>
    )
  } else if (action.kind === 'app-call') {
    const connections = apps.connections.filter(connection => connection.operations.length > 0)
    const { connection, operation } = operationOf(action, apps.connections)
    body = apps.status === 'loading' ? <div className={css.skLine} role="status" aria-label={t('au.appsLoading')} />
      : apps.status !== 'ready' ? <p className={css.note}>{t('au.appsUnavailable')}</p>
        : connections.length === 0 && connection === undefined ? (
          <div className={css.notice} data-v="info">
            <span className={css.grow}>{t('au.needsConnection')}</span>
            <Button variant="secondary" size="sm" icon={<Plug size={14} />} onClick={openPlugins}>{t('au.connectApp')}</Button>
          </div>
        ) : (
          <>
            <Row label={t('au.connection')}>
              <SelectMenu ariaLabel={t('au.connection')} disabled={disabled} placeholder={t('au.chooseConnection')} value={action.connection}
                options={connections.map(candidate => ({ id: candidate.id, label: candidate.label, sub: candidate.appName }))}
                onChange={(id) => { onChange({ kind: 'app-call', connection: id, operation: '', input: {} }) }} />
            </Row>
            {connection !== undefined && (
              <Row label={t('au.operation')}>
                <SelectMenu ariaLabel={t('au.operation')} disabled={disabled} searchable placeholder={t('au.chooseOperation')} value={action.operation}
                  options={connection.operations.map(candidate => ({ id: candidate.id, label: localText(candidate.title) }))}
                  onChange={(id) => { onChange({ ...action, operation: id, input: {} }) }} />
              </Row>
            )}
            {operation !== undefined && (
              <SchemaForm t={t} schema={operation.input} value={action.input} events={events} disabled={disabled}
                onChange={(input) => { onChange({ ...action, input }) }} />
            )}
          </>
        )
  } else if (action.kind === 'http') {
    body = (
      <>
        <Row label={t('au.method')}>
          <SelectMenu ariaLabel={t('au.method')} disabled={disabled} value={action.method} options={['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map(id => ({ id, label: id }))} onChange={(method) => { onChange({ ...action, method }) }} />
        </Row>
        <Row label={t('au.url')}>
          <input className={css.input} aria-label={t('au.url')} disabled={disabled} value={action.url} onChange={(event) => { onChange({ ...action, url: event.target.value }) }} />
        </Row>
        <Row label={t('au.body')}>
          <textarea className={css.area} rows={3} aria-label={t('au.body')} disabled={disabled} value={action.body} onChange={(event) => { onChange({ ...action, body: event.target.value }) }} />
        </Row>
      </>
    )
  } else if (action.kind === 'mcp-call') {
    body = (
      <>
        <Row label={t('au.server')}>
          <input className={css.input} aria-label={t('au.server')} disabled={disabled} value={action.server} onChange={(event) => { onChange({ ...action, server: event.target.value }) }} />
        </Row>
        <Row label={t('au.tool')}>
          <input className={css.input} aria-label={t('au.tool')} disabled={disabled} value={action.tool} onChange={(event) => { onChange({ ...action, tool: event.target.value }) }} />
        </Row>
        <Row label={t('au.args')}>
          <textarea className={css.area} rows={3} aria-label={t('au.args')} disabled={disabled} value={action.args} onChange={(event) => { onChange({ ...action, args: event.target.value }) }} />
        </Row>
      </>
    )
  }
  return (
    <div className={css.step} role="group" aria-label={t('au.step', { n: index + 1 })}>
      <div className={css.inline}>
        {action.kind === 'keep' ? <span className={css.grow}>{t('au.act.keep', { kind: typeof action.raw['kind'] === 'string' ? action.raw['kind'] : '' })}</span> : (
          <>
            <SelectMenu<ActionKind> ariaLabel={t('au.action')} disabled={disabled || draftOnly === true} value={action.kind}
              options={ACTION_CHOICES.map(kind => ({ id: kind, label: t(`au.act.${kind}`) }))}
              onChange={(kind) => { if (kind !== action.kind) onChange(blankAction(kind, agents[0]?.id ?? '')) }} />
            <span className={css.grow} />
          </>
        )}
        {removable && !disabled && <IconButton icon={X} label={t('au.removeStep', { n: index + 1 })} onClick={onRemove} />}
      </div>
      {body}
    </div>
  )
}

/** Dialog in which a member approves the outside steps of rules. */
export function ApprovalDialog({ t, confirmLabel, onCancel, onConfirm, children }: {
  readonly t: CustomizeT
  readonly confirmLabel: string
  readonly onCancel: () => void
  readonly onConfirm: () => void
  readonly children: ReactNode
}): ReactNode {
  return (
    <Dialog
      soft
      title={t('au.approveTitle')}
      size="md"
      closeLabel={t('close')}
      onClose={onCancel}
      footer={(
        <>
          <Button variant="ghost" onClick={onCancel}>{t('cancel')}</Button>
          <Button variant="primary" onClick={onConfirm}>{confirmLabel}</Button>
        </>
      )}
    >
      {children}
    </Dialog>
  )
}

/** Exact content of the steps a member approves. */
export function ApprovalList({ form, names }: { readonly form: RuleForm; readonly names: Names }): ReactNode {
  return (
    <ul className={css.approval}>
      {outsideActions(form.actions, names.connections).map((action, index) => {
        const { kind: _kind, connection: _connection, operation: _operation, input, ...rest } = actionSpecOf(action)
        const content = action.kind === 'app-call' ? action.input : { ...rest, ...(input === undefined ? {} : { input }) }
        return (
          <li key={index}>
            <span className={css.strong}>{escapeBidiControls(sentenceStart(actionWords(action, names)))}</span>
            <pre className={css.pre}>{escapeBidiControls(Object.entries(content).map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`).join('\n'))}</pre>
          </li>
        )
      })}
    </ul>
  )
}
