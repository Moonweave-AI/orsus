/** The summary view: state, description, activity, comment box, and the reviewers, checks, labels, and links. */
import type { ReactNode } from 'react'
import { ArrowRight, Check, CircleDashed, CircleX, ListChecks, MessageSquare, Plus, X } from 'lucide-react'
import { Avatar, Button, IconButton, isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'
import type { MenuEntry } from '@moonweaveai/orsus-client-ui-primitives'
import type { ReviewDetail, ReviewFiles, ReviewLink } from '@moonweaveai/orsus-experimental-code-review/types'
import { CheckIcon, coerceText, Dropdown, hostText, StateChip, type Translate } from './shared.tsx'
import { ActivityTimeline, Description, When } from './ActivityTimeline.tsx'
import { DiscussionIndex, DiscussionTimeline } from './Discussion.tsx'
import styles from './Summary.module.css'
import css from './CodeReview.module.css'

/** Callbacks of the summary view. */
export interface SummaryActions {
  readonly reply?: (thread: string, body: string) => Promise<boolean>
  readonly resolve?: (thread: string, resolved: boolean) => void
  readonly fix?: (note: string) => void
  readonly showChanges?: () => void
  readonly comment: (body: string) => Promise<boolean>
  readonly setLabels: (labels: readonly string[]) => void
  readonly setReviewers: (reviewers: readonly string[]) => void
  readonly openSession: (sessionId: string) => void
}

function toggled(values: readonly string[], value: string): string[] {
  return values.includes(value) ? values.filter(entry => entry !== value) : [...values, value]
}

function durationText(ms: number, t: Translate): string {
  return ms < 60_000 ? t('duration.s', { n: String(Math.round(ms / 1000)) }) : t('duration.m', { n: String(Math.round(ms / 60_000)) })
}

const REVIEW_ICONS = { approved: Check, 'changes-requested': X, requested: CircleDashed, commented: MessageSquare } as const

function CommentBox({ detail, body, onBody, send, onReason, busy, t }: {
  detail: ReviewDetail
  body: string
  onBody: (body: string) => void
  send: SummaryActions['comment']
  onReason: (reason: string) => void
  busy: boolean
  t: Translate
}): ReactNode {
  const ability = detail.abilities.comment
  const submit = (): void => {
    if (busy || body.trim() === '') return
    if (!ability.able) {
      if (ability.reason !== undefined) onReason(hostText(ability.reason, t))
      return
    }
    void send(body.trim()).then((stored) => { if (stored) onBody('') })
  }
  return (
    <div className={css.commentBox}>
      <textarea className={css.textarea} value={body} rows={1} aria-label={t('comment.placeholder')}
        placeholder={t('comment.placeholder')} onChange={(event) => { onBody(event.target.value) }}
        onKeyDown={(event) => {
          if (!isComposingKey(event) && !event.altKey && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            submit()
          }
        }} />
      <Button size="sm" variant="secondary" disabled={body.trim() === ''} loading={busy} onClick={submit}>{t('comment.send')}</Button>
    </div>
  )
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }): ReactNode {
  return (
    <section className={css.sideSection} aria-label={title}>
      <div className={css.sideHead}><h3>{title}</h3>{action}</div>
      {children}
    </section>
  )
}

function Chooser({ label, choices, selected, ability, onToggle, onReason, t }: {
  label: string
  choices: readonly string[]
  selected: readonly string[]
  ability: ReviewDetail['abilities']['labels']
  onToggle: (value: string) => void
  onReason: (reason: string) => void
  t: Translate
}): ReactNode {
  const items: MenuEntry[] = [...new Set([...choices, ...selected])].map(value => ({ id: value, label: value }))
  return (
    <Dropdown items={items} selectedIds={selected} onSelect={onToggle}
      anchor={(toggle, open) => (
        <IconButton icon={Plus} size="xs" label={label} aria-expanded={open}
          onClick={() => {
            if (ability.able) toggle()
            else if (ability.reason !== undefined) onReason(hostText(ability.reason, t))
          }} />
      )} />
  )
}

function Linked({ link, openSession, t }: { link: ReviewLink; openSession: (id: string) => void; t: Translate }): ReactNode {
  if (link.kind === 'session') {
    return (
      <button type="button" className={css.linkRow} onClick={() => { openSession(link.id) }}>
        <MessageSquare size={14} aria-hidden="true" /><span>{t('link.session', { label: link.label })}</span>
      </button>
    )
  }
  const content = <><ListChecks size={14} aria-hidden="true" /><span>{link.label}</span></>
  return link.url === undefined || !/^https?:\/\//i.test(link.url)
    ? <span className={css.linkRow}>{content}</span>
    : <a className={css.linkRow} href={link.url} target="_blank" rel="noreferrer noopener">{content}</a>
}

/**
 * Render the summary of one review.
 * @param props - the review, the current time, callbacks, and translator.
 * @returns the two columns.
 */
export function Summary({ detail, files, now, busy, comment, onComment, actions, onReason, t }: {
  detail: ReviewDetail
  files?: ReviewFiles | undefined
  now: number
  busy: boolean
  comment: string
  onComment: (body: string) => void
  actions: SummaryActions
  onReason: (reason: string) => void
  t: Translate
}): ReactNode {
  const { item, abilities } = detail
  const reviewers = detail.reviewers.filter(reviewer => reviewer.asked === true).map(reviewer => reviewer.name)
  const labels = detail.labels.map(label => label.name)
  const discussion = { detail, files, actions, t, now, busy }
  return (
    <div data-discussion-root="" className={styles.summary}>
      <header className={styles.header}>
        <div className={styles.where}>
          <StateChip state={item.state} t={t} />
          <span title={item.source} aria-label={t('where', {
            repository: item.repository, reference: item.reference, source: item.source,
          })}>{item.repository} {item.reference}</span>
        </div>
        <h2 className={styles.title}>{item.title}</h2>
        <div className={styles.byline}>
          <Avatar name={item.author} size={24} />
          <strong>{item.author}</strong>
          <When at={item.updatedAt} now={now} t={t} />
          <span className={styles.branches}>
            <span title={item.from}>{item.from}</span>
            <ArrowRight size={15} aria-hidden="true" />
            <span title={item.into}>{item.into}</span>
          </span>
        </div>
      </header>
      <div className={styles.main}>
        <Description text={coerceText(detail.description)} t={t} />
        <section aria-label={t('activity')} className={styles.activity}>
          <DiscussionTimeline {...discussion} />
          <ActivityTimeline entries={detail.activity} now={now} t={t} />
        </section>
        <CommentBox detail={detail} body={comment} onBody={onComment} send={actions.comment} onReason={onReason} busy={busy} t={t} />
      </div>
      <aside className={styles.meta} aria-label={t('timeline.metadata')}>
        <DiscussionIndex {...discussion} />
        <Section title={t('side.reviewers')} action={(
          <Chooser label={t('side.reviewers.add')} choices={detail.reviewerChoices} selected={reviewers} ability={abilities.reviewers}
            onToggle={(name) => { actions.setReviewers(toggled(reviewers, name)) }} onReason={onReason} t={t} />
        )}>
          {detail.reviewers.length === 0 && <p className={css.muted}>{t('side.reviewers.none')}</p>}
          {detail.reviewers.map((reviewer) => {
            const Icon = REVIEW_ICONS[reviewer.verdict]
            return (
              <div key={reviewer.name} className={styles.reviewer} data-verdict={reviewer.verdict}>
                <Icon size={14} aria-hidden="true" />
                <Avatar name={reviewer.name} size={18} />
                <span className={css.grow} title={reviewer.name}>{reviewer.name}</span>
                <span className={styles.outcome}>
                  {t(`reviewer.${reviewer.verdict}`)}
                  {reviewer.stale === true && <> · {t('reviewer.stale')}</>}
                </span>
              </div>
            )
          })}
        </Section>
        <Section title={t('side.checks')}>
          {detail.checks.length === 0 && <p className={css.muted}>{t('side.checks.none')}</p>}
          {detail.checks.map((check) => {
            const right = check.detail ?? (check.durationMs === undefined ? t(`check.${check.state}`) : durationText(check.durationMs, t))
            return (
              <div key={check.name} className={css.sideRow}>
                <CheckIcon state={check.state} />
                {check.url !== undefined && /^https?:\/\//i.test(check.url)
                  ? <a className={css.grow} href={check.url} target="_blank" rel="noreferrer noopener">{check.name}</a>
                  : <span className={css.grow}>{check.name}</span>}
                <span className={css.muted} aria-label={t(`check.${check.state}`)}>{right}</span>
              </div>
            )
          })}
        </Section>
        <Section title={t('side.labels')} action={(
          <Chooser label={t('side.labels.add')} choices={detail.labelChoices.map(label => label.name)} selected={labels}
            ability={abilities.labels} onToggle={(name) => { actions.setLabels(toggled(labels, name)) }} onReason={onReason} t={t} />
        )}>
          {detail.labels.length === 0
            ? <p className={css.muted}>{t('side.labels.none')}</p>
            : (
              <div className={styles.labels}>
                {detail.labels.map(label => (
                  <span key={label.name}>
                    <i aria-hidden="true"
                      style={{ backgroundColor: /^#[a-f0-9]{6}$/i.test(label.color ?? '') ? label.color : undefined }} />
                    {label.name}
                  </span>
                ))}
              </div>
            )}
        </Section>
        {detail.conflicts.length > 0 && (
          <div className={styles.conflict} role="status">
            <CircleX size={14} aria-hidden="true" />
            {t('conflicts', { files: detail.conflicts.join(', ') })}
          </div>
        )}
        <Section title={t('side.linked')}>
          {detail.linked.length === 0 && <p className={css.muted}>{t('side.linked.none')}</p>}
          {detail.linked.map(link => <Linked key={`${link.kind}:${link.id}`} link={link} openSession={actions.openSession} t={t} />)}
        </Section>
      </aside>
    </div>
  )
}
