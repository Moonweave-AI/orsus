/** Paged revision metadata with full document bodies acquired only for expanded rows. */
import { useState } from 'react'
import { EmptyState, ErrorState, Button, MarkdownText, StateDot } from '@moonweaveai/orsus-client-ui-primitives'
import type { PageRevisionSummary } from '@moonweaveai/orsus-api-space-controller/types'
import type { SpaceActions, SpaceRevisionHistory as HistoryState } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceRevisionHistory.module.css'

/**
 * Show bounded historical metadata and explicitly opened revision bodies.
 * @param props - active page, authorized history state, commands, and localized copy.
 * @returns the paged history and retry actions.
 */
export function SpaceRevisionHistory({ pageId, history, actions, t }: {
  readonly pageId: string
  readonly history: HistoryState | null | undefined
  readonly actions: SpaceActions
  readonly t: SpaceTranslate
}) {
  return <div className={css.history}>
    {history?.error == null ? null : history.items.length === 0
      ? <ErrorState compact title={t('history.loadFailed')} desc={history.error} retryLabel={t('editor.retry')}
        onRetry={() => { void actions.loadRevisionHistory(pageId, history.nextBeforeSequence) }} />
      : <p className={css.error} role="alert">{history.error}
        <Button size="sm" variant="ghost" onClick={() => { void actions.loadRevisionHistory(pageId, history.nextBeforeSequence) }}>
          {t('editor.retry')}
        </Button></p>}
    {history == null || history.loading || history.error !== null || history.items.length > 0 ? null
      : <EmptyState compact illustration="history" title={t('history.empty')} body={t('history.emptyBody')} />}
    {history?.items.map(item => <RevisionRow key={item.id} item={item} detail={history.details[item.id]} actions={actions} t={t} />)}
    {history?.loading === true ? <div className={css.loading} role="status" aria-label={t('history.loading')}><StateDot state="ongoing" /></div> : null}
    {history?.nextBeforeSequence == null ? null : <Button size="sm" variant="ghost" disabled={history.loading}
      onClick={() => { void actions.loadRevisionHistory(pageId, history.nextBeforeSequence) }}>{t('history.more')}</Button>}
  </div>
}

function RevisionRow({ item, detail, actions, t }: {
  readonly item: PageRevisionSummary
  readonly detail: HistoryState['details'][string] | undefined
  readonly actions: SpaceActions
  readonly t: SpaceTranslate
}) {
  const [open, setOpen] = useState(false)
  return <details className={css.row} onToggle={(event) => {
    const expanded = event.currentTarget.open
    setOpen(expanded)
    if (expanded) void actions.loadRevisionDetail(item.pageId, item.id)
    else actions.releaseRevisionDetail(item.id)
  }}>
    <summary>{t('revision.inspect', { sequence: item.sequence })}<time dateTime={item.createdAt}>{item.createdAt}</time></summary>
    {!open ? null : <div className={css.body}>
      {detail?.error == null ? null : <p className={css.error} role="alert">{detail.error}
        <Button size="sm" variant="ghost" onClick={() => { void actions.loadRevisionDetail(item.pageId, item.id) }}>{t('editor.retry')}</Button></p>}
      {detail?.loading === false ? detail.revision?.text == null ? <p>{item.mediaType} {item.byteSize ?? ''}</p>
        : <MarkdownText text={detail.revision.text} labels={{
          code: { copyLabel: t('markdown.copy'), copiedLabel: t('markdown.copied') }, footnotes: t('markdown.footnotes'),
        }} /> : <div className={css.loading} role="status" aria-label={t('history.loading')}><StateDot state="ongoing" /></div>}
      <Button size="sm" variant="secondary" onClick={() => { void actions.restore(item.id, item.pageId) }}>{t('restore.revision', { sequence: item.sequence })}</Button>
    </div>}
  </details>
}
