/**
 * Renders the simulated screen state with the shared components so domain screens do not repeat it:
 * loading → SkeletonRows, empty → EmptyState, error → Notice + retry, offline → banner above last data,
 * forbidden → explanation, conflict → ConflictNotice above the content.
 */
import type { ReactNode } from 'react'
import { Button, ConflictNotice, EmptyState, IconLock, Notice, SkeletonRows } from '../ds/index.ts'
import { useT } from '../i18n/index.ts'
import { useScreenState } from './screenState.tsx'

export interface StateGateProps {
  /** Rendered when the state is normal/offline/conflict. */
  children: ReactNode
  /** Shown for `empty` and when `isEmpty` is true while normal. */
  empty: ReactNode
  /** Real emptiness of the data (state normal). */
  isEmpty?: boolean
  skeleton?: ReactNode
  onRetry?: () => void
  onReload?: () => void
  onKeepMine?: () => void
  /** Whom to ask for access in the forbidden state. */
  whoCanGrant?: string
}

export function StateGate({ children, empty, isEmpty = false, skeleton, onRetry, onReload, onKeepMine, whoCanGrant }: StateGateProps) {
  const t = useT()
  const state = useScreenState()
  if (state === 'loading') return <>{skeleton ?? <SkeletonRows rows={6} avatar label={t('common.loading')} />}</>
  if (state === 'empty' || (state === 'normal' && isEmpty)) return <>{empty}</>
  if (state === 'error') {
    return <Notice tone="danger" title={t('common.errorTitle')} action={onRetry ? <Button size="sm" onClick={onRetry}>{t('common.retry')}</Button> : undefined}>{t('common.errorBody')}</Notice>
  }
  if (state === 'forbidden') {
    return <EmptyState icon={<IconLock size={20} />} title={t('common.forbiddenTitle')} body={t('common.forbiddenBody', { who: whoCanGrant ?? t('common.forbiddenWho') })} />
  }
  return (
    <>
      {state === 'offline' && <Notice tone="warn" title={t('common.offlineTitle')}>{t('common.offlineBody')}</Notice>}
      {state === 'conflict' && <ConflictNotice onReload={onReload ?? (() => undefined)} onKeepMine={onKeepMine ?? (() => undefined)} title={t('common.conflictTitle')} body={t('common.conflictBody')} reloadLabel={t('common.reload')} keepLabel={t('common.keepMine')} />}
      {children}
    </>
  )
}
