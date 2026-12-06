import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  lab, IconBranchOutlineRegular, IconChecklistOutlineRegular, IconInfoOutlineRegular, IconMessagesOutlineRegular,
  IconQuestionOutlineRegular, IconShieldOutlineRegular, IconWarningTriangleOutlineRegular, IconCloseOutlineRegular,
  IconCheckOutlineRegular, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { InboxEntity, PersonEntity } from '../kinds.ts'
import type { ApprovalCards } from '../shared/approval-cards.ts'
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
  /** Exact-change cards of sensitive calls. */
  readonly cards?: ApprovalCards | undefined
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
  cards,
}: ReadingProps) {
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState<string>()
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
    if (!outcome.ok) {
      setError(outcome.reason)
      setAttempt(n => n + 1)
    }
    else if (leaves) onDone()
  }
  const approvalLive = useRef({ open, kind: item.kind, id: item.id, repeatable: item.repeatable, busy, onAllow, onDeny, run })
  approvalLive.current = { open, kind: item.kind, id: item.id, repeatable: item.repeatable, busy, onAllow, onDeny, run }
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const cur = approvalLive.current
      if (!cur.open || cur.kind !== 'approval' || cur.busy) return
      if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest('input, textarea, select, [contenteditable]') !== null)) return
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault()
        void cur.run(cur.onAllow(cur.id, cur.repeatable ? 'session' : 'once'), true)
      } else if (!event.metaKey && !event.ctrlKey && !event.altKey && (event.key === 'd' || event.key === 'D')) {
        event.preventDefault()
        void cur.run(cur.onDeny(cur.id), true)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [])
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
          <span className={css.actor}><lab.Avatar kind="agent" name={agent.name} size={16} /><b>{personName(people, item.agent, t)}</b></span>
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
        <lab.Button size="xs" v="ghost" onClick={() => { void run(onRead(item.id, item.unread), false) }}>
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
          <ApprovalCard
            key={attempt}
            item={item}
            agent={agent}
            t={t}
            busy={busy}
            globalKeys={false}
            cards={cards}
            onAllow={(scope) => {
              if (!busy) void run(onAllow(item.id, scope), true)
            }}
            onDeny={() => {
              if (!busy) void run(onDeny(item.id), true)
            }}
          />
        </div>
      )}
      {open && (item.kind === 'decision' || item.kind === 'review') && (
        <div className={css.dp}>
          <lab.DecisionPanel
            header={false}
            kindLabel={kindLabel(item.kind, t)}
            answerStyle="buttons"
            options={[
              { id: 'approved', label: item.kind === 'review' ? t('accept') : t('yesGoAhead'), recommended: true },
              { id: 'rejected', label: item.kind === 'review' ? t('requestChanges') : t('noHoldOff'), decline: true },
            ]}
            onChoose={(option) => {
              if (!busy) void run(onAnswer(item.id, { choice: option.id }), true)
            }}
          />
        </div>
      )}
      {open && item.kind === 'question' && (
        <div className={css.questions}>
          {item.questions.length === 0
            ? (
              <lab.DecisionPanel
                header={false}
                kindLabel={kindLabel(item.kind, t)}
                answerStyle="list"
                options={[]}
                freeText={{ placeholder: t('writeYourAnswer') }}
                onChoose={(_option, extra) => {
                  if (!busy && extra?.text !== undefined) void run(onAnswer(item.id, { text: extra.text }), true)
                }}
              />
            )
            : item.questions.map(question => (
              <div key={question.id} className={css.question}>
                {question.header !== undefined && <span className={css.caption}>{question.header}</span>}
                <div className={css.strong}>{question.question}</div>
                {question.detail !== undefined && <p className={css.caption}>{question.detail}</p>}
                <lab.DecisionPanel
                  header={false}
                  kindLabel={kindLabel(item.kind, t)}
                  answerStyle="list"
                  options={question.options.map((option, idx) => ({
                    id: option.label,
                    label: option.label,
                    desc: option.description,
                    recommended: idx === 0,
                  }))}
                  freeText={{ placeholder: t('writeYourAnswer') }}
                  onChoose={(option, extra) => {
                    if (busy) return
                    if (extra?.text !== undefined) void run(onAnswer(item.id, { text: extra.text }), true)
                    else void run(onAnswer(item.id, { choice: option.label }), true)
                  }}
                />
              </div>
            ))}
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
