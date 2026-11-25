/** Circle archive, restore, and revision history presented in the chart detail sheet. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Tooltip } from '@moonweaveai/dsh-client-ui-primitives'
import { failureMessage, transportFailureMessage, type OrgChartTranslate } from './model.ts'
import type { OrgChartPort } from './port.ts'
import type { OrgCircleView } from './types.ts'
import css from './OrgChart.module.css'

interface CircleLifecycleProps {
  readonly circle: OrgCircleView
  readonly childCount: number
  readonly port: OrgChartPort
  readonly t: OrgChartTranslate
  readonly accessSignal: AbortSignal | undefined
  readonly onArchived: (revision: number | undefined) => void
  readonly onChanged: () => void
}

type Response = Awaited<ReturnType<NonNullable<OrgChartPort['circleHistory']>>>
type HistoryPage = Extract<Response, { ok: true }>['value']
type Entry = HistoryPage['entries'][number]
type Change = 'archive' | 'restore' | 'revision'

/**
 * Show the history available to the current member and apply revision-checked circle lifecycle changes.
 * @param props - selected circle, visible children, controller and completion callbacks.
 * @returns circle history, its status and the permitted lifecycle controls.
 */
export function CircleLifecycle({ circle, childCount, port, t, accessSignal, onArchived, onChanged }: CircleLifecycleProps): ReactNode {
  const [history, setHistory] = useState<HistoryPage>()
  const [failure, setFailure] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const [beforeRevision, setBeforeRevision] = useState<number>()
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [writeFailure, setWriteFailure] = useState<string>()
  const pending = useRef<AbortController>()
  useEffect(() => () => { pending.current?.abort() }, [])
  useEffect(() => {
    if (port.circleHistory === undefined) return
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([controller.signal, accessSignal])
    setFailure(undefined)
    setLoading(true)
    void port.circleHistory({ circleId: circle.id, ...(beforeRevision === undefined ? {} : { beforeRevision }) }, signal).then((result) => {
      if (signal.aborted) return
      setLoading(false)
      if (result.ok) {
        setHistory(current => beforeRevision === undefined || current === undefined ? result.value : {
          ...result.value,
          entries: [...current.entries, ...result.value.entries],
        })
      } else setFailure(t(failureMessage(result.error).key))
    }, (error) => {
      if (!signal.aborted) {
        setLoading(false)
        setFailure(t(transportFailureMessage(error).key))
      }
    })
    return () => { controller.abort() }
  }, [accessSignal, attempt, beforeRevision, circle.id, port, t])

  const change = async (operation: Change, revision?: number): Promise<void> => {
    if (pending.current !== undefined || circle.revision === undefined) return
    const request = { circleId: circle.id, expectedRevision: circle.revision }
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([controller.signal, accessSignal])
    pending.current = controller
    setBusy(true)
    setWriteFailure(undefined)
    try {
      const result = await (operation === 'archive' ? port.archiveCircle?.(request, signal)
        : operation === 'restore' ? port.restoreCircle?.(request, signal)
          : revision === undefined ? undefined : port.restoreCircleRevision?.({ ...request, revision }, signal))
      if (signal.aborted) return
      if (result?.ok) {
        if (operation === 'archive') onArchived(result.value.revision)
        else onChanged()
      } else if (result !== undefined) setWriteFailure(t(failureMessage(result.error).key))
    } catch (error) {
      if (!signal.aborted) setWriteFailure(t(transportFailureMessage(error).key))
    } finally {
      pending.current = undefined
      if (!signal.aborted) setBusy(false)
    }
  }
  const holdCount = circle.roles.filter(role => role.filled).length
  const blocker = holdCount > 0 ? t('circle.archiveHolders', { count: holdCount })
    : childCount > 0 ? t('circle.archiveChildren', { count: childCount }) : undefined
  return <div className={css.lifecycle}>
    {port.circleHistory !== undefined && <section aria-label={t('circle.history')}>
      <h3 className={css.detailHeading}>{t('circle.history')}</h3>
      {loading && history === undefined && <p role="status">{t('page.loading')}</p>}
      {history?.entries.length === 0 && <p className={css.empty}>{t('circle.historyEmpty')}</p>}
      {history !== undefined && <ol className={css.revisions}>{history.entries.map((entry, index) =>
        <li key={entry.revision}>
          <details>
            <summary>{t(`circle.history.${entry.action}`, { revision: entry.revision })}</summary>
            <p className={css.rowSub}>
              {entry.actorName !== undefined && <span>{entry.actorName}</span>}
              <time dateTime={new Date(entry.at).toISOString()}>{new Date(entry.at).toLocaleString()}</time>
            </p>
            <RevisionFields entry={entry} t={t} />
            {index > 0 && circle.archivedAt === undefined && port.restoreCircleRevision !== undefined && <Button
              size="sm" variant="ghost" disabled={busy || circle.revision === undefined} onClick={() => { void change('revision', entry.revision) }}>
              {t('circle.restoreRevision', { revision: entry.revision })}
            </Button>}
          </details>
        </li>)}</ol>}
      {!loading && history?.nextBeforeRevision !== undefined && <Button size="sm" variant="ghost"
        onClick={() => { setBeforeRevision(history.nextBeforeRevision) }}>{t('circle.historyMore')}</Button>}
      {failure !== undefined && <div className={css.notice}>
        <p role="alert" className={css.failure}>{failure}</p>
        <Button size="sm" variant="outline" onClick={() => { setAttempt(value => value + 1) }}>{t('page.retry')}</Button>
      </div>}
    </section>}
    {circle.archivedAt === undefined
      ? port.archiveCircle !== undefined && circle.revision !== undefined && <div className={css.actions}>
        {blocker !== undefined
          ? <Tooltip label={blocker}><span tabIndex={0}>
            <Button size="sm" variant="outline" disabled>{t('circle.archive')}</Button>
          </span></Tooltip>
          : <Button size="sm" variant="outline" disabled={busy} onClick={() => { void change('archive') }}>{t('circle.archive')}</Button>}
      </div>
      : port.restoreCircle !== undefined && <div className={css.actions}>
        <Button size="sm" variant="outline" disabled={busy || circle.revision === undefined} onClick={() => { void change('restore') }}>
          {t('circle.restore')}
        </Button>
      </div>}
    {writeFailure !== undefined && <p role="alert" className={css.failure}>{writeFailure}</p>}
  </div>
}

function RevisionFields({ entry, t }: { readonly entry: Entry; readonly t: OrgChartTranslate }): ReactNode {
  const { before, after } = entry
  const fields = [
    { key: 'circle.name', from: before?.name, to: after.name },
    { key: 'circle.purpose', from: before?.purpose, to: after.purpose },
    { key: 'circle.domains', from: before?.domains.join(' · '), to: after.domains.join(' · ') },
    { key: 'circle.parentField', from: before?.parentId, to: after.parentId },
  ] as const
  return <dl className={css.revisionFields}>{fields.filter(field => field.from !== field.to).map(field => (
    <div key={field.key}>
      <dt>{t(field.key)}</dt><dd>{field.from === undefined || field.from === '' ? '—' : field.from} → {field.to === undefined || field.to === '' ? '—' : field.to}</dd>
    </div>
  ))}</dl>
}
