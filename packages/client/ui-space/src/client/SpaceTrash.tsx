/** Recoverable and permanent page removal in the current Space. */
import { useState } from 'react'
import { Button, EmptyState, HoldToConfirm, IconDeliverDocRegular, IconTrashOutlineRegular, Modal } from '@moonweaveai/orsus-client-ui-primitives'
import type { SpaceTranslate } from './SpacePage.tsx'
import type { SpaceActions, SpaceScreen } from './store.ts'
import { SpaceLandingHeading } from './SpaceLanding.tsx'
import landingCss from './SpaceLanding.module.css'
import css from './SpacePage.module.css'

/**
 * Restore trashed pages or explicitly confirm permanent deletion.
 * @param props - stored pages, viewer authorization and lifecycle commands.
 * @returns the trash surface and any open confirmation.
 */
export function SpaceTrash({ pages, actions, t, canPurge, onBack }: {
  readonly pages: NonNullable<SpaceScreen['snapshot']>['pages']
  readonly actions: SpaceActions
  readonly t: SpaceTranslate
  readonly canPurge: boolean
  readonly onBack: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [sweep, setSweep] = useState(false)
  const [failed, setFailed] = useState(false)
  const trashed = pages.filter(page => page.lifecycle === 'trashed')
  const run = async (operation: () => Promise<boolean | void>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setFailed(false)
    try {
      if (await operation() === false) setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return <section className={landingCss.content}>
    <SpaceLandingHeading title={t('space.pageTrash')} subtitle={t('space.trashInfo')}
      actions={canPurge && <Button size="sm" variant="danger" disabled={busy || trashed.length === 0}
        icon={<IconTrashOutlineRegular size={16} />} onClick={() => { setSweep(true) }}>{t('space.trashSweep')}</Button>} />
    {trashed.length === 0 && <EmptyState illustration="trash" title={t('space.trashEmpty')} body={t('space.trashEmptyBody')}
      action={<Button size="md" variant="secondary" onClick={onBack}>{t('space.returnHome')}</Button>} />}
    {failed && !sweep && <p className={css.error} role="alert">{t('space.actionError')}</p>}
    {trashed.map(page => <div key={page.id} className={css.trashRow}>
      <span><IconDeliverDocRegular size={16} />{page.title}</span>
      <div className={css.spaceRowActions}>
        <Button variant="secondary" size="sm" disabled={busy} aria-label={`${t('restore')} ${page.title}`} onClick={() => { void run(() => actions.untrash(page.id)) }}>{t('restore')}</Button>
        {canPurge && <HoldToConfirm label={t('space.trashPurge', { name: page.title })} disabled={busy}
          onConfirm={() => { void run(() => actions.purgePage(page.id)) }} />}
      </div>
    </div>)}
    {sweep && <Modal open title={t('space.trashSweepConfirm')} description={t('space.trashSweepBody')}
      closeLabel={t('confirm.cancel')} onClose={() => { if (!busy) setSweep(false) }}
      footer={<><Button disabled={busy} onClick={() => { setSweep(false) }}>{t('confirm.cancel')}</Button>
        <HoldToConfirm label={t('space.trashSweep')} disabled={busy} onConfirm={() => {
          void run(async () => {
            const cleared = await actions.sweep()
            if (cleared) setSweep(false)
            return cleared
          })
        }} /></>}>
      {failed && <p className={css.error} role="alert">{t('space.actionError')}</p>}
    </Modal>}
  </section>
}
