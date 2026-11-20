/** Shared pieces for the automation and insight sheets: simulated-state wrapper and error reporting. */
import type { ReactNode } from 'react'
import { EmptyState, Notice, SkeletonRows, toast } from '../../ds/index.ts'
import { isRemoteError } from '../../store/index.ts'
import { t, useT } from '../../i18n/index.ts'
import { useScreenState } from '../../app/screenState.tsx'

/** Report a failed Remote call; offers retry for anything but forbidden. */
export function reportError(e: unknown, retry?: () => void): void {
  const kind = isRemoteError(e) ? e.kind : 'error'
  const body = kind === 'offline' ? t('common.offlineBody') : kind === 'forbidden' ? t('common.forbiddenBody', { who: t('common.forbiddenWho') }) : kind === 'missing' ? t('common.missingMethod') : t('common.errorBody')
  toast({ title: t('common.errorTitle'), body, tone: kind === 'offline' || kind === 'forbidden' ? 'warn' : 'danger', ...(retry && kind !== 'forbidden' ? { action: { label: t('common.retry'), onClick: retry } } : {}) })
}

/** Skeleton while loading, forbidden explanation, error and offline banners above the sheet content. */
export function SheetStates({ children, skeleton }: { children: ReactNode; skeleton?: ReactNode }) {
  const tt = useT()
  const state = useScreenState()
  if (state === 'loading') return <>{skeleton ?? <SkeletonRows rows={3} label={tt('common.loading')} />}</>
  if (state === 'forbidden') return <EmptyState compact title={tt('common.forbiddenTitle')} body={tt('common.forbiddenBody', { who: tt('common.forbiddenWho') })} />
  return (
    <>
      {state === 'error' && <Notice tone="danger" title={tt('common.errorTitle')}>{tt('common.errorBody')}</Notice>}
      {state === 'offline' && <Notice tone="warn" title={tt('common.offlineTitle')}>{tt('common.offlineBody')}</Notice>}
      {children}
    </>
  )
}
