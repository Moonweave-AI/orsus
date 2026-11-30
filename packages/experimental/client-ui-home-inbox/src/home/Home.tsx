/** Home: the greeting, quick capture, what waits for the member, and today's timeline, read from the `home` kind. */
import { useRef, useState, type ReactNode } from 'react'
import {
  IconCalendarOutlineRegular, IconCheckOutlineRegular, IconChevronRightOutlineRegular, IconRefreshOutlineRegular, IconRightOutlineRegular,
  IconSlidersTwoOutlineRegular,
  IconWarningTriangleOutlineRegular, Toast, lab,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/dsh-client-ui-slots'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import { Capture } from './Capture.tsx'
import { CustomizeHome } from './CustomizeHome.tsx'
import { AgendaItem, NeedRow } from './Rows.tsx'
import { REMIND_LATER_MS, type CaptureInput, type HomeFields, type HomeNeed, type HomeSectionName } from './entity.ts'
import type { HomeKey } from './locales.ts'
import { greetingKey, reminderClock, type HomeTranslate } from './model.ts'
import type { HomeOutcome, HomeView } from './outcome.ts'
import css from './Home.module.css'

/** Services the registration injects. */
export interface HomeInjected {
  /** Run a Home action and report its outcome. */
  readonly run: (action: string, input: JsonValue) => Promise<HomeOutcome>
  /** Reload the kind after a failed read. */
  readonly reload: () => void
  /** Open the Inbox page; absent when the Host has none. */
  readonly openInbox?: (() => void) | undefined
  /** Open the calendar page; absent when the Host has none. */
  readonly openCalendar?: (() => void) | undefined
  /** Open one inbox item. */
  readonly openItem: (id: string) => void
}

/** Props of the page; the hooks are bound by the renderer from the `hooks` compartment. */
export interface HomeProps extends HomeInjected {
  readonly t: HomeTranslate
  readonly useView: SnapshotSelectorHook<HomeView>
  readonly useLocale: SnapshotSelectorHook<string | undefined>
  /** Aborted when the member or their permissions change; the registration remounts the page then. */
  readonly accessSignal?: AbortSignal
}

interface Notice {
  readonly text: string
  readonly undo?: (() => Promise<HomeOutcome>) | undefined
}

const NEEDS_SHOWN = 4

/**
 * Render Home.
 * @param props - copy, the view source, and the injected services.
 * @returns the page in its loading, error, empty, or data state.
 */
export function Home({ t, useView, useLocale, run, reload, openInbox, openCalendar, openItem }: HomeProps): ReactNode {
  const view = useView(current => current)
  const locale = useLocale(current => current)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [customizing, setCustomizing] = useState(false)
  const busy = useRef(false)
  const home = view.status === 'ready' ? view.home : undefined

  /** Run one action, then show its success text with an undo, or its failure. */
  const act = async (action: string, input: JsonValue, ok: string | null): Promise<boolean> => {
    if (busy.current) return false
    busy.current = true
    try {
      const outcome = await run(action, input)
      if (!outcome.ok) { setNotice({ text: t(outcome.key) }); return false }
      if (ok !== null) setNotice({ text: ok, undo: outcome.undo })
      return true
    } finally {
      busy.current = false
    }
  }
  const capture = (input: CaptureInput): Promise<boolean> => act('capture', input, t('capture.done', { title: input.title }))
  const later = (need: HomeNeed): Promise<boolean> => act('remindLater', { id: need.id }, t('needs.snoozed', { time: reminderClock((home?.now ?? 0) + REMIND_LATER_MS) }))

  const now = home?.now ?? 0
  const date = new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric', weekday: 'long' }).format(now === 0 ? undefined : now)
  const hour = new Date(now === 0 ? Date.now() : now).getHours()
  const hidden = home?.layout.hidden ?? []
  const order = (home?.layout.order ?? ['needs', 'today', 'away']).filter(id => !hidden.includes(id))

  const needsSection = (h: HomeFields | undefined): ReactNode => (
    <section className={css.sec} aria-labelledby="home-needs" key="needs">
      <div className={css.secH}>
        <h2 id="home-needs" className={css.heading}>{t('needs.title')}</h2>
        {h !== undefined && h.needs.length > 0 && <lab.Badge v="warning">{h.needsCount}</lab.Badge>}
        <span className={css.grow} />
        {openInbox !== undefined && <lab.Button v="ghost" size="sm" onClick={openInbox}>{t('needs.openInbox')}<lab.I icon={IconRightOutlineRegular} size={14} /></lab.Button>}
      </div>
      {view.status === 'loading' && <lab.SkeletonRows n={3} avatar={28} label={t('loading')} />}
      {view.status === 'error' && (
        <div className={css.banner} role="alert">
          <IconWarningTriangleOutlineRegular size={16} /><span className={css.grow}>{t('needs.error')}</span>
          <lab.Button size="xs" v="ghost" icon={IconRefreshOutlineRegular} onClick={reload}>{t('retry')}</lab.Button>
        </div>
      )}
      {h !== undefined && h.needs.length === 0 && (
        <div className={css.clear}>
          <span className={css.clearIc}><IconCheckOutlineRegular size={16} /></span>
          <div className={css.col}>
            <span className={`${css.ui} ${css.c1}`}>{t('needs.clear')}</span>
            <span className={`${css.uiReg} ${css.c3}`}>{t('needs.clearHint')}</span>
          </div>
        </div>
      )}
      {h !== undefined && h.needs.length > 0 && (
        <>
          <div className={css.list} role="list">
            {h.needs.slice(0, NEEDS_SHOWN).map(need => (
              <NeedRow key={need.id} t={t} need={need} now={h.now} onOpen={openItem} onLater={(row) => { void later(row) }} />
            ))}
          </div>
          {h.needs.length > NEEDS_SHOWN && openInbox !== undefined && (
            <button type="button" className={`${css.more} ${css.uiReg} ${css.c3}`} onClick={openInbox}>
              {t('needs.more', { count: h.needsCount - NEEDS_SHOWN })}<lab.I icon={IconChevronRightOutlineRegular} size={14} />
            </button>
          )}
        </>
      )}
    </section>
  )

  const todaySection = (h: HomeFields | undefined): ReactNode => (
    <section className={css.sec} aria-labelledby="home-today" key="today">
      <div className={css.secH}>
        <h2 id="home-today" className={css.heading}>{t('today.title')}</h2>
        <span className={css.grow} />
        {openCalendar !== undefined && <lab.Button v="ghost" size="sm" onClick={openCalendar}>{t('today.openCalendar')}<lab.I icon={IconRightOutlineRegular} size={14} /></lab.Button>}
      </div>
      {view.status === 'loading' && <lab.SkeletonRows n={4} avatar={20} label={t('loading')} />}
      {view.status === 'error' && <p className={`${css.uiReg} ${css.c3}`} style={{ padding: '4px 0' }}>{t('today.error')}</p>}
      {h !== undefined && h.today.length === 0 && (
        <lab.EmptyState icon={IconCalendarOutlineRegular} title={t('today.empty')} desc={t('today.emptyHint')} />
      )}
      {h !== undefined && h.today.length > 0 && (
        <div className={css.list} role="list">{h.today.map(row => <AgendaItem key={row.id} t={t} row={row} now={h.now} />)}</div>
      )}
      {h !== undefined && h.later.length > 0 && (
        <div className={css.later}>
          <lab.CollapsedSummary pageKey="home.later" label={t('today.later')} state={t('today.laterCount', { count: h.later.length })}>
            <div className={css.list} role="list">{h.later.map(row => <AgendaItem key={row.id} t={t} row={row} now={h.now} />)}</div>
          </lab.CollapsedSummary>
        </div>
      )}
    </section>
  )

  const awaySection = (h: HomeFields | undefined): ReactNode => {
    if (h?.away === undefined || h.away.length === 0) return null
    return (
      <section className={css.away} aria-label={t('away.title')} key="away">
        <lab.CollapsedSummary pageKey="home.away" label={t('away.label')} state={t('away.state', { count: h.away.length, needs: h.needsCount })}>
          {h.away.map(row => (
            <div key={row.id} className={css.awayR}>
              <span className={`${css.uiReg} ${css.c2} ${css.grow}`}><span className={css.c1} style={{ fontWeight: 500 }}>{row.title}</span></span>
              <span className={css.st} data-v={row.outcome === 'failed' ? 'danger' : 'success'}>{t(row.outcome === 'failed' ? 'away.failed' : 'away.finished')}</span>
            </div>
          ))}
          <div className={css.awayEnd}>
            <lab.Button size="xs" v="ghost" onClick={() => { void act('markAwaySeen', { at: h.now }, t('away.seenDone')) }}>{t('away.seen')}</lab.Button>
          </div>
        </lab.CollapsedSummary>
      </section>
    )
  }
  const sections: Record<HomeSectionName, (h: HomeFields | undefined) => ReactNode> = {
    needs: needsSection, today: todaySection, away: awaySection,
  }

  return (
    <div className={css.hm}>
      <lab.PageFrame width="wide">
        <header className={css.greet}>
          <div className={css.greetText}>
            <h1 className={css.display}>{t(greetingKey(hour), { name: home?.viewerName ?? '' })}</h1>
            <p className={`${css.uiReg} ${css.c3}`}>
              {view.status === 'loading' ? <span style={{ display: 'inline-block', width: 220, height: 12 }}><lab.Skeleton h={12} w={220} /></span> : (
                <>
                  <span className={css.tnum}>{date}</span>
                  {home !== undefined && (
                    <>
                      <span className={css.c4}> · </span>
                      {home.needsCount > 0
                        ? <button type="button" className={css.link} onClick={openInbox}>{t('needYou', { count: home.needsCount })}</button>
                        : <span>{t('nothingNeedsYou')}</span>}
                      {home.running > 0 && <><span className={css.c4}> · </span>{t('running', { count: home.running })}</>}
                    </>
                  )}
                </>
              )}
            </p>
          </div>
          <lab.Button size="sm" v="ghost" icon={IconSlidersTwoOutlineRegular} onClick={() => { setCustomizing(true) }} disabled={home === undefined}>{t('customize')}</lab.Button>
        </header>
        <Capture t={t} viewer={home?.id ?? ''} choices={home?.choices ?? { projects: [], people: [], agents: [] }} openTitles={home?.openTitles ?? []} now={now} onCapture={capture} />
        {order.map(id => sections[id](home))}
        {order.length === 0 && (
          <lab.EmptyState icon={IconCheckOutlineRegular} title={t('hidden.title')} desc={t('hidden.hint')}
            action={<lab.Button size="sm" onClick={() => { void act('setHomeLayout', { order: ['needs', 'today', 'away'], hidden: [] }, t('customize.saved')) }}>{t('hidden.showAll')}</lab.Button>} />
        )}
        {customizing && home !== undefined && (
          <CustomizeHome t={t} layout={home.layout} onClose={() => { setCustomizing(false) }}
            onChange={layout => act('setHomeLayout', layout, t('customize.saved'))} />
        )}
        {notice !== null && (
          <Toast tone="success" text={notice.text} holdMs={8000} onDone={() => { setNotice(null) }}
            {...notice.undo === undefined ? {} : { actions: [{ label: t('undo'), onClick: () => { void notice.undo?.().then((outcome) => { setNotice(outcome.ok ? null : { text: t(outcome.key) }) }) } }] }} />
        )}
      </lab.PageFrame>
    </div>
  )
}

export type { HomeKey }
