/** Recoverable and permanent page removal in the current Space. */
import { useState } from 'react'
import { Button, HoldToConfirm, IconChevronRightOutlineRegular, IconDeliverDocRegular, IconTrashOutlineRegular, Modal } from '@moonweaveai/dsh-client-ui-primitives'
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
      breadcrumb={<nav className={landingCss.crumb} aria-label={t('tree.label')}>
        <button type="button" onClick={onBack}>{t('space.homePages')}</button>
        <IconChevronRightOutlineRegular size={12} aria-hidden="true" />
        <span aria-current="page">{t('space.pageTrash')}</span>
      </nav>}
      actions={canPurge && <Button size="sm" variant="outline" className={css.trashSweep} disabled={busy || trashed.length === 0}
        icon={<IconTrashOutlineRegular size={15} />} onClick={() => { setSweep(true) }}>{t('space.trashSweep')}</Button>} />
    {trashed.length === 0 && <div className={css.trashEmpty}>
      <span className={css.trashEmptyIcon} aria-hidden="true"><IconTrashOutlineRegular size={22} /></span>
      <h2>{t('space.trashEmpty')}</h2>
      <p>{t('space.trashEmptyBody')}</p>
      <Button size="sm" variant="ghost" onClick={onBack}>{t('space.returnPages')}</Button>
    </div>}
    {failed && !sweep && <p className={css.error} role="alert">{t('space.actionError')}</p>}
    {trashed.map(page => <div key={page.id} className={css.trashRow}>
      <span><IconDeliverDocRegular size={16} />{page.title}</span>
      <div className={css.spaceRowActions}>
        <Button size="sm" disabled={busy} aria-label={`${t('restore')} ${page.title}`} onClick={() => { void run(() => actions.untrash(page.id)) }}>{t('restore')}</Button>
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
