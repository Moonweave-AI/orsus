/** Goals page: Design Lab v7 flat rows, indented KRs, linked-project footer, side peek, and create dialog. */
import { Fragment, useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  ConfirmDialog, EntityRichText, IconArchiveOutlineRegular, IconChevronDownOutlineRegular,
  IconChevronRightOutlineRegular, IconCopyOutlineRegular, IconDownloadOutlineRegular,
  IconEllipsisOutlineRegular, IconGoalOutlineRegular, IconPlusOutlineRegular, IconSearchOutlineRegular,
  IconTrashOutlineRegular, IconWarningTriangleOutlineRegular, Toast, kit,
  PageHeader, SkeletonRows, Button, EmptyState,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { DEFAULT_LONG_LIST_THRESHOLD, longAttribute } from '../client/long-list.ts'
import type { GoalFields, GoalKeyResultEntity } from './entity.ts'
import {
  GoalBanners, GoalPeek, HealthBadge, ProjectGlyph,
  type GoalActivityItem, type GoalApprovalItem, type GoalPeekOps, type GoalProjectInfo,
} from './GoalPeek.tsx'
import type { GoalsKey } from './locales.ts'
import {
  agoText, fmtShortDate, formatKeyResultMetric, goalFraction, goalHealth, isLive, isoDateOf, keyResultFraction,
  type GoalCardHealth, type GoalsTranslate,
} from './model.ts'
import { NewGoalDialog, type GoalPersonOption, type NewGoalDraft } from './NewGoalDialog.tsx'
import css from './Goals.module.css'

/** One goal entity as served by the workspace store. */
export type GoalRow = GoalFields & { readonly id: string }

/** Cache view of the `goal` kind. */
export type GoalsView =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly goals: readonly GoalRow[] }

/** Auxiliary workspace data read alongside goals: people, projects, and pending goal approvals. */
export interface GoalsAux {
  readonly people: readonly GoalPersonOption[]
  readonly projects: readonly GoalProjectInfo[]
  readonly approvals: readonly GoalApprovalItem[]
  readonly viewerId?: string | undefined
}

/** Result of running a Goals action through the workspace store. */
export type GoalOutcome =
  | { readonly ok: true; readonly value?: unknown; readonly undo?: () => Promise<GoalOutcome> }
  | { readonly ok: false; readonly key: GoalsKey; readonly bindings?: readonly string[] | undefined }

/** Options forwarded to workspace store actions (for example `force` on `deleteGoal`). */
export interface GoalActionOptions {
  readonly force?: boolean | undefined
}

/** Request to open or create a Conversation Session bound to a goal's agent. */
export interface OpenGoalSessionRequest {
  readonly goalId: string
  readonly title: string
  readonly desc?: string | undefined
  readonly agent?: string | undefined
  readonly sessionId?: string | undefined
  readonly krs: readonly GoalKeyResultEntity[]
  readonly projects: readonly string[]
}

/** Services injected by {@link registerGoals}. */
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
}

/** Props of {@link Goals}; `useView` and optional `useAux` are bound by the slot renderer. */
export interface GoalsProps extends GoalsInjected {
  readonly t: GoalsTranslate
  readonly useView: SnapshotSelectorHook<GoalsView>
  readonly useAux?: SnapshotSelectorHook<GoalsAux> | undefined
  /** Render inside the unified 4-tab workspace, omitting the standalone PageHeader. */
  readonly embedded?: boolean | undefined
  /** Optional portal destination supplied by the enclosing workspace toolbar. */
  readonly toolbarHost?: HTMLElement | null | undefined
  /** Aborted when the member or their permissions change; the registration remounts the page then. */
  readonly accessSignal?: AbortSignal
}

interface Notice {
  readonly text: string
  readonly tone: 'success' | 'danger'
  readonly undo?: (() => Promise<GoalOutcome>) | undefined
}

type SortKey = 'due' | 'progress' | 'title'

const EMPTY_AUX: GoalsAux = { people: [], projects: [], approvals: [] }
const EMPTY_EXPANDED: string[] = []
const pct = (value: number): string => `${Math.round(value * 100)}%`

function idOf(value: unknown): string | undefined {
  if (typeof value === 'string' && value !== '') return value
  if (value !== null && typeof value === 'object' && 'id' in value && typeof value.id === 'string') {
    return value.id
  }
  return undefined
}

function KrLine({ kr, health }: { readonly kr: GoalKeyResultEntity; readonly health: GoalCardHealth }): ReactNode {
  const fraction = keyResultFraction(kr)
  return (
    <div className={css.krLine}>
      <span className={`${css.uiReg} ${css.c2} ${css.grow} ${css.trunc}`}>{kr.name}</span>
      <span className={css.bar} data-kr={health === 'off' ? 'off' : 'n'}><i style={{ width: pct(fraction) }} /></span>
      <span className={`${css.caption} ${css.c3} ${css.tnum} ${css.krVal}`}>{formatKeyResultMetric(kr)}</span>
      <span className={`${css.caption} ${css.c2} ${css.tnum} ${css.krPct}`}>{pct(fraction)}</span>
    </div>
  )
}

function targetColor(health: GoalCardHealth): string {
  if (health === 'risk') return 'var(--dsw-warn-fg)'
  if (health === 'off') return 'var(--dsw-danger-fg)'
  if (health === 'done') return 'var(--dsw-success-fg)'
  return 'var(--dsw-text-3)'
}

/**
 * Render the Goals page with flat goal blocks, indented KR previews, side peek, create dialog, and keyboard hints.
 * @param props - copy, store view hook, optional aux hook, and action callbacks.
 * @returns the Goals page element.
 */
export function Goals({
  t, useView, useAux, run, reload, nameOf, now, viewerId, readOnly = false, openProject, openGoalSession, loadActivity,
  embedded = false, toolbarHost = null,
}: GoalsProps): ReactNode {
  const view = useView(current => current)
  const aux = useAux === undefined ? EMPTY_AUX : useAux(current => current)
  const [filter, setFilter] = useState<'all' | GoalCardHealth>('all')
  const [mine, setMine] = useState(false)
  const [query, setQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [sort, setSort] = useState<SortKey>('due')
  const [expanded, setExpanded] = kit.useRemembered<string[]>('goals.expanded', EMPTY_EXPANDED)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [doneOpen, setDoneOpen] = useState(false)
  const [archOpen, setArchOpen] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [deleteBindings, setDeleteBindings] = useState<readonly string[] | undefined>(undefined)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [activity, setActivity] = useState<readonly GoalActivityItem[]>([])
  const [goalSessions, setGoalSessions] = useState<Readonly<Record<string, string>>>({})

  const goals = view.status === 'ready' ? view.goals.filter(item => item.trashedAt === undefined) : []
  const currentTime = now()
  const effectiveViewerId = viewerId ?? aux.viewerId

  const peopleMap = useMemo(() => new Map(aux.people.map(person => [person.id, person])), [aux.people])
  const projectMap = useMemo(() => new Map(aux.projects.map(project => [project.id, project])), [aux.projects])
  const personOf = (id: string | null | undefined): GoalPersonOption | undefined => (
    id === null || id === undefined ? undefined : peopleMap.get(id)
  )
  const displayName = (id: string | null | undefined): string => {
    if (id === null || id === undefined) return t('owner.none')
    return peopleMap.get(id)?.name ?? nameOf(id)
  }

  useEffect(() => {
    if (readOnly) return
    const onKey = (event: globalThis.KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      if (event.key.toLowerCase() !== 'n' || event.metaKey || event.ctrlKey || event.altKey) return
      if (target !== null && (/INPUT|TEXTAREA|SELECT/.test(target.tagName) || target.isContentEditable)) return
      if (document.querySelector('[role="dialog"]') !== null) return
      event.preventDefault()
      setCreating(true)
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [readOnly])

  useEffect(() => {
    if (selectedId === null || loadActivity === undefined) { setActivity([]); return }
    let cancelled = false
    void loadActivity(selectedId).then((entries) => {
      if (!cancelled) setActivity(entries)
    })
    return () => { cancelled = true }
  }, [selectedId, loadActivity, view])

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const filtered = goals.filter((goal) => {
      if (filter !== 'all' && goalHealth(goal) !== filter) return false
      if (mine && (effectiveViewerId === undefined || goal.owner !== effectiveViewerId)) return false
      if (needle !== '') {
        const ownerText = goal.owner === null ? '' : (peopleMap.get(goal.owner)?.name ?? nameOf(goal.owner))
        if (!goal.title.toLowerCase().includes(needle) && !ownerText.toLowerCase().includes(needle)) return false
      }
      return true
    })
    return filtered.toSorted((left, right) => {
      if (sort === 'progress') return goalFraction(left, projectMap) - goalFraction(right, projectMap)
      if (sort === 'title') return left.title.localeCompare(right.title)
      return left.endsAt - right.endsAt
    })
  }, [goals, filter, mine, query, sort, effectiveViewerId, peopleMap, projectMap, nameOf])

  const active = shown.filter(goal => isLive(goal) && goal.state !== 'achieved')
  const done = shown.filter(goal => isLive(goal) && goal.state === 'achieved')
  const archived = shown.filter(goal => goal.archived === true)
  const activeTotal = goals.filter(goal => isLive(goal) && goal.state !== 'achieved').length
  const doneTotal = goals.filter(goal => isLive(goal) && goal.state === 'achieved').length
  const countByHealth = (health: GoalCardHealth): number => goals.filter(goal => goalHealth(goal) === health).length
  const selected = goals.find(goal => goal.id === selectedId)
  const deleting = goals.find(goal => goal.id === deletingId)
  const order = [...active, ...(doneOpen ? done : []), ...(archOpen ? archived : [])].map(goal => goal.id)

  const listRef = kit.useFlip<HTMLDivElement>(
    `${goals.map(item => `${item.id}${item.archived === true ? 'a' : ''}`).join()}|${filter}|${mine}|${sort}|${query}`,
  )

  const act = async (action: string, input: JsonValue, okText: string, options?: GoalActionOptions): Promise<GoalOutcome> => {
    const outcome = options === undefined ? await run(action, input) : await run(action, input, options)
    if (!outcome.ok) { setNotice({ text: t(outcome.key), tone: 'danger' }); return outcome }
    setNotice({ text: okText, tone: 'success', undo: outcome.undo })
    return outcome
  }

  const createGoal = async (draft: NewGoalDraft): Promise<boolean> => {
    const created = await act('createGoal', {
      title: draft.title,
      ...draft.desc === '' ? {} : { desc: draft.desc },
      ...draft.owner === null ? {} : { owner: draft.owner },
      ...draft.people.length === 0 ? {} : { people: [...draft.people] },
      ...draft.end === '' ? {} : { end: draft.end },
    }, t('done.created'))
    if (!created.ok) return false
    const newId = idOf(created.value)
    if (newId !== undefined && draft.kr !== '') {
      const krOutcome = await run('createKeyResult', { goal: newId, name: draft.kr, start: draft.start, target: draft.target, unit: '' })
      if (!krOutcome.ok) {
        setNotice({ text: t('error.krPartial', { reason: t(krOutcome.key) }), tone: 'danger' })
      }
    }
    if (newId !== undefined) setSelectedId(newId)
    return true
  }

  const exportCsv = (): void => {
    const rows = [
      ['title', 'owner', 'due', 'progress', 'health', 'key_results'],
      ...goals.map(goal => [
        goal.title,
        goal.owner === null ? '' : displayName(goal.owner),
        isoDateOf(goal.endsAt),
        pct(goalFraction(goal, projectMap)),
        goalHealth(goal),
        String(goal.krs.length),
      ]),
    ]
    const csv = rows.map(row => row.map(cell => `"${cell.replaceAll('"', '""')}"`).join(',')).join('\n')
    try {
      const link = document.createElement('a')
      link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
      link.download = 'goals.csv'
      link.click()
    } catch (_error: unknown) {
      // jsdom and sandboxed webviews without URL.createObjectURL still report the export toast.
    }
    setNotice({ text: t('exportedCsv', { count: goals.length }), tone: 'success' })
  }

  const archiveDone = (): void => {
    const ids = done.map(goal => goal.id)
    if (ids.length === 0) return
    void Promise.all(ids.map(id => run('archiveGoal', { id }))).then((outcomes) => {
      const succeeded = outcomes.filter(outcome => outcome.ok).length
      const failed = outcomes.length - succeeded
      if (failed === 0) {
        setNotice({ text: t('archivedAll', { count: succeeded }), tone: 'success' })
      } else if (succeeded === 0) {
        const firstErr = outcomes.find((outcome): outcome is Extract<GoalOutcome, { readonly ok: false }> => !outcome.ok)
        setNotice({ text: firstErr === undefined ? t('reason.generic') : t(firstErr.key), tone: 'danger' })
      } else {
        setNotice({ text: t('archivedPartial', { ok: succeeded, failed }), tone: 'danger' })
      }
    })
  }

  const opsFor = (goal: GoalRow): GoalPeekOps => ({
    updateGoal: (patch) => {
      const clean: Record<string, JsonValue> = {}
      if (patch.title !== undefined) clean['title'] = patch.title
      if (patch.desc !== undefined) clean['desc'] = patch.desc
      if (patch.owner !== undefined) clean['owner'] = patch.owner === '' ? null : patch.owner
      if (patch.end !== undefined) clean['end'] = patch.end
      if (patch.people !== undefined) clean['people'] = [...patch.people]
      if (patch.confidence !== undefined) clean['confidence'] = patch.confidence
      if (patch.done !== undefined) clean['done'] = patch.done
      void act('updateGoal', { id: goal.id, patch: clean }, t('done.updated'))
    },
    updateKr: (kr, patch) => {
      const clean: Record<string, JsonValue> = {}
      if (patch.name !== undefined) clean['name'] = patch.name
      if (patch.current !== undefined) clean['current'] = patch.current
      if (patch.target !== undefined) clean['target'] = patch.target
      void act('updateKeyResult', { goal: goal.id, kr, patch: clean }, t('done.updated'))
    },
    addKr: (name, start, target, unit) => { void act('createKeyResult', { goal: goal.id, name, start, target, unit }, t('done.krAdded', { name })) },
    deleteKr: (kr, name) => { void act('deleteKeyResult', { goal: goal.id, kr }, t('done.krDeleted', { name })) },
    moveKr: (kr, by) => { void act('moveKeyResult', { goal: goal.id, kr, by }, t('done.reordered')) },
    postCheckIn: (health, text, draft = false) => {
      void (async () => {
        if (!draft) {
          const updated = await run('updateGoal', { id: goal.id, patch: { confidence: health } })
          if (!updated.ok) {
            setNotice({ text: t(updated.key), tone: 'danger' })
            return
          }
        }
        await act('checkIn', { goal: goal.id, health, text, draft }, t(draft ? 'done.checkInDraft' : 'done.checkInPosted'))
      })()
    },
    publishCheckIn: (checkin) => { void act('publishCheckIn', { goal: goal.id, checkin }, t('done.checkInPublished')) },
    discardCheckIn: (checkin) => { void act('discardCheckIn', { goal: goal.id, checkin }, t('done.checkInDiscarded')) },
    deleteCheckIn: (checkin) => { void act('deleteCheckIn', { goal: goal.id, checkin }, t('done.checkInDeleted')) },
    linkProject: (project, name) => { void act('linkProject', { goal: goal.id, project }, t('projects.linked', { name })) },
    unlinkProject: (project, name) => { void act('linkProject', { goal: goal.id, project, unlink: true }, t('projects.unlinked', { name })) },
    createAndLinkProject: (name) => {
      void (async () => {
        const created = await run('createProject', { name, ...effectiveViewerId === undefined ? {} : { lead: effectiveViewerId } })
        if (!created.ok) { setNotice({ text: t(created.key), tone: 'danger' }); return }
        const projectId = idOf(created.value)
        if (projectId !== undefined) await act('linkProject', { goal: goal.id, project: projectId }, t('projects.createdLinked', { name }))
      })()
    },
    duplicate: () => {
      void (async () => {
        const created = await act('createGoal', {
          title: `${goal.title}${t('duplicate.suffix')}`,
          ...goal.desc === undefined ? {} : { desc: goal.desc },
          ...effectiveViewerId === undefined ? {} : { owner: effectiveViewerId },
          end: isoDateOf(goal.endsAt),
          people: goal.people,
          projects: goal.projects,
        }, t('duplicated'))
        const newId = created.ok ? idOf(created.value) : undefined
        if (newId === undefined) return
        let failedKrs = 0
        for (const kr of goal.krs) {
          const krOutcome = await run('createKeyResult', { goal: newId, name: kr.name, start: kr.start, target: kr.target, unit: kr.unit })
          if (!krOutcome.ok) failedKrs += 1
        }
        if (failedKrs > 0) {
          setNotice({ text: t('duplicatedPartial', { failed: failedKrs }), tone: 'danger' })
        }
        setSelectedId(newId)
      })()
    },
    toggleArchive: () => {
      const next = goal.archived !== true
      void act('archiveGoal', next ? { id: goal.id } : { id: goal.id, archived: false }, t(next ? 'done.archived' : 'done.restored'))
    },
    requestDelete: () => { setDeleteBindings(undefined); setDeletingId(goal.id) },
    ...(openGoalSession === undefined ? {} : {
      openAgentSession: (agentId: string | undefined) => {
        const existingSessionId = goalSessions[goal.id]
        void Promise.resolve(openGoalSession({
          goalId: goal.id,
          title: goal.title,
          ...(goal.desc === undefined ? {} : { desc: goal.desc }),
          ...(agentId === undefined ? {} : { agent: agentId }),
          ...(existingSessionId === undefined ? {} : { sessionId: existingSessionId }),
          krs: goal.krs,
          projects: goal.projects.map(projectId => projectMap.get(projectId)?.name ?? projectId),
        })).then((openedId) => {
          if (typeof openedId === 'string' && openedId.trim() !== '') {
            setGoalSessions(prev => ({ ...prev, [goal.id]: openedId }))
          }
        })
      },
    }),
  })

  const onListKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const key = event.key === 'j' ? 'ArrowDown' : event.key === 'k' ? 'ArrowUp' : event.key
    if (key !== 'ArrowDown' && key !== 'ArrowUp') return
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]')]
    const idx = rows.indexOf(document.activeElement as HTMLElement)
    if (idx < 0) return
    event.preventDefault()
    rows[Math.min(rows.length - 1, Math.max(0, idx + (key === 'ArrowDown' ? 1 : -1)))]?.focus()
  }

  const stepSelected = (delta: number): void => {
    if (selected === undefined || order.length === 0) return
    const idx = order.indexOf(selected.id)
    const next = order[(idx + delta + order.length) % order.length]
    if (next !== undefined) setSelectedId(next)
  }

  const renderRow = (goal: GoalRow): ReactNode => {
    const open = expanded.includes(goal.id)
    const incomplete = goal.krs.filter(kr => keyResultFraction(kr) < 1).toSorted((a, b) => keyResultFraction(a) - keyResultFraction(b))
    const nextKr = incomplete[0] ?? goal.krs[0]
    const h = goalHealth(goal)
    const owner = personOf(goal.owner)
    const ownerLabel = `${displayName(goal.owner)}${owner?.kind === 'agent' ? t('agent.suffix') : ''}`
    const fraction = goalFraction(goal, projectMap)
    const lastCheckIn = goal.checkins.find(item => !item.draft)
    const lastAuthor = lastCheckIn === undefined ? undefined : personOf(lastCheckIn.who)
    const hasDraft = goal.checkins.some(item => item.draft === true)
    const avatars: readonly kit.AvatarStackPerson[] = [
      ...goal.owner === null ? [] : [{
        id: goal.owner,
        name: displayName(goal.owner),
        kind: owner?.kind ?? 'human' as const,
        ...(owner?.avatar === undefined ? {} : { avatar: owner.avatar }),
        ...(owner?.online === undefined ? {} : { online: owner.online }),
      }],
      ...goal.people.filter(id => id !== goal.owner).slice(0, 3).map((id) => {
        const person = personOf(id)
        return {
          id,
          name: displayName(id),
          kind: person?.kind ?? 'human' as const,
          ...(person?.avatar === undefined ? {} : { avatar: person.avatar }),
          ...(person?.online === undefined ? {} : { online: person.online }),
        }
      }),
    ]
    return (
      <div className={css.block} data-sel={selectedId === goal.id || undefined} data-flip-key={goal.id}
        onClick={(event) => { if ((event.target as HTMLElement).closest('button') === null) setSelectedId(goal.id) }}>
        <button type="button" className={css.goalRow} role="option" aria-selected={selectedId === goal.id}
          onClick={() => { setSelectedId(goal.id) }}>
          <span className={css.hl} style={{ color: targetColor(h) }}><IconGoalOutlineRegular size={16} /></span>
          <div className={`${css.grow} ${css.col}`} style={{ gap: 2 }}>
            <div className={`${css.row} ${css.gap2}`}>
              <span className={`${css.ui} ${css.c1} ${css.trunc} ${css.goalTitle}`}>{goal.title}</span>
              {h !== 'on' && <HealthBadge t={t} health={h} />}
              {hasDraft && <kit.Badge v="warning">{t('checkIn.hasDraft')}</kit.Badge>}
            </div>
            <span className={`${css.caption} ${css.c3} ${css.trunc}`}>
              {t(goal.people.length === 1 ? 'row.subtitleOne' : 'row.subtitle', {
                owner: ownerLabel,
                count: goal.people.length,
                from: fmtShortDate(goal.startsAt),
                to: fmtShortDate(goal.endsAt),
              })}
            </span>
          </div>
          {avatars.length > 0 && (
            <span className={css.avWrap} aria-label={t('participants.label')}>
              <kit.AvatarStack people={avatars} size={24} max={4} />
            </span>
          )}
          <span className={css.prog}>
            <span className={css.bar} data-h={h === 'done' ? 'done' : undefined}><i style={{ width: pct(fraction) }} /></span>
            <span className={`${css.tnum} ${css.progPct}`}>{pct(fraction)}</span>
          </span>
        </button>

        <div className={css.krs}>
          {nextKr !== undefined
            ? <KrLine kr={nextKr} health={h} />
            : <div className={`${css.caption} ${css.c3} ${css.noKr}`}>{t('kr.noneShort')}</div>}
          <kit.Collapse open={open}>
            {goal.krs.filter(kr => kr.id !== nextKr?.id).map(kr => <KrLine key={kr.id} kr={kr} health={h} />)}
          </kit.Collapse>
          {goal.krs.length > 1 && (
            <button type="button" className={css.more} aria-expanded={open}
              onClick={() => { setExpanded(open ? expanded.filter(id => id !== goal.id) : [...expanded, goal.id]) }}>
              {open
                ? t('kr.fewer')
                : goal.krs.length === 2 ? t('kr.moreOne') : t('kr.more', { count: goal.krs.length - 1 })}
            </button>
          )}
          <div className={`${css.foot} ${css.caption} ${css.c3}`}>
            <span className={`${css.row} ${css.gap1} ${css.trunc}`}>
              {goal.projects.slice(0, 3).map((projectId) => {
                const info = projectMap.get(projectId)
                return info === undefined ? null : (
                  <span key={projectId} className={css.footPrj}><ProjectGlyph state={info.state} />{info.name}</span>
                )
              })}
            </span>
            {lastCheckIn !== undefined && (
              <span className={`${css.footLast} ${css.trunc}`}>
                <kit.PersonAvatar id={lastCheckIn.who} kind={lastAuthor?.kind ?? 'human'} name={displayName(lastCheckIn.who)} avatar={lastAuthor?.avatar} online={lastAuthor?.online} size={16} />
                <span className={`${css.grow} ${css.trunc}`}><EntityRichText text={lastCheckIn.text} interactive={false} /></span>
                <span className={css.tnum}>{agoText(t, lastCheckIn.at, currentTime)}</span>
              </span>
            )}
          </div>
        </div>
      </div>
    )
  }

  const activeFilterCount = (filter !== 'all' ? 1 : 0) + (mine ? 1 : 0)
  const desc = view.status === 'ready' && goals.length === 0
    ? t('subtitle.empty')
    : t('subtitle', { active: activeTotal, done: doneTotal })

  return (
    <div className={css.shell}>
      <kit.PageFrame
        width="wide"
        footer={view.status === 'ready' ? (
          <kit.KeyHintBar hints={[
            { keys: ['J', 'K'], label: t('hint.nav') },
            { keys: ['↵'], label: t('hint.open') },
            ...readOnly ? [] : [{ keys: ['N'], label: t('hint.new') }],
          ]} />
        ) : null}
      >
        <div className={css.page}>
          {(() => {
            const headerActions = (
              <>
                {view.status === 'ready' && (
                  <kit.Dropdown align="end" width={200} label={t('more')}
                    trigger={({ ref, onClick, open, ...aria }) => (
                      <Button variant="secondary" icon={<IconEllipsisOutlineRegular size={16} />} aria-label={t('more')} {...aria} ref={ref} onClick={onClick} aria-expanded={open} />
                    )}>
                    {close => (
                      <button type="button" className={css.menuItem} role="menuitem" onClick={() => { close(); exportCsv() }}>
                        <IconDownloadOutlineRegular size={14} /><span className={css.grow}>{t('exportCsv')}</span>
                      </button>
                    )}
                  </kit.Dropdown>
                )}
                {!readOnly && (
                  <Button variant="primary" icon={<IconPlusOutlineRegular size={16} />} kbd="N" onClick={() => { setCreating(true) }}>
                    {t('newGoal')}
                  </Button>
                )}
              </>
            )
            if (embedded) {
              return (
                <>
                  <h1 className={css.srOnly}>{t('panel')}</h1>
                  {toolbarHost !== null && createPortal(headerActions, toolbarHost)}
                </>
              )
            }
            return <PageHeader title={t('panel')} subtitle={desc} actions={headerActions} />
          })()}

          {view.status === 'ready' && <GoalBanners approvals={aux.approvals} />}

          {view.status === 'ready' && (goals.length > 0 || (embedded && toolbarHost === null)) && (
            <div className={css.barToolbar} role="toolbar" aria-label={t('filter.label')}>
              <span className={css.grow} />
              {embedded && toolbarHost === null && (
                <>
                  <kit.Dropdown align="end" width={200} label={t('more')}
                    trigger={({ ref, onClick, open, ...aria }) => (
                      <Button variant="secondary" icon={<IconEllipsisOutlineRegular size={16} />} aria-label={t('more')} {...aria} ref={ref} onClick={onClick} aria-expanded={open} />
                    )}>
                    {close => (
                      <button type="button" className={css.menuItem} role="menuitem" onClick={() => { close(); exportCsv() }}>
                        <IconDownloadOutlineRegular size={14} /><span className={css.grow}>{t('exportCsv')}</span>
                      </button>
                    )}
                  </kit.Dropdown>
                  {!readOnly && (
                    <Button variant="primary" icon={<IconPlusOutlineRegular size={16} />} kbd="N" onClick={() => { setCreating(true) }}>
                      {t('newGoal')}
                    </Button>
                  )}
                </>
              )}
              {searchOpen || query !== ''
                ? (
                  <div className={css.searchBox}>
                    <kit.I icon={IconSearchOutlineRegular} />
                    <input autoFocus value={query} onChange={(event) => { setQuery(event.target.value) }}
                      onBlur={() => { if (query === '') setSearchOpen(false) }}
                      aria-label={t('search')} placeholder={t('search.placeholder')} />
                  </div>
                )
                : <kit.IconButton icon={IconSearchOutlineRegular} label={t('search')} onClick={() => { setSearchOpen(true) }} />}

              <kit.Dropdown align="end" width={220} label={t('filter.label')}
                trigger={({ ref, onClick, open, ...aria }) => (
                  <Button variant={activeFilterCount > 0 ? 'secondary' : 'ghost'} {...aria} ref={ref} onClick={onClick} aria-expanded={open}>
                    {t('filter.label')}{activeFilterCount > 0 ? ` · ${activeFilterCount}` : ''}
                    <kit.I icon={IconChevronDownOutlineRegular} size={12} />
                  </Button>
                )}>
                {close => (
                  <>
                    <div className={css.menuLabel}>{t('filter.health')}</div>
                    {([
                      ['all', t('filter.all'), goals.length],
                      ['on', t('filter.on'), countByHealth('on')],
                      ['risk', t('filter.risk'), countByHealth('risk')],
                      ['off', t('filter.off'), countByHealth('off')],
                    ] as const).map(([id, label, count]) => (
                      <button key={id} type="button" className={css.menuItem} role="menuitemradio" aria-checked={filter === id}
                        data-active={filter === id || undefined} onClick={() => { setFilter(id); close() }}>
                        <span className={css.grow}>{label}</span><span className={`${css.tnum} ${css.c3}`}>{count}</span>
                      </button>
                    ))}
                    <div className={css.menuSep} />
                    <button type="button" className={css.menuItem} role="menuitemcheckbox" aria-checked={mine}
                      data-active={mine || undefined} onClick={() => { setMine(!mine); close() }}>
                      <span className={css.grow}>{t('filter.mine')}</span>
                    </button>
                    <div className={css.menuSep} />
                    <div className={css.menuLabel}>{t('filter.sort')}</div>
                    {([
                      ['due', t('sort.due')],
                      ['progress', t('sort.progress')],
                      ['title', t('sort.title')],
                    ] as const).map(([id, label]) => (
                      <button key={id} type="button" className={css.menuItem} role="menuitemradio" aria-checked={sort === id}
                        data-active={sort === id || undefined} onClick={() => { setSort(id); close() }}>
                        <span className={css.grow}>{label}</span>
                      </button>
                    ))}
                  </>
                )}
              </kit.Dropdown>
            </div>
          )}

          {view.status === 'error' && (
            <kit.ErrorState title={t('error.load')} desc={t('error.loadDesc')} retryLabel={t('retry')} onRetry={reload} />
          )}

          {view.status === 'loading' && (
            <div className={css.col} style={{ gap: 18, marginTop: 8 }} aria-busy="true" aria-label={t('loading')}>
              <SkeletonRows rows={3} avatar label={t('loading')} />
            </div>
          )}

          {view.status === 'ready' && goals.length === 0 && (
            <EmptyState icon={<IconGoalOutlineRegular size={20} />} title={t('empty')} body={t('empty.desc')} />
          )}

          {view.status === 'ready' && goals.length > 0 && (
            <div ref={listRef} role="listbox" aria-label={t('panel')} onKeyDown={onListKey}
              data-long={longAttribute(shown.length, DEFAULT_LONG_LIST_THRESHOLD)}>
              {active.length > 0
                ? active.map(goal => <Fragment key={goal.id}>{renderRow(goal)}</Fragment>)
                : done.length === 0 && archived.length === 0 && (
                  <EmptyState icon={<IconSearchOutlineRegular size={20} />} title={t('emptyFiltered')} body={t('emptyFiltered.desc')}
                    action={(
                      <Button variant="secondary" onClick={() => { setFilter('all'); setMine(false); setQuery('') }}>{t('clearFilter')}</Button>
                    )} />
                )}

              {done.length > 0 && (
                <>
                  <div className={css.groupRow}>
                    <button type="button" className={`${css.group} ${css.grow}`} onClick={() => { setDoneOpen(!doneOpen) }} aria-expanded={doneOpen}>
                      {doneOpen ? <IconChevronDownOutlineRegular size={12} /> : <IconChevronRightOutlineRegular size={12} />}
                      <span>{t('group.done')}</span>
                      <span className={css.tnum}>{done.length}</span>
                    </button>
                    {!readOnly && <Button size="xs" variant="ghost" onClick={archiveDone}>{t('archiveAll')}</Button>}
                  </div>
                  {doneOpen && done.map(goal => <Fragment key={goal.id}>{renderRow(goal)}</Fragment>)}
                </>
              )}

              {archived.length > 0 && (
                <>
                  <div className={css.groupRow}>
                    <button type="button" className={css.group} onClick={() => { setArchOpen(!archOpen) }} aria-expanded={archOpen}>
                      {archOpen ? <IconChevronDownOutlineRegular size={12} /> : <IconChevronRightOutlineRegular size={12} />}
                      <span>{t('group.archived')}</span>
                      <span className={css.tnum}>{archived.length}</span>
                    </button>
                  </div>
                  {archOpen && archived.map(goal => <Fragment key={goal.id}>{renderRow(goal)}</Fragment>)}
                </>
              )}
            </div>
          )}
        </div>
      </kit.PageFrame>

      <kit.OverlayPanel open={selected !== undefined} onClose={() => { setSelectedId(null) }} dockKey="peek.goals" label={t('peek.label')}>
        {selected !== undefined && (() => {
          const selectedOps = opsFor(selected)
          return (
            <kit.PeekFrame
              onClose={() => { setSelectedId(null) }}
              onPrev={() => { stepSelected(-1) }}
              onNext={() => { stepSelected(1) }}
              actions={!readOnly ? (
                <kit.Dropdown align="end" width={210} label={t('moreActions')}
                  trigger={({ ref, onClick, open, ...aria }) => (
                    <kit.IconButton {...aria} ref={ref} icon={IconEllipsisOutlineRegular} size="xs" label={t('moreActions')} aria-expanded={open} onClick={onClick} />
                  )}>
                  {close => (
                    <>
                      <button type="button" className={css.menuItem} role="menuitem" onClick={() => { close(); selectedOps.duplicate() }}>
                        <IconCopyOutlineRegular size={14} /><span className={css.grow}>{t('duplicate')}</span>
                      </button>
                      <button type="button" className={css.menuItem} role="menuitem" onClick={() => { close(); selectedOps.toggleArchive() }}>
                        <IconArchiveOutlineRegular size={14} /><span className={css.grow}>{selected.archived === true ? t('restore') : t('archive')}</span>
                      </button>
                      <div className={css.menuSep} />
                      <button type="button" className={`${css.menuItem} ${css.menuDanger}`} role="menuitem" onClick={() => { close(); selectedOps.requestDelete() }}>
                        <IconTrashOutlineRegular size={14} /><span className={css.grow}>{t('deleteEllipsis')}</span>
                      </button>
                    </>
                  )}
                </kit.Dropdown>
              ) : undefined}
              footer={(
                <kit.KeyHintBar hints={[
                  { keys: ['J', 'K'], label: t('hint.nav') },
                  { keys: ['Esc'], label: t('close') },
                ]} />
              )}
            >
              <GoalPeek
                t={t} goal={selected} now={currentTime} readOnly={readOnly} sessionId={goalSessions[selected.id]}
                people={aux.people}
                personOf={personOf} nameOf={displayName} projects={aux.projects} approvals={aux.approvals}
                activity={activity} onOpenProject={openProject} ops={selectedOps} />
            </kit.PeekFrame>
          )
        })()}
      </kit.OverlayPanel>

      {creating && (
        <NewGoalDialog t={t} people={aux.people} defaultOwner={effectiveViewerId ?? null} existingTitles={goals.map(goal => goal.title)}
          now={currentTime} onClose={() => { setCreating(false) }} onCreate={createGoal} />
      )}

      {deleting !== undefined && (
        <ConfirmDialog danger
          title={deleteBindings === undefined ? t('delete.title', { title: deleting.title }) : t('delete.inUseTitle', { title: deleting.title })}
          confirmLabel={deleteBindings === undefined ? t('delete') : t('delete.forceConfirm')}
          cancelLabel={t('cancel')} closeLabel={t('close')}
          onClose={() => { setDeletingId(null); setDeleteBindings(undefined) }}
          onConfirm={() => {
            const target = deleting.id
            const force = deleteBindings !== undefined
            const req = force ? run('deleteGoal', { id: target }, { force: true }) : run('deleteGoal', { id: target })
            void req.then((outcome) => {
              if (!outcome.ok && !force && outcome.bindings !== undefined && outcome.bindings.length > 0) {
                setDeleteBindings(outcome.bindings)
                return
              }
              setDeletingId(null)
              setDeleteBindings(undefined)
              if (!outcome.ok) {
                setNotice({ text: t(outcome.key), tone: 'danger' })
                return
              }
              setNotice({ text: t('done.deleted'), tone: 'success', undo: outcome.undo })
              if (selectedId === target) setSelectedId(null)
            })
          }}>
          {deleteBindings === undefined ? (
            <>
              <p>{t('delete.lead')}</p>
              <ul className={css.confirmItems}>
                <li>{t('delete.itemKrs', { krs: deleting.krs.length, checkins: deleting.checkins.length })}</li>
                <li>{t('delete.itemProjects', { projects: deleting.projects.length })}</li>
              </ul>
            </>
          ) : (
            <>
              <p>{t('delete.inUseLead')}</p>
              <ul className={css.confirmItems}>
                {deleteBindings.map(label => <li key={label}>{label}</li>)}
              </ul>
            </>
          )}
        </ConfirmDialog>
      )}

      {notice !== null && (
        <Toast {...notice.tone === 'success' ? { tone: 'success' as const } : { icon: <IconWarningTriangleOutlineRegular /> }} text={notice.text} holdMs={8000} onDone={() => { setNotice(null) }}
          {...notice.undo === undefined
            ? {}
            : {
              actions: [{
                label: t('undo'),
                onClick: () => {
                  void notice.undo?.().then((outcome) => {
                    setNotice(outcome.ok ? null : { text: t(outcome.key), tone: 'danger' })
                  })
                },
              }],
            }} />
      )}
    </div>
  )
}
