/** Home: the greeting, quick capture, what waits for the member, and today's timeline, read from the `home` kind. */
import { useRef, useState, type ReactNode } from 'react'
import {
  BrandMark, EntityRichText, IconCalendarOutlineRegular, IconCheckOutlineRegular, IconChevronRightOutlineRegular,
  IconCloseOutlineRegular, IconEnhanceOutlineRegular, IconFolderKanbanOutlineRegular, IconRefreshOutlineRegular,
  IconRightOutlineRegular, IconSlidersTwoOutlineRegular, IconUserOutlineRegular, IconWarningTriangleOutlineRegular,
  Toast, kit,
  Skeleton, SkeletonRows, Button, EmptyState,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { Capture } from './Capture.tsx'
import { CustomizeHome } from './CustomizeHome.tsx'
import { IconEyeOff } from './icons.tsx'
import { AgendaItem, NeedRow } from './Rows.tsx'
import {
  REMIND_LATER_MS, type CaptureInput, type HomeAgendaRow, type HomeFields, type HomeNeed, type HomeSectionName,
} from './entity.ts'
import type { HomeKey } from './locales.ts'
import { DUE_CHOICES, greetingKey, reminderClock, type DueChoice, type HomeTranslate } from './model.ts'
import type { HomeOutcome, HomeView } from './outcome.ts'
import { isSpaceEmptyForTour, type TourSpaceStatus } from './tour.ts'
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
  /** Open the Projects page; absent when the Host has none. */
  readonly openProjects?: (() => void) | undefined
  /** Open one inbox item. */
  readonly openItem: (id: string) => void
  /** Open the interactive 5-step guided tour; absent when the tour overlay is not mounted. */
  readonly onOpenTour?: (() => void) | undefined
}

/** Props of the page; the hooks are bound by the renderer from the `hooks` compartment. */
export interface HomeProps extends HomeInjected {
  readonly t: HomeTranslate
  readonly useView: SnapshotSelectorHook<HomeView>
  readonly useLocale: SnapshotSelectorHook<string | undefined>
  /** Optional live Space counts hook used to highlight the guided tour on an empty Space. */
  readonly useTourStatus?: SnapshotSelectorHook<TourSpaceStatus> | undefined
  /** Aborted when the member or their permissions change; the registration remounts the page then. */
  readonly accessSignal?: AbortSignal
}

interface Notice {
  readonly text: string
  readonly tone: 'success' | 'danger'
  readonly undo?: (() => Promise<HomeOutcome>) | undefined
}

const NEEDS_SHOWN = 4
const DAY_MS = 86_400_000
const LEGACY_DEBUG_SUMMARY_RE = /^workspace\s+(?:tasks|goals|projects)\s*\(/iu

function isLegacyDebugInsight(title: string | undefined, body: string | undefined): boolean {
  const normalizedTitle = (title ?? '').trim().toLowerCase()
  const normalizedBody = (body ?? '').trim()
  if (normalizedTitle === 'cold-start' || normalizedTitle === 'idle-exploration') return true
  if (LEGACY_DEBUG_SUMMARY_RE.test(normalizedBody) || normalizedBody.includes('Workspace tasks (')) return true
  return false
}

function dueDayFor(choice: DueChoice, now: number): number | null {
  if (choice === 'none') return null
  const todayDay = Math.floor(now / DAY_MS)
  if (choice === 'today') return todayDay
  if (choice === 'tomorrow') return todayDay + 1
  const weekday = new Date(now).getDay()
  return todayDay + (((8 - weekday) % 7) || 7)
}

function TourWelcomeBanner({
  t, home, useTourStatus, onOpenTour,
}: {
  readonly t: HomeTranslate
  readonly home: HomeFields | undefined
  readonly useTourStatus?: SnapshotSelectorHook<TourSpaceStatus> | undefined
  readonly onOpenTour: () => void
}): ReactNode {
  const status = useTourStatus?.(current => current)
  const isEmpty = status !== undefined
    ? isSpaceEmptyForTour(home, status)
    : home !== undefined
      && !home.onboarding.dismissed
      && home.choices.projects.length === 0
      && home.openTitles.length === 0
      && home.today.length === 0
      && home.later.length === 0
  if (!isEmpty) return null
  return (
    <section className={css.tourBanner} aria-label={t('tour.bannerTitle')}>
      <span className={css.tourBannerIcon} aria-hidden="true"><BrandMark size={20} label="" /></span>
      <div className={css.tourBannerText}>
        <h2 className={css.tourBannerTitle}>{t('tour.bannerTitle')}</h2>
        <p className={`${css.uiReg} ${css.c2}`}>{t('tour.bannerDesc')}</p>
      </div>
      <Button variant="secondary" size="sm" icon={<IconEnhanceOutlineRegular size={16} />} onClick={onOpenTour}>
        {t('tour.startButton')}
      </Button>
    </section>
  )
}

/**
 * Render Home.
 * @param props - copy, the view source, and the injected services.
 * @returns the page in its loading, error, empty, or data state.
 */
export function Home({
  t, useView, useLocale, useTourStatus, run, reload, openInbox, openCalendar, openProjects, openItem, onOpenTour,
}: HomeProps): ReactNode {
  const view = useView(current => current)
  const locale = useLocale(current => current)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [customizing, setCustomizing] = useState(false)
  const [dismissedIcebreakerId, setDismissedIcebreakerId] = useState<string | null>(null)
  const busy = useRef(false)
  const home = view.status === 'ready' ? view.home : undefined

  const now = home?.now ?? 0

  /** Run one action, then show its success text with an undo, or its failure. */
  const act = async (action: string, input: JsonValue, ok: string): Promise<boolean> => {
    if (busy.current) return false
    busy.current = true
    try {
      const outcome = await run(action, input)
      if (!outcome.ok) { setNotice({ text: t(outcome.key), tone: 'danger' }); return false }
      setNotice({ text: ok, tone: 'success', undo: outcome.undo })
      return true
    } finally {
      busy.current = false
    }
  }
  const capture = (input: CaptureInput): Promise<boolean> => act('capture', input, t('capture.done', { title: input.title }))
  const createProject = async (name: string): Promise<string | undefined> => {
    if (busy.current) return undefined
    busy.current = true
    try {
      const outcome = await run('createProject', { name })
      if (!outcome.ok) { setNotice({ text: t(outcome.key), tone: 'danger' }); return undefined }
      setNotice({ text: t('capture.projectCreated', { name }), tone: 'success', undo: outcome.undo })
      return typeof outcome.value === 'string' ? outcome.value : undefined
    } finally {
      busy.current = false
    }
  }
  const later = (need: HomeNeed): Promise<boolean> => act('remindLater', { id: need.id }, t('needs.snoozed', { time: reminderClock(now + REMIND_LATER_MS) }))
  const toggleTask = (row: HomeAgendaRow): void => {
    void act('updateTask', { id: row.id, patch: { status: row.done ? 'todo' : 'done' } }, t(row.done ? 'task.reopened' : 'task.done'))
  }
  const taskMenu = (row: HomeAgendaRow, h: HomeFields): kit.MenuEntry[] => {
    const dueLabel: Record<DueChoice, string> = {
      none: t('due.none'), today: t('due.today'), tomorrow: t('due.tomorrow'), monday: t('due.monday'),
    }
    const currentDay = row.dueAt === undefined ? null : Math.floor(row.dueAt / DAY_MS)
    const rescheduleItems: kit.MenuEntry[] = DUE_CHOICES.map((choice) => {
      const target = dueDayFor(choice, h.now)
      return {
        id: choice,
        label: dueLabel[choice],
        checked: currentDay === target,
        onSelect: () => { void act('updateTask', { id: row.id, patch: { due: target } }, t('task.rescheduled')) },
      }
    })
    const people = [
      ...h.choices.people.map(person => ({ id: person.id, name: person.name })),
      ...h.choices.agents.map(agent => ({ id: agent.id, name: agent.name })),
    ]
    const reassignItems: kit.MenuEntry[] = people.map(person => ({
      id: person.id,
      label: person.name,
      checked: row.who?.id === person.id,
      onSelect: () => { void act('updateTask', { id: row.id, patch: { assignee: person.id } }, t('task.reassigned', { name: person.name })) },
    }))
    return [
      { id: 'done', label: row.done ? t('task.reopen') : t('task.markDone'), icon: IconCheckOutlineRegular, onSelect: () => { toggleTask(row) } },
      { type: 'submenu', id: 'move', label: t('task.reschedule'), icon: IconCalendarOutlineRegular, items: rescheduleItems },
      ...reassignItems.length === 0 ? [] : [{ type: 'submenu' as const, id: 'who', label: t('task.reassign'), icon: IconUserOutlineRegular, items: reassignItems }],
      ...openProjects === undefined ? [] : [{ id: 'open', label: t('task.openProjects'), icon: IconFolderKanbanOutlineRegular, onSelect: openProjects }],
      { type: 'sep' },
      { id: 'del', label: t('task.delete'), danger: true, onSelect: () => { void act('deleteTask', { id: row.id }, t('task.deleted', { title: row.title })) } },
    ]
  }

  const date = new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric', weekday: 'long' }).format(now === 0 ? undefined : now)
  const hour = new Date(now === 0 ? Date.now() : now).getHours()
  const hidden = home?.layout.hidden ?? []
  const order = (home?.layout.order ?? ['needs', 'today', 'away']).filter(id => !hidden.includes(id))

  const needsSection = (h: HomeFields | undefined): ReactNode => (
    <section className={css.sec} aria-labelledby="home-needs" key="needs">
      <div className={css.secH}>
        <h2 id="home-needs" className={css.heading}>{t('needs.title')}</h2>
        {h !== undefined && h.needs.length > 0 && <span className={css.needsCount}>{h.needsCount}</span>}
        <span className={css.grow} />
        {openInbox !== undefined && <Button variant="ghost" size="sm" onClick={openInbox}>{t('needs.openInbox')}<kit.I icon={IconRightOutlineRegular} size={14} /></Button>}
      </div>
      {view.status === 'loading' && <SkeletonRows rows={3} avatar label={t('loading')} />}
      {view.status === 'error' && (
        <div className={css.banner} role="alert">
          <IconWarningTriangleOutlineRegular size={16} /><span className={css.grow}>{t('needs.error')}</span>
          <Button size="xs" variant="ghost" icon={<IconRefreshOutlineRegular size={14} />} onClick={reload}>{t('retry')}</Button>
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
              {t('needs.more', { count: h.needs.length - NEEDS_SHOWN })}<kit.I icon={IconChevronRightOutlineRegular} size={14} />
            </button>
          )}
        </>
      )}
    </section>
  )

  const renderAgendaRow = (row: HomeAgendaRow, h: HomeFields): ReactNode => (
    <AgendaItem key={row.id} t={t} row={row} now={h.now}
      onToggle={row.type === 'task' ? () => { toggleTask(row) } : undefined}
      menu={row.type === 'task' ? taskMenu(row, h) : undefined} />
  )

  const todaySection = (h: HomeFields | undefined): ReactNode => (
    <section className={css.sec} aria-labelledby="home-today" key="today">
      <div className={css.secH}>
        <h2 id="home-today" className={css.heading}>{t('today.title')}</h2>
        <span className={css.grow} />
        {openCalendar !== undefined && <Button variant="ghost" size="sm" onClick={openCalendar}>{t('today.openCalendar')}<kit.I icon={IconRightOutlineRegular} size={14} /></Button>}
      </div>
      {view.status === 'loading' && <SkeletonRows rows={4} avatar label={t('loading')} />}
      {view.status === 'error' && <p className={`${css.uiReg} ${css.c3}`} style={{ padding: '4px 0' }}>{t('today.error')}</p>}
      {h !== undefined && h.today.length === 0 && (
        <EmptyState icon={<IconCalendarOutlineRegular size={20} />} title={t('today.empty')} body={t('today.emptyHint')} />
      )}
      {h !== undefined && h.today.length > 0 && (
        <div className={css.list} role="list">{h.today.map(row => renderAgendaRow(row, h))}</div>
      )}
      {h !== undefined && h.later.length > 0 && (
        <div className={css.later}>
          <kit.CollapsedSummary pageKey="home.later" label={t('today.later')} state={t('today.laterCount', { count: h.later.length })}>
            <div className={css.list} role="list">{h.later.map(row => renderAgendaRow(row, h))}</div>
          </kit.CollapsedSummary>
        </div>
      )}
    </section>
  )

  const awaySection = (h: HomeFields | undefined): ReactNode => {
    if (h?.away === undefined || h.away.length === 0) return null
    return (
      <section className={css.away} aria-label={t('away.title')} key="away">
        <kit.CollapsedSummary pageKey="home.away" label={t('away.label')} state={t('away.state', { count: h.away.length, needs: h.needsCount })}>
          {h.away.map(row => (
            <div key={row.id} className={css.awayR}>
              <span className={`${css.uiReg} ${css.c2} ${css.grow}`}><span className={css.c1} style={{ fontWeight: 500 }}>{row.title}</span></span>
              <span className={css.st} data-v={row.outcome === 'failed' ? 'danger' : 'success'}>{t(row.outcome === 'failed' ? 'away.failed' : 'away.finished')}</span>
            </div>
          ))}
          <div className={css.awayEnd}>
            <Button size="xs" variant="ghost" onClick={() => { void act('markAwaySeen', { at: h.now }, t('away.seenDone')) }}>{t('away.seen')}</Button>
          </div>
        </kit.CollapsedSummary>
      </section>
    )
  }
  const proactiveSection = (h: HomeFields | undefined): ReactNode => {
    const proactive = h?.proactive
    if (proactive === undefined) return null
    const visibleIcebreaker = proactive.icebreaker !== undefined
      && proactive.icebreaker.id !== dismissedIcebreakerId
      && !isLegacyDebugInsight(proactive.icebreaker.title, proactive.icebreaker.summary)
      ? proactive.icebreaker
      : undefined
    const visibleDigests = proactive.digests.filter(item => !isLegacyDebugInsight(item.title, item.body))
    const visibleThoughts = proactive.thoughts.filter(thought => !isLegacyDebugInsight(thought.topic, thought.summary))
    const hasContent = visibleIcebreaker !== undefined
      || visibleDigests.length > 0
      || visibleThoughts.length > 0
    if (!hasContent) return null
    return (
      <section className={css.sec} aria-labelledby="home-proactive" data-home-proactive="">
        <div className={css.secH}>
          <h2 id="home-proactive" className={css.heading}>{t('proactive.home.title')}</h2>
          {proactive.runningTasks > 0 && (
            <span className={`${css.caption} ${css.c3}`}>
              {t('proactive.home.running', { count: proactive.runningTasks })}
            </span>
          )}
        </div>
        <div className={css.proactiveCard}>
          {visibleIcebreaker !== undefined && (
            <div className={css.proactiveRow}>
              <div className={`${css.col} ${css.grow} ${css.proactiveCopy}`}>
                <span className={css.proactiveTitle}>{visibleIcebreaker.title}</span>
                <p className={css.proactiveBody}><EntityRichText text={visibleIcebreaker.summary} /></p>
              </div>
              <div className={css.proactiveActions}>
                {openInbox !== undefined && (
                  <Button size="xs" variant="ghost" onClick={openInbox}>
                    {t('needs.review')}
                  </Button>
                )}
                <button
                  type="button"
                  className={css.proactiveDismissBtn}
                  aria-label={t('proactive.action.dismiss')}
                  title={t('proactive.action.dismiss')}
                  onClick={() => { setDismissedIcebreakerId(visibleIcebreaker.id) }}
                >
                  <IconCloseOutlineRegular size={14} />
                </button>
              </div>
            </div>
          )}
          {visibleDigests.map(item => (
            <div key={item.id} className={css.proactiveRow}>
              <div className={`${css.col} ${css.grow} ${css.proactiveCopy}`}>
                <span className={css.proactiveTitle}>{item.title}</span>
                <p className={css.proactiveBody}><EntityRichText text={item.body} /></p>
              </div>
              <div className={css.proactiveActions}>
                <Button
                  size="xs"
                  variant="primary"
                  onClick={() => { void act('promoteDigest', { id: item.id }, t('proactive.action.promoted')) }}
                >
                  {t('proactive.action.promote')}
                </Button>
                <button
                  type="button"
                  className={css.proactiveDismissBtn}
                  aria-label={t('proactive.action.dismiss')}
                  title={t('proactive.action.dismiss')}
                  onClick={() => { void act('dismissDigest', { id: item.id }, t('proactive.action.dismissed')) }}
                >
                  <IconCloseOutlineRegular size={14} />
                </button>
              </div>
            </div>
          ))}
          {visibleThoughts.map(thought => (
            <div key={thought.id} className={css.proactiveRow}>
              <div className={`${css.col} ${css.grow} ${css.proactiveCopy}`}>
                <span className={css.proactiveTitle}>{thought.topic}</span>
                <p className={css.proactiveBody}><EntityRichText text={thought.summary} /></p>
              </div>
              <div className={css.proactiveActions}>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => { void act('promoteThought', { id: thought.id }, t('proactive.action.promoted')) }}
                >
                  {t('proactive.action.promote')}
                </Button>
                <button
                  type="button"
                  className={css.proactiveDismissBtn}
                  aria-label={t('proactive.action.dismiss')}
                  title={t('proactive.action.dismiss')}
                  onClick={() => { void act('dismissThought', { id: thought.id }, t('proactive.action.dismissed')) }}
                >
                  <IconCloseOutlineRegular size={14} />
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
    )
  }

  const sections: Record<HomeSectionName, (h: HomeFields | undefined) => ReactNode> = {
    needs: needsSection, today: todaySection, away: awaySection,
  }

  return (
    <div className={css.hm}>
      <kit.PageFrame width="wide">
        <header className={css.greet}>
          <div className={css.greetText}>
            <h1 className={css.display}>
              {(() => {
                const key = greetingKey(hour)
                const viewerName = home?.viewerName.trim() ?? ''
                return viewerName === '' ? t(`${key}.noName`) : t(key, { name: viewerName })
              })()}
            </h1>
            <p className={`${css.uiReg} ${css.c3}`}>
              {view.status === 'loading' ? <span style={{ display: 'inline-block', width: 220, height: 12 }}><Skeleton height={12} width={220} /></span> : (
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
          <div className={css.greetActions}>
            {onOpenTour !== undefined && (
              <Button
                size="sm"
                variant="ghost"
                aria-label={t('tour.reopenButton')}
                icon={<IconEnhanceOutlineRegular size={16} />}
                onClick={onOpenTour}
              >
                <span className={css.greetBtnLabel}>{t('tour.reopenButton')}</span>
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              aria-label={t('customize')}
              icon={<IconSlidersTwoOutlineRegular size={16} />}
              onClick={() => { setCustomizing(true) }}
              disabled={home === undefined}
            >
              <span className={css.greetBtnLabel}>{t('customize')}</span>
            </Button>
          </div>
        </header>
        {onOpenTour !== undefined && (
          <TourWelcomeBanner t={t} home={home} useTourStatus={useTourStatus} onOpenTour={onOpenTour} />
        )}
        <Capture t={t} viewer={home?.id ?? ''} choices={home?.choices ?? { projects: [], people: [], agents: [] }} openTitles={home?.openTitles ?? []} now={now} onCapture={capture} onCreateProject={createProject} />
        {proactiveSection(home)}
        {order.map(id => sections[id](home))}
        {order.length === 0 && (
          <EmptyState icon={<IconEyeOff size={20} />} title={t('hidden.title')} body={t('hidden.hint')}
            action={<Button variant="secondary" size="sm" onClick={() => { void act('setHomeLayout', { order: ['needs', 'today', 'away'], hidden: [] }, t('customize.saved')) }}>{t('hidden.showAll')}</Button>} />
        )}
        {customizing && home !== undefined && (
          <CustomizeHome t={t} layout={home.layout} onClose={() => { setCustomizing(false) }}
            onChange={layout => act('setHomeLayout', layout, t('customize.saved'))} />
        )}
        {notice !== null && (
          <Toast
            {...notice.tone === 'success' ? { tone: 'success' as const } : { icon: <IconWarningTriangleOutlineRegular /> }}
            text={notice.text}
            holdMs={8000}
            onDone={() => { setNotice(null) }}
            {...notice.undo !== undefined
              ? { actions: [{ label: t('undo'), onClick: () => { void notice.undo?.().then((outcome) => { setNotice(outcome.ok ? null : { text: t(outcome.key), tone: 'danger' }) }) } }] }
              : {}}
          />
        )}
      </kit.PageFrame>
    </div>
  )
}

export type { HomeKey }
