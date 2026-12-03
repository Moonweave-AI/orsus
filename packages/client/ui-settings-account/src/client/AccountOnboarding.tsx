/** Account choice inside the model credential onboarding step. */
import { useEffect } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-client-ui-settings-models/client'
import type { AccountSectionInjected } from './AccountSection.tsx'
import { SignInDialog } from './SignInDialog.tsx'

/** @param props - onboarding completion, account state and actions. @returns account dialog while signed out. */
export function AccountOnboarding({
  complete, useApiKey, useAccount, useTheme, setOnboarding, showLogin, clearLoginFailure, start, cancel,
  registerAccount, signInWithPassword, startOAuth, configureOAuthProvider, configureAndStartOAuth,
  signInWithVerifiedToken, startDeviceFlow, recovery, t,
}:
  PropsRuntime<'settings.models.sign-in'> & PropsLocale<'settings.account'> & InjectFace<AccountSectionInjected>) {
  const account = useAccount(value => value)
  const colorScheme = useTheme(snapshot => snapshot.active.colorScheme)
  useEffect(() => { setOnboarding(true); return () => { setOnboarding(false) } }, [setOnboarding])
  useEffect(() => { if (account.view?.status === 'credential-stored') complete() }, [account.view?.status, complete])
  if (!account.view || account.view.status === 'credential-stored') return null
  return <SignInDialog account={account} colorScheme={colorScheme} start={start} cancel={cancel} clearLoginFailure={clearLoginFailure} t={t}
    registerAccount={registerAccount} signInWithPassword={signInWithPassword} startOAuth={startOAuth}
    {...(configureOAuthProvider === undefined ? {} : { configureOAuthProvider })}
    {...(configureAndStartOAuth === undefined ? {} : { configureAndStartOAuth })}
    {...(signInWithVerifiedToken === undefined ? {} : { signInWithVerifiedToken })}
    {...(startDeviceFlow === undefined ? {} : { startDeviceFlow })}
    recovery={recovery}
    close={() => { showLogin(false); complete() }} useApiKey={() => { showLogin(false); useApiKey() }} />
}
