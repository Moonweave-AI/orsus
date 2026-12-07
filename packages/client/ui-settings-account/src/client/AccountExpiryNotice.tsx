/** Inline recovery action for a rejected Platform credential. */
import { Button, IconWarningTriangleOutlineMedium } from '@moonweaveai/cantilune-client-ui-primitives'
import type { InjectFace, PropsLocale } from '@moonweaveai/cantilune-client-ui-slots'
import type { AccountSectionInjected } from './AccountSection.tsx'
import css from './AccountExpiryNotice.module.css'

type AccountExpiryNoticeProps = PropsLocale<'settings.account'>
  & InjectFace<Pick<AccountSectionInjected, 'showLogin'> & { hooks: Pick<AccountSectionInjected['hooks'], 'account'> }>

/** @param props - current account state and sign-in action. @returns the expiry recovery notice. */
export function AccountExpiryNotice({ useAccount, showLogin, t }: AccountExpiryNoticeProps) {
  const expired = useAccount(snapshot => snapshot.view?.expired === true)
  if (!expired) return null
  return <div className={css.notice} role="status">
    <IconWarningTriangleOutlineMedium size={16} className={css.icon} />
    <div className={css.copy}>
      <strong>{t('sessionExpired')}</strong>
      <span>{t('sessionExpiredDescription')}</span>
    </div>
    <Button size="sm" onClick={() => { showLogin(true) }}>{t('reauthTitle')}</Button>
  </div>
}
