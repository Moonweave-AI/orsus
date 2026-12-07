/** Target-grouped verification history opens retained evidence without moving pages or starting execution. */
import { useState } from 'react'
import type { PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import { Button, StateDot, IconChevronRightOutlineRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import { contentReferenceLink } from '@moonweaveai/cantilune-space/references'
import type { VerificationTargetView, VerificationHistory as HistoryPage } from '@moonweaveai/cantilune-space/types'
import type { SpaceInjected } from './index.ts'
import { teamAddress, teamResourceDenied } from './team-resource.ts'
import css from './VerificationHistory.module.css'

type HistoryProps = Pick<PropsRuntime<'main'>, 'useResource'>
& Pick<SpaceInjected, 't' | 'openPage' | 'openContentReference'> & {
  readonly spaceId: string
  readonly actorId: string
  readonly projectId: string
  readonly onRetry: () => void
}

/**
 * Group current and older verification cases by their stable milestone or delivery target.
 * @param props - permission-scoped resource reader, existing exact-reference navigation and current locale.
 * @returns target summaries with history fetched only when the viewer expands a target.
 */
export function VerificationHistory(props: HistoryProps) {
  const { useResource, spaceId, actorId, projectId, t, onRetry } = props
  const resource = useResource<'team'>(teamAddress(spaceId, actorId, 'verification-targets', { projectId }))
  const targets = !teamResourceDenied(resource) && resource.value?.kind === 'verification-targets' ? resource.value.value : undefined
  const failure = resource.status === 'failed' ? <p className={css.error} role="alert">
    {t('verification.loadFailed')}<Button size="sm" variant="ghost" onClick={onRetry}>{t('editor.retry')}</Button></p> : null
  return <section className={css.section} aria-label={t('verification.history')}>
    <h2>{t('verification.history')}</h2>
    {failure}
    {targets === undefined ? failure === null ? <div className={css.loading} role="status" aria-label={t('verification.loading')}>
      <StateDot state="ongoing" /></div> : null : targets.length === 0 ? <p className={css.secondary}>{t('verification.empty')}</p>
      : targets.map(target => <TargetHistory key={target.id} {...props} target={target} />)}
  </section>
}

function TargetHistory({ target, ...props }: HistoryProps & { readonly target: VerificationTargetView }) {
  const [expanded, setExpanded] = useState(false)
  const state = target.currentCase?.state ?? 'unverified'
  const label = target.kind === 'delivery' ? props.t('verification.delivery') : `${target.milestoneId ?? ''} · ${target.title}`
  return <details className={css.target} onToggle={(event) => { setExpanded(event.currentTarget.open) }}>
    <summary><IconChevronRightOutlineRegular size={14} /><span className={css.title}>{label}</span>
      <span className={css.state}><StateDot state={state === 'approved' ? 'done' : state === 'blocked' ? 'warning' : 'idle'} />
        {props.t(`verification.state.${state}`)}</span></summary>
    {!expanded ? null : <div className={css.body}>
      <Button size="sm" variant="ghost" className={css.taskLink} onClick={() => { props.openPage(target.pageId) }}>
        {props.t('verification.openTarget')}</Button>
      <CaseHistory {...props} target={target} cursor={null} seen={[]} />
    </div>}
  </details>
}

function CaseHistory({ target, cursor, seen, ...props }: HistoryProps & {
  readonly target: VerificationTargetView
  readonly cursor: string | null
  readonly seen: readonly string[]
}) {
  const { useResource, spaceId, actorId, t, onRetry } = props
  const resource = useResource<'team'>(teamAddress(spaceId, actorId, 'verification-history', {
    targetId: target.id, ...(cursor === null ? {} : { cursor }),
  }))
  const page = !teamResourceDenied(resource) && resource.value?.kind === 'verification-history' ? resource.value.value : undefined
  const [more, setMore] = useState(false)
  const failure = resource.status === 'failed' ? <p className={css.error} role="alert">
    {t('verification.loadFailed')}<Button size="sm" variant="ghost" onClick={onRetry}>{t('editor.retry')}</Button></p> : null
  if (page === undefined) return failure ?? <div className={css.loading} role="status" aria-label={t('verification.loading')}>
    <StateDot state="ongoing" /></div>
  const items = page.items.filter(item => !seen.includes(item.id))
  return <>{failure}
    {items.length === 0 && seen.length === 0 ? <p className={css.secondary}>{t('verification.noCases')}</p> : null}
    <ol className={css.cases}>{items.map(item => <CaseRow key={item.id} {...props} target={target} item={item} />)}</ol>
    {page.nextCursor === null ? null : more ? <CaseHistory key={page.nextCursor} {...props} target={target} cursor={page.nextCursor}
      seen={[...seen, ...page.items.map(item => item.id)]} /> : <Button size="sm" variant="ghost"
      onClick={() => { setMore(true) }}>{t('verification.older')}</Button>}
  </>
}

function CaseRow({ item, target, spaceId, t, openPage, openContentReference }: HistoryProps & {
  readonly target: VerificationTargetView
  readonly item: HistoryPage['items'][number]
}) {
  const [opening, setOpening] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const current = item.id === target.currentCaseId
  const decisionLabel = t(item.decisionId === null ? 'verification.noDecision' : 'verification.recordedDecision')
  return <li className={css.case}>
    <div className={css.row}><span>{t('verification.planVersion', { version: item.planVersion })}</span>
      <span className={css.secondary}>{t(current ? 'verification.currentCase' : 'verification.historicalCase')}</span>
      <time className={css.date} dateTime={item.createdAt}>{item.createdAt.slice(0, 10)}</time></div>
    <div className={css.row}><span className={css.secondary}>{decisionLabel}</span>
      {item.legacy ? <span className={css.secondary}>{t('verification.legacy')}</span> : null}</div>
    <div className={css.row}>
      {item.reportRefs.map((reference, index) => <Button key={`${reference.pageId}:${reference.revisionId}`} size="sm" variant="ghost"
        disabled={opening !== null} onClick={() => {
          setFailed(false); setOpening(reference.revisionId)
          void openContentReference(contentReferenceLink({ type: 'page', spaceId, pageId: reference.pageId,
            revisionId: reference.revisionId })).catch(() => { setFailed(true) }).finally(() => { setOpening(null) })
        }}>{t('verification.report', { index: index + 1 })}</Button>)}
      {!item.legacy || item.taskId === target.pageId ? null : <Button size="sm" variant="ghost"
        onClick={() => { openPage(item.taskId) }}>{t('verification.openHistoricalTask')}</Button>}
    </div>
    {failed ? <p className={css.error} role="alert">{t('verification.openFailed')}</p> : null}
  </li>
}
