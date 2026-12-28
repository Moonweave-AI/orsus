import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ErrorBar,
  EntityRichText, kit,
  IconShieldOutlineRegular, IconWarningTriangleOutlineRegular, IconCloseOutlineMedium, IconBanOutlineRegular,
  IconCheckOutlineMedium, IconCheckOutlineRegular, Button, QuietField, IconTerminalOutlineRegular, IconDecisionOutlineRegular,
  IconPullRequestOutlineRegular, IconAgentQuestionOutlineRegular, IconDocumentOutlineRegular, IconMentionOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import { alertText } from '../alert-words.ts'
import { AUTOMATION_SENDER } from '../sender.tsx'
import type { InboxEntity, PersonEntity } from './kinds.ts'
import type { InboxEvent } from './container.ts'
import type { ApprovalCards } from './approval-cards.ts'
import { ApprovalCard } from './ApprovalCard.tsx'
import { QuestionForm } from './QuestionForm.tsx'
import { SnoozeMenu } from './Snooze.tsx'
import {
  RISK_TONE, agoLabel, isAck, isSnoozed, kindLabel, needsAnswerForm, riskLabel, riskOf, scopeLabel,
  type AllowScope, type InboxAnswer, type InboxItemKind, type InboxOutcome, type InboxTranslate,
} from './model.ts'
import css from './Inbox.module.css'
import { AllowanceNote, type InboxAllowance } from './AllowanceNote.tsx'

const KIND_ICON: Readonly<Record<InboxItemKind, typeof IconShieldOutlineRegular>> = {
  approval: IconTerminalOutlineRegular,
  decision: IconDecisionOutlineRegular,
  review: IconPullRequestOutlineRegular,
  question: IconAgentQuestionOutlineRegular,
  failure: IconWarningTriangleOutlineRegular,
  info: IconDocumentOutlineRegular,
  mention: IconMentionOutlineRegular,
}

/** Recorded Inbox actions that have their own history text; other keys read as a generic change. */
const EVENT_KEYS = {
  'inbox.allowed': 'eventAllowed',
  'inbox.denied': 'eventDenied',
  'inbox.answered': 'eventAnswered',
  'inbox.read-marked': 'eventRead',
  'inbox.snoozed': 'eventSnoozed',
  'inbox.dismissed': 'eventDone',
  'inbox.restored': 'eventRestored',
} as const

/** Shared action handlers between the Inbox page and its reading pane. */
export interface InboxActionHandlers {
  readonly onAllow: (id: string, scope: AllowScope) => Promise<InboxOutcome>
  readonly onDeny: (id: string) => Promise<InboxOutcome>
  readonly onAnswer: (id: string, answer: InboxAnswer) => Promise<InboxOutcome>
  /** Mark an item read (`true`) or unread (`false`) for the viewer. */
  readonly onRead: (id: string, read: boolean) => Promise<InboxOutcome>
  /** Put an item in Snoozed until an instant, or wake it with `null`. */
  readonly onSnooze: (id: string, until: number | null) => Promise<InboxOutcome>
  readonly onDismiss: (id: string) => Promise<InboxOutcome>
  readonly onRestore: (id: string, completion: number | undefined) => Promise<InboxOutcome>
  /** Open the work session or channel that raised an item; absent where the client cannot. */
  readonly onOpenSource?: ((item: InboxEntity) => void) | undefined
  /** Open the agent settings; absent where the client cannot. */
  readonly onOpenAgentSettings?: (() => void) | undefined
  /** Read the recorded actions on an item, oldest first. */
  readonly history?: ((id: string) => Promise<readonly InboxEvent[]>) | undefined
  /** Name of a linked task or project. */
  readonly titleOf?: ((kind: 'task' | 'project', id: string) => string | undefined) | undefined
  /** Exact-change cards of gated calls. */
  readonly cards?: ApprovalCards | undefined
  /** Allowances by the item that approved each. */
  readonly allowances?: ReadonlyMap<string, InboxAllowance> | undefined
  /** Revoke one allowance. */
  readonly onRevokeAllowance?: ((id: string) => Promise<InboxOutcome>) | undefined
  /** Run the automation or schedule of a failed-run alert again. */
  readonly onRunAgain?: ((item: InboxEntity & { readonly automation: string }) => Promise<InboxOutcome>) | undefined
}

/** Props of {@link Reading}. */
export interface ReadingProps extends InboxActionHandlers {
  /** The member is a viewer of the Space: the request reads, with no way to decide, snooze or dismiss it. */
  readonly locked?: boolean | undefined
  readonly item: InboxEntity
  /** Every cached person by id. */
  readonly people: ReadonlyMap<string, PersonEntity>
  /** Epoch milliseconds. */
  readonly now: number
  readonly t: InboxTranslate
  /** Called after an action that takes the item out of the current list, so the page can show the next one. */
  readonly onDone: () => void
}

/** Display name of a person, marked when retired. */
export function personName(people: ReadonlyMap<string, PersonEntity>, id: string | undefined, t: InboxTranslate): string {
  const person = id === undefined ? undefined : people.get(id)
  if (person === undefined) {
    if (id === undefined) return ''
    // Items mirrored from a Work Session carry the author `session`, alerts of an automation `automations`; neither names a member.
    return id === 'session' ? t('workSession') : id === AUTOMATION_SENDER ? t('automationSender') : t('unknownMember')
  }
  const name = person.name
  return person.status === 'retired' ? t('retired', { name }) : name
}

/** Label of how long a decided item reaches, when the decision carried a scope. */
function decidedScope(item: InboxEntity, t: InboxTranslate): string {
  return item.scope === undefined ? '' : ` · ${scopeLabel(item.scope, t)}`
}

/** One line per recorded event on an item, oldest first, starting with the request itself. */
function History({ item, people, now, t, history, onOpenSource }: Pick<ReadingProps, 'item' | 'people' | 'now' | 't' | 'history' | 'onOpenSource'>) {
  const [rows, setRows] = useState<readonly InboxEvent[]>([])
  useEffect(() => {
    let live = true
    void history?.(item.id).then((read) => { if (live) setRows(read) })
    return () => { live = false }
  }, [history, item.id, item.rev])
  const events = [{ id: 'made', actor: item.agent, text: t('eventMade'), at: item.at }, ...rows.map(row => ({
    id: row.id, actor: row.actor, at: row.at,
    text: t(Object.hasOwn(EVENT_KEYS, row.key) ? EVENT_KEYS[row.key as keyof typeof EVENT_KEYS] : 'eventChanged'),
  }))]
  return (
    <kit.CollapsedSummary pageKey="inbox.history" label={t('history')} state={t(events.length === 1 ? 'events.one' : 'events', { count: events.length })}>
      <ol className={css.hist}>
        {events.map(event => (
          <li key={event.id}>
            <span className={css.actor}><b>{personName(people, event.actor, t)}</b></span>
            <span className={css.histText}>{event.text}</span>
            <span className={css.caption}>{agoLabel(event.at, now, t)}</span>
          </li>
        ))}
      </ol>
      {onOpenSource !== undefined && (item.channelId !== undefined || item.toolCall !== undefined || item.workSession !== undefined) && (
        <Button size="xs" variant="ghost" onClick={() => { onOpenSource(item) }}>
          {item.channelId === undefined ? t('openSession') : t('openChannel')}
        </Button>
      )}
    </kit.CollapsedSummary>
  )
}

/**
 * Reading pane of one Inbox item: what was asked, the actions its kind offers, and its history.
 * @param props - item, people, clock, translate, and the member's action callbacks.
 * @returns the pane.
 */
export function Reading(props: ReadingProps) {
  const {
    item, people, now, t, onAllow, onDeny, onAnswer, onSnooze, onDismiss, onRestore, onDone,
    onOpenSource, onOpenAgentSettings, titleOf, cards,
  } = props
  const locked = props.locked === true
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [reply, setReply] = useState('')
  // A new key re-arms the approval card after a decision that did not apply.
  const [attempt, setAttempt] = useState(0)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const agent = people.get(item.agent)
  const open = item.status === 'open'
  const ack = isAck(item.kind)
  const snoozed = isSnoozed(item, now)
  const risk = riskOf(item)
  const Icon = KIND_ICON[item.kind]
  const run = async (action: Promise<InboxOutcome>, leaves: boolean): Promise<void> => {
    setBusy(true)
    setError(undefined)
    let outcome: InboxOutcome
    try {
      outcome = await action
    } catch (_error: unknown) {
      if (!mountedRef.current) return
      setBusy(false)
      setError(t('couldNotReachTheWorkspace'))
      setAttempt(count => count + 1)
      return
    }
    if (!mountedRef.current) return
    setBusy(false)
    if (!outcome.ok) { setError(outcome.reason); setAttempt(count => count + 1) }
    else if (leaves) onDone()
  }
  const answer = (value: InboxAnswer): void => { if (!busy) void run(onAnswer(item.id, value), true) }
  const runAgain = props.onRunAgain
  const { automation } = item
  const answerRow = (children: ReactNode): ReactNode => <div className={css.actions}>{children}</div>
  const allowance = props.allowances?.get(item.id)
  const decider = item.decidedBy === undefined ? undefined : personName(people, item.decidedBy, t)
  const viewer = [...people.values()].find(person => person.self)?.name ?? ''
  const recorded = item.consequence ?? (item.body === '' ? undefined : item.body)
  // A failed automation's alert holds codes and fixed sentences; they are read in the reader's language.
  const line = item.agent === AUTOMATION_SENDER && recorded !== undefined ? alertText(t, recorded) : recorded
  const related = [
    item.project === undefined ? undefined : titleOf?.('project', item.project),
    item.task === undefined ? undefined : titleOf?.('task', item.task),
  ].filter(text => text !== undefined)
  const hasSource = item.channelId !== undefined || item.toolCall !== undefined || item.workSession !== undefined
  return (
    <div className={css.body} data-kind={item.kind}>
      <div className={css.meta}>
        <Icon size={14} />
        <span className={css.metaKind}>{kindLabel(item.kind, t)}</span>
        {risk !== undefined && open && <span className={css.st} data-v={RISK_TONE[risk]}>{riskLabel(risk, t)}</span>}
        {agent !== undefined && (
          <span className={css.actor}>
            <kit.PersonAvatar id={agent.id} kind={agent.kind} name={agent.name} size={16} />
            <b>{personName(people, item.agent, t)}</b>
          </span>
        )}
        <span className={css.metaTime}>{agoLabel(item.at, now, t)}</span>
        <span className={css.grow} />
        {!locked && open && item.kind !== 'approval' && (
          <SnoozeMenu now={now} current={item.snoozedUntil} label={snoozed ? t('reschedule') : t('snooze')} t={t}
            onSnooze={(until) => { void run(onSnooze(item.id, until), !snoozed) }} />
        )}
        {!locked && open && item.kind === 'approval' && (
          <kit.IconButton icon={IconBanOutlineRegular} label={t('theAgentIsWaitingSo')} size="xs" disabled />
        )}
        {!locked && snoozed && open && <Button size="xs" variant="ghost" onClick={() => { void run(onSnooze(item.id, null), false) }}>{t('wakeNow')}</Button>}
      </div>
      <h2 className={css.title}><EntityRichText text={item.title} /></h2>
      {line !== undefined && <p className={css.consequence}><EntityRichText text={line} /></p>}
      {related.length > 0 && <p className={css.related}>{related.join(' · ')}</p>}
      {item.status === 'withdrawn' && (
        <div className={css.banner} data-v="warning" role="status">
          {t('wasRetiredSoThisRequest', { name: personName(people, item.agent, t) })}
        </div>
      )}
      {error !== undefined && <ErrorBar onDismiss={() => { setError(undefined) }}>{error}</ErrorBar>}

      {locked && open && !ack && item.kind !== 'approval' && (
        <div className={css.banner} data-v="warning" role="status">{t('viewer.body')}</div>
      )}

      {open && item.kind === 'approval' && (
        <div className={css.dp}>
          <ApprovalCard key={`${item.id}-${attempt}`} item={item} agent={agent} approver={viewer} t={t} cards={cards}
            lock={locked ? { title: t('viewer.title'), body: t('viewer.body') } : undefined}
            onAllow={(scope) => { void run(onAllow(item.id, scope), true) }}
            onDeny={() => { void run(onDeny(item.id), true) }} />
          {agent?.kind === 'agent' && (
            <p className={css.note}>
              {t('askedAdjustPrefix')}
              {onOpenAgentSettings === undefined
                ? t('askedAdjustLink')
                : <button type="button" className={css.linkBtn} onClick={onOpenAgentSettings}>{t('askedAdjustLink')}</button>}
              {t('askedAdjustSuffix')}
            </p>
          )}
        </div>
      )}
      {!locked && open && (item.kind === 'decision' || item.kind === 'review') && answerRow(
        <>
          <Button size="sm" variant="primary" icon={<IconCheckOutlineRegular size={16} />} disabled={busy}
            onClick={() => { answer({ choice: 'approved' }) }}>{item.kind === 'review' ? t('accept') : t('yesGoAhead')}</Button>
          <Button size="sm" variant="secondary" disabled={busy}
            onClick={() => { answer({ choice: 'rejected' }) }}>{item.kind === 'review' ? t('requestChanges') : t('noHoldOff')}</Button>
        </>,
      )}
      {!locked && open && item.kind === 'question' && needsAnswerForm(item.questions) && (
        <QuestionForm key={item.id} questions={item.questions} busy={busy} t={t} onSend={(answers) => { answer({ answers }) }} />
      )}
      {!locked && open && item.kind === 'question' && !needsAnswerForm(item.questions) && (
        <form className={css.reply} onSubmit={(event) => { event.preventDefault(); if (reply.trim() !== '') answer({ text: reply.trim() }) }}>
          <div className={css.replyField}>
            <QuietField value={reply} onChange={setReply} placeholder={t('writeYourAnswer')} label={t('answer')} width="100%" />
          </div>
          <Button size="sm" variant="primary" type="submit" disabled={busy || reply.trim() === ''}>{t('send')}</Button>
          {item.workSession !== undefined && onOpenSource !== undefined && (
            <Button size="sm" variant="secondary" type="button" onClick={() => { onOpenSource(item) }}>{t('openSession')}</Button>
          )}
          {item.workSession !== undefined && (
            <Button size="sm" variant="ghost" type="button" disabled={busy}
              onClick={() => { void run(onDismiss(item.id), true) }}>{t('notNow')}</Button>
          )}
        </form>
      )}
      {!locked && open && item.kind === 'failure' && answerRow(
        <>
          {automation !== undefined && runAgain !== undefined && (
            <Button size="sm" variant="primary" disabled={busy}
              onClick={() => { void run(runAgain({ ...item, automation }), true) }}>{t('retry')}</Button>
          )}
          {hasSource && onOpenSource !== undefined && <Button size="sm" variant={automation !== undefined && runAgain !== undefined ? 'secondary' : 'primary'}
            onClick={() => { onOpenSource(item) }}>{t('openSession')}</Button>}
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => { void run(onDismiss(item.id), true) }}>{t('dismiss')}</Button>
        </>,
      )}
      {!locked && ack && item.dismissed && item.completion !== undefined && answerRow(
        <Button size="sm" variant="secondary" disabled={busy}
          onClick={() => { void run(onRestore(item.id, item.completion), true) }}>{t('restore')}</Button>,
      )}
      {!locked && open && ack && !item.dismissed && answerRow(
        <Button size="sm" variant="primary" icon={<IconCheckOutlineRegular size={16} />} kbd="E" disabled={busy}
          onClick={() => { void run(onDismiss(item.id), true) }}>{t('markDone')}</Button>,
      )}
      {!open && !ack && item.status !== 'withdrawn' && (
        <div className={css.outcome} data-tone={item.status === 'denied' ? 'no' : undefined}>
          {item.status === 'denied' ? <IconCloseOutlineMedium size={16} /> : <IconCheckOutlineMedium size={16} />}
          <div>
            <span className={css.strong}>{outcomeText(item, decider ?? '', t)}</span>
            {item.allowanceNotStored === true && <p className={css.note}>{t('allowanceNotStored')}</p>}
            {!locked && allowance !== undefined && props.onRevokeAllowance !== undefined && (
              <AllowanceNote allowance={allowance} jobScoped={item.toolCall?.jobScoped === true} now={now} t={t}
                onManage={onOpenAgentSettings}
                onRevoke={(id) => {
                  void props.onRevokeAllowance?.(id).then((outcome) => { if (!outcome.ok) setError(outcome.reason) })
                }} />
            )}
          </div>
        </div>
      )}
      <div className={css.histWrap}>
        <History item={item} people={people} now={now} t={t} history={props.history} onOpenSource={onOpenSource} />
      </div>
    </div>
  )
}

/** One-line outcome of a closed request: who decided and, for an answer, what was said. */
function outcomeText(item: InboxEntity, decider: string, t: InboxTranslate): string {
  if (item.answer !== undefined) {
    const said = item.answer.text !== '' ? `: ${item.answer.text}` : item.answer.choice === undefined ? '' : ` · ${item.answer.choice}`
    return `${decider === '' ? t('answered') : t('answeredBy', { decider })}${said}`
  }
  if (item.status === 'resolved') return decider === '' ? t('done') : `${decider} · ${t('done')}`
  const base = item.status === 'denied'
    ? t('deniedBy', { decider })
    : t(item.storedAllowance === true ? 'allowedByAllowance' : 'allowedBy', { decider })
  return `${base}${decidedScope(item, t)}`
}
