import { useEffect, useId, useState, type ReactNode } from 'react'
import { Button, IconRefreshOutlineRegular, IconGoalOutlineRegular, Pill, Tag, Tooltip } from '@moonweaveai/dsh-client-ui-primitives'
import { FILTERS, PROPOSAL_DISPLAY, failureKey, formatTime, percent, type SignalsTranslate } from './model.ts'
import type { SignalsKey } from './locales.ts'
import type { SignalsPort } from './port.ts'
import type { SignalsRadarView, SignalsStoryView } from './types.ts'
import css from './Signals.module.css'

/** Port supplied by the registration owner. */
export interface SignalsInjected {
  /** The `signalsPage` Remote namespace. */
  readonly port: SignalsPort
  /** Create a Space task draft from a visible signal story. */
  readonly createTask?: (title: string) => Promise<boolean>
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
export function Signals({ port, t, accessSignal, createTask }: SignalsProps): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [source, setSource] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const rowPrefix = useId()
  const [workingStory, setWorkingStory] = useState<string | null>(null)
  const [taskFailure, setTaskFailure] = useState(false)
  const makeTask = async (story: SignalsStoryView): Promise<void> => {
    if (createTask === undefined || workingStory !== null || accessSignal?.aborted === true) return
    setWorkingStory(story.id)
    setTaskFailure(false)
    try {
      const created = await createTask(story.title.trim().slice(0, 200))
      setTaskFailure(!created)
    } catch {
      setTaskFailure(true)
    } finally {
      setWorkingStory(null)
    }
  }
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
        <div className={`${css.loading} ${css.inset}`} role="status" aria-label={t('loading')}><span /><span /><span /></div>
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
  const sourceCounts = new Map<string, number>()
  for (const story of view.stories) {
    for (const name of new Set(story.sources)) sourceCounts.set(name, (sourceCounts.get(name) ?? 0) + 1)
  }
  const activeSource = source !== null && sourceCounts.has(source) ? source : null
  const stories = activeSource === null ? view.stories : view.stories.filter(story => story.sources.includes(activeSource))
  const choose = (id: string): void => {
    setSelected(id)
    const row = document.getElementById(rowPrefix + id)
    row?.focus({ preventScroll: true })
    row?.scrollIntoView?.({ block: 'nearest' })
  }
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
      {taskFailure ? <p className={css.failure} role="alert">{t('task.failed')}</p> : null}
      <div className={css.radarLayout}>
        <aside className={css.radarSide} aria-label={t('radar.title')}>
          <h2>{t('radar.title')}</h2><p className={css.muted}>{t('radar.hint')}</p>
          <div className={css.radarPlot}>
            <span className={css.radarRing} /><span className={css.radarRing} /><span className={css.radarRing} />
            {stories.map((story, index) => {
              const angle = index * (Math.PI * (3 - Math.sqrt(5)))
              const radius = 8 + 36 * (1 - story.score.relevance)
              return <button type="button" key={story.id} className={css.radarPoint}
                aria-label={story.title} title={story.title} aria-pressed={selected === story.id}
                style={{ left: `${50 + Math.cos(angle) * radius}%`, top: `${50 + Math.sin(angle) * radius}%` }}
                onClick={() => { choose(story.id) }} />
            })}
          </div>
          <label className={css.filter}>
            <span>{t('filter')}</span>
            <select value={filter} onChange={(event) => { setFilter(event.target.value); setSelected(null) }}>
              {FILTERS.map(row => <option key={row.id} value={row.id}>{t(row.key)}</option>)}
            </select>
          </label>
          {sourceCounts.size === 0 ? null : <section className={css.sources}>
            <h2>{t('radar.sources')}</h2>
            {[...sourceCounts].map(([name, count]) => <button type="button" key={name} aria-pressed={name === activeSource}
              onClick={() => { setSource(name === activeSource ? null : name); setSelected(null) }}>
              <span>{name}</span><small>{count}</small></button>)}
          </section>}
        </aside>
        <section className={css.storyColumn}>
          <div className={css.toolbar}>
            <div className={css.sourceFilter}>
              <Pill active={activeSource === null} aria-pressed={activeSource === null}
                onClick={() => { setSource(null); setSelected(null) }}>
                {t('radar.allSources')}</Pill>
              {activeSource === null ? null : <Pill active aria-pressed onClick={() => { setSource(null); setSelected(null) }}>
                {activeSource}</Pill>}
            </div>
            <span className={css.muted}>{t('window', { since: formatTime(view.since) })}</span>
          </div>
          {stories.length === 0 ? <div className={css.empty}><IconGoalOutlineRegular size={20} />
            <p>{t(filter === 'all' && activeSource === null ? 'empty' : 'emptyFiltered')}</p>
            {filter === 'all' && activeSource === null ? null : <Button size="sm" variant="outline" onClick={() => { setFilter('all'); setSource(null); setSelected(null) }}>{t('radar.clear')}</Button>}
          </div> : <StoryTable stories={stories} selected={selected} rowPrefix={rowPrefix} t={t}
            working={workingStory !== null} onTask={createTask === undefined ? undefined : makeTask} />}
        </section>
      </div>
      {view.truncated ? <p className={css.muted}>{t('truncated')}</p> : null}
      {view.withheld === 0 ? null : <p className={css.muted}>{t('withheld', { count: view.withheld })}</p>}
    </article>
  )
}

type StoryActions = {
  readonly working: boolean
  readonly onTask: ((story: SignalsStoryView) => Promise<void>) | undefined
}

function StoryTable({ stories, selected, rowPrefix, t, ...actions }: StoryActions & {
  readonly stories: readonly SignalsStoryView[]
  readonly selected: string | null
  readonly rowPrefix: string
  readonly t: SignalsTranslate
}): ReactNode {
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
      <tbody>{stories.map(story => <StoryRow {...actions} key={story.id} id={rowPrefix + story.id}
        selected={selected === story.id} story={story} t={t} />)}</tbody>
    </table>
  )
}

function StoryRow({ story, id, selected, t, working, onTask }: StoryActions & {
  readonly story: SignalsStoryView
  readonly id: string
  readonly selected: boolean
  readonly t: SignalsTranslate
}): ReactNode {
  const { score, proposal } = story
  const display = PROPOSAL_DISPLAY[proposal.state]
  return (
    <tr id={id} tabIndex={-1} data-selected={selected}>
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
        {onTask === undefined ? null : <Button size="sm" variant="ghost" disabled={working}
          onClick={() => { void onTask(story) }}>{t('task.create')}</Button>}
      </td>
    </tr>
  )
}
