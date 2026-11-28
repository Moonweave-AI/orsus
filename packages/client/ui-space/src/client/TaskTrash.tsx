/** Task-only trash, restoration, and explicit permanent deletion. */
import { appLocale } from './format-locale.ts'
import { useRef, useState } from 'react'
import { Button, EmptyState, HoldToConfirm, Modal, IconTrashOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { SpaceInjected } from './index.ts'
import type { SpaceScreen } from './store.ts'
import css from './SpaceTeamWorkbench.module.css'

type TrashPage = NonNullable<SpaceScreen['snapshot']>['pages'][number]

/**
 * Render authorized trashed tasks with explicit recovery and irreversible deletion.
 * @param props - retained rows, localized actions and completion feedback.
 * @returns the Work trash rows and permanent-deletion dialog.
 */
export function TaskTrash({ pages, t, restore, purge, onSuccess }: {
  pages: readonly TrashPage[]
  t: SpaceInjected['t']
  restore: NonNullable<SpaceInjected['untrashTask']>
  purge: NonNullable<SpaceInjected['purgeTask']>
  onSuccess: (message: string) => void
}) {
  const [limit, setLimit] = useState(20)
  const [candidate, setCandidate] = useState<TrashPage | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const inFlight = useRef(false)
  const commit = async (page: TrashPage, operation: 'restore' | 'purge'): Promise<void> => {
    if (inFlight.current) return
    inFlight.current = true
    setPending(page.id)
    setError(null)
    try {
      await (operation === 'restore' ? restore : purge)(page.id)
      setCandidate(null)
      onSuccess(t(operation === 'restore' ? 'work.task.restored' : 'work.task.purged', { title: page.title }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      inFlight.current = false
      setPending(null)
    }
  }
  return <>
    {candidate === null && error !== null ? <p role="alert">{error}</p> : null}
    {pages.length === 0 ? <EmptyState icon={<IconTrashOutlineRegular size={24} />} title={t('work.task.trashEmpty')} />
      : <ul className={css.lifecycleRows}>{pages.slice(0, limit).map(page => <li key={page.id}>
        <span><strong>{page.title}</strong>{page.trashedAt === null ? null
          : <small><time dateTime={page.trashedAt}>{new Date(page.trashedAt).toLocaleString(appLocale())}</time></small>}</span>
        <Button size="sm" variant="ghost" disabled={pending !== null}
          onClick={() => { void commit(page, 'restore') }}>{t('work.task.restore')}</Button>
        <Button size="sm" variant="ghost" disabled={pending !== null} onClick={() => {
          setError(null)
          setCandidate(page)
        }}>{t('work.task.purge')}</Button>
      </li>)}</ul>}
    {pages.length <= limit ? null : <Button size="sm" variant="ghost"
      onClick={() => { setLimit(value => value + 20) }}>{t('teams.more')}</Button>}
    {candidate === null ? null : <Modal open title={t('work.task.purgeTitle', { title: candidate.title })}
      closeLabel={t('confirm.cancel')} description={t('work.task.purgeDescription')}
      onClose={() => { if (pending === null) { setError(null); setCandidate(null) } }}
      footer={<HoldToConfirm label={t('work.task.purgeHold')} disabled={pending !== null}
        onConfirm={() => { void commit(candidate, 'purge') }} />}>
      {error === null ? null : <p role="alert">{error}</p>}
    </Modal>}
  </>
}
