/** Account settings registration and reconnecting Remote subscription. */
import type {} from '@moonweaveai/orsus-client-product-analytics/client'
import type { TranscriptViewMode } from '@moonweaveai/orsus-client-ui-chat/client'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-settings/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-theme/client'
import type {} from '@moonweaveai/orsus-client-ui-chat/client'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type { AccountCoordinationProbeResult, AccountView, AccountDetails, ConfigureOAuthClientInput, SetCoordinationServerInput, SignInAttemptId } from '@moonweaveai/orsus-account/types'
import type { RemoteResult } from '@moonweaveai/orsus-api-remotes/client'
import type {} from '@moonweaveai/orsus-api-session-controller/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import type { OnboardingChange } from './onboarding-contract.ts'
import type { PlatformBridge } from './PlatformOverlay.tsx'
import { ContactConfig, CONTACT_CONFIG_GLOBAL } from '../contact-config.ts'
import { contactUrl } from './contact-url.ts'
import { authorizeUrlWithTheme } from './authorize-url.ts'
import { BrowserLogin } from './browser-login.ts'
import { AccountOnboarding } from './AccountOnboarding.tsx'
import { AccountPlatformHost, type AccountPlatformHostInjected } from './AccountPlatformHost.tsx'
import { AccountMenu } from './AccountMenu.tsx'
import { AccountExpiryNotice } from './AccountExpiryNotice.tsx'
import { createPlatformPages, type PlatformPages } from './platform-pages.ts'
import { AccountSection, type AccountSnapshot, type AccountSectionInjected } from './AccountSection.tsx'
import { createBonusNoticeController } from './bonus-notices.ts'
import { accountClientMetadata } from './client-metadata.ts'
import { en, zh, type AccountKey } from './locales.ts'
import { AccountQuotaNotice, type AccountQuotaNoticeInjected } from './AccountQuotaNotice.tsx'
import { DESKTOP_ONBOARDING_NAMESPACE, type OnboardingSettings } from '../onboarding-settings.ts'
import { DesktopOnboardingController } from './onboarding-state.ts'
import { DesktopOnboardingEntry, type DesktopOnboardingInjected } from './DesktopOnboardingEntry.tsx'
import { readOnboardingApiKeyPresence } from './onboarding-credentials.ts'
import { refreshAfterReturn } from './account-refresh.ts'
import { AccountAvatarLoader } from './account-avatar.ts'
export type { AccountSectionInjected, AccountSectionProps } from './AccountSection.tsx'
export type { AccountMenuProps } from './AccountMenu.tsx'
export type { AccountSnapshot } from './AccountSection.tsx'
export type { AccountKey } from './locales.ts'

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap { 'settings.account': AccountKey }
}

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * Client-local account identity epoch changed after sign-in, direct account switch, or sign-out.
     * @param identityKey - stable key for the active account identity, or `'signed-out'`.
     * @mode emit
     */
    'ui-settings-account/identity-changed'(identityKey: string): void
  }
  interface Context {
    /** Way back to the start of Orsus, the only place that offers an account sign-in. */
    uiSettingsAccount: { readonly openStart: () => void }
  }
}

/** Services required by account settings. */
export const inject = ['slots', 'locale', 'remote', 'remote.account', 'remote.session', 'sessions', 'theme', 'configForms']
/** Register account UI in Desktop and plain Web clients. @param ctx - client plugin context. */
export function apply(ctx: Context): void {
  const desktop = 'orsusDesktop' in globalThis
  ctx.effect(() => ctx.locale.register('settings.account', { en, zh }), 'account: dictionaries')
  const t = ctx.locale.bind('settings.account')
  const spaceName = createSnapshotStore<string | null>(null)
  ctx.inject(['uiSpaceAccountName'], (scope) => {
    const source = scope.get('uiSpaceAccountName') as HostObservable<string | null>
    const sync = () => { spaceName.set(source.getSnapshot()) }
    const stop = source.subscribe(sync)
    sync()
    return () => { stop(); spaceName.set(null) }
  })
  const page = globalThis as Partial<Record<typeof CONTACT_CONFIG_GLOBAL, unknown>>
  const config = ContactConfig(page[CONTACT_CONFIG_GLOBAL] ?? {})
  let snapshot: AccountSnapshot = {
    view: undefined, details: undefined, avatar: undefined, failed: false, loginVisible: false, desktopOnboardingVisible: desktop,
  }
  // Desktop main opens the authorization page natively; a plain browser opens it in a tab it owns.
  const browser = new BrowserLogin(
    url => authorizeUrlWithTheme(url, ctx.theme.getTheme().active.colorScheme, snapshot.view?.links.usageUrl),
  )
  ctx.effect(() => () => { browser.dispose() }, 'account: pending browser window')
  const listeners = new Set<() => void>()
  const publish = (value: AccountSnapshot) => { snapshot = value; for (const listener of listeners) listener() }
  ctx.inject(['uiSpaceAccountProfile'], (scope) => {
    const source = scope.get('uiSpaceAccountProfile') as HostObservable<NonNullable<AccountSnapshot['spaceProfile']> | null>
    const sync = () => { publish({ ...snapshot, spaceProfile: source.getSnapshot() }) }
    const stop = source.subscribe(sync)
    sync()
    return () => { stop(); publish({ ...snapshot, spaceProfile: null }) }
  })
  ctx.inject(['conversation'], (scope) => {
    let release: (() => void) | undefined
    const sync = () => {
      if (snapshot.view?.expired === true) {
        release ??= scope.conversation.blocks.guard({ reason: t('sessionExpired') })
      } else {
        release?.()
        release = undefined
      }
    }
    listeners.add(sync)
    sync()
    return () => { listeners.delete(sync); release?.() }
  })
  const avatar = new AccountAvatarLoader((value) => { publish({ ...snapshot, avatar: value }) })
  ctx.effect(() => () => { avatar.dispose() }, 'account: profile picture lifetime')
  /** @returns the client identity for one account call, read at call time so it carries the language and zone in effect then. */
  const client = () => accountClientMetadata(ctx.locale.getSnapshot().active, process.env.ORSUS_CLIENT_VERSION)
  // The browser half of the notice lifecycle: reads when the account becomes
  // active and on an explicit refresh, and acknowledges an order only after its
  // card reports a presented frame. The Host owns which bonus is unnotified and
  // the server owns the copy.
  const notices = createBonusNoticeController({
    ackRetryDelayMs: config.bonusAckRetryDelayMs,
    ackRetryMaxDelayMs: config.bonusAckRetryMaxDelayMs,
    read: async () => {
      const result = await ctx.remote.account.getUnnotifiedBonuses(client())
      if (!result.ok) throw new Error('account bonus read failed')
      return result.value
    },
    acknowledge: async (accountId, orderId) => {
      const result = await ctx.remote.account.ackBonusNotified(accountId, orderId, client())
      if (!result.ok) throw new Error('account bonus acknowledgement failed')
      return result.value
    },
    publish: (notices) => {
      const { notices: _replaced, ...withoutNotices } = snapshot
      publish(notices.length === 0 ? withoutNotices : { ...withoutNotices, notices })
    },
  })
  ctx.effect(() => () => { notices.end() }, 'account: bonus notice lifetime')
  let revision = 0
  let refreshing: Promise<void> | undefined
  let previousIdentityKey: string | undefined
  const notifyIdentityEpoch = (nextKey: string): void => {
    if (previousIdentityKey === nextKey) return
    previousIdentityKey = nextKey
    void ctx.sessions.refresh()
    ctx.emit('ui-settings-account/identity-changed', nextKey)
  }
  const refresh = (): Promise<void> => {
    if (snapshot.view?.status !== 'credential-stored') return Promise.resolve()
    if (refreshing !== undefined) return refreshing
    const generation = revision
    const read = async <K extends keyof AccountDetails>(field: K,
      query: () => Promise<AccountDetails[K] | null>) => {
      let value: AccountDetails[K] | null
      try { value = await query() }
      catch { value = { status: 'failed' } }
      if (value?.status === 'failed') console.error('[orsus-account] account read failed', { field })
      if (generation === revision && value !== null) publish({ ...snapshot, details: { ...snapshot.details, [field]: value } })
    }
    const request = Promise.all([
      read('profile', async () => {
        const result = await ctx.remote.account.getProfile(client())
        if (!result.ok) throw new Error('account profile failed')
        if (generation === revision && result.value?.status === 'ready') {
          const profile = result.value.value
          avatar.setUrl(profile.avatarUrl)
          const resolvedKey = profile.id ?? profile.contact ?? profile.name ?? 'signed-in'
          if (previousIdentityKey === 'signed-in') previousIdentityKey = resolvedKey
          else if (previousIdentityKey !== resolvedKey) notifyIdentityEpoch(resolvedKey)
        }
        return result.value
      }),
      read('balance', async () => {
        const result = await ctx.remote.account.getBalance(client())
        if (!result.ok) throw new Error('account balance failed')
        return result.value
      }),
    ]).then(() => undefined)
    refreshing = request
    void request.finally(() => { if (refreshing === request) refreshing = undefined })
    return request
  }
  ctx.effect(() => () => { revision++ }, 'account: details request lifetime')
  const stream = ctx.remote.$stream<AccountView>({
    name: 'account', open: signal => ctx.remote.account.watch(signal), ended: () => new Error('account stream ended'),
  })
  let disposed = false
  let modelInitializationAttempt: SignInAttemptId | undefined
  ctx.effect(() => () => { disposed = true; return stream.dispose() }, 'account: state stream')
  void (async () => {
    for await (const frame of stream) {
      revision++
      refreshing = undefined
      avatar.reset()
      const status = frame.value.expired === true ? 'expired' : frame.value.status
      if (status === 'expired') {
        previousIdentityKey = 'expired'
      } else if (status === 'signed-out') {
        notifyIdentityEpoch('signed-out')
      } else if (previousIdentityKey === undefined || previousIdentityKey === 'signed-out' || previousIdentityKey === 'expired') {
        notifyIdentityEpoch('signed-in')
      }
      const attempt = frame.value.attempt
      const initialize = frame.value.status === 'credential-stored' && frame.value.hasPlatformGrant === true
        && attempt?.phase === 'succeeded' && attempt.id !== modelInitializationAttempt
      if (initialize) modelInitializationAttempt = attempt.id
      const { notices: previousNotices, ...previous } = snapshot
      // Orsus asks for an account only at its start. The Desktop shows its start window; a browser shows the dialog here.
      const leftAccount = !desktop && previous.view?.status === 'credential-stored' && status !== 'credential-stored'
      publish({ ...previous, view: frame.value, details: undefined, avatar: undefined, failed: false,
        ...(leftAccount ? { loginVisible: true } : {}),
        ...(frame.value.status === 'credential-stored' && previousNotices ? { notices: previousNotices } : {}) })
      browser.update(frame.value)
      frame.accept()
      if (frame.value.status === 'credential-stored') notices.begin()
      else notices.end()
      if (initialize) void (async () => {
        try {
          const initialized = await ctx.remote.session.initializeDefaultModel()
          if (!initialized.ok) console.error('[orsus-account] default model initialization failed', { reason: 'refused' })
        } catch (_error) {
          console.error('[orsus-account] default model initialization failed', { reason: 'disconnected' })
        }
      })()
      void refresh()
    }
  })().catch(() => { if (!disposed) publish({ ...snapshot, failed: true }) })
  const nativePlatform = (globalThis as typeof globalThis & { orsusPlatform?: PlatformBridge }).orsusPlatform
  // One request channel for the single native Platform view. It always exists
  // so every entry can observe whether a page is showing; only a native bridge
  // lets an entry request one.
  const platformPages = createPlatformPages()
  ctx.effect(() => () => { platformPages.dispose() }, 'account: platform page request')
  // One account refresh: the recharge/bonus wallet and the unnotified-bonus read,
  // whichever surface asks — a Settings entry, or returning from top-up. Both
  // reads are independent, and a concurrent refresh shares the in-flight request.
  const refreshAccount = async (): Promise<void> => {
    avatar.retry()
    await Promise.all([refresh(), notices.refresh()])
  }
  /**
   * Narrow the shared channel to one surface's post-return read: only a viewer
   * returning from top-up re-reads, so a superseded page or a plugin teardown
   * never triggers account work.
   * @param reRead - that surface's read after a returned top-up page.
   * @returns the opener that surface injects.
   */
  const platformPageOpener = (reRead: () => Promise<void>): PlatformPages['open'] =>
    (page, onClose) => platformPages.open(page, (reason) => {
      onClose?.(reason)
      if (reason === 'returned' && page === 'top-up') void refreshAfterReturn(refreshing, reRead)
    })
  const callbackOrigin = (): { origin: string; source: 'web' | 'desktop' } => {
    const transport = (globalThis as typeof globalThis & {
      __ORSUS_TRANSPORT__?: { streamBaseUrl?: string }
    }).__ORSUS_TRANSPORT__
    return {
      origin: desktop && transport?.streamBaseUrl !== undefined ? new URL(transport.streamBaseUrl).origin : window.location.origin,
      source: desktop ? 'desktop' : 'web',
    }
  }
  const begin = async (browserHandoff: boolean, request: (origin: string, source: 'web' | 'desktop') => Promise<AccountView>): Promise<void> => {
    publish({ ...snapshot, loginVisible: true, loginFailed: false })
    const { origin, source } = callbackOrigin()
    const call = () => request(origin, source)
    try {
      if (desktop || !browserHandoff) await call()
      else await browser.start(call, () => snapshot.view)
    } catch (error) {
      publish({ ...snapshot, loginFailed: true })
      throw error
    }
  }
  const operations: AccountSectionInjected = {
    avatarFailed: (value) => { avatar.failed(value) },
    subscribeModelSignInRequired: listener => ctx.remote.$on('orsus-account/model-sign-in-required', listener),
    ...nativePlatform === undefined ? {} : { openPlatformPage: platformPageOpener(refreshAccount) },
    refreshAccount,
    contactUs() {
      // Sample the account, build and environment before awaiting native information, so
      // a profile the read outlasts cannot replace the UID this click reported.
      const profile = snapshot.details?.profile
      const context = {
        uid: profile?.status === 'ready' ? profile.value.id : null,
        version: process.env.ORSUS_CLIENT_VERSION,
        width: window.screen.width, height: window.screen.height, pixelRatio: window.devicePixelRatio,
      }
      const openForm = (deviceInfo: string): void => {
        window.open(contactUrl(config, { ...context, deviceInfo }), '_blank', 'noopener,noreferrer')
      }
      const readDeviceInfo = (globalThis as typeof globalThis & {
        orsusDesktop?: { deviceInfo?: () => Promise<string> }
      }).orsusDesktop?.deviceInfo
      if (readDeviceInfo === undefined) {
        // A plain browser, or a Desktop bridge without the optional reader, reports the renderer user agent.
        openForm(navigator.userAgent)
        return
      }
      void (async () => {
        let deviceInfo = ''
        try { deviceInfo = await readDeviceInfo() }
        catch (_error) {
          // Native information is optional; the questionnaire opens without it.
        }
        openForm(deviceInfo)
      })()
    },
    showLogin(visible) { publish({ ...snapshot, loginVisible: visible }) },
    openStart() {
      const openWindow = (globalThis as typeof globalThis & {
        orsusDesktop?: { openStart?: () => Promise<void> }
      }).orsusDesktop?.openStart
      if (openWindow === undefined) {
        publish({ ...snapshot, loginVisible: true })
        return
      }
      void openWindow().catch((error: unknown) => { console.error('account: the start window did not open', error) })
    },
    clearLoginFailure() { publish({ ...snapshot, loginFailed: false }) },
    setOnboarding(active) { publish({ ...snapshot, onboarding: active }) },
    bonusNoticeShown(orderId) { notices.shown(orderId) },
    bonusNoticeDismissed(orderId) { notices.dismiss(orderId) },
    hooks: {
      account: {
        getSnapshot: () => snapshot,
        subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      },
      theme: {
        getSnapshot: () => ctx.theme.getTheme(),
        subscribe: listener => ctx.on('theme/change', listener),
      },
    },
    async start() {
      await begin(true, async (origin, source) => {
        const result = await ctx.remote.account.startSignIn(client(), origin, source)
        if (!result.ok) throw new Error('account start failed')
        return result.value
      })
    },
    async registerAccount(email, password) {
      await begin(false, async (origin, source) => {
        const result = await ctx.remote.account.register(client(), origin, source, email, password)
        if (!result.ok) throw new Error('account register failed')
        return result.value
      })
    },
    async signInWithPassword(email, password) {
      let retry: number | undefined
      await begin(false, async (origin, source) => {
        const result = await ctx.remote.account.signInWithPassword(client(), origin, source, email, password)
        if (!result.ok) throw new Error('account sign-in failed')
        retry = result.value.passwordRetryAfterSeconds
        return result.value
      })
      return retry
    },
    recovery: {
      async requestPasswordReset(email) {
        const result = await ctx.remote.account.requestPasswordReset(email)
        if (!result.ok) throw new Error('account reset request failed')
        return result.value.cooldownSeconds
      },
      async resetPassword(token, newPassword) {
        const result = await ctx.remote.account.resetPassword(token, newPassword)
        if (!result.ok) throw new Error('account password reset failed')
      },
    },
    async startOAuth(provider, intent) {
      await begin(true, async (origin, source) => {
        const result = await ctx.remote.account.startOAuth(client(), origin, source, provider, intent)
        if (!result.ok) throw new Error('account provider sign-in failed')
        return result.value
      })
    },
    async configureOAuthProvider(input) {
      const accountRemote = ctx.remote.account as {
        configureOAuthProvider?: (value: ConfigureOAuthClientInput) => Promise<RemoteResult<AccountView>>
      }
      if (accountRemote.configureOAuthProvider === undefined) throw new Error('account oauth configuration unavailable')
      const result = await accountRemote.configureOAuthProvider(input)
      if (!result.ok) throw new Error('account oauth configuration failed')
    },
    async configureAndStartOAuth(input, intent) {
      const accountRemote = ctx.remote.account as {
        configureOAuthProvider?: (value: ConfigureOAuthClientInput) => Promise<RemoteResult<AccountView>>
        startDeviceFlow?: (target: 'github', id?: string) => Promise<RemoteResult<AccountView>>
      }
      const { configureOAuthProvider, startDeviceFlow } = accountRemote
      if (configureOAuthProvider === undefined) throw new Error('account oauth configuration unavailable')
      await begin(true, async (origin, source) => {
        const saved = await configureOAuthProvider.call(accountRemote, input)
        if (!saved.ok) throw new Error('account oauth configuration failed')
        const started = input.provider === 'github'
          && (input.clientSecret ?? '').trim() === ''
          && startDeviceFlow !== undefined
          ? await startDeviceFlow.call(accountRemote, 'github', input.clientId)
          : await ctx.remote.account.startOAuth(client(), origin, source, input.provider, intent)
        if (!started.ok) throw new Error('account provider sign-in failed')
        return started.value
      })
    },
    async signInWithVerifiedToken(provider, token) {
      const accountRemote = ctx.remote.account as {
        signInWithVerifiedToken?: (target: 'google' | 'github', value: string) => Promise<RemoteResult<AccountView>>
      }
      if (accountRemote.signInWithVerifiedToken === undefined) throw new Error('account verified token sign-in unavailable')
      const result = await accountRemote.signInWithVerifiedToken(provider, token)
      if (!result.ok) throw new Error('account verified token sign-in failed')
    },
    async startDeviceFlow(provider, clientId) {
      const accountRemote = ctx.remote.account as {
        startDeviceFlow?: (target: 'github', id?: string) => Promise<RemoteResult<AccountView>>
      }
      const { startDeviceFlow } = accountRemote
      if (startDeviceFlow === undefined) throw new Error('account device flow unavailable')
      await begin(true, async () => {
        const result = await startDeviceFlow.call(accountRemote, provider, clientId)
        if (!result.ok) throw new Error('account device flow failed')
        return result.value
      })
    },
    async setCoordinationServer(input: SetCoordinationServerInput) {
      const accountRemote = ctx.remote.account as {
        setCoordinationServer?: (value: SetCoordinationServerInput) => Promise<RemoteResult<AccountView>>
      }
      if (accountRemote.setCoordinationServer === undefined) throw new Error('account coordination server unavailable')
      const result = await accountRemote.setCoordinationServer(input)
      if (!result.ok) throw new Error('account coordination server update failed')
    },
    async probeCoordinationServer(origin?: string): Promise<AccountCoordinationProbeResult> {
      const accountRemote = ctx.remote.account as {
        probeCoordinationServer?: (target?: string) => Promise<RemoteResult<AccountCoordinationProbeResult>>
      }
      if (accountRemote.probeCoordinationServer === undefined) {
        return { ok: false, origin: origin ?? '', error: 'Unavailable' }
      }
      const result = await accountRemote.probeCoordinationServer(origin)
      if (!result.ok) return { ok: false, origin: origin ?? '', error: 'Probe failed' }
      return result.value
    },
    async cancel(id) { const result = await ctx.remote.account.cancelSignIn(id); if (!result.ok) throw new Error('account cancel failed') },
    async hasRunningAccountTasks() {
      const result = await ctx.remote.account.hasRunningAccountTasks()
      if (!result.ok) throw new Error('account task query failed')
      return result.value
    },
    async loadUsage() {
      const result = await ctx.remote.session.usageReport({ now: Date.now() })
      if (!result.ok) throw new Error('usage report failed')
      return result.value
    },
    async updateProfile(change) {
      const result = await ctx.remote.account.updateLocalProfile(change)
      if (!result.ok || result.value === null) throw new Error('profile update failed')
      const profile = result.value
      if (profile.status === 'ready') avatar.setUrl(profile.value.avatarUrl)
      publish({ ...snapshot, details: { ...snapshot.details, profile } })
    },
    async signOut() {
      const result = await ctx.remote.account.signOut(client())
      if (result.ok) return
      throw result.error
    },
  }
  if (desktop) {
    const controller = new DesktopOnboardingController(
      ctx.configForms.get<OnboardingSettings>(DESKTOP_ONBOARDING_NAMESPACE),
      ctx.configForms.get<{ transcriptView?: TranscriptViewMode | null; performanceUsage: 'compact' | 'detailed' }>('ui-chat'),
      enabled => ctx.configForms.developerTools.setEnabled(enabled),
      operations.hooks.account,
      readOnboardingApiKeyPresence,
      ctx.configForms.describe(),
    )
    ctx.effect(() => () => { controller.dispose() }, 'account: desktop onboarding lifetime')
    ctx.effect(() => {
      const refreshCredentials = () => { controller.invalidateCredentials() }
      const disposers = [
        ctx.remote.$on('credentials/reference-updated', refreshCredentials),
        ctx.remote.$on('llm/adapters-updated', refreshCredentials),
        ctx.configForms.describe().subscribe(refreshCredentials),
      ]
      return () => { for (const dispose of disposers) dispose() }
    }, 'account: desktop credential readiness')
    ctx.slots.inject('shell.overlay', () => ctx.slots.register({
      name: 'shell.overlay', id: 'desktop-onboarding', locale: 'settings.account',
      inject: (): DesktopOnboardingInjected => ({
        hooks: { account: operations.hooks.account, onboarding: controller.state },
        setVisible: (visible: boolean) => {
          if (snapshot.desktopOnboardingVisible !== visible) publish({ ...snapshot, desktopOnboardingVisible: visible })
        },
        // Onboarding's recharge return re-reads profile and balance only.
        ...nativePlatform === undefined ? {} : { openPlatformPage: platformPageOpener(refresh) },
        update: (change: OnboardingChange) => controller.update(change),
        complete: (reason: 'completed' | 'skipped') => controller.complete(reason),
        retry: () => controller.retry(),
        track: (name, attributes) => ctx.get('productAnalytics')?.track(name, attributes),
      }),
    }, DesktopOnboardingEntry))
  }
  ctx.slots.inject('settings.models.sign-in', () => ctx.slots.register({
    name: 'settings.models.sign-in', locale: 'settings.account', inject: () => operations,
  }, AccountOnboarding))
  ctx.slots.inject('shell.quota-notice', () => ctx.slots.register({
    name: 'shell.quota-notice', locale: 'settings.account',
    select: owner => owner.code === 'ACCOUNT_QUOTA' ? owner : null,
    inject: (): AccountQuotaNoticeInjected => ({
      hooks: { account: operations.hooks.account, platformPage: platformPages },
      ...nativePlatform === undefined ? {} : { openPlatformPage: platformPageOpener(refreshAccount) },
    }),
  }, AccountQuotaNotice))
  if (nativePlatform !== undefined) {
    ctx.slots.inject('shell.overlay', () => ctx.slots.register({
      name: 'shell.overlay', id: 'account.platform-page', locale: 'settings.account',
      inject: (): AccountPlatformHostInjected => ({
        platform: nativePlatform, hooks: { page: platformPages },
        closePage: platformPages.close,
      }),
    }, AccountPlatformHost))
  }
  ctx.effect(() => ctx.provide('uiSettingsAccount', {
    openStart: () => { operations.openStart() },
  }), 'account: way back to the start')
  ctx.slots.inject('settings.launcher', () => ctx.slots.register({
    name: 'settings.launcher', locale: 'settings.account', inject: () => ({ ...operations, spaceName }),
  }, AccountMenu))
  ctx.slots.inject('shell.notice', () => ctx.slots.register({
    name: 'shell.notice', id: 'account.expiry', locale: 'settings.account', inject: () => operations,
  }, AccountExpiryNotice))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'account', order: -10, label: () => t('nav'),
    locale: 'settings.account', inject: () => operations,
  }, AccountSection))
}
