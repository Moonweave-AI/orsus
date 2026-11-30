/** Org change log: the workspace activity rows of the organization kinds, newest first. */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { IconClockOutlineRegular, lab } from '@moonweaveai/dsh-client-ui-primitives'
import type { ActivityEntry } from '@moonweaveai/dsh-experimental-workspace-domain/types'
import type { OrgController } from './controller.ts'
import type { PeopleKey, PeopleT } from './locales.ts'
import type { PersonEntity } from './types.ts'
import css from './Org.module.css'

const { Avatar, Badge, Button, EmptyState, ErrorState, Skeleton } = lab

/** Props of {@link Activity}. */
export interface ActivityProps {
  readonly t: PeopleT
  readonly commands: OrgController
  readonly people: readonly PersonEntity[]
  /** Limit the log to one entity; absent reads the organization's whole log. */
  readonly entityId?: string
  /** Rows only, without the empty and error surfaces, as the agent profile shows them. */
  readonly compact?: boolean
}

/**
 * Render one activity row's text from the dictionary, falling back to the action name.
 * @param t - translator.
 * @param entry - activity row.
 * @returns the sentence without the actor.
 */
export function activityText(t: PeopleT, entry: ActivityEntry): string {
  const key = `act.${entry.text.key.replace(/^people\./, '')}` as PeopleKey
  const params = Object.fromEntries(Object.entries(entry.text.params ?? {}).map(([name, value]) => [name, String(value)]))
  const text = t(key, params)
  return text === key ? entry.op : text
}

const AGO = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })

/**
 * Describe a time relative to now.
 * @param at - epoch milliseconds.
 * @returns for example "2 hours ago".
 */
export function ago(at: number): string {
  const minutes = Math.round((at - Date.now()) / 60_000)
  if (Math.abs(minutes) < 60) return AGO.format(minutes, 'minute')
  if (Math.abs(minutes) < 1440) return AGO.format(Math.round(minutes / 60), 'hour')
  return AGO.format(Math.round(minutes / 1440), 'day')
}

/**
 * Change log of the organization or of one entity.
 * @param props - copy, commands, the people for actor names, and the optional entity.
 * @returns the log.
 */
export function Activity({ t, commands, people, entityId, compact = false }: ActivityProps): ReactNode {
  const [rows, setRows] = useState<readonly ActivityEntry[]>([])
  const [more, setMore] = useState<string | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const load = useCallback((cursor?: string): void => {
    void commands.activity(entityId, cursor).then((read) => {
      if (!read.ok) { setState('error'); return }
      setRows(previous => cursor === undefined ? read.items : [...previous, ...read.items])
      setMore(read.nextCursor)
      setState('ready')
    })
  }, [commands, entityId])
  useEffect(() => { setState('loading'); load() }, [load])
  const [filter, setFilter] = useState<'all' | 'pending' | 'agents'>('all')
  const shown = rows.filter(entry => filter === 'all' || (filter === 'pending' ? entry.result === 'pending' : entry.actor.kind === 'agent'))
  const actor = (entry: ActivityEntry): { readonly name: string; readonly kind: 'human' | 'agent' } => {
    const person = people.find(item => item.id === entry.actor.id)
    return { name: person?.name ?? (entry.actor.kind === 'system' ? t('act.system') : entry.actor.id), kind: entry.actor.kind === 'agent' ? 'agent' : 'human' }
  }
  if (state === 'loading') return <div className={css.list} aria-busy="true" aria-label={t('loading.activity')}>{[0, 1, 2, 3].map(row => <Skeleton key={row} h={40} r={8} />)}</div>
  if (state === 'error') return compact ? <p className={css.caption}>{t('activity.error')}</p> : <ErrorState title={t('activity.error')} desc={t('error.desc')} retryLabel={t('retry')} onRetry={() => { setState('loading'); load() }} />
  if (rows.length === 0) return compact ? <p className={css.caption}>{t('org.changes.none')}</p> : <EmptyState icon={IconClockOutlineRegular} title={t('activity.empty')} desc={t('subtitle.empty')} />
  return (
    <div className={css.activity}>
      {!compact && (
        <div className={css.pills} role="group" aria-label={t('view.activity')}>
          {(['all', 'pending', 'agents'] as const).map(id => <button key={id} type="button" className={css.pill} aria-pressed={filter === id} onClick={() => { setFilter(id) }}>{t(`filter.${id}`)}</button>)}
        </div>
      )}
      {shown.map((entry) => {
        const who = actor(entry)
        return (
          <div key={entry.id} className={css.arow}>
            <Avatar kind={who.kind} name={who.name} size={20} />
            <span className={`${css.sub} ${css.grow} ${css.trunc}`}><span className={css.name}>{who.name}</span> {activityText(t, entry)}</span>
            {entry.result !== 'applied' && <Badge v={entry.result === 'pending' ? 'warning' : 'outline'}>{t(`activity.${entry.result}`)}</Badge>}
            <span className={css.caption}>{ago(entry.at)}</span>
          </div>
        )
      })}
      {more !== null && <Button size="sm" v="ghost" onClick={() => { load(more) }}>{t('activity.more')}</Button>}
    </div>
  )
}
