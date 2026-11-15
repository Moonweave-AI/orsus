import { useEffect, useState, type ReactNode } from 'react'
import { Button, IconRefreshOutlineRegular, StateDot, Tag, Tooltip } from '@moonweaveai/dsh-client-ui-primitives'
import { FILTERS, PROPOSAL_DISPLAY, failureKey, formatTime, percent, type SignalsTranslate } from './model.ts'
import type { SignalsKey } from './locales.ts'
import type { SignalsPort } from './port.ts'
import type { SignalsRadarView, SignalsStoryView } from './types.ts'
import css from './Signals.module.css'

/** Port supplied by the registration owner. */
export interface SignalsInjected {
  /** The `signalsPage` Remote namespace. */
  readonly port: SignalsPort
}

/** Props of the signal radar: the injected port and the translator. */
export interface SignalsProps extends SignalsInjected {
  /** Translate in the signal radar namespace. */
  readonly t: SignalsTranslate
  /** Aborted when the member or their current permissions change. */
  readonly accessSignal?: AbortSignal
}

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly key: SignalsKey; readonly busy: boolean }
  | { readonly status: 'ready'; readonly view: SignalsRadarView; readonly busy: boolean; readonly failure?: SignalsKey }

/**
 * Show this week's signal stories with relevance components, routed residents, and proposal state. The first load
 * centers a spinner; a later failure keeps the previous rows and offers a retry. A superseded request is aborted and
 * cannot replace newer rows or report an obsolete failure.
 * @param props - the Remote port and translator.
 * @returns the page, a centered spinner, or a failure with a retry.
 */
export function Signals({ port, t, accessSignal }: SignalsProps): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [filter, setFilter] = useState<string>('all')
  useEffect(() => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    const min = FILTERS.find(row => row.id === filter)?.min
    setLoad(current => current.status === 'loading' ? current : { ...current, busy: true })
    const fail = (key: SignalsKey): void => {
      setLoad(current => current.status === 'ready'
        ? { status: 'ready', view: current.view, busy: false, failure: key }
        : { status: 'failed', key, busy: false })
    }
    void port.listStories(min === undefined ? {} : { minRelevance: min }, signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) setLoad({ status: 'ready', view: result.value, busy: false })
      else fail(failureKey(result.error))
    }, () => {
      if (signal.aborted) return
      fail('error.generic')
    })
    return () => { controller.abort() }
  }, [port, attempt, filter, accessSignal])
  const reload = (): void => { setAttempt(value => value + 1) }

  if (load.status === 'loading') {
    return (
      <div className={css.column}>
        <div className={`${css.loading} ${css.inset}`} role="status" aria-label={t('loading')}><StateDot state="ongoing" /></div>
      </div>
    )
  }
  if (load.status === 'failed') {
    return (
      <article className={css.column}>
        <div className={`${css.loading} ${css.inset}`}>
          <div className={css.failureBlock}>
            <p className={css.failure} role="alert">{t(load.key)}</p>
            <Button variant="outline" size="sm" onClick={reload} disabled={load.busy}>{t('retry')}</Button>
          </div>
        </div>
      </article>
    )
  }
  const { view } = load
  return (
    <article className={css.column} aria-labelledby="signals-title">
      <header className={`${css.heading} ${css.inset}`}>
        <h1 id="signals-title" className={css.title}>{t('panel')}</h1>
        <Tooltip label={t('refresh')} side="bottom">
          <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('refresh')} onClick={reload} disabled={load.busy}>
            <IconRefreshOutlineRegular size={16} />
          </Button>
        </Tooltip>
      </header>
      {load.failure === undefined ? null : (
        <div className={css.notice}>
          <p className={css.failure} role="alert">{t(load.failure)}</p>
          <Button variant="outline" size="sm" onClick={reload} disabled={load.busy}>{t('retry')}</Button>
        </div>
      )}
      <div className={css.toolbar}>
        <label className={css.filter}>
          <span>{t('filter')}</span>
          <select value={filter} onChange={(event) => { setFilter(event.target.value) }}>
            {FILTERS.map(row => <option key={row.id} value={row.id}>{t(row.key)}</option>)}
          </select>
        </label>
        <span className={css.muted}>{t('window', { since: formatTime(view.since) })}</span>
      </div>
      {view.stories.length === 0
        ? <p className={css.empty}>{t(filter === 'all' ? 'empty' : 'emptyFiltered')}</p>
        : <StoryTable stories={view.stories} t={t} />}
      {view.truncated ? <p className={css.muted}>{t('truncated')}</p> : null}
      {view.withheld === 0 ? null : <p className={css.muted}>{t('withheld', { count: view.withheld })}</p>}
    </article>
  )
}

function StoryTable({ stories, t }: { readonly stories: readonly SignalsStoryView[]; readonly t: SignalsTranslate }): ReactNode {
  return (
    <table className={css.table}>
      <thead>
        <tr>
          <th scope="col">{t('column.story')}</th>
          <th scope="col">{t('column.relevance')}</th>
          <th scope="col">{t('column.routed')}</th>
          <th scope="col">{t('column.proposal')}</th>
        </tr>
      </thead>
      <tbody>{stories.map(story => <StoryRow key={story.id} story={story} t={t} />)}</tbody>
    </table>
  )
}

function StoryRow({ story, t }: { readonly story: SignalsStoryView; readonly t: SignalsTranslate }): ReactNode {
  const { score, proposal } = story
  const display = PROPOSAL_DISPLAY[proposal.state]
  return (
    <tr>
      <td data-label={t('column.story')}>
        <p className={css.storyTitle}>{story.title}</p>
        <p className={css.muted}>{t('story.signals', { count: story.signalCount, last: formatTime(story.lastSeen) })}</p>
        {story.trust === 'untrusted' ? <Tag tone="warning">{t('story.untrusted')}</Tag> : null}
        <details className={css.details}>
          <summary>{t('components')}</summary>
          <ul className={css.bullets}>
            <li>{t('component.cosine', { percent: percent(score.cosine) })}</li>
            <li>{t('component.credibility', { percent: percent(score.credibility) })}</li>
            <li>{t('component.novelty', { percent: percent(score.novelty) })}</li>
            {story.matched.length === 0 ? null : <li>{t('matched', { ids: story.matched.join(', ') })}</li>}
            <li>{t('sources', { sources: story.sources.join(', ') })}</li>
          </ul>
          {story.signals.length === 0 ? null : (
            <>
              <p className={css.subTitle}>{t('signalsHeading')}</p>
              <ul className={css.bullets}>
                {story.signals.map((row, index) => <li key={index}>{row.title} · {row.source}</li>)}
              </ul>
            </>
          )}
        </details>
      </td>
      <td data-label={t('column.relevance')}>
        <div className={css.meter}>
          <progress aria-label={story.title} value={score.relevance} max={1} />
          <span>{t('relevance', { percent: percent(score.relevance) })}</span>
        </div>
      </td>
      <td data-label={t('column.routed')}>
        {story.routes.length === 0 ? <span className={css.muted}>{t('route.none')}</span> : (
          <ul className={css.bullets}>
            {story.routes.map(route => (
              <li key={route.residentId}>{t('route.resident', { name: route.residentName, count: route.dutyIds.length })}</li>
            ))}
          </ul>
        )}
      </td>
      <td data-label={t('column.proposal')}>
        <Tag tone={display.tone}>{t(display.key)}</Tag>
        {proposal.title === undefined ? null : <p className={css.muted}>{t('proposal.title', { title: proposal.title })}</p>}
      </td>
    </tr>
  )
}
