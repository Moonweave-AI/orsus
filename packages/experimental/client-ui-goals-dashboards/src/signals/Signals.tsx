import { useEffect, useId, useState, type CSSProperties, type ReactNode } from 'react'
import { Button, IconRefreshOutlineRegular, IconGoalOutlineRegular, IconSettingsOutlineRegular, PageFrame, Switch, Tag, Tooltip } from '@moonweaveai/dsh-client-ui-primitives'
import { FILTERS, PROPOSAL_DISPLAY, failureKey, formatTime, percent, severity, type SignalsTranslate } from './model.ts'
import type { SignalsKey } from './locales.ts'
import type { SignalsPort } from './port.ts'
import type { SignalsRadarView, SignalsTaskReference, SignalsStoryView } from './types.ts'
import { SourcesSheet, StorySheet } from './RadarSheets.tsx'
import css from './Signals.module.css'
import insight from '../client/insight-page.module.css'

/** Port supplied by the registration owner. */
export interface SignalsInjected {
  /** The `signalsPage` Remote namespace. */
  readonly port: SignalsPort
  /** Open a linked task through the active Space navigation. */
  readonly openTask?: (task: SignalsTaskReference, label: string, signal: AbortSignal) => Promise<boolean>
  /** Subscribe to changes to dispatch admission or execution. */
  readonly subscribeDispatches?: (refresh: () => void) => () => void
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
export function Signals({ port, t, accessSignal, openTask, subscribeDispatches }: SignalsProps): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [source, setSource] = useState<string | null>(null)
  const rowPrefix = useId()
  const [storyId, setStoryId] = useState<string | null>(null)
  const [sourcesOpen, setSourcesOpen] = useState(false)
  const [notice, setNotice] = useState<SignalsKey>()
  const [filter, setFilter] = useState('all')
  const [level, setLevel] = useState('all')
  const [saved, setSaved] = useState(false)
  useEffect(() => subscribeDispatches?.(() => { setAttempt(value => value + 1) }), [subscribeDispatches])
  useEffect(() => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    const min = FILTERS.find(row => row.id === filter)?.min
    setLoad(current => current.status === 'loading' ? current : { ...current, busy: true })
    const fail = (key: SignalsKey): void => {
      setLoad(current => current.status === 'ready' && key !== 'error.forbidden' && key !== 'error.unauthenticated'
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
        <div className={css.loading} role="status" aria-label={t('loading')}><span /><span /><span /></div>
      </div>
    )
  }
  if (load.status === 'failed') {
    return (
      <article className={css.column}>
        <div className={css.loading}>
          <div className={css.failureBlock}>
            <p className={css.failure} role="alert">{t(load.key)}</p>
            <Button variant="outline" size="sm" onClick={reload} disabled={load.busy}>{t('retry')}</Button>
          </div>
        </div>
      </article>
    )
  }
  const { view } = load
  const detail = view.stories.find(story => story.id === storyId)
  const sourceCounts = new Map<string, number>()
  for (const story of view.stories) {
    for (const name of new Set(story.sources)) sourceCounts.set(name, (sourceCounts.get(name) ?? 0) + 1)
  }
  const sourceNames = [...sourceCounts.keys()]
  const sectorWidth = 360 / Math.max(1, sourceNames.length)
  const sourcePeaks = new Map<string, number>()
  for (const story of view.stories) {
    for (const name of story.sources) sourcePeaks.set(name, Math.max(sourcePeaks.get(name) ?? 0, story.score.relevance))
  }
  const sectors = sourceNames.map((name, index) => {
    const tone = severity(sourcePeaks.get(name) ?? 0).tone
    const start = index * sectorWidth
    const gap = Math.min(2, sectorWidth / 4)
    return `var(--radar-${tone}) ${start}deg ${start + sectorWidth - gap}deg, transparent ${start + sectorWidth - gap}deg ${start + sectorWidth}deg`
  })
  const activeSource = source !== null && sourceCounts.has(source) ? source : null
  const stories = view.stories.filter(story => (activeSource === null || story.sources.includes(activeSource))
    && (level === 'all' || severity(story.score.relevance).tone === level) && (!saved || story.saved === true))
  const filtered = filter !== 'all' || activeSource !== null || level !== 'all' || saved
  const clearFilters = (): void => {
    setFilter('all')
    setSource(null)
    setLevel('all')
    setSaved(false)
  }
  return (
    <PageFrame title={t('panel')} className={css.column ?? ''} subtitle={t('subtitle', { count: stories.length })}
      actions={<div className={css.sheetActions}>
        {port.listSources === undefined ? null : <Button size="sm" icon={<IconSettingsOutlineRegular size={14} />}
          onClick={() => { setSourcesOpen(true) }}>{t('source.manage')}</Button>}
        <Tooltip label={t('refresh')} side="bottom">
          <Button variant="ghost" size="sm" aria-label={t('refresh')} onClick={reload} disabled={load.busy}>
            <IconRefreshOutlineRegular size={16} />
          </Button>
        </Tooltip>
      </div>}>
      {load.failure === undefined ? null : (
        <div className={css.notice}>
          <p className={css.failure} role="alert">{t(load.failure)}</p>
          <Button variant="outline" size="sm" onClick={reload} disabled={load.busy}>{t('retry')}</Button>
        </div>
      )}
      {notice === undefined ? null : <p role="status">{t(notice)}</p>}
      {view.stories.length === 0 ? null : <SignalMetrics stories={stories} t={t} />}
      <div className={css.filters}>
        <select value={level} aria-label={t('severity.label')} onChange={(event) => { setLevel(event.target.value) }}>
          <option value="all">{t('severity.all')}</option>
          <option value="danger">{t('severity.urgent')}</option>
          <option value="warning">{t('severity.watch')}</option>
          <option value="info">{t('severity.info')}</option>
        </select>
        <select value={activeSource ?? ''} aria-label={t('radar.sources')} onChange={(event) => { setSource(event.target.value || null) }}>
          <option value="">{t('radar.allSources')}</option>
          {sourceNames.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
        <select value={filter} aria-label={t('filter')} onChange={(event) => { setFilter(event.target.value) }}>
          {FILTERS.map(row => <option key={row.id} value={row.id}>{t(row.key)}</option>)}
        </select>
        <label className={css.saved}>{t('savedOnly')}
          <Switch label={t('savedOnly')} checked={saved} onChange={setSaved} />
        </label>
      </div>
      <div className={css.radarLayout}>
        <aside className={css.radarSide} aria-label={t('radar.title')}>
          <h2>{t('radar.title')}</h2><p className={css.muted}>{t('radar.hint')}</p>
          <div className={css.radarPlot}
            style={sectors.length === 0 ? undefined : { '--radar-sectors': `conic-gradient(from ${-sectorWidth / 2}deg, ${sectors.join(', ')})` } as CSSProperties}>
            <span className={css.radarRing} /><span className={css.radarRing} /><span className={css.radarRing} />
            {sourceNames.map((name, index) => {
              const angle = index / sourceCounts.size * 2 * Math.PI - Math.PI / 2
              return <span key={name} className={css.spoke} aria-hidden="true"
                style={{ transform: `rotate(${angle}rad)` }} />
            })}
            {stories.map((story, index) => {
              const sourceIndex = sourceNames.indexOf(story.sources[0] ?? '')
              const angle = Math.max(0, sourceIndex) / Math.max(1, sourceCounts.size) * 2 * Math.PI
                - Math.PI / 2 + (index % 7 - 3) * 0.1
              const radius = 8 + 36 * (1 - story.score.relevance)
              const level = severity(story.score.relevance)
              return <Tooltip key={story.id} label={story.title}>
                <button type="button" className={css.radarPoint} aria-label={story.title} data-severity={level.tone}
                  style={{ left: `${50 + Math.cos(angle) * radius}%`, top: `${50 + Math.sin(angle) * radius}%`, '--radar-point-size': `${5 + 6 * story.score.relevance}px` } as CSSProperties}
                  onClick={() => { setStoryId(story.id) }} />
              </Tooltip>
            })}
          </div>
          <ul className={css.legend}>
            <li data-severity="danger">{t('severity.urgent')}</li><li data-severity="warning">{t('severity.watch')}</li><li>{t('severity.info')}</li>
          </ul>
          {sourceCounts.size === 0 ? null : <section className={css.sources}>
            <h2>{t('radar.sources')}</h2>
            {[...sourceCounts].map(([name, count]) => <button type="button" key={name} aria-pressed={name === activeSource}
              onClick={() => { setSource(name === activeSource ? null : name) }}>
              <span>{name}</span><small>{count}</small></button>)}
          </section>}
        </aside>
        <section className={css.storyColumn}>
          {stories.length === 0 ? <div className={css.empty}><IconGoalOutlineRegular size={24} />
            <p>{t(filtered ? 'emptyFiltered' : 'empty')}</p>
            {filtered ? <Button size="sm" onClick={clearFilters}>{t('radar.clear')}</Button> : null}
          </div> : <StoryTable stories={stories} rowPrefix={rowPrefix} t={t} openStory={setStoryId} />}
        </section>
      </div>
      <p className={css.muted}>{t('window', { since: formatTime(view.since) })}</p>
      {view.truncated ? <p className={css.muted}>{t('truncated')}</p> : null}
      {view.withheld === 0 ? null : <p className={css.muted}>{t('withheld', { count: view.withheld })}</p>}
      {sourcesOpen ? <SourcesSheet port={port} t={t} accessSignal={accessSignal} refresh={reload}
        canManage={view.canManageSources !== false}
        onClose={() => { setSourcesOpen(false) }} /> : null}
      {detail === undefined ? null : <StorySheet key={detail.id} story={detail} port={port} t={t} accessSignal={accessSignal}
        refresh={reload} openTask={openTask} onClose={() => { setStoryId(null) }} onDone={(kind) => { setNotice(`triage.done.${kind}`) }} />}
    </PageFrame>
  )
}

function StoryTable({ stories, rowPrefix, t, openStory }: {
  readonly openStory: (id: string) => void
  readonly stories: readonly SignalsStoryView[]
  readonly rowPrefix: string
  readonly t: SignalsTranslate
}): ReactNode {
  return (
    <table className={css.table} role="table">
      <thead role="rowgroup">
        <tr role="row">
          <th scope="col" role="columnheader">{t('column.story')}</th>
          <th scope="col" role="columnheader">{t('column.relevance')}</th>
          <th scope="col" role="columnheader">{t('column.routed')}</th>
          <th scope="col" role="columnheader">{t('column.proposal')}</th>
        </tr>
      </thead>
      <tbody role="rowgroup">{stories.map(story => <StoryRow openStory={openStory} key={story.id} id={rowPrefix + story.id}
        story={story} t={t} />)}</tbody>
    </table>
  )
}

function StoryRow({ story, id, t, openStory }: {
  readonly openStory: (id: string) => void
  readonly story: SignalsStoryView
  readonly id: string
  readonly t: SignalsTranslate
}): ReactNode {
  const { score, proposal } = story
  const display = PROPOSAL_DISPLAY[proposal.state]
  const level = severity(score.relevance)
  return (
    <tr id={id} tabIndex={-1} data-severity={level.tone} role="row">
      <td className={css.storyCell} role="cell">
        <span className={css.sourceInitial} aria-hidden="true">{story.sources[0]?.slice(0, 1).toUpperCase()}</span>
        <div className={css.storyMain}>
          <div className={css.storyMeta}><span className={css.severity} data-severity={level.tone}>{t(level.key)}</span><span>{story.sources.join(', ')} · {formatTime(story.lastSeen)}</span></div>
          <button type="button" className={css.storyTitle} onClick={() => { openStory(story.id) }}>{story.title}</button>
          {story.signals[0]?.title !== undefined && story.signals[0].title !== story.title
            ? <p className={css.storyDescription}>{story.signals[0].title}</p> : null}
          {story.trust === 'untrusted' ? <Tag tone="warning">{t('story.untrusted')}</Tag> : null}
          <details className={css.details}>
            <summary>{t('components')}</summary>
            <p className={css.muted}>{t('story.signals', { count: story.signalCount, last: formatTime(story.lastSeen) })}</p>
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
        </div>
      </td>
      <td className={css.relevanceCell} role="cell">
        <div className={css.meter}>
          <progress className={css.srOnly} aria-label={story.title} value={score.relevance} max={1} />
          <svg viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="18" />
            <circle cx="22" cy="22" r="18" pathLength="100" strokeDasharray={`${percent(score.relevance)} 100`} /></svg>
          <span>{t('relevance', { percent: percent(score.relevance) })}</span>
        </div>
      </td>
      <td className={css.routing} role="cell">
        {story.routes.length === 0 ? <span className={css.muted}>{t('route.none')}</span> : (
          <ul className={css.bullets}>
            {story.routes.map(route => (
              <li key={route.residentId}>{t('route.resident', { name: route.residentName, count: route.dutyIds.length })}</li>
            ))}
          </ul>
        )}
      </td>
      <td className={css.proposal} role="cell">
        <Tag tone={display.tone}>{t(display.key)}</Tag>
        {proposal.title === undefined ? null : <p className={css.muted}>{t('proposal.title', { title: proposal.title })}</p>}
      </td>
    </tr>
  )
}

const DAY_MS = 86_400_000

function dailyActivity(stories: readonly SignalsStoryView[], now: number): number[] {
  return Array.from({ length: 7 }, (_, index) => {
    const start = now - (6 - index) * DAY_MS
    return stories.filter(story => story.lastSeen >= start - DAY_MS && story.lastSeen < start).length
  })
}

function SignalTrend({ data, tone }: { readonly data: readonly number[]; readonly tone: 'danger' | 'warning' | 'success' }): ReactNode {
  const max = Math.max(1, ...data)
  const points = data.map((count, index) => `${index / (data.length - 1) * 100},${22 - count / max * 18}`).join(' ')
  return <svg className={css.trend} data-tone={tone} viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
    <polygon points={`0,24 ${points} 100,24`} fill="currentColor" opacity="0.1" />
    <polyline points={points} fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" />
  </svg>
}

function SignalMetrics({ stories, t }: { readonly stories: readonly SignalsStoryView[]; readonly t: SignalsTranslate }): ReactNode {
  const urgent = stories.filter(story => severity(story.score.relevance).tone === 'danger')
  const watch = stories.filter(story => severity(story.score.relevance).tone === 'warning')
  const average = stories.length === 0 ? 0 : percent(stories.reduce((sum, story) => sum + story.score.relevance, 0) / stories.length)
  const tasks = stories.filter(story => story.task !== undefined)
  const now = Date.now()
  return <dl className={insight.metrics}>
    <div className={insight.metric}><dt>{t('metrics.urgent')}</dt><dd>{urgent.length}</dd>
      <span className={insight.metricCaption}>{t(urgent.length === 0 ? 'metrics.calm' : 'metrics.review')}</span>
      <SignalTrend data={dailyActivity(urgent, now)} tone="danger" /></div>
    <div className={insight.metric}><dt>{t('metrics.watch')}</dt><dd>{watch.length}</dd>
      <span className={insight.metricCaption}>{t('metrics.watchCaption')}</span>
      <SignalTrend data={dailyActivity(watch, now)} tone="warning" /></div>
    <div className={insight.metric}><dt>{t('metrics.relevance')}</dt><dd>{average}<small>%</small></dd>
      <progress aria-label={t('metrics.relevance')} value={average} max={100} /></div>
    <div className={insight.metric}><dt>{t('metrics.tasks')}</dt><dd>{tasks.length}<small>/ {stories.length}</small></dd>
      <span className={insight.metricCaption}>{t('metrics.tasksCaption')}</span>
      <SignalTrend data={dailyActivity(tasks, now)} tone="success" /></div>
  </dl>
}
