/**
 * Trusted-folder controls: a notice on the Skills page and a settings section. Both offer to trust Workspace folders
 * whose project skills are not loaded, and list the trusted folders with their skills for withdrawal.
 */

import { useEffect, useState } from 'react'
import {
  Button, ConfirmDialog, EmptyState, ErrorState, SettingCard, SettingItem, SettingSection, SkeletonRows,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { TrustedFoldersFace } from './trusted-folders.ts'
import css from './TrustedFolders.module.css'

/** Props of both trusted-folder controls. */
export type TrustedFoldersProps = PropsLocale<'skillFolders'> & InjectFace<TrustedFoldersFace>

/**
 * Offer trust for untrusted Workspace folders, after a question naming the folder.
 * @param props - locale copy, state, actions, and whether the empty list of trusted folders is stated.
 * @returns the controls; on the Skills page nothing when there is nothing to offer or report.
 */
function TrustedFolders({ t, useTrustedFolders, refresh, trust, withdraw, canOpen, open, listTrusted }: TrustedFoldersProps & {
  readonly listTrusted: boolean
}) {
  const { view, pending, failure, opened } = useTrustedFolders(state => state)
  const [asking, setAsking] = useState<string>()
  useEffect(() => { refresh() }, [refresh])

  if (failure === 'forbidden' && !listTrusted) return null
  // The settings section has nothing but this list, so a read that never succeeded takes the whole page.
  if (listTrusted && view === undefined && failure !== undefined) {
    return failure === 'forbidden'
      ? <EmptyState illustration="locked" title={t('folders.lockedTitle')} body={t('folders.lockedBody')} />
      : (
        <ErrorState
          illustration="folder"
          title={t('folders.loadTitle')}
          desc={t('folders.loadFailed', { message: failure.message })}
          retryLabel={t('folders.retry')}
          onRetry={refresh}
        />
      )
  }
  if (listTrusted && view === undefined) return <SkeletonRows label={t('folders.loading')} />
  const untrusted = view?.untrusted ?? []
  const trusted = view?.trusted ?? []
  const problem = failure === undefined
    ? null
    : (
      <div className={css.failure} role="alert">
        <span>{failure === 'forbidden' ? t('folders.ownerOnly') : t('folders.failed', { message: failure.message })}</span>
        {failure !== 'forbidden' && <Button variant="secondary" size="sm" onClick={refresh}>{t('folders.retry')}</Button>}
      </div>
    )
  const offers = untrusted.length > 0 && (
    <SettingSection title={t('folders.untrusted')} description={t('folders.untrustedHint')}>
      <SettingCard>
        {untrusted.map(({ folder, skills }) => (
          <SettingItem
            key={folder}
            className={css.row}
            label={<span className={css.path}>{folder}</span>}
            description={t('folders.skills', { names: skills.join(', ') })}
            control={
              <Button variant="secondary" size="sm" disabled={pending !== undefined} onClick={() => { setAsking(folder) }}>
                {t('folders.trust')}
              </Button>
            }
          />
        ))}
      </SettingCard>
    </SettingSection>
  )

  const rows = (
    <SettingCard>
      {trusted.map(({ folder, skills }) => (
        <SettingItem
          key={folder}
          className={css.row}
          label={<span className={css.path}>{folder}</span>}
          description={skills.length === 0 ? undefined : t('folders.skills', { names: skills.join(', ') })}
          control={
            <Button variant="secondary" size="sm" disabled={pending !== undefined} onClick={() => { withdraw(folder) }}>
              {t('folders.withdraw')}
            </Button>
          }
        />
      ))}
    </SettingCard>
  )
  const listed = trusted.length > 0 || untrusted.length > 0

  return (
    <div className={css.root}>
      {problem}
      {offers}
      {listTrusted && !listed && (
        <EmptyState
          illustration="trusted-folder"
          title={t('folders.emptyTitle')}
          body={t('folders.emptyBody')}
          hint={opened === undefined ? t('folders.emptyHint') : <span role="status">{t('folders.noSkills', { folder: opened })}</span>}
          action={canOpen() && <Button variant="primary" onClick={open}>{t('folders.open')}</Button>}
          secondary={<Button variant="secondary" onClick={refresh}>{t('folders.check')}</Button>}
        />
      )}
      {trusted.length > 0 && (
        // The settings page is already titled after this list, so it repeats no heading unless offers stand above.
        listTrusted && untrusted.length === 0
          ? (
            <section className={css.plain} aria-label={t('folders.trusted')}>
              <p className={css.note}>{t('folders.trustedHint')}</p>
              {rows}
            </section>
          )
          : <SettingSection title={t('folders.trusted')} description={t('folders.trustedHint')}>{rows}</SettingSection>
      )}
      {listTrusted && listed && canOpen() && (
        <div className={css.more}>
          <Button variant="secondary" onClick={open}>{t('folders.open')}</Button>
          {opened !== undefined && <span className={css.note} role="status">{t('folders.opened', { folder: opened })}</span>}
        </div>
      )}
      {asking !== undefined && (
        <ConfirmDialog
          soft
          title={t('folders.confirmTitle')}
          confirmLabel={t('folders.trust')}
          cancelLabel={t('folders.cancel')}
          closeLabel={t('folders.close')}
          danger={false}
          onClose={() => { setAsking(undefined) }}
          onConfirm={() => { setAsking(undefined); trust(asking) }}
        >
          <p className={css.path}>{asking}</p>
          <p>{t('folders.confirmBody')}</p>
        </ConfirmDialog>
      )}
    </div>
  )
}

/**
 * The Skills page notice: folders awaiting trust, and the skills that trusted folders load.
 * @param props - locale copy, state, and actions.
 * @returns the lists, or nothing while both are empty.
 */
export function TrustedFoldersNotice(props: TrustedFoldersProps) {
  return <TrustedFolders {...props} listTrusted={false} />
}

/**
 * The settings section: folders awaiting trust and trusted folders.
 * @param props - locale copy, state, and actions.
 * @returns the section.
 */
export function TrustedFoldersSection(props: TrustedFoldersProps) {
  return <TrustedFolders {...props} listTrusted />
}
