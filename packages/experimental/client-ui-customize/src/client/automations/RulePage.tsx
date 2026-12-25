/**
 * One page for a draft, an edit, and a running rule: the steps as a quiet vertical flow, runs below, and figures beside them.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { TriangleAlert, ListFilter, Play, Plus, Sparkles, Zap } from 'lucide-react'
import { Button, Figure, IconTile, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { AutomationDraft, AutomationItem, CustomizeModel, Outcome } from '../controller.ts'
import { DetailBackRow } from '../DetailBackRow.tsx'
import type { CustomizeKey, CustomizeT } from '../locales.ts'
import { localText, type AppsModel } from './apps.ts'
import type { Draft } from './Create.tsx'
import { ApprovalDialog, ApprovalList, OnlyIf, Row, Step, When } from './fields.tsx'
import { RunHistory } from './History.tsx'
import {
  ACTION_CHOICES, WEEKDAY_WORDS, actionWords, blankAction, conditionWords, draftOf, factsOf, fieldValues, mergeForm, operationOf,
  outsideActions, problemsOf, triggerWords, withoutUnknown, type ActionForm, type Names, type RuleForm,
} from './model.ts'
import type { ProposalContext, Proposer } from './proposal.ts'
import { FlowPreview, Spans, markOf, toneOf } from './summary.tsx'
import { RuleMenu, Who, type RowCommands } from './Table.tsx'
import css from '../Automations.module.css'

const { Chip, Disclosure, I, Menu, SelectMenu, Switch } = kit

type Filling = 'idle' | 'working' | 'done' | 'failed'

/** Props of {@link RulePage}. */
export interface RulePageProps {
  readonly t: CustomizeT
  /** State the page starts from. */
  readonly initial: RuleForm
  /** Stored rule; undefined for a draft. */
  readonly item?: AutomationItem | undefined
  readonly draft?: Draft | undefined
  readonly model: CustomizeModel
  readonly apps: AppsModel
  readonly propose?: Proposer | undefined
  readonly hasModel: boolean | undefined
  readonly openSession?: ((sessionId: string) => void) | undefined
  readonly sessionTitle?: ((sessionId: string) => string | undefined) | undefined
  readonly commands: RowCommands
  readonly onSave: (draft: AutomationDraft) => Promise<Outcome>
  /** Check the rule as it stands on the page; nothing is stored. */
  readonly onDryRun: (draft: AutomationDraft, data: Record<string, string>) => Promise<Outcome>
  /** Create or replace the secret of this Space's webhooks. */
  readonly onHookSecret: (renew: boolean) => Promise<Outcome>
  /** Switch a stored rule on after it was saved. */
  readonly onTurnOn: (item: AutomationItem) => void
  readonly onBack: () => void
}

/** The sentence of a dry run's answer. */
function dryWords(t: CustomizeT, value: unknown): string {
  const result = (typeof value === 'object' && value !== null ? value : {}) as {
    readonly conditionsPassed?: unknown
    readonly wouldRun?: unknown
    readonly needsApproval?: unknown
    readonly refused?: unknown
  }
  if (typeof result.refused === 'string') return t('au.dry.refused', { reason: result.refused })
  const steps = Array.isArray(result.wouldRun) ? result.wouldRun.filter((step): step is string => typeof step === 'string') : []
  const said = result.conditionsPassed === false || steps.length === 0
    ? t('au.dry.skip')
    : t('au.dry.run', { steps: steps.map(step => t(`au.act.${step}` as CustomizeKey)).join(t('au.w.list')) })
  return result.needsApproval === true ? `${said} ${t('au.dry.approval')}` : said
}

/** A connector line and one step block. */
function Block({ label, icon, aside, children }: {
  readonly label: string
  readonly icon: typeof Zap
  readonly aside?: ReactNode | undefined
  readonly children: ReactNode
}): ReactNode {
  return (
    <section className={css.block} aria-label={label}>
      <div className={css.blockHead}>
        <I icon={icon} size={14} />
        <span className={css.grow}>{label}</span>
        {aside}
      </div>
      {children}
    </section>
  )
}

function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }): ReactNode {
  return (
    <div className={css.fact}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

/**
 * Show, edit, and act on one rule.
 * @param props - starting state, the stored rule, models, and callbacks.
 * @returns the page.
 */
export function RulePage({
  t, initial, item, draft, model, apps, propose, hasModel, openSession, sessionTitle, commands, onSave, onDryRun,
  onHookSecret, onTurnOn, onBack,
}: RulePageProps): ReactNode {
  const [form, setForm] = useState(initial)
  const [base, setBase] = useState(initial)
  // The stored rule can change while the page is open, for example by a rename from its menu.
  if (JSON.stringify(base) !== JSON.stringify(initial)) {
    setBase(initial)
    setForm(current => mergeForm(base, current, initial))
  }
  const [filled, setFilled] = useState<ReadonlyMap<string, string>>(draft?.filled ?? new Map())
  const [preview, setPreview] = useState(draft?.preview)
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState<'save' | 'try' | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [note, setNote] = useState<string>()
  const [approving, setApproving] = useState<{ readonly then: () => void } | null>(null)
  const [filling, setFilling] = useState<Filling>('idle')
  const [checking, setChecking] = useState<{ readonly busy: boolean; readonly text?: string | undefined }>({ busy: false })
  const running = useRef<AbortController | null>(null)

  const own = draft?.mode === 'own'
  const notYours = item?.authorizer !== undefined && model.selfId !== undefined && item.authorizer !== model.selfId
  const locked = model.viewer === true
    ? t('au.readOnly')
    : notYours
      ? t('au.notYours', { name: model.people?.find(person => person.id === item.authorizer)?.name ?? item.authorizer })
      : undefined
  const disabled = locked !== undefined
  const names: Names = { t, connections: apps.connections, agents: model.agents }
  const context: ProposalContext = { agents: model.agents, connections: apps.connections, projects: model.projects }
  const change = apps.connections.find(connection => connection.id === form.trigger.connection)
    ?.triggers.find(candidate => candidate.id === form.trigger.trigger)
  const events = form.trigger.type === 'integration' ? change?.fields ?? {} : {}
  const problems = problemsOf(form, apps.connections)
  const outside = outsideActions(form.actions, apps.connections)
  const changed = JSON.stringify(form) !== JSON.stringify(initial)
  const complete = !disabled && model.online && problems.length === 0 && busy === null
  const agentName = model.agents.find(
    agent => form.actions.some(action => action.kind === 'ask-resident' && action.agent === agent.id),
  )?.name ?? model.agents[0]?.name ?? ''

  const fill = (): void => {
    if (propose === undefined || hasModel === false) return
    running.current?.abort()
    const controller = new AbortController()
    running.current = controller
    setFilling('working')
    const ask = [form.title, ...form.actions.flatMap(action => action.kind === 'ask-resident' ? [action.instruction] : [])].join('. ')
    void propose(ask, context, controller.signal).then((result) => {
      if (running.current !== controller) return
      running.current = null
      if (result.kind !== 'rule') { setFilling(result.kind === 'aborted' ? 'idle' : 'failed'); return }
      const next = withoutUnknown(result.form, apps.connections, model.agents)
      setForm(current => ({ ...mergeForm(form, current, next), title: current.title }))
      setFilled(fieldValues(next))
      setPreview(result.preview)
      setFilling('done')
    })
  }
  useEffect(() => {
    if (draft?.mode === 'template') fill()
    return () => { running.current?.abort() }
  }, [])

  const marked = (key: string): boolean => filled.has(key) && filled.get(key) === fieldValues(form).get(key)
  const open = (id: string): void => { if (!disabled) setOpened(current => new Set([...current, id])) }
  const editing = (id: string): boolean => !disabled && (own || opened.has(id))

  const value = (step: string, key: string, text: string, label: CustomizeKey): ReactNode => {
    const shown = text === '' ? t('au.w.unset') : text
    return (
      <button
        type="button"
        className={css.value}
        data-filled={marked(key) || undefined}
        data-open={text === '' || undefined}
        disabled={disabled}
        aria-label={marked(key) ? t('au.filled', { value: shown }) : `${t('au.change.value', { step: t(label) })}: ${shown}`}
        onClick={() => { open(step) }}
      >
        {marked(key) && <Sparkles size={12} aria-hidden="true" />}
        {shown}
      </button>
    )
  }

  const store = (on: boolean | undefined, approve: boolean): Promise<Outcome> => {
    const next = draftOf(form, item, apps.connections)
    return onSave({ ...next, approveExternal: approve && next.approveExternal === true, ...(on === undefined ? {} : { on }) })
  }
  const fail = (outcome: Outcome): void => { if (!outcome.ok) setFailure(t(outcome.key)) }
  const approved = (then: () => void): void => {
    if (outside.length > 0) setApproving({ then })
    else then()
  }
  const turnOn = (): void => {
    approved(() => {
      setBusy('save')
      setFailure(null)
      void store(item === undefined ? true : undefined, true).then((outcome) => {
        setBusy(null)
        fail(outcome)
        if (!outcome.ok) return
        if (item !== undefined) onTurnOn(item)
        onBack()
      })
    })
  }
  const save = (): void => {
    if (!complete || item === undefined || !changed) return
    const touched = JSON.stringify(initial.actions) !== JSON.stringify(form.actions)
      || JSON.stringify(initial.trigger) !== JSON.stringify(form.trigger)
      || JSON.stringify(initial.conditions) !== JSON.stringify(form.conditions)
    const go = (approve: boolean): void => {
      setBusy('save')
      setFailure(null)
      void store(undefined, approve).then((outcome) => { setBusy(null); fail(outcome); if (outcome.ok) onBack() })
    }
    // An unchanged rule keeps the approval it has and gains none.
    if (touched) approved(() => { go(true) })
    else go(false)
  }
  const sample = (): Record<string, string> => form.trigger.type === 'integration'
    ? { connection: form.trigger.connection, trigger: form.trigger.trigger }
    : form.trigger.type === 'chat'
      ? { channel: form.trigger.channel }
      : form.trigger.type === 'webhook'
        ? { hook: form.trigger.hook }
        : {}
  const tryOnce = (): void => {
    setBusy('try')
    setFailure(null)
    const run = async (): Promise<void> => {
      const result = await onDryRun(draftOf(form, item, apps.connections), sample())
      if (result.ok) setNote(dryWords(t, result.value))
      else fail(result)
    }
    void run().finally(() => { setBusy(null) })
  }
  const check = (): void => {
    if (propose === undefined) return
    const controller = new AbortController()
    running.current = controller
    setChecking({ busy: true })
    void propose(t('au.checkPrompt', { rule: sentence }), context, controller.signal).then((result) => {
      const text = result.kind === 'question' ? result.text : result.kind === 'rule' ? result.text : undefined
      setChecking({ busy: false, text: text ?? t('au.checkFailed') })
    })
  }

  const when = triggerWords(form.trigger, names)
  const only = conditionWords(form, names)
  const then = form.actions.map(action => actionWords(action, names)).join(` ${t('au.w.then')} `)
  const sentence = [when, only, then].filter(part => part !== '').join(t('au.w.list'))
  const [Mark, hue] = markOf(form.trigger.type)

  const readableWhen = (): ReactNode => {
    const trigger = form.trigger
    if (trigger.type === 'schedule' && (trigger.frequency === 'weekly' || trigger.frequency === 'daily')) {
      const days = [...trigger.days].toSorted((a, b) => a - b).flatMap((day) => {
        const key = WEEKDAY_WORDS[day]
        return key === undefined ? [] : [t(key)]
      }).join(t('au.w.list'))
      return (
        <div className={css.line}>
          {trigger.frequency === 'weekly'
            ? value('when', 'days', days, 'au.days')
            : value('when', 'days', t('au.freq.daily'), 'au.freq')}
          {value('when', 'time', trigger.time, 'au.time')}
        </div>
      )
    }
    if (trigger.type === 'integration') {
      const connection = apps.connections.find(candidate => candidate.id === trigger.connection)
      return (
        <div className={css.line}>
          {value('when', 'trigger', change === undefined ? '' : localText(change.title), 'au.change')}
          {value('when', 'connection', connection?.label ?? '', 'au.connection')}
        </div>
      )
    }
    return <div className={css.line}>{value('when', trigger.type === 'chat' ? 'channel' : 'time', when, 'au.triggerType')}</div>
  }

  const readableStep = (action: ActionForm, index: number): ReactNode => {
    const id = `step:${index}`
    if (action.kind === 'ask-resident') {
      return (
        <>
          {action.instruction === '' ? <p className={css.instruction}>{value(id, id, '', 'au.instruction')}</p> : (
            <button
              type="button"
              className={css.instruction}
              disabled={disabled}
              onClick={() => { open(id) }}
              aria-label={`${t('au.change.value', { step: t('au.instruction') })}: ${action.instruction}`}
            >
              {action.instruction}
            </button>
          )}
          <div className={css.line}>
            {value(id, `agent:${index}`, model.agents.find(agent => agent.id === action.agent)?.name ?? '', 'au.agent')}
          </div>
        </>
      )
    }
    if (action.kind === 'app-call') {
      const { connection, operation } = operationOf(action, apps.connections)
      return (
        <div className={css.line}>
          {value(id, `operation:${index}`, operation === undefined ? '' : localText(operation.title), 'au.operation')}
          {value(id, `connection:${index}`, connection?.label ?? '', 'au.connection')}
          {Object.entries(action.input).map(([field, input]) => (
            <span key={field} className={css.line}>
              <span className={css.meta}>{field}</span>
              {value(id, `input:${index}:${field}`, typeof input === 'string' ? input : JSON.stringify(input), 'au.value')}
            </span>
          ))}
        </div>
      )
    }
    return (
      <div className={css.line}>
        {value(id, id, action.kind === 'notify' ? `${t('au.sendNotice')} ${action.text}` : actionWords(action, names), 'au.action')}
      </div>
    )
  }

  const agentsAsked = model.agents.filter(
    agent => form.actions.some(action => action.kind === 'ask-resident' && action.agent === agent.id),
  )
  const usedApps = [...new Set([
    ...(form.trigger.type === 'integration' ? [form.trigger.connection] : []),
    ...form.actions.flatMap(action => action.kind === 'app-call' ? [action.connection] : []),
  ])].flatMap(id => apps.connections.find(connection => connection.id === id)?.label ?? [])
  const alone = [...new Set(form.actions.flatMap((action): CustomizeKey[] => {
    if (action.kind === 'ask-resident') return ['au.alone.session']
    if (action.kind === 'notify') return ['au.alone.notify']
    return action.kind === 'app-call' && operationOf(action, apps.connections).operation?.effect === 'read' ? ['au.alone.read'] : []
  }))]
  const ownerId = item?.authorizer ?? item?.owner ?? model.selfId
  const owner = model.people?.find(person => person.id === ownerId)?.name ?? ownerId
  const now = Date.now()
  const lang = document.documentElement.lang || undefined
  const amount = new Intl.NumberFormat(lang)
  const runs = item === undefined ? 0 : factsOf(item, now).runs30d
  const finishedHistory = (item?.history ?? []).filter((run) => {
    const outcome = run.outcome ?? (run.status === 'ok' ? 'succeeded' : 'failed')
    return outcome === 'succeeded' || outcome === 'failed' || outcome === 'partial' || outcome === 'denied'
  })
  const succeededHistory = finishedHistory.filter(run => toneOf(run.outcome ?? run.status) === 'success').length
  const made = item?.origin
  const zone = item?.triggerSpec?.['timeZone']

  return (
    <div className={css.rulePage}>
      <div className={css.ruleBar}>
        <DetailBackRow label={t('au.backToList')} onBack={onBack} />
        <span className={css.grow} />
        {own && propose !== undefined && hasModel !== false && (
          <Button variant="ghost" size="sm" icon={<Sparkles size={14} />} loading={checking.busy} onClick={check}>
            {t('au.check', { agent: agentName })}
          </Button>
        )}
        {item !== undefined && (
          <>
            <span className={css.meta}>{t(item.on ? 'au.on' : 'au.off')}</span>
            <Switch
              label={item.title}
              checked={item.on}
              disabled={disabled}
              onChange={() => { if (item.on) commands.toggle(item); else turnOn() }}
            />
          </>
        )}
        {!disabled && item === undefined && (
          <>
            <Button variant="secondary" size="sm" icon={<Play size={14} />} loading={busy === 'try'} disabled={!complete} onClick={tryOnce}>
              {t('au.tryOnce')}
            </Button>
            <Button variant="primary" size="sm" loading={busy === 'save'} disabled={!complete} onClick={turnOn}>
              {t('au.turnOn')}
            </Button>
          </>
        )}
        {item !== undefined && changed && !disabled && (
          <>
            <Button variant="ghost" size="sm" onClick={() => { setForm(initial); setOpened(new Set()) }}>{t('au.cancelEdit')}</Button>
            <Button variant="primary" size="sm" loading={busy === 'save'} disabled={!complete} onClick={save}>{t('au.save')}</Button>
          </>
        )}
        {item !== undefined && !changed && (
          <Button variant="secondary" size="sm" icon={<Play size={14} />} disabled={disabled || !model.online} onClick={() => { commands.runNow(item) }}>
            {t('runNow')}
          </Button>
        )}
        {item !== undefined && <RuleMenu t={t} item={item} readOnly={model.viewer === true} locked={disabled} commands={commands} />}
      </div>
      <div className={css.columns}>
        <div
          className={css.main}
          data-fields="form"
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              if (item === undefined) { if (complete) turnOn() }
              else save()
            }
          }}
        >
          <div className={css.ruleTitleRow}>
            <IconTile icon={<Mark size={20} />} hue={hue} size={36} />
            <input
              className={css.nameInput}
              aria-label={t('au.name')}
              placeholder={t('au.namePlaceholder')}
              disabled={disabled}
              value={form.title}
              onChange={(event) => { setForm(current => ({ ...current, title: event.target.value })) }}
            />
          </div>
          <p className={css.lead}>{sentence}</p>
          {draft?.mode === 'template' && (
            <div className={css.filledNote} role="status">
              <Sparkles size={14} aria-hidden="true" />
              <span className={css.grow}>
                {hasModel === false || propose === undefined
                  ? t('au.fillNoModel')
                  : filling === 'working'
                    ? t('au.filling', { agent: agentName })
                    : filling === 'failed'
                      ? t('au.fillFailed')
                      : t('au.filledNote', { agent: agentName })}
              </span>
              {propose !== undefined && hasModel !== false && (filling === 'working'
                ? <Button variant="ghost" size="sm" onClick={() => { running.current?.abort() }}>{t('au.stop')}</Button>
                : <Button variant="ghost" size="sm" onClick={fill}>{t('au.fillAgain')}</Button>)}
            </div>
          )}
          {item?.unavailable !== undefined && (
            <div className={css.notice} data-v="danger">{t('au.unavailable', { reason: item.unavailable })}</div>
          )}
          {note !== undefined && <div className={css.notice} role="status">{note}</div>}
          {checking.text !== undefined && <div className={css.notice} role="status"><p className={css.reply}>{checking.text}</p></div>}
          {failure !== null && (
            <div className={css.notice} data-v="danger" role="alert">
              <I icon={TriangleAlert} size={14} />
              <span>{failure}</span>
            </div>
          )}
          {locked !== undefined && <p className={css.note} role="status">{locked}</p>}
          {locked === undefined && !model.online && <p className={css.note} role="status">{t('au.offline')}</p>}

          <div className={css.blocks}>
            <Block label={t('au.startsWhen')} icon={Zap}>
              {editing('when') ? (
                <When
                  t={t}
                  form={form.trigger}
                  item={item}
                  apps={apps}
                  disabled={disabled}
                  onHookSecret={onHookSecret}
                  onChange={(next) => {
                    setForm((current) => {
                      const moved = next.type !== undefined || next.connection !== undefined || next.trigger !== undefined
                      const cleared = moved ? { conditions: [], conditionsKept: false } : {}
                      return { ...current, trigger: { ...current.trigger, ...next }, ...cleared }
                    })
                  }}
                />
              ) : readableWhen()}
            </Block>
            {form.trigger.type !== 'schedule' && (editing('if') || form.conditions.length > 0 || form.conditionsKept) && (
              <Block label={t('au.onlyIf')} icon={ListFilter}>
                {editing('if')
                  ? (
                    <OnlyIf
                      t={t}
                      form={form}
                      events={events}
                      disabled={disabled}
                      onChange={(patch) => { setForm(current => ({ ...current, ...patch })) }}
                    />
                  )
                  : (
                    <div className={css.line}>
                      {value('if', 'conditions', form.conditionsKept ? t('au.conditionsKeptShort') : only, 'au.onlyIf')}
                    </div>
                  )}
              </Block>
            )}
            {form.trigger.type !== 'schedule' && !own && !editing('if') && form.conditions.length === 0 && !form.conditionsKept && !disabled && (
              <div className={css.join}>
                <Button variant="ghost" size="xs" icon={<Plus size={14} />} onClick={() => { open('if') }}>
                  {t('au.addCondition')}
                </Button>
              </div>
            )}
            {form.actions.map((action, index) => (
              <Block
                key={index}
                label={t(index === 0 ? (action.kind === 'ask-resident' ? 'au.whatToDo' : 'au.then') : 'au.and')}
                icon={Sparkles}
              >
                {editing(`step:${index}`) ? (
                  <Step
                    t={t}
                    action={action}
                    index={index}
                    agents={model.agents}
                    apps={apps}
                    events={events}
                    disabled={disabled}
                    removable={form.actions.length > 1}
                    onChange={(next) => {
                      setForm(current => ({
                        ...current,
                        actions: current.actions.map((other, at) => at === index ? next : other),
                      }))
                    }}
                    onRemove={() => {
                      setForm(current => ({ ...current, actions: current.actions.filter((_, at) => at !== index) }))
                    }}
                  />
                ) : readableStep(action, index)}
              </Block>
            ))}
            {!disabled && form.actions.length < 10 && (
              <div className={css.join}>
                <Menu
                  items={ACTION_CHOICES.map(kind => ({
                    id: kind, label: t(`au.act.${kind}`),
                    onSelect: () => {
                      open(`step:${form.actions.length}`)
                      setForm(current => ({
                        ...current,
                        actions: [...current.actions, blankAction(kind, model.agents[0]?.id ?? '')],
                      }))
                    },
                  }))}
                  trigger={props => <Button {...props} variant="secondary" size="sm" icon={<Plus size={14} />}>{t('au.addAStep')}</Button>}
                />
              </div>
            )}
          </div>
          {!disabled && problems.length > 0 && (
            <p className={css.missing} role="status">
              {t('au.missing', { what: problems.map(problem => t(problem.key, problem.params)).join(t('au.w.list')) })}
            </p>
          )}
          <Disclosure summary={t('au.more')}>
            {model.projects.length > 0 && (
              <Row label={t('project')}>
                <SelectMenu
                  ariaLabel={t('project')}
                  disabled={disabled}
                  value={form.project}
                  options={[{ id: '', label: '—' }, ...model.projects.map(project => ({ id: project.id, label: project.name }))]}
                  onChange={(project) => { setForm(current => ({ ...current, project })) }}
                />
              </Row>
            )}
            <Row label={t('ifStillRunning')}>
              <div className={css.chips} role="group" aria-label={t('ifStillRunning')}>
                {(['skip', 'queue', 'allow'] as const).map(mode => (
                  <Chip
                    key={mode}
                    on={form.overlap === mode}
                    onClick={() => { if (!disabled) setForm(current => ({ ...current, overlap: mode })) }}
                  >
                    {t(mode === 'skip' ? 'skipThisRun' : mode === 'queue' ? 'queueIt' : 'runAlongside')}
                  </Chip>
                ))}
              </div>
            </Row>
            <Row label={t('onFailure')}>
              <Switch
                label={t('notifyMeInbox')}
                checked={form.notify}
                disabled={disabled}
                onChange={(notify) => { setForm(current => ({ ...current, notify })) }}
              />
            </Row>
          </Disclosure>
          {item !== undefined && (
            <section className={css.runsBlock} aria-label={t('au.runs')}>
              <h2 className={css.runsTitle}>{t('au.runs')}</h2>
              <RunHistory
                t={t}
                runs={item.history}
                timeZone={typeof zone === 'string' ? zone : undefined}
                onOpenSession={openSession}
              />
            </section>
          )}
        </div>
        <aside className={css.facts} aria-label={t('au.facts')}>
          {item !== undefined && (
            <div className={css.ruleFigures}>
              <div className={css.ruleFigureBlock}>
                <div className={css.meta}>{t('au.last30')}</div>
                <Figure parts={[{ value: amount.format(runs), unit: t('au.runsUnit') }]} />
                <Spans large rule={item} t={t} now={now} />
              </div>
              {finishedHistory.length > 0 && (
                <div className={css.ruleFigureBlock}>
                  <div className={css.meta}>{t('au.stat.succeeded')}</div>
                  <Figure
                    parts={[{
                      value: `${String(Math.round((succeededHistory / finishedHistory.length) * 100))}%`,
                      unit: t('au.succeededOf', {
                        ok: amount.format(succeededHistory),
                        n: amount.format(finishedHistory.length),
                      }),
                    }]}
                  />
                </div>
              )}
            </div>
          )}
          {preview !== undefined && (
            <div className={css.preview}>
              <div className={css.meta}>{t('au.preview')}</div>
              <p>{preview}</p>
            </div>
          )}
          {item === undefined && (
            <div className={css.ruleFigures}>
              <div>
                <div className={css.meta}>{t('au.flowPreview')}</div>
                <FlowPreview form={form} names={names} />
              </div>
              <div>
                <div className={css.meta}>{t('au.inSentence')}</div>
                <p className={css.words} aria-label={t('au.words')}>{sentence}</p>
              </div>
            </div>
          )}
          <dl className={css.factList}>
            {owner !== undefined && <Fact label={t('owner')}><Who id={ownerId ?? owner} name={owner} /></Fact>}
            {agentsAsked.length > 0 && (
              <Fact label={t('au.f.agent')}>
                {agentsAsked.map(agent => <Who key={agent.id} id={agent.id} name={agent.name} agent avatar={agent.avatar} />)}
              </Fact>
            )}
            <Fact label={t('au.f.team')}>{item?.team ?? t('au.thisSpace')}</Fact>
            {usedApps.length > 0 && <Fact label={t('au.f.apps')}>{usedApps.join(t('au.w.list'))}</Fact>}
            {alone.length > 0 && <Fact label={t('au.mayAlone')}>{alone.map(key => t(key)).join(t('au.w.list'))}</Fact>}
            <Fact label={t('au.asksFirst')}>
              {outside.length > 0
                ? t('au.asks.approve', { what: outside.map(action => actionWords(action, names)).join(t('au.w.list')) })
                : t('au.approve.none')}
            </Fact>
            {made !== undefined && (made.sessionId !== undefined || made.residentId !== undefined) && (
              <Fact label={t('au.madeIn')}>
                {(() => {
                  const name = model.agents.find(agent => agent.id === made.residentId)?.name
                    ?? model.people?.find(person => person.id === made.residentId)?.name
                  const session = made.sessionId
                  const title = session === undefined ? undefined : sessionTitle?.(session)
                  const text = name === undefined
                    ? title ?? t('au.openSession')
                    : title === undefined ? t('au.createdBy', { name }) : t('au.createdIn', { name, session: title })
                  return session === undefined || openSession === undefined
                    ? <span>{text}</span>
                    : <button type="button" className={css.link} onClick={() => { openSession(session) }}>{text}</button>
                })()}
              </Fact>
            )}
          </dl>
        </aside>
      </div>
      {approving !== null && (
        <ApprovalDialog t={t} confirmLabel={t('au.approveSave')} onCancel={() => { setApproving(null) }}
          onConfirm={() => { const { then: go } = approving; setApproving(null); go() }}>
          <p className={css.note}>{t('au.approveLead')}</p>
          <ApprovalList form={form} names={names} />
        </ApprovalDialog>
      )}
    </div>
  )
}
