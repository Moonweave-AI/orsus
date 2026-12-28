/** Org change log: the workspace activity rows of the organization kinds, newest first. */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { History } from 'lucide-react'
import {
  Button, EmptyState, IconPlusOutlineRegular, IconWarningTriangleOutlineRegular,
  Skeleton, Toast, TrayCard, kit, relativeTimeFormat,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { ActivityEntry } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { outcomeErrorText, type OrgController, type Outcome } from './controller.ts'
import { capabilityName } from './capability-names.ts'
import type { PeopleKey, PeopleT } from './locales.ts'
import type { PersonEntity } from './types.ts'
import css from './Org.module.css'

const { Badge, ErrorState, PersonAvatar } = kit

/** Entity kinds whose changes belong to the organization log whoever made them. */
const ORG_KINDS = new Set(['person', 'team', 'role', 'space', 'plugin', 'skill', 'credential', 'allowance'])

/** Props of {@link Activity}. */
export interface ActivityProps {
  readonly t: PeopleT
  readonly commands: OrgController
  readonly people: readonly PersonEntity[]
  /** Active BCP 47 locale for relative timestamps. */
  readonly locale?: string | undefined
  /** Open the Inbox panel to decide a pending approval. */
  readonly openInbox?: (() => void) | undefined
  /** Optional creator action offered when the entire organization activity log is empty. */
  readonly onCreateAgent?: (() => void) | undefined
  /** Limit the log to one entity; absent reads the organization's whole log. */
  readonly entityId?: string
  /** Rows only, without the full-page empty and error surfaces. */
  readonly compact?: boolean
  /** Optional tray title rendered around compact rows; omitted entirely when `hideWhenEmpty` hides an empty log. */
  readonly trayTitle?: string | undefined
  /** Omit the entire block when loading or when no changes are recorded, preventing empty blocks on member pages. */
  readonly hideWhenEmpty?: boolean | undefined
  /** Reports undo outcomes to the parent surface's toast; when omitted, Activity renders its own toast. */
  readonly onNotice?: ((outcome: Outcome, done: string) => void) | undefined
}

/** Word a recorded parameter: a permission, its level, and an autonomy mode are stored as ids. */
function paramText(t: PeopleT, name: string, value: string): string {
  if (name === 'plugin' || name === 'capability') return capabilityName(t, value)
  if (name !== 'level' && name !== 'autonomy') return value
  const key = `${name}.${value}` as PeopleKey
  const text = t(key)
  return text === key ? value : text
}

/**
 * Render one activity row's text from the dictionary, falling back to the action name.
 * @param t - translator.
 * @param entry - activity row.
 * @returns the sentence without the actor.
 */
export function activityText(t: PeopleT, entry: ActivityEntry): string {
  const key = `act.${entry.text.key.replace(/^people\./, '')}` as PeopleKey
  const params = Object.fromEntries(Object.entries(entry.text.params ?? {})
    .map(([name, value]) => [name, paramText(t, name, String(value))]))
  const text = t(key, params)
  if (text !== key) return text
  const opKey = `act.op.${entry.op}` as PeopleKey
  const opText = t(opKey, params)
  return opText === opKey ? t('act.op.generic') : opText
}

/**
 * Describe a time relative to now.
 * @param at - epoch milliseconds.
 * @param locale - optional BCP 47 locale.
 * @returns for example "2 hours ago".
 */
export function ago(at: number, locale?: string): string {
  const format = relativeTimeFormat(locale)
  const minutes = Math.round((at - Date.now()) / 60_000)
  if (Math.abs(minutes) < 60) return format(minutes, 'minute')
  if (Math.abs(minutes) < 1440) return format(Math.round(minutes / 60), 'hour')
  return format(Math.round(minutes / 1440), 'day')
}

/**
 * Change log of the organization or of one entity.
 * @param props - copy, commands, the people for actor names, and the optional entity.
 * @returns the log.
 */
export function Activity({
  t, commands, people, locale, openInbox, onCreateAgent, entityId, compact = false, trayTitle, hideWhenEmpty = false, onNotice,
}: ActivityProps): ReactNode {
  const [rows, setRows] = useState<readonly ActivityEntry[]>([])
  const [more, setMore] = useState<string | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [notice, setNotice] = useState<{ readonly text: string; readonly tone: 'success' | 'danger' } | null>(null)
  const load = useCallback((cursor?: string): void => {
    void commands.activity(entityId, cursor).then((read) => {
      if (!read.ok) { setState('error'); return }
      setRows(previous => cursor === undefined ? read.items : [...previous, ...read.items])
      setMore(read.nextCursor)
      setState('ready')
    })
  }, [commands, entityId])
  useEffect(() => { setState('loading'); load() }, [load])
  const listed = entityId === undefined
    ? rows.filter(entry => ORG_KINDS.has(entry.target.kind) || (entry.actor.kind === 'agent' && entry.target.kind !== 'message'))
    : rows
  const empty = listed.length === 0
  useEffect(() => { if (empty && more !== null) load(more) }, [empty, more, load])
  const [filter, setFilter] = useState<'all' | 'pending' | 'agents'>('all')
  const shown = listed.filter(
    entry => filter === 'all' || (filter === 'pending' ? entry.result === 'pending' : entry.actor.kind === 'agent'),
  )
  const actor = (entry: ActivityEntry): {
    readonly id: string
    readonly name: string
    readonly kind: 'human' | 'agent'
    readonly avatar?: string | undefined
  } => {
    const person = people.find(item => item.id === entry.actor.id)
    return {
      id: entry.actor.id,
      name: person?.name ?? (entry.actor.kind === 'system' ? t('act.system') : entry.actor.id),
      kind: entry.actor.kind === 'agent' ? 'agent' : 'human',
      ...(person?.avatar === undefined ? {} : { avatar: person.avatar }),
    }
  }
  const handleUndo = (entry: ActivityEntry): void => {
    void commands.undo(entry.id).then((outcome) => {
      if (outcome.ok) load()
      if (onNotice !== undefined) {
        onNotice(outcome, t('undone'))
        return
      }
      if (outcome.ok) setNotice({ text: t('undone'), tone: 'success' })
      else setNotice({ text: outcomeErrorText(outcome, t), tone: 'danger' })
    })
  }

  if (state === 'loading') {
    if (hideWhenEmpty) return null
    return (
      <div className={compact ? css.list : css.surfaceCard} aria-busy="true" aria-label={t('loading.activity')}>
        {[0, 1, 2, 3].map(row => <Skeleton key={row} height={40} radius={8} />)}
      </div>
    )
  }
  if (state === 'error') {
    if (compact) return <p className={css.caption}>{t('activity.error')}</p>
    return (
      <ErrorState
        illustration="offline"
        title={t('activity.error')}
        desc={t('error.desc')}
        retryLabel={t('retry')}
        onRetry={() => { setState('loading'); load() }}
      />
    )
  }
  if (empty && more === null) {
    if (hideWhenEmpty) return null
    if (compact) return <p className={css.caption}>{t('org.changes.none')}</p>
    return (
      <EmptyState
        illustration="history"
        title={t('activity.empty')}
        body={t('activity.empty.desc')}
        action={onCreateAgent === undefined
          ? undefined
          : <Button variant="primary" icon={<IconPlusOutlineRegular size={16} />} onClick={onCreateAgent}>{t('newagent.title')}</Button>}
      />
    )
  }

  const rowsNode = (
    <div className={css.activityList}>
      {shown.length === 0 && !compact ? (
        <EmptyState
          compact
          illustration="search-none"
          title={t('activity.filterEmpty')}
          body={t('activity.filterEmpty.desc')}
          action={<Button variant="secondary" size="md" onClick={() => { setFilter('all') }}>{t('activity.showAll')}</Button>}
        />
      ) : shown.length === 0 ? (
        <div className={css.inlineEmpty}>
          <span>{t('activity.filterEmpty')}</span>
          <Button size="xs" variant="secondary" onClick={() => { setFilter('all') }}>{t('activity.showAll')}</Button>
        </div>
      ) : shown.map((entry) => {
        const who = actor(entry)
        return (
          <div key={entry.id} className={css.arow}>
            <PersonAvatar id={who.id} kind={who.kind} name={who.name} avatar={who.avatar} size={20} />
            <span className={`${css.sub} ${css.grow} ${css.trunc}`}>
              <span className={css.name}>{who.name}</span> {activityText(t, entry)}
            </span>
            {entry.actor.kind === 'agent' && <Badge>{t('activity.agentChange')}</Badge>}
            {entry.result !== 'applied' && (
              <Badge {...entry.result === 'pending' ? { dot: 'warning' as const } : { v: 'outline' as const }}>
                {t(`activity.${entry.result}`)}
              </Badge>
            )}
            {entry.result === 'pending' && openInbox !== undefined && (
              <Button size="xs" variant="ghost" onClick={openInbox}>{t('activity.decideInInbox')}</Button>
            )}
            {entry.undoable && entry.result === 'applied' && (
              <Button size="xs" variant="ghost" onClick={() => { handleUndo(entry) }}>{t('undo')}</Button>
            )}
            <span className={css.caption}>{ago(entry.at, locale)}</span>
          </div>
        )
      })}
      {more !== null && <Button size="sm" variant="ghost" onClick={() => { load(more) }}>{t('activity.more')}</Button>}
    </div>
  )

  const content = trayTitle !== undefined
    ? <TrayCard icon={<History size={16} aria-hidden="true" />} title={trayTitle}>{rowsNode}</TrayCard>
    : compact
      ? rowsNode
      : <div className={css.surfaceCard}>{rowsNode}</div>

  return (
    <div className={css.activity}>
      {!compact && (
        <div className={css.pills} role="group" aria-label={t('view.activity')}>
          {(['all', 'pending', 'agents'] as const).map(id => (
            <Button
              key={id}
              size="xs"
              variant={filter === id ? 'secondary' : 'ghost'}
              aria-pressed={filter === id}
              onClick={() => { setFilter(id) }}
            >
              {t(`filter.${id}`)}
            </Button>
          ))}
        </div>
      )}
      {content}
      {onNotice === undefined && notice !== null && (
        <Toast
          text={notice.text}
          {...notice.tone === 'success' ? { tone: 'success' as const } : { icon: <IconWarningTriangleOutlineRegular /> }}
          onDone={() => { setNotice(null) }}
        />
      )}
    </div>
  )
}
