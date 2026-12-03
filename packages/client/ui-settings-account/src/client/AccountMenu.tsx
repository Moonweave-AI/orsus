/** Sidebar account launcher and locally authoritative sign-out action. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  Avatar, Toast, Menu, MenuItemButton,
  IconChevronDownOutlineRegular, IconEllipsisOutlineMedium,
  IconSettingsOutlineMedium,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type { AccountSectionInjected } from './AccountSection.tsx'
import { SignOutDialog } from './SignOutDialog.tsx'
import { SignInDialog } from './SignInDialog.tsx'
import { AccountAvatar } from './AccountAvatar.tsx'
import { AccountNoticeStack } from './AccountNotice.tsx'
import css from './AccountMenu.module.css'

/** Account launcher composed by the settings shell. */
export type AccountMenuProps = PropsRuntime<'settings.launcher'> & PropsLocale<'settings.account'>
  & InjectFace<AccountSectionInjected> & {
    readonly spaceName?: HostObservable<string | null>
  }

const EMPTY_NAME = { getSnapshot: () => null, subscribe: () => () => {} }

/** Use the signed-in profile or the verified current Space member's display name.
 * @param props - sidebar geometry, settings navigation and account operations.
 * @returns account menu launcher.
 */
export function AccountMenu(props: AccountMenuProps) {
  const {
    subscribeModelSignInRequired, wide, settingsShortcut, openSettings, openOnboarding, settingsOpen,
    useAccount, useTheme, signOut, hasRunningAccountTasks, refreshAccount, bonusNoticeShown, bonusNoticeDismissed,
    showLogin, clearLoginFailure, start, cancel, registerAccount, signInWithPassword, startOAuth,
    configureOAuthProvider, configureAndStartOAuth, signInWithVerifiedToken, startDeviceFlow, recovery, avatarFailed,
    spaceName = EMPTY_NAME, t,
  } = props
  const anchor = useRef<HTMLDivElement>(null)
  // The launcher outlives the panel, so a false-to-true edge is one Settings entry:
  // re-renders, section switches and tab switches inside one open must not read again.
  const settingsWasOpen = useRef(false)
  useEffect(() => {
    if (settingsOpen && !settingsWasOpen.current) void refreshAccount()
    settingsWasOpen.current = settingsOpen
  }, [refreshAccount, settingsOpen])
  const account = useAccount(state => state)
  const subscribeSpaceName = useCallback((listener: () => void) => spaceName.subscribe(listener), [spaceName])
  const memberName = useSyncExternalStore(subscribeSpaceName, () => spaceName.getSnapshot())
  const colorScheme = useTheme(snapshot => snapshot.active.colorScheme)
  const signedIn = account.view?.status === 'credential-stored'
  const [signInNotice, setSignInNotice] = useState(0)
  useEffect(() => subscribeModelSignInRequired?.(() => { setSignInNotice(value => value + 1) }), [subscribeModelSignInRequired])
  const profile = account.details?.profile
  const label = profile === undefined ? null : profile.status === 'ready'
    ? profile.value.name ?? profile.value.contact ?? t('signedIn') : t('signedIn')
  const contact = profile?.status === 'ready' ? profile.value.contact : undefined
  const identity = signedIn ? label : memberName
  const secondary = contact != null && contact !== identity ? contact : null
  const [open, setOpen] = useState(false)
  const [switchingAccount, setSwitchingAccount] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const [signOutImpact, setSignOutImpact] = useState<boolean | 'unknown'>()
  const requestSignOut = async () => {
    setBusy(true)
    try { setSignOutImpact(await hasRunningAccountTasks()); setOpen(false) }
    catch (_error) { setSignOutImpact('unknown'); setOpen(false) }
    finally { setBusy(false) }
  }
  // The plugin's start publishes `loginFailed` before it rejects, so the dialog owns the report.
  const beginSignIn = (): void => { setOpen(false); setSwitchingAccount(signedIn); showLogin(true) }
  return <div ref={anchor} className={css.root}>
    {signInNotice > 0 && <Toast key={signInNotice} text={t('modelSignInRequired')} onDone={() => { setSignInNotice(0) }} />}
    {signedIn && !settingsOpen && !account.desktopOnboardingVisible && !account.onboarding && account.notices && <AccountNoticeStack
      notices={account.notices}
      anchor={anchor} title={t('bonusNoticeTitle')} closeLabel={t('close')}
      onShown={bonusNoticeShown} onDismiss={bonusNoticeDismissed} />}
    <Menu open={open} side="top" portal autoFocus className={css.anchor} listClassName={css.menuList}
      anchor={<button ref={trigger} type="button" className={css.trigger} data-collapsed={!wide} aria-label={t('menu')}
        title={!wide ? identity ?? t('menu') : undefined}
        aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
        {signedIn && (account.avatar?.status === 'ready' || identity === null)
          ? <span className={css.avatar} data-avatar-status={account.avatar?.status}>
            <AccountAvatar avatar={account.avatar} avatarFailed={avatarFailed} />
          </span>
          : identity !== null ? <Avatar kind="human" name={identity} size={24} />
            : <span className={css.moreIcon}><IconEllipsisOutlineMedium size={16} /></span>}
        {wide && <span className={css.label}>{identity ?? (signedIn ? null : t('more'))}</span>}
        {wide && <IconChevronDownOutlineRegular size={14} className={css.chevron} />}
      </button>}
      onClose={() => { setOpen(false) }}
    >
      {identity !== null && (
        <>
          <div className={css.identityHeader}>
            {signedIn && account.avatar?.status === 'ready'
              ? <span className={css.headerAvatar}><AccountAvatar avatar={account.avatar} avatarFailed={avatarFailed} /></span>
              : <Avatar kind="human" name={identity} size={32} />}
            <div className={css.identityText}>
              <span className={css.identityName}>{identity}</span>
              {secondary !== null && <span className={css.identityMeta}>{secondary}</span>}
            </div>
          </div>
          <div className={css.menuSep} role="separator" />
        </>
      )}
      <MenuItemButton
        icon={<IconSettingsOutlineMedium size={14} />}
        {...(settingsShortcut === undefined ? {} : { shortcut: settingsShortcut })}
        onSelect={() => { setOpen(false); trigger.current?.focus(); openSettings() }}
      >
        {t('settings')}
      </MenuItemButton>
      {signedIn
        ? (
          <>
            <MenuItemButton separatorBefore onSelect={beginSignIn}>
              {t('switchAccount')}
            </MenuItemButton>
            <MenuItemButton danger disabled={busy} onSelect={() => { void requestSignOut() }}>
              {t('signOut')}
            </MenuItemButton>
          </>
        )
        : (
          <MenuItemButton separatorBefore onSelect={beginSignIn}>
            {t('signIn')}
          </MenuItemButton>
        )}
    </Menu>
    {account.loginVisible && !account.onboarding && <SignInDialog account={account} colorScheme={colorScheme}
      start={start} cancel={cancel} clearLoginFailure={clearLoginFailure} registerAccount={registerAccount}
      reauthenticating={account.view?.expired === true}
      switchingAccount={switchingAccount}
      signInWithPassword={signInWithPassword} startOAuth={startOAuth}
      {...(configureOAuthProvider === undefined ? {} : { configureOAuthProvider })}
      {...(configureAndStartOAuth === undefined ? {} : { configureAndStartOAuth })}
      {...(signInWithVerifiedToken === undefined ? {} : { signInWithVerifiedToken })}
      {...(startDeviceFlow === undefined ? {} : { startDeviceFlow })}
      recovery={recovery} t={t}
      close={() => { setSwitchingAccount(false); showLogin(false) }}
      useApiKey={() => { setSwitchingAccount(false); showLogin(false); openOnboarding('cantilune-official') }} />}
    {signedIn && signOutImpact !== undefined && <SignOutDialog running={signOutImpact} signOut={signOut}
      close={() => { setSignOutImpact(undefined) }} t={t} />}
  </div>
}
