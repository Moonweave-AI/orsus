/** The summary view: state, description, activity, comment box, and the reviewers, checks, labels, and links. */
import type { ReactNode } from 'react'
import { Bot, GitBranch, GitCommitHorizontal, GitPullRequest, ListChecks, MessageSquare, Plus } from 'lucide-react'
import { Avatar, Button, IconButton, Tag } from '@moonweaveai/orsus-client-ui-primitives'
import type { MenuEntry } from '@moonweaveai/orsus-client-ui-primitives'
import type { ReviewActivity, ReviewDetail, ReviewLink, ReviewState } from '@moonweaveai/orsus-experimental-code-review/types'
import { ago, CheckIcon, coerceText, Dropdown, hostText, OutsideMarkdown, StateChip, type Translate } from './shared.tsx'
import css from './CodeReview.module.css'

/** Callbacks of the summary view. */
export interface SummaryActions {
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

function ActivityEntry({ entry, now, t }: { entry: ReviewActivity; now: number; t: Translate }): ReactNode {
  const age = ago(entry.at, now, t)
  const body = coerceText(entry.body)
  if (entry.kind === 'commit' || entry.kind === 'state') {
    const state = body as ReviewState
    return (
      <li className={css.event}>
        <span className={css.eventIcon}>
          {entry.kind === 'commit' ? <GitCommitHorizontal size={14} aria-hidden="true" /> : <GitPullRequest size={14} aria-hidden="true" />}
        </span>
        <span className={css.eventText}>
          {entry.kind === 'commit'
            ? `${t('activity.commit', { author: entry.author })}: ${body}`
            : t('activity.state', {
              author: entry.author,
              state: ['open', 'draft', 'merged', 'closed'].includes(state) ? t(`state.${state}`) : state,
            })}
        </span>
        <span className={css.muted}>{age}</span>
      </li>
    )
  }
  return (
    <li className={css.entry}>
      <Avatar name={entry.author} size={24} />
      <div className={css.entryBody}>
        <div className={css.entryHead}>
          <strong>{entry.author}</strong>
          {entry.verdict !== undefined && <span className={css.muted}>{t(`activity.${entry.verdict}`)}</span>}
          <span className={css.muted}>{age}</span>
        </div>
        {body.trim() !== '' && <OutsideMarkdown text={body} t={t} />}
      </div>
    </li>
  )
}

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
    if (body.trim() === '') return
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
        onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) submit() }} />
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
export function Summary({ detail, now, busy, comment, onComment, actions, onReason, t }: {
  detail: ReviewDetail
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
  return (
    <div className={css.summary}>
      <div className={css.main}>
        <div className={css.where}>
          <StateChip state={item.state} t={t} />
          <span>{t('where', { repository: item.repository, reference: item.reference, source: item.source })}</span>
        </div>
        <h2 className={css.title}>{item.title}</h2>
        <div className={css.byline}>
          <Bot size={14} aria-hidden="true" />
          <span>{item.author}</span>
          <span className={css.muted}>{ago(item.updatedAt, now, t)}</span>
          <GitBranch size={14} aria-hidden="true" />
          <code>{item.from}</code>
          <span aria-hidden="true">→</span>
          <code>{item.into}</code>
        </div>
        {detail.conflicts.length > 0 && (
          <div className={css.notice} data-tone="warn" role="status">{t('conflicts', { files: detail.conflicts.join(', ') })}</div>
        )}
        {coerceText(detail.description).trim() === ''
          ? <p className={css.muted}>{t('description.empty')}</p>
          : <OutsideMarkdown text={coerceText(detail.description)} t={t} />}
        <h3 className={css.heading}>{t('activity')}</h3>
        <ul className={css.activity}>
          {detail.activity.map(entry => <ActivityEntry key={entry.id} entry={entry} now={now} t={t} />)}
        </ul>
        <CommentBox detail={detail} body={comment} onBody={onComment} send={actions.comment} onReason={onReason} busy={busy} t={t} />
      </div>
      <div className={css.side}>
        <Section title={t('side.reviewers')} action={(
          <Chooser label={t('side.reviewers.add')} choices={detail.reviewerChoices} selected={reviewers} ability={abilities.reviewers}
            onToggle={(name) => { actions.setReviewers(toggled(reviewers, name)) }} onReason={onReason} t={t} />
        )}>
          {detail.reviewers.length === 0 && <p className={css.muted}>{t('side.reviewers.none')}</p>}
          {detail.reviewers.map(reviewer => (
            <div key={reviewer.name} className={css.sideRow}>
              <Avatar name={reviewer.name} size={20} />
              <span className={css.grow}>{reviewer.name}</span>
              <span className={css.muted} title={reviewer.stale === true ? t('reviewer.stale') : undefined}>
                {t(`reviewer.${reviewer.verdict}`)}{reviewer.stale === true ? ' *' : ''}
              </span>
            </div>
          ))}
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
            : <div className={css.tags}>{detail.labels.map(label => <Tag key={label.name} tone="neutral">{label.name}</Tag>)}</div>}
        </Section>
        <Section title={t('side.linked')}>
          {detail.linked.length === 0 && <p className={css.muted}>{t('side.linked.none')}</p>}
          {detail.linked.map(link => <Linked key={`${link.kind}:${link.id}`} link={link} openSession={actions.openSession} t={t} />)}
        </Section>
      </div>
    </div>
  )
}
