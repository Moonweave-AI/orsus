/** Goals page controller: hosts the Goals Overview (`03-goals.png`) and full two-column Goal detail page (`W4.goal`). */
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  Button, EmptyState, IconDownloadOutlineRegular, IconEllipsisOutlineRegular,
  IconGoalOutlineRegular, IconPlusOutlineRegular, IconWarningTriangleOutlineRegular, isComposingKey, isHtmlElement,
  modalSelector, PageHeader, popupSelector, Toast, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { GoalFields, GoalKeyResultEntity } from './entity.ts'
import { buildGoalOps, downloadGoalsCsv, idOf } from './goal-ops.ts'
import { GoalDeleteDialog, GoalsLoadingSkeleton } from './GoalParts.tsx'
import {
  GoalBanners, GoalPeek,
  type GoalActivityItem, type GoalApprovalItem, type GoalProjectInfo, type GoalTaskInfo,
} from './GoalPeek.tsx'
import { GoalsOverview, type OverviewSortKey } from './GoalsOverview.tsx'
import type { GoalsKey } from './locales.ts'
import { isLive, type GoalCardHealth, type GoalsTranslate } from './model.ts'
import { NewGoalDialog, type GoalPersonOption, type NewGoalDraft } from './NewGoalDialog.tsx'
import css from './Goals.module.css'

/** One goal entity as served by the workspace store. */
export type GoalRow = GoalFields & { readonly id: string }

/** Cache view of the `goal` kind. */
export type GoalsView =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly goals: readonly GoalRow[] }

/** Auxiliary workspace data read alongside goals: people, projects, tasks, and pending approvals. */
export interface GoalsAux {
  readonly people: readonly GoalPersonOption[]
  readonly projects: readonly GoalProjectInfo[]
  readonly tasks?: readonly GoalTaskInfo[] | undefined
  readonly approvals: readonly GoalApprovalItem[]
  readonly goalSessions?: Readonly<Record<string, string>> | undefined
  readonly viewerId?: string | undefined
  readonly requestedGoalId?: string | undefined
  readonly viewerOnly?: boolean | undefined
  readonly offline?: boolean | undefined
  readonly hostBanner?: boolean | undefined
}

/** Result of running a Goals action through the workspace store. */
export type GoalOutcome =
  | { readonly ok: true; readonly value?: unknown; readonly undo?: () => Promise<GoalOutcome> }
  | { readonly ok: false; readonly key: GoalsKey; readonly bindings?: readonly string[] | undefined }

/** Options forwarded to workspace store actions (for example `force` on `deleteGoal`). */
export interface GoalActionOptions { readonly force?: boolean | undefined }

/** Request to open or create a Conversation Session bound to a goal's agent. */
export interface OpenGoalSessionRequest {
  readonly goalId: string
  readonly title: string
  readonly desc?: string | undefined
  readonly agent?: string | undefined
  readonly sessionId?: string | undefined
  readonly continueWork?: boolean | undefined
  readonly krs: readonly GoalKeyResultEntity[]
  readonly projects: readonly string[]
}

/** Services injected by `registerGoals`. */
export interface GoalsInjected {
  readonly run: (action: string, input: JsonValue, options?: GoalActionOptions) => Promise<GoalOutcome>
  readonly reload: () => void
  readonly nameOf: (person: string) => string
  readonly now: () => number
  readonly viewerId?: string | undefined
  readonly readOnly?: boolean | undefined
  readonly openProject?: ((projectId: string) => void) | undefined
  readonly openGoalSession?: ((request: OpenGoalSessionRequest) => Promise<string | undefined> | void) | undefined
  readonly loadActivity?: ((goalId: string) => Promise<readonly GoalActivityItem[]>) | undefined
  readonly clearRequestedGoal?: (() => void) | undefined
}

/** Props of {@link Goals}; `useView` and optional `useAux` are bound by the slot renderer. */
export interface GoalsProps extends GoalsInjected {
  readonly t: GoalsTranslate
  readonly useView: SnapshotSelectorHook<GoalsView>
  readonly useAux?: SnapshotSelectorHook<GoalsAux> | undefined
  readonly embedded?: boolean | undefined
  readonly toolbarHost?: HTMLElement | null | undefined
  readonly peekHost?: HTMLElement | null | undefined
}

interface Notice {
  readonly seq: number
  readonly text: string
  readonly tone: 'success' | 'danger'
  readonly undo?: (() => Promise<GoalOutcome>) | undefined
}

const EMPTY_AUX: GoalsAux = { people: [], projects: [], tasks: [], approvals: [] }

/**
 * Render the Goals Overview and full Goal detail page with loading, error, empty, viewer, and offline states.
 * @param props - copy, store view hook, optional aux hook, and action callbacks.
 * @returns the Goals page element.
 */
export function Goals({
  t, useView, useAux, run, reload, nameOf, now, viewerId, readOnly: readOnlyProp = false,
  openProject, openGoalSession, loadActivity, clearRequestedGoal,
  embedded = false, toolbarHost = null,
}: GoalsProps): ReactNode {
  const view = useView(current => current)
  const aux = useAux === undefined ? EMPTY_AUX : useAux(current => current)
  const searchInputId = useId()
  const [filter, setFilter] = useState<'all' | GoalCardHealth>('all')
  const [mine, setMine] = useState(false)
  const [query, setQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [sort, setSort] = useState<OverviewSortKey>('need')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [focusCheckIn, setFocusCheckIn] = useState(false)
  const [creating, setCreating] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [deleteBindings, setDeleteBindings] = useState<readonly string[] | undefined>(undefined)
  const [notice, setNotice] = useState<Notice | null>(null)
  const showNotice = (text: string, tone: 'success' | 'danger', undo?: () => Promise<GoalOutcome>): void => {
    setNotice(prev => ({ seq: (prev?.seq ?? 0) + 1, text, tone, undo }))
  }
  const [activity, setActivity] = useState<readonly GoalActivityItem[]>([])
  const [links, setLinks] = useState<Readonly<Record<string, string>>>({})

  const goals = view.status === 'ready' ? view.goals.filter(item => item.trashedAt === undefined) : []

  useEffect(() => {
    const syncHash = (): void => {
      const match = /^#\/projects\/goals\/([^/?]+)/.exec(window.location.hash)
      if (match?.[1] !== undefined) setSelectedId(decodeURIComponent(match[1]))
      else if (window.location.hash === '#/projects/goals') setSelectedId(null)
    }
    syncHash()
    window.addEventListener('hashchange', syncHash)
    return () => { window.removeEventListener('hashchange', syncHash) }
  }, [])

  useEffect(() => {
    if (aux.requestedGoalId !== undefined && aux.requestedGoalId !== '') {
      setSelectedId(aux.requestedGoalId)
      clearRequestedGoal?.()
    }
  }, [aux.requestedGoalId, clearRequestedGoal])

  /** Show a goal under its own address, so that a reload, Back, and a copied link lead to it. */
  const selectGoal = (goalId: string): void => {
    setSelectedId(goalId)
    if (/^#\/projects\/goals(?:\/|$)/.test(window.location.hash)) window.location.hash = `#/projects/goals/${encodeURIComponent(goalId)}`
  }
  const openGoal = (goalId: string, wantCheckIn = false): void => { setFocusCheckIn(wantCheckIn); selectGoal(goalId) }
  const closeGoal = (): void => {
    setFocusCheckIn(false)
    setSelectedId(null)
    if (window.location.hash.startsWith('#/projects/goals/')) window.location.hash = '#/projects/goals'
  }

  const currentTime = now()
  const effectiveViewerId = viewerId ?? aux.viewerId
  const readOnly = readOnlyProp || aux.viewerOnly === true
  const peopleMap = useMemo(() => new Map(aux.people.map(person => [person.id, person])), [aux.people])
  const projectMap = useMemo(() => new Map(aux.projects.map(project => [project.id, project])), [aux.projects])
  const personOf = (id: string | null | undefined): GoalPersonOption | undefined => (
    id === null || id === undefined ? undefined : peopleMap.get(id)
  )
  const displayName = (id: string | null | undefined): string => (
    id === null || id === undefined ? t('owner.none') : (peopleMap.get(id)?.name ?? nameOf(id))
  )

  const selected = goals.find(goal => goal.id === selectedId)
  const deleting = goals.find(goal => goal.id === deletingId)
  const liveOrder = useMemo(() => goals.filter(isLive).map(g => g.id), [goals])

  const stepSelected = (delta: -1 | 1): void => {
    if (selected === undefined) return
    const pool = liveOrder.includes(selected.id) ? liveOrder : goals.map(g => g.id)
    const next = pool.length === 0 ? undefined : pool[(pool.indexOf(selected.id) + delta + pool.length) % pool.length]
    if (next !== undefined) selectGoal(next)
  }

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.defaultPrevented || isComposingKey(event) || event.repeat) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const target = isHtmlElement(event.target) ? event.target : null
      if (target !== null && (/INPUT|TEXTAREA|SELECT/.test(target.tagName) || target.isContentEditable || target.closest('[contenteditable="true"]') !== null)) return
      if (document.querySelector(modalSelector) !== null || document.querySelector(popupSelector) !== null) return
      if (!readOnly && event.key.toLowerCase() === 'n') { event.preventDefault(); setCreating(true) }
      else if (selected === undefined && event.key === '/') {
        event.preventDefault()
        setSearchOpen(true)
        setTimeout(() => { document.getElementById(searchInputId)?.querySelector<HTMLInputElement>('input')?.focus() }, 0)
      } else if (selected !== undefined) {
        if (event.key === 'Escape') { event.preventDefault(); closeGoal() }
        else if (event.key === 'j' || event.key === 'J') { event.preventDefault(); stepSelected(1) }
        else if (event.key === 'k' || event.key === 'K') { event.preventDefault(); stepSelected(-1) }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  })

  useEffect(() => {
    if (selectedId === null || loadActivity === undefined) { setActivity([]); return }
    let cancelled = false
    setActivity([])
    void loadActivity(selectedId)
      .then((entries) => { if (!cancelled) setActivity(entries) })
      .catch(() => {
        if (!cancelled) setActivity([{ id: '__activity_load_error__', actorId: '', text: '', at: 0, loadError: true }])
      })
    return () => { cancelled = true }
  }, [selectedId, loadActivity, view])

  const act = async (action: string, input: JsonValue, okText: string, options?: GoalActionOptions): Promise<GoalOutcome> => {
    setNotice(null)
    let outcome: GoalOutcome
    try {
      outcome = options === undefined ? await run(action, input) : await run(action, input, options)
    } catch (_error: unknown) {
      outcome = { ok: false, key: 'reason.generic' }
    }
    if (outcome.ok) showNotice(okText, 'success', outcome.undo)
    else showNotice(t(outcome.key), 'danger')
    return outcome
  }

  const createGoal = async (draft: NewGoalDraft): Promise<boolean> => {
    const created = await act('createGoal', {
      title: draft.title,
      ...(draft.desc === '' ? {} : { desc: draft.desc }),
      ...(draft.owner === null ? {} : { owner: draft.owner }),
      ...(draft.people.length === 0 ? {} : { people: [...draft.people] }),
      ...(draft.start === undefined || draft.start === '' ? {} : { start: draft.start }),
      ...(draft.end === '' ? {} : { end: draft.end }),
      ...(draft.kr === '' ? {} : { keyResults: [{ name: draft.kr, start: draft.krStart, target: draft.target, unit: draft.unit ?? '' }] }),
    }, t('done.created'))
    if (!created.ok) return false
    const newId = idOf(created.value)
    if (newId !== undefined) selectGoal(newId)
    return true
  }

  const archiveDone = (ids: readonly string[]): void => {
    if (ids.length === 0) return
    setNotice(null)
    void Promise.all(ids.map(id => run('archiveGoal', { id }).catch((): GoalOutcome => ({ ok: false, key: 'reason.generic' })))).then((outcomes) => {
      const succeeded = outcomes.filter(outcome => outcome.ok).length
      const failed = outcomes.length - succeeded
      if (failed === 0) showNotice(t('archivedAll', { count: succeeded }), 'success')
      else if (succeeded === 0) {
        const firstErr = outcomes.find((o): o is Extract<GoalOutcome, { readonly ok: false }> => !o.ok)
        showNotice(firstErr === undefined ? t('reason.generic') : t(firstErr.key), 'danger')
      } else showNotice(t('archivedPartial', { ok: succeeded, failed }), 'danger')
    })
  }

  const agentOf = (id: string | null | undefined): GoalPersonOption | undefined => {
    const p = personOf(id)
    return p?.kind === 'agent' ? p : undefined
  }

  const defaultAgent = (goal: GoalRow): string | undefined =>
    (agentOf(goal.owner) ?? goal.people.map(agentOf).find(p => p !== undefined) ?? aux.people.find(p => p.kind === 'agent'))?.id
  const linkKey = (goal: GoalRow, agent: string | undefined): string => JSON.stringify([effectiveViewerId, goal.id, agent])
  const goalSessions: Record<string, string> = { ...(aux.goalSessions ?? {}) }
  for (const goal of goals) {
    const id = links[linkKey(goal, defaultAgent(goal))]
    if (id !== undefined) goalSessions[goal.id] = id
  }
  const launchAgentForGoal = (goal: GoalRow, explicitAgentId?: string, continueWork = false): void => {
    if (openGoalSession === undefined) return
    const chosenId = explicitAgentId ?? defaultAgent(goal)
    const key = linkKey(goal, chosenId)
    const existingSessionId = links[key] ?? aux.goalSessions?.[goal.id]
    void Promise.resolve(openGoalSession({
      goalId: goal.id, title: goal.title,
      ...(goal.desc === undefined ? {} : { desc: goal.desc }),
      ...(chosenId === undefined ? {} : { agent: chosenId }),
      ...(existingSessionId === undefined ? {} : { sessionId: existingSessionId }),
      ...(continueWork ? { continueWork: true } : {}),
      krs: goal.krs,
      projects: goal.projects.flatMap(projectId => projectMap.get(projectId)?.name ?? []),
    })).then((openedId) => {
      if (typeof openedId === 'string' && openedId.trim() !== '') setLinks(prev => ({ ...prev, [key]: openedId }))
    }).catch(() => { showNotice(t('agentSession.failed'), 'danger') })
  }

  const activeTotal = goals.filter(goal => isLive(goal) && goal.state !== 'achieved').length
  const doneTotal = goals.filter(goal => isLive(goal) && goal.state === 'achieved').length
  const subtitle = view.status !== 'ready' || goals.length === 0 ? undefined : t('subtitle', { active: activeTotal, done: doneTotal })

  const headerActions = (
    <>
      {view.status === 'ready' && (
        <kit.Dropdown align="end" width={200} label={t('more')}
          trigger={({ ref, onClick, ...aria }) => (
            <Button ref={ref} variant="ghost" size="sm" icon={<IconEllipsisOutlineRegular size={16} />}
              aria-label={t('more')} {...aria} onClick={onClick} />
          )}>
          {close => (
            <button type="button" className={css.menuItem} role="menuitem" onClick={() => {
              close(); downloadGoalsCsv(goals, displayName); showNotice(t('exportedCsv', { count: goals.length }), 'success')
            }}>
              <span className={css.menuLead} aria-hidden="true"><IconDownloadOutlineRegular size={14} /></span><span className={css.grow}>{t('exportCsv')}</span>
            </button>
          )}
        </kit.Dropdown>
      )}
      {!readOnly && (
        <Button variant="primary" size="sm"
          icon={<IconPlusOutlineRegular size={16} />} kbd="N" onClick={() => { setCreating(true) }}>{t('newGoal')}</Button>
      )}
    </>
  )

  return (
    <div className={css.shell}>
      <kit.PageFrame width="wide" footer={null}>
        <div className={css.page}>
          {embedded ? (
            <><h1 className={css.srOnly}>{t('panel')}</h1>{toolbarHost !== null && createPortal(headerActions, toolbarHost)}</>
          ) : (
            <PageHeader title={t('panel')} subtitle={subtitle} actions={headerActions} />
          )}
          {aux.offline === true && aux.hostBanner !== true && (
            <div className={`${css.roBanner} ${css.offBanner}`} role="status">
              <span className={css.grow}>{t('offline.banner')}</span>
              <Button size="xs" variant="ghost" onClick={reload}>{t('offline.retry')}</Button>
            </div>
          )}
          {readOnly && selected === undefined && view.status === 'ready' && <div className={css.roBanner} role="status">{t('readonly.banner')}</div>}
          {view.status === 'ready' && selected === undefined && <GoalBanners approvals={aux.approvals} />}
          {view.status === 'error' && <kit.ErrorState title={t('error.load')} desc={t('error.loadDesc')} retryLabel={t('retry')} onRetry={reload} />}
          {view.status === 'loading' && <GoalsLoadingSkeleton label={t('loading')} />}

          {view.status === 'ready' && goals.length === 0 && (
            <>
              {embedded && toolbarHost === null && !readOnly && (
                <div className={css.overviewBar} role="toolbar" aria-label={t('filter.label')}><span className={css.grow} />{headerActions}</div>
              )}
              <EmptyState
                illustration="goals"
                title={t('empty')}
                body={t('emptyDesc')}
                action={readOnly ? undefined : (
                  <Button variant="primary" size="md" icon={<IconPlusOutlineRegular size={16} />} onClick={() => { setCreating(true) }}>
                    {t('newGoal')}
                  </Button>
                )}
              />
            </>
          )}

          {view.status === 'ready' && goals.length > 0 && selected === undefined && (
            <GoalsOverview
              t={t} goals={goals} now={currentTime} readOnly={readOnly} viewerId={effectiveViewerId}
              peopleMap={peopleMap} projectMap={projectMap} tasks={aux.tasks ?? []} approvals={aux.approvals}
              goalSessions={goalSessions} searchInputId={searchInputId} searchOpen={searchOpen} onSearchOpen={setSearchOpen}
              query={query} onQuery={setQuery} filter={filter} onFilter={setFilter} mine={mine} onMine={setMine}
              sort={sort} onSort={setSort} personOf={personOf} nameOf={displayName}
              fallbackActions={embedded && toolbarHost === null ? headerActions : undefined}
              onOpenGoal={openGoal}
              onPublishDraft={(goalId, checkInId) => { void act('publishCheckIn', { goal: goalId, checkin: checkInId }, t('done.checkInPublished')) }}
              onAdvanceAgent={openGoalSession === undefined ? undefined : (goal) => { launchAgentForGoal(goal) }}
              onArchiveDone={archiveDone}
              onQuickCheckIn={(goalId, kr, current, note) => {
                const patch: Record<string, JsonValue> = { current, ...(note === undefined ? {} : { note }) }
                void act('updateKeyResult', { goal: goalId, kr: kr.id, patch }, t('done.krCurrent', { name: kr.name, value: current }))
              }}
            />
          )}

          {view.status === 'ready' && selected !== undefined && (() => {
            const selectedOps = buildGoalOps({
              t, goal: selected, viewerId: effectiveViewerId, displayName, run, act,
              clearNotice: () => { setNotice(null) },
              reportError: (failed) => { showNotice(t(failed.key), 'danger') },
              selectGoal,
              requestDelete: (goalId) => { setDeleteBindings(undefined); setDeletingId(goalId) },
              launchAgent: openGoalSession === undefined ? undefined : (agentId) => { launchAgentForGoal(selected, agentId) },
            })
            const agentPerson = agentOf(selected.owner) ?? selected.people.map(agentOf).find(p => p !== undefined) ?? aux.people.find(p => p.kind === 'agent')
            const sessionId = goalSessions[selected.id]
            const canRunAgent = selectedOps.openAgentSession !== undefined && (!readOnly || sessionId !== undefined)
            const agentLabel = t(sessionId === undefined ? 'agentSession.advance' : 'agentSession.open')
            return (
              <GoalPeek
                t={t} goal={selected} now={currentTime} readOnly={readOnly} people={aux.people}
                personOf={personOf} nameOf={displayName} projects={aux.projects} tasks={aux.tasks}
                approvals={aux.approvals} activity={activity} focusCheckIn={focusCheckIn}
                onBack={closeGoal} onStep={goals.length > 1 ? stepSelected : undefined}
                onOpenProject={openProject} ops={selectedOps}
                agentCard={canRunAgent && agentPerson !== undefined ? {
                  agent: agentPerson,
                  label: readOnly && sessionId !== undefined ? agentLabel : t('agentSession.advanceWith', { name: agentPerson.name }),
                  onRun: () => { launchAgentForGoal(selected, agentPerson.id, !readOnly) },
                } : undefined}
                menuExtra={!canRunAgent ? [] : [{
                  id: 'agent',
                  icon: IconGoalOutlineRegular,
                  label: agentLabel,
                  onSelect: () => { launchAgentForGoal(selected, agentPerson?.id, sessionId === undefined && !readOnly) },
                }]}
              />
            )
          })()}
        </div>
      </kit.PageFrame>

      {creating && (
        <NewGoalDialog t={t} people={aux.people} defaultOwner={effectiveViewerId ?? null}
          existingTitles={goals.map(goal => goal.title)} now={currentTime}
          onClose={() => { setCreating(false) }} onCreate={createGoal} />
      )}

      {deleting !== undefined && (
        <GoalDeleteDialog t={t} goal={deleting} bindings={deleteBindings}
          onClose={() => { setDeletingId(null); setDeleteBindings(undefined) }}
          onConfirm={() => {
            const target = deleting.id
            const force = deleteBindings !== undefined
            setNotice(null)
            const req = force ? run('deleteGoal', { id: target }, { force: true }) : run('deleteGoal', { id: target })
            void req.then((outcome) => {
              if (!outcome.ok && !force && outcome.bindings !== undefined && outcome.bindings.length > 0) {
                setDeleteBindings(outcome.bindings); return
              }
              setDeletingId(null); setDeleteBindings(undefined)
              if (!outcome.ok) { showNotice(t(outcome.key), 'danger'); return }
              showNotice(t(force ? 'done.stoppedDeleted' : 'done.deleted'), 'success', outcome.undo)
              if (selectedId === target) closeGoal()
            })
          }} />
      )}

      {notice !== null && (
        <Toast key={notice.seq}
          {...(notice.tone === 'success' ? { tone: 'success' as const } : { icon: <IconWarningTriangleOutlineRegular /> })}
          text={notice.text} holdMs={8000} onDone={() => { setNotice(null) }}
          {...(notice.undo === undefined ? {} : {
            actions: [{
              label: t('undo'),
              onClick: () => {
                const undo = notice.undo; setNotice(null)
                if (undo !== undefined) void undo().then((undone) => { if (!undone.ok) showNotice(t(undone.key), 'danger') })
              },
            }],
          })} />
      )}
    </div>
  )
}
