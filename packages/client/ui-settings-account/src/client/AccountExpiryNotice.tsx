/** Inline notice for a rejected Platform credential. */
import { IconWarningTriangleOutlineMedium } from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { AccountSectionInjected } from './AccountSection.tsx'
import css from './AccountExpiryNotice.module.css'

type AccountExpiryNoticeProps = PropsLocale<'settings.account'>
  & InjectFace<{ hooks: Pick<AccountSectionInjected['hooks'], 'account'> }>

/** @param props - current account state. @returns the expiry notice. */
export function AccountExpiryNotice({ useAccount, t }: AccountExpiryNoticeProps) {
  const expired = useAccount(snapshot => snapshot.view?.expired === true)
  if (!expired) return null
  return <div className={css.notice} role="status">
    <IconWarningTriangleOutlineMedium size={16} className={css.icon} />
    <div className={css.copy}>
      <strong>{t('sessionExpired')}</strong>
      <span>{t('sessionExpiredDescription')}</span>
    </div>
  </div>
}
