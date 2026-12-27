/** Review activity in reverse order, grouped only across adjacent events. */
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Bot, ChevronDown, ChevronRight, GitCommitHorizontal, GitPullRequest, MessageSquare, MessagesSquare } from 'lucide-react'
import { Avatar, relativeTime, relativeTimeFormat } from '@moonweaveai/orsus-client-ui-primitives'
import type { ReviewActivity, ReviewState } from '@moonweaveai/orsus-experimental-code-review/types'
import { isReviewBot } from './Discussion.tsx'
import { ReviewBody } from './ReviewBody.tsx'
import { coerceText, type Translate } from './shared.tsx'
import styles from './Summary.module.css'

const formats = new Map<string, ReturnType<typeof relativeTimeFormat>>()

/**
 * Show elapsed time with the exact local date available on hover.
 * @param props - Event timestamp, current time and translator.
 * @returns A local time label for a dated event.
 */
export function When({ at, now, t }: { at: number; now: number; t: Translate }): ReactNode {
  const locale = t('lang')
  const format = formats.get(locale) ?? relativeTimeFormat(locale)
  formats.set(locale, format)
  const { unit, n } = relativeTime(at, now)
  const date = new Date(at)
  if (!Number.isFinite(date.getTime())) return null
  return (
    <time dateTime={date.toISOString()} title={date.toLocaleString(locale)} className={styles.age}>
      {unit === 'now' ? t('time.now') : format(-n, unit)}
    </time>
  )
}

/**
 * Keep the complete sanitized Markdown tree, including disclosure and image state, when expanding.
 * @param props - Review description and translator.
 * @returns A disclosure and an expansion control when the rendered body overflows.
 */
export function Description({ text, t }: { text: string; t: Translate }): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const [long, setLong] = useState(false)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element || expanded) return
    const measure = (): void => {
      if (element.clientHeight > 0) setLong(element.scrollHeight > element.clientHeight + 1)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    if (element.firstElementChild) observer.observe(element.firstElementChild)
    return () => { observer.disconnect() }
  }, [text, expanded])
  return (
    <details className={styles.description} open>
      <summary><ChevronRight size={13} aria-hidden="true" />{t('timeline.description')}</summary>
      {text.trim() === '' ? <p className={styles.age}>{t('description.empty')}</p> : (
        <>
          <div id={id} ref={ref} className={styles.prose} data-clipped={!expanded || undefined}
            onFocusCapture={(event) => {
              if (event.target.getBoundingClientRect().bottom > event.currentTarget.getBoundingClientRect().bottom) setExpanded(true)
            }}>
            <ReviewBody text={text} t={t} />
          </div>
          {long && (
            <button type="button" className={styles.more} aria-expanded={expanded} aria-controls={id}
              onClick={() => { setExpanded(!expanded) }}>
              {t(expanded ? 'timeline.less' : 'timeline.more')}<ChevronDown size={14} aria-hidden="true" />
            </button>
          )}
        </>
      )}
    </details>
  )
}

function Commit({ entry, now, t }: { entry: ReviewActivity; now: number; t: Translate }): ReactNode {
  const subject = coerceText(entry.body)
  const url = entry.url === undefined ? null : URL.parse(entry.url)
  const id = entry.commit?.slice(0, 8)
  return (
    <div className={styles.commit}>
      <span title={subject}>{subject || t('activity.commit', { author: entry.author })}</span>
      {url && !url.username && !url.password && (url.protocol === 'https:' || url.protocol === 'http:') ? (
        <a href={url.href} target="_blank" rel="noopener noreferrer" aria-label={t('timeline.commit', { id: id ?? subject })}>
          {id ?? entry.author}
        </a>
      ) : <span className={styles.age}>{entry.author}</span>}
      <When at={entry.at} now={now} t={t} />
    </div>
  )
}

function EventRow({ entry, now, t }: { entry: ReviewActivity; now: number; t: Translate }): ReactNode {
  const body = coerceText(entry.body)
  if (entry.kind === 'commit') return <Commit entry={entry} now={now} t={t} />
  if (entry.kind === 'state') {
    const state = body as ReviewState
    return (
      <div className={styles.inline}>
        {t('activity.state', {
          author: entry.author,
          state: ['open', 'draft', 'merged', 'closed'].includes(state) ? t(`state.${state}`) : state,
        })}
        <When at={entry.at} now={now} t={t} />
      </div>
    )
  }
  return (
    <article className={styles.note}>
      <div className={styles.inline}>
        <Avatar size={20} name={entry.author} />
        <strong>{entry.author}</strong>
        {isReviewBot(entry.author) && <span className={styles.bot}>{t('timeline.bot')}</span>}
        {entry.kind === 'review' && <span>{t(`activity.${entry.verdict ?? 'comment'}`)}</span>}
        <When at={entry.at} now={now} t={t} />
      </div>
      {body.trim() !== '' && <ReviewBody text={body} t={t} />}
    </article>
  )
}

type Group = [ReviewActivity, ...ReviewActivity[]]

function groupEntries(entries: readonly ReviewActivity[]): Group[] {
  const groups: Group[] = []
  for (const entry of entries.toReversed()) {
    const group = groups.at(-1)
    const prior = group?.[0]
    if (group && prior?.kind === entry.kind && entry.kind !== 'state'
      && (entry.kind === 'commit' || prior.author === entry.author)) group.push(entry)
    else groups.push([entry])
  }
  return groups
}

/**
 * Consecutive commits and repeated notes by one account occupy a single expandable row.
 * @param props - Events in server order, current time and translator.
 * @returns Newest event groups first.
 */
export function ActivityTimeline({ entries, now, t }: { entries: readonly ReviewActivity[]; now: number; t: Translate }): ReactNode {
  return (
    <ol className={styles.events} aria-label={t('activity')}>
      {groupEntries(entries).map((group) => {
        const first = group[0]
        const bot = isReviewBot(first.author)
        const Icon = first.kind === 'commit' ? GitCommitHorizontal : first.kind === 'state' ? GitPullRequest
          : bot ? Bot : first.kind === 'review' ? MessagesSquare : MessageSquare
        const label = first.kind === 'commit' ? 'timeline.commits' : first.kind === 'review' ? 'timeline.reviews'
          : bot ? 'timeline.bots' : 'timeline.comments'
        return (
          <li key={first.id} className={styles.event}>
            <span className={styles.marker}><Icon size={15} aria-hidden="true" /></span>
            {group.length === 1 ? <EventRow entry={first} now={now} t={t} /> : (
              <details>
                <summary>
                  {t(label, { author: first.author, count: String(group.length) })}
                  <When at={first.at} now={now} t={t} />
                  <ChevronRight size={14} aria-hidden="true" />
                </summary>
                {group.map(entry => <EventRow key={entry.id} entry={entry} now={now} t={t} />)}
              </details>
            )}
          </li>
        )
      })}
    </ol>
  )
}
