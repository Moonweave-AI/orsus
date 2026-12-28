/** Activity dialog: every logged change to tasks, projects, labels, milestones, views, and blocks, with Undo. */

import { useEffect, useState, type ReactNode } from 'react'
import { Eye, RotateCcw, Undo2, WifiOff } from 'lucide-react'
import { Button, Dialog, EmptyState, EntityRichText, ErrorState, kit, SkeletonRows, formatUiPrimitiveText } from '@moonweaveai/orsus-client-ui-primitives'
import type { ActivityEntry } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { Translate } from '../locales.ts'
import { Who } from './parts.tsx'
import { primitiveLocaleHint, storeResultError, useName, usePersonOf, useT, useWithdrawUndo, useWork, type Id } from './model.tsx'
import css from './projects.module.css'

const { cx } = kit

/**
 * Resolve the activity writer separately from the authorizing principal.
 * @returns Display name and avatar for a recorded actor.
 */
export function useActivityAuthor() {
  const t = useT()
  const work = useWork()
  const personOf = usePersonOf()
  const name = useName()
  return (actor: ActivityEntry['actor'], size: number) => {
    const person = personOf(actor.id)
    const resolveMemberName = (memberId: string | undefined): string | undefined => {
      if (memberId === undefined || memberId === '') return undefined
      const member = personOf(memberId)
      const label = name(member)
      return label !== '' ? label : formatUiPrimitiveText('gone.person', undefined, primitiveLocaleHint(work.locale))
    }
    if (actor.kind === 'agent' && person?.kind !== 'agent') {
      const forName = resolveMemberName(actor.forMember)
      return {
        name: t('agent'),
        avatar: <kit.PersonAvatar name={t('agent')} kind="agent" size={size} />,
        ...(forName === undefined ? {} : { forText: t('forMember', { name: forName }) }),
      }
    }
    const forName = actor.kind === 'agent' ? resolveMemberName(actor.forMember) : undefined
    return {
      name: name(person),
      avatar: <Who id={actor.id} size={size} />,
      ...(forName === undefined ? {} : { forText: t('forMember', { name: forName }) }),
    }
  }
}

/**
 * Name with an agent mark and optional "for <member>" metadata when the actor is an agent, used in "Created by" lines.
 * @param props - actor id and optional unbound-agent / delegating-member attribution.
 * @returns the inline actor chip.
 */
export function ActorName({
  id, agentAuthored, forMember,
}: {
  readonly id?: Id | undefined
  readonly agentAuthored?: boolean | undefined
  readonly forMember?: Id | undefined
}) {
  const t = useT(); const work = useWork(); const name = useName(); const personOf = usePersonOf()
  const person = id === undefined ? undefined : personOf(id)
  const isUnboundAgent = agentAuthored === true && person?.kind !== 'agent'
  const isAgent = isUnboundAgent || person?.kind === 'agent'
  const displayName = isUnboundAgent ? t('agent') : (person === undefined ? t('agent') : name(person))
  const forName = isAgent && forMember !== undefined && forMember !== '' ? (name(personOf(forMember)) || formatUiPrimitiveText('gone.person', undefined, primitiveLocaleHint(work.locale))) : undefined
  return (
    <span className={cx(css['row'], css['gap1'])} style={{ display: 'inline-flex', flexWrap: 'wrap' }}>
      {isUnboundAgent ? <kit.PersonAvatar name={t('agent')} kind="agent" size={14} /> : <Who id={id ?? null} size={14} />}
      <b className={css['c1']} style={{ fontWeight: 500 }}>{displayName}</b>
      {person?.kind === 'agent' && <span className={cx(css['t-caption'], css['c3'])}>{t('agent')}</span>}
      {forName !== undefined && <span className={cx(css['t-caption'], css['c3'])}>{t('forMember', { name: forName })}</span>}
    </span>
  )
}

/**
 * Slim inline approval indicator for open work-scoped approvals (tasks or projects) in the page header.
 * @returns the inline approval indicator or null when none are open.
 */
export function ApprovalBanners() {
  const t = useT(); const work = useWork(); const name = useName(); const personOf = usePersonOf()
  const items = work.approvals.filter(i => Boolean(i.task) || Boolean(i.project))
  const first = items[0]
  if (first === undefined) return null
  const actorName = name(personOf(first.agent)) || first.agent
  const text = items.length > 1 ? `${first.title}${t('moreWaiting', { p1: items.length - 1 })}` : first.title
  return (
    <div
      className={css['pj-apvbar']}
      onClick={(e) => {
        if (work.openInboxItem !== undefined) {
          e.preventDefault()
          work.openInboxItem(first.id)
        }
      }}
    >
      <kit.ApprovalBanner
        actor={{ name: actorName, avatar: <Who id={first.agent} size={20} /> }}
        text={text}
        itemId={first.id}
      />
    </div>
  )
}

/** Entity kinds this page's activity covers. */
const MINE_KINDS = new Set(['task', 'label', 'project', 'milestone', 'block', 'view'])

/**
 * Age text for a number of minutes.
 * @returns a formatter for minutes since an event.
 */
export function useAgo(): (m: number) => string {
  const t = useT()
  return m => (m < 1 ? t('justNow') : m < 60 ? t('minAgo', { m }) : m < 1440 ? t('hAgo', { p1: Math.round(m / 60) }) : t('dAgo', { p1: Math.round(m / 1440) }))
}

/**
 * Sentence of one activity entry, without the actor.
 * @param t - page translator.
 * @param entry - the entry.
 * @returns the localized sentence, or the Host's text key when the dictionary has none.
 */
export function entryText(t: Translate, entry: ActivityEntry): string {
  const key = `activity.${entry.text.key}`
  const params = Object.fromEntries(Object.entries(entry.text.params ?? {}).map(([name, value]) => [name, String(value)]))
  try { return t(key as Parameters<Translate>[0], params) } catch { return entry.text.key }
}

/**
 * Render an activity entry's actor attribution, localized sentence, and optional trailing metadata.
 * @param props - resolved author display, activity entry, and optional trailing node.
 * @returns inline activity sentence element.
 */
export function ActivityEntrySentence(props: {
  readonly author: { readonly name: string; readonly forText?: string | undefined }
  readonly entry: ActivityEntry
  readonly suffix?: ReactNode
}): ReactNode {
  const { author, entry, suffix } = props
  const t = useT()
  return (
    <span className={cx(css['t-ui-reg'], css['c2'])}>
      <b className={css['c1']} style={{ fontWeight: 500 }}>{author.name}</b>
      {author.forText !== undefined && <span className={css['c3']}> {author.forText}</span>}
      {' '}
      <EntityRichText text={entryText(t, entry)} includeShorthand={false} />
      {suffix}
    </span>
  )
}

/**
 * Banners for a viewer and for a lost connection.
 * @param props.viewer - the member can only read.
 * @param props.offline - the change stream is down; the bar is left out while the shell shows its connection bar.
 * @param props.onRetry - reloads the page's data.
 * @returns the banners, or nothing.
 */
export function StateBanners({ viewer, offline, onRetry }: { viewer: boolean; offline: boolean; onRetry: () => void }) {
  const t = useT()
  const { hostBanner } = useWork()
  return (
    <>
      {viewer && <div className={cx(css['banner'], css['pj-sbanner'])} data-v="info" role="status"><Eye size={16} />{t('viewerBanner')}</div>}
      {offline && hostBanner !== true && (
        <div className={cx(css['banner'], css['pj-sbanner'])} data-v="warning" role="status">
          <WifiOff size={16} />{t('offlineBanner')}<span className={css['grow']} />
          <Button size="xs" variant="ghost" icon={<RotateCcw size={14} />} onClick={onRetry}>{t('retryConnection')}</Button>
        </div>
      )}
    </>
  )
}

/**
 * The dialog.
 * @param props.onClose - closes the dialog.
 * @param props.onOpenTask - opens a task from its row.
 * @returns the dialog.
 */
export function ActivityDialog({ onClose, onOpenTask }: { onClose: () => void; onOpenTask: (id: string) => void }) {
  const t = useT(); const ago = useAgo(); const work = useWork(); const authorOf = useActivityAuthor(); const push = kit.useLabToast()
  const withdrawUndo = useWithdrawUndo()
  const { openAgentSettings } = work
  const [who, setWho] = useState<'all' | 'human' | 'agent'>('all')
  const [rows, setRows] = useState<readonly ActivityEntry[]>([])
  const [load, setLoad] = useState<'loading' | 'ok' | 'error'>('loading')
  const [tick, setTick] = useState(0)
  const [now] = useState(() => Date.now())
  useEffect(() => {
    let live = true
    void work.activity({ limit: 80 }).then((r) => {
      if (!live) return
      if (r.ok) setRows(r.value.items)
      setLoad(r.ok ? 'ok' : 'error')
    })
    return () => { live = false }
  }, [work, tick])
  const all = rows.filter(e => MINE_KINDS.has(e.target.kind))
  const shown = all.filter(e => who === 'all' || e.actor.kind === who)
  return (
    <Dialog title={t('activity')} description={t('everyChangeByAMember')} width={680} closeLabel={t('close')} onClose={onClose} footer={<><span className={css['grow']} /><Button variant="ghost" onClick={onClose}>{t('done')}</Button></>}>
      <div className={cx(css['row'], css['gap2'])}>
        <span className={cx(css['grow'], css['t-caption'], css['c3'])}>{t('agentsAccessIsManagedIn')}
          {openAgentSettings !== undefined && <> <button type="button" className={css['pj-textlink']} onClick={() => { onClose(); openAgentSettings() }}>{t('openSettings')}</button></>}
        </span>
        <kit.Segmented aria-label={t('filter')} value={who} onChange={setWho} items={[{ id: 'all', label: t('all') }, { id: 'human', label: t('members') }, { id: 'agent', label: t('agents') }]} />
      </div>
      <ol className={css['pj-log']} aria-label={t('activity')}>
        {shown.map((e) => {
          const author = authorOf(e.actor, 20)
          return (
            <li key={e.id} data-denied={e.result === 'refused' || e.result === 'denied' || undefined} data-undone={e.result === 'undone' || undefined}>
              {author.avatar}
              <div className={cx(css['grow'], css['col'])} style={{ minWidth: 0 }}>
                <ActivityEntrySentence
                  author={author}
                  entry={e}
                  suffix={e.result === 'undone' ? <span className={css['c3']}> · {t('undone')}</span> : null}
                />
                <span className={cx(css['t-caption'], css['c3'], css['tnum'])}>{ago(Math.max(0, Math.round((now - e.at) / 60000)))}</span>
              </div>
              {e.result === 'pending' && <kit.Badge v="warning">{t('waiting')}</kit.Badge>}
              {e.target.kind === 'task' && <Button size="xs" variant="ghost" onClick={() => { onOpenTask(e.target.id); onClose() }}>{e.actor.kind === 'agent' ? t('review') : t('open')}</Button>}
              {!work.readOnly && e.undoable && e.result === 'applied' && (
                <Button size="xs" variant="ghost" icon={<Undo2 size={14} />} onClick={() => { withdrawUndo(); void work.undo(e.id).then((r) => { if (r.ok) { push({ v: 'success', title: t('undone2') }); setTick(n => n + 1) } else push({ v: 'error', title: storeResultError(r, t) }) }) }}>{t('undo')}</Button>
              )}
            </li>
          )
        })}
      </ol>
      {shown.length === 0 && (load === 'loading' ? <SkeletonRows avatar label={t('activity.loading')} />
        : load === 'error' ? (
          <ErrorState compact title={t('activity.loadFailed')} desc={t('error.safeDesc')} retryLabel={t('retry')}
            onRetry={() => { setLoad('loading'); setTick(n => n + 1) }} />
        ) : all.length > 0 ? (
          <EmptyState compact illustration="search-none" title={t('activity.filterEmpty')} body={t('activity.filterEmptyDesc')}
            action={<Button variant="primary" size="md" onClick={() => { setWho('all') }}>{t('activity.showAll')}</Button>} />
        ) : <EmptyState compact illustration="history" title={t('noActivityYet')} body={t('activity.emptyDesc')} />)}
    </Dialog>
  )
}
