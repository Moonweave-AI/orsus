/** Account settings renders safe Host state and explicit login actions. */
import { useEffect, useState } from 'react'
import { Button, Modal, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { AccountCoordinationProbeResult, AccountCoordinationServerView, AccountDetails, AccountView, SetCoordinationServerInput, SignInAttemptId } from '@moonweaveai/orsus-account/types'
import type { PropsRuntime, PropsLocale, InjectFace, HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import type { ThemeSnapshot } from '@moonweaveai/orsus-client-ui-theme/client'
import type { PlatformPages } from './platform-pages.ts'
import type { PasswordRecoveryActions } from './PasswordRecovery.tsx'
import { AccountAvatar } from './AccountAvatar.tsx'
import { InlineAccountNotice } from './AccountNotice.tsx'
import type { AccountAvatarSnapshot } from './account-avatar.ts'
import { authorizeUrlWithTheme } from './authorize-url.ts'
import { formatBalance } from './formatBalance.ts'
import type { BonusNotice } from './bonus-notices.ts'
import { ProfileHome } from './ProfileHome.tsx'
import { SignOutDialog } from './SignOutDialog.tsx'
import type { AccountOAuthActions } from './SignInDialog.tsx'
import { UsageBoard } from './UsageBoard.tsx'
import type { UsageReport } from './usage-view.ts'
import css from './AccountSection.module.css'

/** Safe account snapshot shared by the settings page and launcher. */
export interface AccountSnapshot {
  /** Server-authored notices in front-to-back order, absent when none are available. */
  notices?: readonly BonusNotice[]

  /** Latest Host state, absent until the stream responds. */
  view: AccountView | undefined
  /** Sanitized profile and balance query outcomes, absent while loading. */
  details: Partial<AccountDetails> | undefined
  /** Shared picture load; absent until a profile supplies a picture or after sign-out. */
  avatar: AccountAvatarSnapshot | undefined
  /** Whether the state stream failed. */
  failed: boolean
  /** Explicitly opened account dialog outside onboarding. */
  loginVisible?: boolean
  /** Latest explicit start request failed before a Host state was available. */
  loginFailed?: boolean
  /** Model credential onboarding owns the login dialog and delays bonus notices while mounted. */
  onboarding?: boolean
  /** Desktop introduction covers the workspace during loading, saving, and exit animation.
   * True on Desktop until shell.overlay reports visibility, false in browsers; Desktop layouts must render that slot.
   */
  desktopOnboardingVisible?: boolean
  /** Verified Space member profile when signed in to a local Space. */
  spaceProfile?: {
    readonly name: string
    readonly email: string
    readonly verified?: boolean
    readonly role: 'owner' | 'admin' | 'member' | 'guest'
  } | null
}

/** Host operations injected into the Cordis-free account component. */
export interface AccountSectionInjected extends AccountOAuthActions {
  /** @param snapshot - picture attempt whose rendered image failed; superseded attempts are ignored. */
  avatarFailed: (snapshot: AccountAvatarSnapshot) => void
  /** Subscribe to live model sign-in guidance; the returned function removes the listener.
   * @param listener - callback for one rejected account-model request.
   * @returns listener cleanup.
   */
  subscribeModelSignInRequired?: (listener: () => void) => () => void
  /** Desktop-only: show one page in the account feature's shared native host; absent in ordinary browsers. */
  openPlatformPage?: PlatformPages['open']

  /** Account stream owned by the Host and theme snapshots published by the renderer, observed through framework hooks. */
  hooks: {
    account: HostObservable<AccountSnapshot>
    /** Palette the Platform login pages follow. */
    theme: HostObservable<ThemeSnapshot>
  }
  /**
   * Retry a failed avatar and read the profile, balance, bonus wallets and unnotified bonus once. The Settings launcher
   * calls it on each entry, and a page opener on return from top-up.
   * @returns after the account queries settle; image loading completes independently.
   */
  refreshAccount: () => Promise<void>
  /** Open the external support questionnaire with the account, build and environment sampled by this click. */
  contactUs: () => void
  /** Open or dismiss the login dialog. */
  showLogin: (visible: boolean) => void
  /** Show the email form again after a failed explicit sign-in. */
  clearLoginFailure: () => void
  /** Claim dialog ownership for the onboarding step. */
  setOnboarding: (active: boolean) => void
  /** @param orderId - notice whose card finished a presented frame while visible. */
  bonusNoticeShown: (orderId: BonusNotice['orderId']) => void
  /** @param orderId - notice the user closed. */
  bonusNoticeDismissed: (orderId: BonusNotice['orderId']) => void
  /** @returns after the login attempt is created. */
  start: () => Promise<void>
  /** @param email - new account address. @param password - chosen secret. */
  registerAccount: (email: string, password: string) => Promise<void>
  /** @param email - existing account address. @param password - account secret. */
  signInWithPassword: (email: string, password: string) => Promise<number | void>
  /** Password recovery over the account Remote namespace. */
  recovery: PasswordRecoveryActions
  /** @param id - attempt to cancel. @returns after cancellation or an already-admitted commit. */
  cancel: (id: SignInAttemptId) => Promise<void>
  /** @returns whether a running task currently uses the account token. */
  hasRunningAccountTasks: () => Promise<boolean>
  /** @returns after local account credentials are removed. */
  signOut: () => Promise<void>
  /** @returns local usage for the account charts. */
  loadUsage: () => Promise<UsageReport>
  /**
   * Change the name or picture shown in Orsus. The bound provider account is not changed.
   * @param change - fields to write. Null restores the provider value.
   */
  updateProfile?: (change: { name?: string | null; avatar?: string | null }) => Promise<void>
}
/** Composed account section props. */
export type AccountSectionProps =
  PropsRuntime<'settings.section'> & PropsLocale<'settings.account'> & InjectFace<AccountSectionInjected>
/** @param props - localized actions, account subscription, and the shared Platform page channel. @returns account settings UI. */
export function AccountSection({
  t, useAccount, useTheme, showLogin, cancel, avatarFailed, loadUsage, updateProfile,
  setCoordinationServer, probeCoordinationServer,
  fullPage, signOut, hasRunningAccountTasks, openPlatformPage, refreshAccount, bonusNoticeShown, bonusNoticeDismissed,
}: AccountSectionProps) {
  const {
    view: state, details, avatar, failed: streamFailed, notices, onboarding, desktopOnboardingVisible,
  } = useAccount(value => value)
  const colorScheme = useTheme(snapshot => snapshot.active.colorScheme)
  const [failed, setFailed] = useState(false)
  const [signOutImpact, setSignOutImpact] = useState<boolean | 'unknown'>()
  const [busy, setBusy] = useState(false)
  const [topUpOpen, setTopUpOpen] = useState(false)
  const profile = details?.profile?.status === 'ready' ? details.profile.value : undefined
  const attempt = state?.attempt
  const active = attempt !== null && attempt !== undefined
    && ['initializing', 'waiting-browser', 'exchanging', 'committing'].includes(attempt.phase)
  const signedIn = state?.status === 'credential-stored'
  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setFailed(false)
    try { await action() } catch { setFailed(true) } finally { setBusy(false) }
  }
  const status = failed || streamFailed || attempt?.phase === 'failed' ? t('failed')
    : attempt?.phase === 'expired' ? t('expired')
      : active ? t(attempt.phase === 'initializing' ? 'initializing' : attempt.phase === 'waiting-browser' ? 'waiting' : 'completing')
        : signedIn ? profile?.contact ?? t(details?.profile === undefined ? 'loading' : 'profileUnavailable') : t('signInDescription')
  if (state === undefined || (!signedIn && !active)) {
    const signInCard = (
      <div className={css.signedOutContent}>
        <div className={css.signedOutCopy}>
          <span className={css.signedOutTitle}>{t('settingsSignedOutTitle')}</span>
          <span className={css.signedOutDescription} role="status">
            {failed || streamFailed ? t('failed') : t('settingsSignedOutDescription')}
          </span>
        </div>
        <Button variant="primary" className={css.signInButton} disabled={busy || state === undefined}
          onClick={() => { showLogin(true) }}>{t('signIn')}</Button>
      </div>
    )
    return (
      <section className={css.section} aria-label={t('nav')}>
        <div className={css.signedOutCard}>
          {signInCard}
          {(state?.coordinationServer !== undefined || setCoordinationServer !== undefined) && (
            <CoordinationServerCollapsible
              coordination={state?.coordinationServer}
              {...(setCoordinationServer === undefined ? {} : { setCoordinationServer })}
              {...(probeCoordinationServer === undefined ? {} : { probeCoordinationServer })}
              t={t}
            />
          )}
        </div>
        <UsageBoard loadUsage={loadUsage} t={t} />
      </section>
    )
  }
  const showProfile = signedIn && !active
  const bonus = !onboarding && !desktopOnboardingVisible ? notices?.[0] : undefined
  const balance = details?.balance
  // The hosted usage page: the Desktop's native Platform view where it exists, otherwise a browser link.
  const usageUrl = state.links.usageUrl
  const usageEntry = openPlatformPage !== undefined
    ? <Button variant="secondary" size="sm" onClick={() => { openPlatformPage('usage') }}>{t('usage')}</Button>
    : usageUrl !== '' && <a className={css.usageLink} data-external-link href={usageUrl} target="_blank" rel="noreferrer">{t('usage')}</a>
  const walletRows = balance?.status === 'ready' ? [
    { id: 'recharge', label: t('balance'), wallets: balance.value },
    { id: 'bonus', label: t('bonusBalance'), wallets: balance.bonusWallets },
  ].filter(row => row.wallets.length > 0) : []
  return (
    <section className={css.section} aria-label={t('nav')}>
      {!showProfile && <div className={css.card}>
        <div className={css.identity}>
          <span className={css.avatar} data-avatar-status={signedIn ? avatar?.status : undefined}>
            <AccountAvatar avatar={signedIn ? avatar : undefined} avatarFailed={avatarFailed} />
          </span>
          <div className={css.identityCopy}>
            <span className={css.name}>{signedIn ? profile?.name ?? t('signedIn') : t('signedOut')}</span>
            <span className={css.status} role="status">{status}</span>
          </div>
        </div>
      </div>}
      {active && <div className={css.actions}>
        {attempt.authorizeUrl && (
          <a
            className={css.linkButton}
            data-external-link
            href={authorizeUrlWithTheme(attempt.authorizeUrl, colorScheme, state.links.usageUrl)}
            target="_blank"
            rel="noreferrer"
          >
            {t('open')}
          </a>
        )}
        <Button variant="ghost" size="sm" disabled={busy || attempt.phase === 'committing'}
          onClick={() => { void run(() => cancel(attempt.id)) }}>{t('cancel')}</Button>
      </div>}
      {signedIn && <>
        <ProfileHome
          loadUsage={loadUsage}
          name={profile?.name ?? null}
          contact={profile?.contact ?? null}
          handle={profile?.handle ?? null}
          {...(profile?.providers === undefined ? {} : { providers: profile.providers })}
          avatar={avatar}
          avatarFailed={avatarFailed}
          {...(updateProfile === undefined ? {} : { updateProfile })}
          {...(fullPage ? {
            onSwitchAccount: () => { showLogin(true) },
            onSignOut: () => {
              void run(async () => { setSignOutImpact(await hasRunningAccountTasks().catch(() => 'unknown' as const)) })
            },
            actionBusy: busy,
          } : {})}
          coordination={state.coordinationServer}
          {...(setCoordinationServer === undefined ? {} : { setCoordinationServer })}
          {...(probeCoordinationServer === undefined ? {} : { probeCoordinationServer })}
          t={t}
        />
        {bonus !== undefined && <InlineAccountNotice key={bonus.orderId} notice={bonus} title={t('bonusNoticeTitle')}
          dismissLabel={t('bonusNoticeDismiss')} onShown={bonusNoticeShown} onDismiss={bonusNoticeDismissed} />}
        {balance?.status === 'not-provided' && <div className={css.walletHead}>
          <span className={css.status} role="status">{t('balanceNotProvided')}</span>
          {usageEntry}
        </div>}
        {balance?.status === 'failed' && <div className={css.walletHead}>
          <span className={css.status} role="status">{t('walletFailed')}</span>
          <span className={css.actions}>
            {usageEntry}
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => { void run(refreshAccount) }}>{t('usageRetry')}</Button>
          </span>
        </div>}
        {balance?.status === 'ready' && <section className={css.balance} aria-label={t('walletTitle')}>
          <header className={css.walletHead}>
            <div><h3>{t('walletTitle')}</h3><p>{t('walletDescription')}</p></div>
            <span className={css.actions}>
              {usageEntry}
              {(openPlatformPage !== undefined || state.links.topUpUrl !== '') &&
                <Button variant="secondary" size="sm" onClick={() => { setTopUpOpen(true) }}>{t('topUp')}</Button>}
            </span>
          </header>
          {walletRows.length === 0 ? <p className={css.status}>{t('walletEmpty')}</p> : <dl className={css.walletKpis}>
            {walletRows.map(row => <div key={row.id} className={css.row}><dt>{row.label}</dt>
              <dd>{row.wallets.map(wallet => formatBalance(wallet.balance, wallet.currency === 'CNY' ? '¥' : '$')).join(' · ')}</dd>
            </div>)}
          </dl>}
        </section>}
        <UsageBoard loadUsage={loadUsage} t={t} />
        <Modal open={topUpOpen && (openPlatformPage !== undefined || state.links.topUpUrl !== '')}
          title={t('topUpDialogTitle')} description={t('topUpDialogDescription')} closeLabel={t('close')}
          onClose={() => { setTopUpOpen(false) }}
          footer={<>
            <Button variant="ghost" onClick={() => { setTopUpOpen(false) }}>{t('cancel')}</Button>
            {openPlatformPage !== undefined ? <Button variant="primary" onClick={() => {
              setTopUpOpen(false)
              openPlatformPage('top-up')
            }}>{t('topUpOpenPlatform')}</Button> :
              <a className={`${css.linkButton} ${css.topUpConfirm}`} data-external-link href={state.links.topUpUrl} target="_blank" rel="noreferrer"
                onClick={() => { setTopUpOpen(false) }}>{t('topUpOpenBrowser')}</a>}
          </>} />
        {signOutImpact !== undefined && <SignOutDialog running={signOutImpact} signOut={signOut}
          close={() => { setSignOutImpact(undefined) }} t={t} />}
      </>}
    </section>
  )
}

function CoordinationServerCollapsible({
  coordination,
  setCoordinationServer,
  probeCoordinationServer,
  t,
}: {
  readonly coordination: AccountCoordinationServerView | undefined
  readonly setCoordinationServer?: (input: SetCoordinationServerInput) => Promise<void>
  readonly probeCoordinationServer?: (origin?: string) => Promise<AccountCoordinationProbeResult>
  readonly t: AccountSectionProps['t']
}) {
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<'official' | 'self-hosted'>(coordination?.mode ?? 'official')
  const [customOrigin, setCustomOrigin] = useState(coordination?.customOrigin ?? '')
  const [busy, setBusy] = useState(false)
  const [probe, setProbe] = useState<AccountCoordinationProbeResult | null>(null)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; key: Parameters<AccountSectionProps['t']>[0] } | null>(null)

  useEffect(() => {
    if (coordination === undefined) return
    setMode(coordination.mode)
    setCustomOrigin(coordination.customOrigin)
  }, [coordination?.mode, coordination?.customOrigin])

  const effectiveOrigin = coordination?.effectiveOrigin ?? 'https://auth.moonweaveai.org'

  const runProbe = async () => {
    if (probeCoordinationServer === undefined) return
    const target = mode === 'self-hosted' ? customOrigin.trim() : coordination?.officialOrigin
    if (mode === 'self-hosted' && (target === undefined || target === '')) {
      setNotice({ kind: 'error', key: 'coordServerInvalidUrl' })
      return
    }
    setBusy(true)
    setNotice(null)
    try {
      const result = await probeCoordinationServer(target)
      setProbe(result)
      if (!result.ok) setNotice({ kind: 'error', key: 'coordServerUnreachable' })
    } catch {
      setProbe({ ok: false, origin: target ?? effectiveOrigin, error: 'Unreachable' })
      setNotice({ kind: 'error', key: 'coordServerUnreachable' })
    } finally {
      setBusy(false)
    }
  }

  const runSave = async () => {
    if (setCoordinationServer === undefined) return
    const trimmed = customOrigin.trim()
    if (mode === 'self-hosted' && !/^https?:\/\/[^/\s]+$/iu.test(trimmed)) {
      setNotice({ kind: 'error', key: 'coordServerInvalidUrl' })
      return
    }
    setBusy(true)
    setNotice(null)
    try {
      await setCoordinationServer({ mode, ...(trimmed === '' ? {} : { customOrigin: trimmed }) })
      setNotice({ kind: 'ok', key: 'coordServerSaved' })
    } catch {
      setNotice({ kind: 'error', key: 'coordServerSaveFailed' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={css.coordInline}>
      <div className={css.coordHeader}>
        <span className={css.rowDescription}>{t('coordServerToggle').replace('{origin}', effectiveOrigin)}</span>
        <div className={css.coordBadges}>
          <kit.Badge>{t(coordination?.mode === 'self-hosted' ? 'coordServerModeSelfHosted' : 'coordServerModeOfficial')}</kit.Badge>
          {probe !== null && (
            <kit.Badge v={probe.ok ? 'success' : 'danger'}>
              {t(probe.ok ? 'coordServerReachable' : 'coordServerUnreachable')}
            </kit.Badge>
          )}
          {(setCoordinationServer !== undefined || probeCoordinationServer !== undefined) && (
            <Button size="xs" variant="ghost" type="button" aria-expanded={open}
              onClick={() => { setOpen(value => !value); setNotice(null) }}>
              {t(open ? 'coordServerCollapse' : 'coordServerConfigure')}
            </Button>
          )}
        </div>
      </div>
      {open && (
        <div className={css.coordControls}>
          <div className={css.coordModes} role="group" aria-label={t('coordServerTitle')}>
            <Button
              size="sm"
              type="button"
              variant={mode === 'official' ? 'secondary' : 'ghost'}
              aria-pressed={mode === 'official'}
              disabled={busy}
              onClick={() => { setMode('official'); setProbe(null); setNotice(null) }}
            >
              {t('coordServerModeOfficial')}
            </Button>
            <Button
              size="sm"
              type="button"
              variant={mode === 'self-hosted' ? 'secondary' : 'ghost'}
              aria-pressed={mode === 'self-hosted'}
              disabled={busy}
              onClick={() => { setMode('self-hosted'); setProbe(null); setNotice(null) }}
            >
              {t('coordServerModeSelfHosted')}
            </Button>
          </div>
          {mode === 'self-hosted' && (
            <input
              type="url"
              className={css.coordInput}
              aria-label={t('coordServerUrlLabel')}
              value={customOrigin}
              disabled={busy}
              placeholder={t('coordServerUrlPlaceholder')}
              onChange={(event) => { setCustomOrigin(event.target.value); setProbe(null); setNotice(null) }}
            />
          )}
          <div className={css.coordActions}>
            {probeCoordinationServer !== undefined && (
              <Button size="sm" variant="secondary" type="button" disabled={busy} onClick={() => { void runProbe() }}>
                {t(busy ? 'coordServerTesting' : 'coordServerTest')}
              </Button>
            )}
            {setCoordinationServer !== undefined && (
              <Button size="sm" variant="primary" type="button" disabled={busy} onClick={() => { void runSave() }}>
                {t('coordServerSave')}
              </Button>
            )}
            {notice !== null && (
              <span className={notice.kind === 'ok' ? css.coordNoticeOk : css.coordNoticeErr} role="status">
                {t(notice.key)}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
