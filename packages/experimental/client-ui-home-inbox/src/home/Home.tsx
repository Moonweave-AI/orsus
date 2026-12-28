/**
 * Home: single unified page component rendering the greeting & written summary, unified ask/capture composer,
 * `'Waiting for you'`, `'Working now'`, `'Today'`, `'Your projects'`, `'Pick up again'`, and `'Away & agent notes'`.
 * With no data yet, the same sections render their setup invitations without a second page or route.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/Home
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, EmptyState, IconWarningTriangleOutlineRegular, Toast, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { InboxApprovalDialog, type InboxDecisionAction } from '../inbox/ApprovalDialog.tsx'
import type { InboxEntity } from '../inbox/kinds.ts'
import { sandboxNote, withSandboxWords, wordedText } from '../inbox/request.ts'
import { NO_CAPTURE_SHORTCUT } from './capture-shortcut.ts'
import { Capture, type GiveWorkRequest } from './Capture.tsx'
import { CustomizeHome } from './CustomizeHome.tsx'
import {
  HOME_SECTION_IDS, REMIND_LATER_MS,
  type CaptureInput, type HomeAgendaRow, type HomeFields, type HomeNeed, type HomeSectionName,
} from './entity.ts'
import {
  buildHomeTaskMenu, fallbackDecisionCall,
  type HomeInjected, type HomeNotice, type HomeProps, type HomeRecentPages,
} from './home-actions.ts'
import css from './Home.module.css'
import { homeFigures } from './figures.ts'
import { useKeptHeights } from './kept-heights.ts'
import type { HomeKey } from './locales.ts'
import { reminderClock } from './model.ts'
import { AwayAndNotesSection, PickupSection } from './PickupAndAway.tsx'
import { ProjectsSection } from './ProjectsSection.tsx'
import type { HomeRecent } from './recents.ts'
import { HomeHeroSummary } from './summary.tsx'
import { TodaySection } from './TodaySection.tsx'
import { WaitingSection } from './WaitingSection.tsx'
import { WeekSection } from './WeekSection.tsx'
import { WorkingSection } from './WorkingSection.tsx'
import { EMPTY_HOME_SLICES, deriveHomeLiveSnapshot, type WorkingAgentRow } from './workspace-data.ts'

const EMPTY_RECENTS: readonly HomeRecent[] = []

/**
 * Render the single unified Home page across loading, error, fresh-invitation, and active workspace states.
 * @param props - copy, view/workspace hooks, and injected actions.
 * @returns the Home page element.
 */
export function Home({
  t, useView, useWorkspace, useCustomizing, useLocale, run, reload,
  openInbox, openCalendar, openProjects, openTask, openGoals, openAgents, openApps, setupFolder, invitePeople,
  openSession, startNewSession, openDoc, openFile, openChannel, onAsk,
  openItem, activityTitle, requestTitle, requestDetail, tInbox, approvalCards, decideInbox,
  useRecents, setRecents, openRecent, useViewer, useCaptureShortcut,
  topbarMounted, setCustomizingOpen, onVisibleMount,
}: HomeProps): ReactNode {
  const captureShortcut = useCaptureShortcut?.(value => value) ?? NO_CAPTURE_SHORTCUT
  const locked = useViewer?.(value => value) === true ? t('viewer.reason') : undefined
  const view = useView(current => current)
  const slices = useWorkspace?.(current => current) ?? EMPTY_HOME_SLICES
  const locale = useLocale(current => current)
  const home = view.status === 'ready' ? view.home : undefined
  const memberId = home?.id ?? ''
  const memberRecents = useRecents?.(all => all[memberId]) ?? EMPTY_RECENTS

  const [notice, setNotice] = useState<HomeNotice | null>(null)
  const [localCustomizing, setLocalCustomizing] = useState(false)
  const externalCustomizing = useCustomizing?.(open => open) ?? false
  const customizing = useCustomizing !== undefined ? externalCustomizing : localCustomizing
  const setCustomizing = (open: boolean): void => {
    if (setCustomizingOpen !== undefined) setCustomizingOpen(open)
    else setLocalCustomizing(open)
  }

  const [inspectingApproval, setInspectingApproval] = useState<InboxEntity | null>(null)
  const [giveWork, setGiveWork] = useState<GiveWorkRequest | undefined>(undefined)
  const busy = useRef(false)

  useEffect(() => onVisibleMount?.(), [onVisibleMount])

  const now = home?.now ?? 0
  const busyAgents = kit.useBusyAgents()
  const liveSessions = kit.useLiveWork()?.sessions
  const live = useMemo(
    () => deriveHomeLiveSnapshot(home, slices, memberRecents, locale, t, busyAgents, liveSessions),
    [home, slices, memberRecents, locale, t, busyAgents, liveSessions],
  )

  const figures = useMemo(() => homeFigures(slices, memberId, now), [slices, memberId, now])

  const act = async (action: string, input: JsonValue, ok: string): Promise<boolean> => {
    if (busy.current) return false
    busy.current = true
    setNotice(null)
    try {
      const outcome = await run(action, input)
      if (!outcome.ok) { setNotice({ text: t(outcome.key), tone: 'danger' }); return false }
      setNotice({ text: ok, tone: 'success', undo: outcome.undo })
      return true
    } finally {
      busy.current = false
    }
  }

  const handleDecide = async (decision: InboxDecisionAction): Promise<boolean> => {
    if (busy.current) return false
    busy.current = true
    setNotice(null)
    try {
      const okLabel = decision.kind === 'allow'
        ? t('needs.decidedAllowed')
        : decision.kind === 'deny'
          ? t('needs.decidedRefused')
          : t('needs.decidedAnswered')
      if (decideInbox !== undefined) {
        const res = await decideInbox(decision)
        if (!res.ok) { setNotice({ text: res.reason, tone: 'danger' }); return false }
        setNotice({ text: okLabel, tone: 'success', undo: res.undo })
        return true
      }
      const { name, input } = fallbackDecisionCall(decision)
      const outcome = await run(name, input)
      if (!outcome.ok) { setNotice({ text: t(outcome.key), tone: 'danger' }); return false }
      setNotice({ text: okLabel, tone: 'success', undo: outcome.undo })
      return true
    } finally {
      busy.current = false
    }
  }

  const capture = (input: CaptureInput): Promise<boolean> =>
    act('capture', input, t('capture.done', { title: input.title }))

  const createProject = async (name: string): Promise<string | undefined> => {
    if (busy.current) return undefined
    busy.current = true
    setNotice(null)
    try {
      const outcome = await run('createProject', { name })
      if (!outcome.ok) { setNotice({ text: t(outcome.key), tone: 'danger' }); return undefined }
      setNotice({ text: t('capture.projectCreated', { name }), tone: 'success', undo: outcome.undo })
      return typeof outcome.value === 'string' ? outcome.value : name
    } finally {
      busy.current = false
    }
  }

  const later = (need: HomeNeed): Promise<boolean> =>
    act('remindLater', { id: need.id }, t('needs.snoozed', { time: reminderClock(now + REMIND_LATER_MS) }))

  const toggleTask = (row: HomeAgendaRow): void => {
    void act('updateTask', { id: row.id, patch: { status: row.done ? 'todo' : 'done' } }, t(row.done ? 'task.reopened' : 'task.done'))
  }

  const taskMenu = (row: HomeAgendaRow, h: HomeFields) => buildHomeTaskMenu({
    row, home: h, t, openTask, onToggleTask: toggleTask, onAct: act,
  })

  const resolveNeedTitle = (need: HomeNeed): string => (
    need.activity !== undefined
      ? activityTitle(need.activity)
      : need.request !== undefined
        ? requestTitle(need.request)
        : (tInbox === undefined ? undefined : wordedText(need.wording?.title, tInbox)) ?? need.title
  )

  const resolveNeedDetail = (need: HomeNeed, full: InboxEntity | undefined): string | undefined => {
    if (need.request !== undefined && requestDetail !== undefined) {
      const detail = requestDetail(need.request)
      if (detail !== undefined && detail !== '') return detail
    }
    const worded = tInbox === undefined ? undefined : wordedText(full?.wording?.body ?? need.wording?.body, tInbox)
    const consequence = tInbox === undefined || full === undefined ? full?.consequence : withSandboxWords(full, tInbox).consequence
    const recorded = tInbox === undefined || need.sandboxMode === undefined ? undefined : sandboxNote(need.sandboxMode, tInbox)
    return consequence ?? worded ?? (full?.body !== undefined && full.body !== '' ? full.body : undefined)
      ?? recorded ?? need.consequence ?? need.body
  }

  const openWorkingAgent = (agent: WorkingAgentRow): void => {
    if (agent.sessionId !== undefined && openSession !== undefined) { openSession(agent.sessionId); return }
    if (agent.channelId !== undefined && openChannel !== undefined) { openChannel(agent.channelId); return }
    openAgents?.()
  }

  const triggerGiveWork = (agentId: string): void => {
    setGiveWork(prev => ({ agentId, nonce: (prev?.nonce ?? 0) + 1 }))
  }

  const dateLabel = new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric', weekday: 'long' }).format(now === 0 ? undefined : now)
  const hour = new Date(now === 0 ? Date.now() : now).getHours()
  const hidden = home?.layout.hidden ?? []
  const order = (home?.layout.order ?? HOME_SECTION_IDS).filter(id => !hidden.includes(id))
  const loading = view.status === 'loading'
  const { ref, heightOf } = useKeptHeights(loading)

  const renderSection = (id: HomeSectionName): ReactNode => {
    switch (id) {
      case 'needs':
        return (
          <WaitingSection
            key="needs"
            t={t}
            status={view.status}
            home={home}
            fresh={live.isFreshWorkspace}
            inboxById={live.inboxById}
            locked={locked}
            reload={reload}
            openInbox={openInbox}
            openItem={openItem}
            onLater={(row) => { void later(row) }}
            onDecide={decision => handleDecide(decision)}
            onInspectApproval={tInbox === undefined ? undefined : (item) => { setInspectingApproval(item) }}
            onSetupFolder={setupFolder}
            onOpenApps={openApps}
            onInvitePeople={invitePeople}
            resolveTitle={resolveNeedTitle}
            resolveDetail={resolveNeedDetail}
          />
        )
      case 'working':
        return (
          <WorkingSection
            key="working"
            t={t}
            loading={loading}
            fresh={live.isFreshWorkspace}
            now={now}
            workingAgents={live.workingAgents}
            freeAgents={live.freeAgents}
            locked={locked}
            onOpenAgents={openAgents}
            onOpenWorkingAgent={openWorkingAgent}
            onGiveWork={triggerGiveWork}
          />
        )
      case 'week':
        return (
          <WeekSection
            key="week"
            t={t}
            locale={locale}
            loading={loading}
            now={now}
            figures={figures}
            onOpenAgents={openAgents}
            onOpenTasks={openProjects}
            onOpenInbox={openInbox}
          />
        )
      case 'today':
        return (
          <TodaySection
            key="today"
            t={t}
            status={view.status}
            home={home}
            dateLabel={dateLabel}
            ribbon={live.dayRibbon}
            locked={locked}
            openCalendar={openCalendar}
            onRetry={order.includes('needs') ? undefined : reload}
            onOpenSession={openSession}
            onToggleTask={toggleTask}
            taskMenu={taskMenu}
          />
        )
      case 'projects':
        return (
          <ProjectsSection
            key="projects"
            t={t}
            loading={loading}
            cards={live.projectCards}
            locked={locked}
            onOpenProjects={openProjects}
            onCreateProject={createProject}
          />
        )
      case 'recent':
        return (
          <PickupSection
            key="recent"
            t={t}
            loading={loading}
            memberId={memberId}
            cards={live.pickupCards}
            useRecents={useRecents}
            setRecents={setRecents}
            openRecent={openRecent}
            onOpenSession={openSession}
            onOpenDoc={openDoc}
            onOpenFile={openFile}
            onStartSession={startNewSession}
          />
        )
      case 'away':
        return (
          <AwayAndNotesSection
            key="away"
            t={t}
            locale={locale}
            home={home}
            locked={locked}
            openSession={openSession}
            openProjects={openProjects}
            onAct={(action, input, okText) => act(action, input, okText)}
          />
        )
    }
  }

  /** One section with the space it needed on the last visit, so nothing moves when its content arrives. */
  const slot = (id: string, content: ReactNode): ReactNode => (
    <div key={id} className={css.slot} data-home-slot={id} style={{ minHeight: heightOf(id) }}>{content}</div>
  )
  const renderedSections: ReactNode[] = []
  const pairAsDuo = !(live.isFreshWorkspace && (home?.needs.length ?? 0) === 0)
  for (let i = 0; i < order.length; i += 1) {
    const current = order[i]
    const next = order[i + 1]
    if (current === undefined) continue
    if (pairAsDuo && ((current === 'needs' && next === 'working') || (current === 'working' && next === 'needs'))) {
      renderedSections.push(slot('duo', (
        <div className={css.duo}>
          {renderSection(current)}
          {renderSection(next)}
        </div>
      )))
      i += 1
    } else {
      renderedSections.push(slot(current, renderSection(current)))
    }
  }

  return (
    <div className={css.hm} data-fresh={live.isFreshWorkspace || undefined}>
      <div className={css.column} ref={ref}>
        <section className={css.heroSection}>
          <HomeHeroSummary
            t={t}
            loading={loading}
            home={home}
            live={live}
            hour={hour}
            locked={locked}
            topbarMounted={topbarMounted}
            onOpenCustomize={() => { setCustomizing(true) }}
            onOpenInbox={openInbox}
            onOpenProjects={openProjects}
            onOpenGoals={openGoals}
            onOpenCalendar={openCalendar}
            onOpenAgent={(agentId, sessionId) => {
              if (sessionId !== undefined && openSession !== undefined) openSession(sessionId)
              else if (openAgents !== undefined) openAgents()
              else triggerGiveWork(agentId)
            }}
            onOpenSession={openSession}
            onOpenItem={openItem}
            resolveNeedTitle={resolveNeedTitle}
          />
          <Capture
            t={t}
            shortcut={captureShortcut}
            viewer={memberId}
            locked={locked}
            choices={home?.choices ?? { projects: [], people: [], agents: [] }}
            openTitles={home?.openTitles ?? []}
            now={now}
            fresh={live.isFreshWorkspace}
            giveWork={giveWork}
            onCapture={capture}
            onAsk={onAsk}
            onCreateProject={createProject}
          />
        </section>

        {renderedSections}

        {!loading && home?.worksAlone !== undefined && !order.includes('away') && (
          <AwayAndNotesSection
            t={t}
            locale={locale}
            home={{ ...home, away: [] }}
            locked={locked}
            openSession={openSession}
            openProjects={openProjects}
            onAct={(action, input, okText) => act(action, input, okText)}
          />
        )}

        {order.length === 0 && (
          <EmptyState
            compact
            illustration="docs"
            title={t('hidden.title')}
            body={t('hidden.hint')}
            action={(
              <Button variant="primary" size="md" disabled={locked !== undefined} title={locked}
                onClick={() => { void act('setHomeLayout', { order: [...HOME_SECTION_IDS], hidden: [] }, t('customize.saved')) }}>
                {t('hidden.showAll')}
              </Button>
            )}
          />
        )}

        {customizing && home !== undefined && (
          <CustomizeHome
            t={t}
            layout={home.layout}
            onClose={() => { setCustomizing(false) }}
            onChange={layout => act('setHomeLayout', layout, t('customize.saved'))}
          />
        )}

        {inspectingApproval !== null && tInbox !== undefined && (
          <InboxApprovalDialog
            item={inspectingApproval}
            agent={live.peopleById.get(inspectingApproval.agent)}
            approver={home?.viewerName ?? ''}
            t={tInbox}
            cards={approvalCards}
            lock={locked === undefined ? undefined : { title: t('viewer.reason'), body: t('viewer.reason') }}
            closeLabel={t('customize.close')}
            openInboxLabel={t('needs.seeInInbox')}
            onOpenInbox={() => { openItem(inspectingApproval.id) }}
            onAllow={(scope) => { void handleDecide({ kind: 'allow', id: inspectingApproval.id, scope }) }}
            onDeny={() => { void handleDecide({ kind: 'deny', id: inspectingApproval.id }) }}
            onClose={() => { setInspectingApproval(null) }}
          />
        )}

        {notice !== null && (
          <Toast
            {...notice.tone === 'success' ? { tone: 'success' as const } : { icon: <IconWarningTriangleOutlineRegular /> }}
            text={notice.text}
            holdMs={8000}
            onDone={() => { setNotice(null) }}
            {...notice.undo !== undefined
              ? {
                actions: [{
                  label: t('undo'),
                  onClick: () => {
                    setNotice(null)
                    void notice.undo?.().then((outcome) => {
                      if (!outcome.ok) setNotice({ text: t(outcome.key), tone: 'danger' })
                    })
                  },
                }],
              }
              : {}}
          />
        )}
      </div>
    </div>
  )
}

export type { HomeInjected, HomeKey, HomeProps, HomeRecentPages }
