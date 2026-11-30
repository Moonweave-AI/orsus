import { useState, type ReactNode } from 'react'
import {
  lab, IconBranchOutlineRegular, IconChecklistOutlineRegular, IconInfoOutlineRegular, IconMessagesOutlineRegular,
  IconQuestionOutlineRegular, IconShieldOutlineRegular, IconWarningTriangleOutlineRegular, IconCloseOutlineRegular,
  IconCheckOutlineRegular, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { InboxEntity, PersonEntity } from '../kinds.ts'
import { ApprovalCard } from './ApprovalCard.tsx'
import { SnoozeMenu } from './Snooze.tsx'
import {
  RISK_TONE, agoLabel, isAck, isSnoozed, kindLabel, riskLabel, riskOf, scopeLabel,
  type AllowScope, type InboxAnswer, type InboxItemKind, type InboxOutcome, type InboxTranslate,
} from './model.ts'
import css from './Inbox.module.css'

const KIND_ICON: Readonly<Record<InboxItemKind, typeof IconShieldOutlineRegular>> = {
  approval: IconShieldOutlineRegular,
  decision: IconChecklistOutlineRegular,
  review: IconBranchOutlineRegular,
  question: IconQuestionOutlineRegular,
  failure: IconWarningTriangleOutlineRegular,
  info: IconInfoOutlineRegular,
  mention: IconMessagesOutlineRegular,
}

/** Shared action handlers between the Inbox page and its reading pane. */
export interface InboxActionHandlers {
  readonly onAllow: (id: string, scope: AllowScope) => Promise<InboxOutcome>
  readonly onDeny: (id: string) => Promise<InboxOutcome>
  readonly onAnswer: (id: string, answer: InboxAnswer) => Promise<InboxOutcome>
  /** Mark an item read (`true`) or unread (`false`) for the viewer. */
  readonly onRead: (id: string, read: boolean) => Promise<InboxOutcome>
  /** Put an item in Later until an instant, or wake it with `null`. */
  readonly onSnooze: (id: string, until: number | null) => Promise<InboxOutcome>
  readonly onDismiss: (id: string) => Promise<InboxOutcome>
  readonly onRestore: (id: string, completion: number | undefined) => Promise<InboxOutcome>
  /** Open the work session of a failed run; absent where the client cannot. */
  readonly onOpenSession?: ((sessionId: string) => void) | undefined
}

/** Props of {@link Reading}. */
export interface ReadingProps extends InboxActionHandlers {
  readonly item: InboxEntity
  /** Every cached person by id. */
  readonly people: ReadonlyMap<string, PersonEntity>
  /** Epoch milliseconds. */
  readonly now: number
  /** One-based position in the visible list and its length, for the previous and next controls. */
  readonly position?: readonly [number, number] | undefined
  readonly t: InboxTranslate
  /** Called after an action that takes the item out of the current list, so the page can show the next one. */
  readonly onDone: () => void
  /** Close the pane. */
  readonly onClose: () => void
  /** Select the previous or next item. */
  readonly onStep: (direction: -1 | 1) => void
}

/** Display name of a person, marked when retired. */
export function personName(people: ReadonlyMap<string, PersonEntity>, id: string | undefined, t: InboxTranslate): string {
  const person = id === undefined ? undefined : people.get(id)
  if (person === undefined) return id ?? ''
  const name = person.name
  return person.status === 'retired' ? t('retired', { name }) : name
}

/** Label of how long a decided approval reaches, when the decision carried a scope. */
function decidedScope(item: InboxEntity, t: InboxTranslate): string {
  return item.scope === undefined ? '' : ` · ${scopeLabel(item.scope, t)}`
}

/**
 * Reading pane of one Inbox item. Approvals show the approval card; questions, decisions, reviews, failures, and updates
 * show their own actions; a closed item shows its outcome. Every action reports a failure inline and none decides for an agent.
 * @param props - item, people, clock, translate, and the member's action callbacks.
 * @returns the pane.
 */
export function Reading({
  item, people, now, position, t, onAllow, onDeny, onAnswer, onRead, onSnooze, onDismiss, onRestore, onOpenSession, onDone, onClose, onStep,
}: ReadingProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [reply, setReply] = useState('')
  const agent = people.get(item.agent)
  const open = item.status === 'open'
  const ack = isAck(item.kind)
  const risk = riskOf(item)
  const snoozed = isSnoozed(item, now)
  const Icon = KIND_ICON[item.kind]
  const run = async (action: Promise<InboxOutcome>, leaves: boolean): Promise<void> => {
    setBusy(true)
    setError(undefined)
    const outcome = await action
    setBusy(false)
    if (!outcome.ok) setError(outcome.reason)
    else if (leaves) onDone()
  }
  const answerRow = (children: ReactNode): ReactNode => <div className={css.actions}>{children}</div>
  const decider = item.decidedBy === undefined ? undefined : personName(people, item.decidedBy, t)
  const first = position !== undefined && position[0] <= 1
  const last = position !== undefined && position[0] >= position[1]
  return (
    <div className={css.body} data-kind={item.kind}>
      <div className={css.meta}>
        <Icon size={14} /><span className={css.metaKind}>{kindLabel(item.kind, t)}</span>
        {risk !== undefined && open && <span className={css.st} data-v={RISK_TONE[risk]}>{riskLabel(risk, t)}</span>}
        {agent !== undefined && (
          <span className={css.actor}><lab.Avatar kind="agent" name={agent.name} size={20} /><b>{personName(people, item.agent, t)}</b></span>
        )}
        <span className={css.caption}>{agoLabel(item.at, now, t)}</span>
        <span className={css.grow} />
        {position !== undefined && position[1] > 1 && <span className={css.caption}>{position[0]} / {position[1]}</span>}
        <lab.IconButton icon={IconChevronLeftOutlineRegular} label={t('previousItem')} size="xs" disabled={first}
          onClick={() => { onStep(-1) }} />
        <lab.IconButton icon={IconChevronRightOutlineRegular} label={t('nextItem')} size="xs" disabled={last}
          onClick={() => { onStep(1) }} />
        <lab.IconButton icon={IconCloseOutlineRegular} label={t('closeReadingPane')} size="xs" onClick={onClose} />
      </div>
      <div className={css.metaRow}>
        <lab.Button size="xs" v="ghost" onClick={() => { void run(onRead(item.id, !item.unread), false) }}>
          {item.unread ? t('markRead') : t('markUnread')}
        </lab.Button>
        {open && item.kind !== 'approval' && !snoozed && (
          <SnoozeMenu now={now} label={t('snooze')} t={t} onSnooze={(until) => { void run(onSnooze(item.id, until), true) }} />
        )}
        {open && item.kind === 'approval' && (
          <span className={css.caption}>{t('theAgentIsWaitingSo')}</span>
        )}
        {snoozed && open && (
          <>
            <SnoozeMenu now={now} label={t('reschedule')} t={t} onSnooze={(until) => { void run(onSnooze(item.id, until), false) }} />
            <lab.Button size="xs" v="ghost" onClick={() => { void run(onSnooze(item.id, null), false) }}>{t('wakeNow')}</lab.Button>
          </>
        )}
      </div>
      <h2 className={css.title}>{item.title}</h2>
      {item.consequence !== undefined && item.kind !== 'approval' && <p className={css.consequence}>{item.consequence}</p>}
      {item.body !== '' && <p className={css.text}>{item.body}</p>}
      {item.basis !== undefined && <p className={css.caption}>{item.basis}</p>}
      {item.draft !== undefined && (
        <div className={css.draft}>
          {item.draft.subject !== undefined && <div className={css.strong}>{item.draft.subject}</div>}
          <div className={css.caption}>{item.draft.to.map(id => personName(people, id, t)).join(', ')}</div>
          <pre className={css.pre}>{item.draft.body}</pre>
        </div>
      )}
      {item.status === 'withdrawn' && (
        <div className={css.banner} data-v="warning" role="status">
          {t('wasRetiredSoThisRequest', { name: personName(people, item.agent, t) })}
        </div>
      )}
      {error !== undefined && <div className={css.banner} data-v="danger" role="alert">{error}</div>}

      {open && item.kind === 'approval' && (
        <div className={css.dp}>
          <ApprovalCard item={item} agent={agent} t={t} busy={busy}
            onAllow={(scope) => { void run(onAllow(item.id, scope), true) }} onDeny={() => { void run(onDeny(item.id), true) }} />
        </div>
      )}
      {open && (item.kind === 'decision' || item.kind === 'review') && answerRow(
        <>
          <lab.Button v="primary" icon={IconCheckOutlineRegular} {...(busy ? { s: 'disabled' as const } : {})}
            onClick={() => { void run(onAnswer(item.id, { choice: 'approved' }), true) }}>
            {item.kind === 'review' ? t('accept') : t('yesGoAhead')}
          </lab.Button>
          <lab.Button {...(busy ? { s: 'disabled' as const } : {})} onClick={() => { void run(onAnswer(item.id, { choice: 'rejected' }), true) }}>
            {item.kind === 'review' ? t('requestChanges') : t('noHoldOff')}
          </lab.Button>
        </>,
      )}
      {open && item.kind === 'question' && (
        <div className={css.questions}>
          {item.questions.map(question => (
            <div key={question.id} className={css.question}>
              {question.header !== undefined && <span className={css.caption}>{question.header}</span>}
              <div className={css.strong}>{question.question}</div>
              {question.detail !== undefined && <p className={css.caption}>{question.detail}</p>}
              <div className={css.options}>
                {question.options.map(option => (
                  <lab.Button key={option.label} size="sm" {...(busy ? { s: 'disabled' as const } : {})}
                    onClick={() => { void run(onAnswer(item.id, { choice: option.label }), true) }}>{option.label}</lab.Button>
                ))}
              </div>
            </div>
          ))}
          <form className={css.reply} onSubmit={(event) => {
            event.preventDefault()
            if (reply.trim() !== '') void run(onAnswer(item.id, { text: reply.trim() }), true)
          }}>
            <div className={css.grow}>
              <lab.Field label={t('answer')}>
                <input className={css.input} value={reply} placeholder={t('writeYourAnswer')}
                  onChange={(event) => { setReply(event.target.value) }} />
              </lab.Field>
            </div>
            <lab.Button v="primary" type="submit" {...(reply.trim() === '' || busy ? { s: 'disabled' as const } : {})}>{t('send')}</lab.Button>
          </form>
        </div>
      )}
      {open && item.kind === 'failure' && answerRow(
        <>
          {item.toolCall !== undefined && onOpenSession !== undefined && (
            <lab.Button v="primary" onClick={() => { onOpenSession(item.toolCall?.sessionId ?? '') }}>{t('openSession')}</lab.Button>
          )}
          <lab.Button {...(busy ? { s: 'disabled' as const } : {})} onClick={() => { void run(onDismiss(item.id), true) }}>{t('dismiss')}</lab.Button>
        </>,
      )}
      {ack && item.dismissed && answerRow(
        <lab.Button {...(busy ? { s: 'disabled' as const } : {})}
          onClick={() => { void run(onRestore(item.id, item.completion), true) }}>{t('restore')}</lab.Button>,
      )}
      {ack && !item.dismissed && answerRow(
        <lab.Button v="primary" icon={IconCheckOutlineRegular} kbd="E" {...(busy ? { s: 'disabled' as const } : {})}
          onClick={() => { void run(onDismiss(item.id), true) }}>{t('markDone')}</lab.Button>,
      )}
      {!open && !ack && item.status !== 'withdrawn' && (
        <div className={css.outcome} data-tone={item.status === 'denied' ? 'no' : undefined}>
          {item.status === 'denied' ? <IconCloseOutlineRegular size={16} /> : <IconCheckOutlineRegular size={16} />}
          <span className={css.strong}>{outcomeText(item, decider ?? '', t)}</span>
        </div>
      )}
    </div>
  )
}

/** One-line outcome of a closed request: who decided and, for an answer, what was said. */
function outcomeText(item: InboxEntity, decider: string, t: InboxTranslate): string {
  if (item.answer !== undefined) {
    const said = item.answer.text !== '' ? `: ${item.answer.text}` : item.answer.choice === undefined ? '' : ` · ${item.answer.choice}`
    return `${decider === '' ? t('answered') : t('answeredBy', { decider })}${said}`
  }
  const base = item.status === 'denied' ? t('deniedBy', { decider }) : t('allowedBy', { decider })
  return `${base}${decidedScope(item, t)}`
}
