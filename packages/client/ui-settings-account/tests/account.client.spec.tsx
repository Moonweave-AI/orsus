// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, act, within } from '@testing-library/react'
import { useMemo, useSyncExternalStore } from 'react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { GlobalStandardProps } from '@moonweaveai/orsus-client-ui-slots'
import type { AccountDetails, AccountView, SignInAttemptId } from '@moonweaveai/orsus-account/types'
import type { ThemeSnapshot } from '@moonweaveai/orsus-client-ui-theme/client'
import type { PlatformBridge } from '../src/client/PlatformOverlay.tsx'
import { createPlatformPages, type PlatformPages } from '../src/client/platform-pages.ts'
import { AccountPlatformHost } from '../src/client/AccountPlatformHost.tsx'
import { AccountExpiryNotice } from '../src/client/AccountExpiryNotice.tsx'
import { AccountSection, type AccountSectionInjected, type AccountSnapshot } from '../src/client/AccountSection.tsx'
import type { BonusNotice } from '../src/client/bonus-notices.ts'
import type { AccountMenuProps } from '../src/client/AccountMenu.tsx'
import type {} from '../src/client/index.ts'
import { en, zh, type AccountKey } from '../src/client/locales.ts'
import type { AccountAvatarSnapshot } from '../src/client/account-avatar.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

/** Snapshot the rolling heatmap at a fixed local date without replacing timers. */
function pinSnapshotDate() {
  const now = vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 9, 22, 12).getTime())
  onTestFinished(() => { now.mockRestore() })
}

/** One resolved theme snapshot per scheme; the slot's theme hook serves these in the application. */
const themeOf = (colorScheme: 'light' | 'dark'): ThemeSnapshot => ({
  preference: colorScheme, fontSizes: { text: 14, code: 11, terminal: 13 }, fontFamilies: { text: '', code: '', terminal: '' },
  active: { id: colorScheme, colorScheme, tokens: {} }, themes: [], revision: 0,
})

function operationsOf(state: Omit<AccountView, 'links'>, details?: Partial<AccountDetails>, pages?: PlatformPages,
  avatar?: AccountAvatarSnapshot): AccountSectionInjected {
  let snapshot: AccountSnapshot = { view: { ...state, links: {
    usageUrl: 'http://localhost:8081/usage', topUpUrl: 'http://localhost:8081/top_up',
  } }, details, avatar, failed: false }
  return {
    clearLoginFailure: () => { snapshot = { ...snapshot, loginFailed: false } },
    ...pages === undefined ? {} : { openPlatformPage: pages.open },
    hooks: {
      account: {
        getSnapshot: () => snapshot,
        subscribe: () => () => {},
      },
      theme: { getSnapshot: () => themeOf('light'), subscribe: () => () => {} },
    },
    hasRunningAccountTasks: vi.fn(async () => false),
    contactUs: vi.fn(), showLogin: vi.fn(), setOnboarding: vi.fn(),
    bonusNoticeShown: vi.fn(), bonusNoticeDismissed: vi.fn(),
    refreshAccount: vi.fn(() => Promise.resolve()),
    avatarFailed: vi.fn(),
    start: vi.fn(() => Promise.resolve()), cancel: vi.fn(() => Promise.resolve()), signOut: vi.fn(() => Promise.resolve()),
    registerAccount: vi.fn(() => Promise.resolve()), signInWithPassword: vi.fn(() => Promise.resolve()),
    recovery: { requestPasswordReset: vi.fn(async () => 60), resetPassword: vi.fn(async () => undefined) },
    startOAuth: vi.fn(() => Promise.resolve()),
    loadUsage: vi.fn(() => Promise.resolve({ points: [], calls: [], messages: [] })),
  }
}

function mount(state: Omit<AccountView, 'links'>, copy: typeof en | typeof zh = en, details?: Partial<AccountDetails>,
  platform?: PlatformBridge, avatar?: AccountAvatarSnapshot, notices?: readonly BonusNotice[], fullPage = false,
  hasRunning?: AccountSectionInjected['hasRunningAccountTasks']) {
  const pages = platform === undefined ? undefined : createPlatformPages()
  const operations = {
    ...operationsOf(state, details, pages, avatar),
    ...hasRunning === undefined ? {} : { hasRunningAccountTasks: hasRunning },
  }
  // AccountSection consumes no global hooks; the slot supplies them in the application.
  const globals = {} as GlobalStandardProps
  render(<>
    <AccountSection {...globals} {...operations} {...fullPage ? { fullPage } : {}}
      useAccount={selector => selector({ ...operations.hooks.account.getSnapshot(), ...(notices === undefined ? {} : { notices }) })}
      useTheme={selector => selector(operations.hooks.theme.getSnapshot())}
      close={() => {}} t={key => key in copy ? copy[key as AccountKey] : key} />
    {/* The application renders this from `shell.overlay`; the settings page only requests a page. */}
    {platform !== undefined && pages !== undefined
      && <SharedPlatformHost Globals={globals} pages={pages} platform={platform} copy={copy}
        refreshAccount={operations.refreshAccount} />}
  </>)
  return operations
}

it('renders and dismisses the pending Platform bonus in Account settings', () => {
  const notice = { orderId: 'account-award' as BonusNotice['orderId'], message: 'Platform notice', expiresAt: '', title: 'Platform award' }
  const operations = mount({ status: 'credential-stored', attempt: null }, en, undefined, undefined, undefined, [notice])
  expect(screen.getByText(notice.title)).toBeTruthy()
  expect(screen.getByText(notice.message)).toBeTruthy()
  fireEvent.click(screen.getByText(en.bonusNoticeDismiss, { selector: 'button' }))
  expect(operations.bonusNoticeDismissed).toHaveBeenCalledExactlyOnceWith(notice.orderId)
})

it.each([[false, 'signOutDescription'], ['unknown', 'signOutUnknownDescription']] as const)('offers switch-account and sign-out inside the unified account card and confirms first (running tasks: %s)', async (running, description) => {
  const operations = mount({ status: 'credential-stored', attempt: null }, en, undefined, undefined, undefined, undefined, true,
    running === 'unknown' ? () => Promise.reject(new Error('unreadable')) : () => Promise.resolve(false))
  fireEvent.click(screen.getByRole('button', { name: en.switchAccount }))
  expect(operations.showLogin).toHaveBeenCalledExactlyOnceWith(true)
  expect(screen.queryByText(en.sessionRowTitle)).toBeNull()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.signOut })) })
  expect(screen.getByText(en[description])).toBeTruthy()
})

it('retries an unavailable wallet without reporting a zero balance', () => {
  const operations = mount({ status: 'credential-stored', attempt: null }, en, { balance: { status: 'failed' } })
  expect(screen.getByText(en.walletFailed)).toBeTruthy()
  expect(screen.queryByRole('region', { name: en.walletTitle })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en.usageRetry }))
  expect(operations.refreshAccount).toHaveBeenCalledOnce()
})

/** Test scaffold for the shell's host: real page subscription plus the opener's return read. */
function SharedPlatformHost({ Globals, pages, platform, copy, refreshAccount }: {
  Globals: GlobalStandardProps
  pages: PlatformPages
  platform: PlatformBridge
  copy: typeof en | typeof zh
  refreshAccount: () => Promise<void>
}) {
  const subscribe = useMemo(() => (listener: () => void) => pages.subscribe(listener), [pages])
  const usePage = useMemo(
    () => <T,>(selector: (claim: ReturnType<PlatformPages['getSnapshot']>) => T): T =>
      selector(useSyncExternalStore(subscribe, () => pages.getSnapshot())),
    [pages, subscribe],
  )
  return <AccountPlatformHost {...Globals} platform={platform} usePage={usePage}
    closePage={() => {
      // Scaffold-only emulation of the opener's return read; in the application
      // the injected opener owns it and this host only closes the page.
      const page = pages.getSnapshot()?.page
      pages.close()
      if (page === 'top-up') void refreshAccount()
    }} t={key => key in copy ? copy[key as AccountKey] : key} />
}

/**
 * @param operations - account face the launcher injects.
 * @param snapshot - reads the account state the launcher renders, so a rerender observes the latest value.
 * @param settingsOpen - whether the settings panel covers the sidebar.
 * @returns the sidebar launcher with its framework hooks wired to the test face.
 */
async function accountMenu(operations: AccountSectionInjected, snapshot: () => AccountSnapshot, settingsOpen: boolean) {
  const { AccountMenu } = await import('../src/client/AccountMenu.tsx')
  return <AccountMenu {...({} as GlobalStandardProps)} {...operations}
    settingsOpen={settingsOpen} useAccount={selector => selector(snapshot())} wide
    useTheme={selector => selector(operations.hooks.theme.getSnapshot())}
    openOnboarding={() => {}} openSettings={() => {}} t={key => en[key as AccountKey]} />
}

it.each([en, zh])('renders account cards without inventing profile or balance data', async (copy) => {
  pinSnapshotDate()
  mount({ status: 'credential-stored', attempt: null }, copy)
  expect(screen.getByText(copy.signedIn)).toBeTruthy()
  expect(screen.getByText(copy.usageHeatTitle)).toBeTruthy()
  expect(screen.queryByRole('link', { name: copy.usage })).toBeNull()
  expect(screen.queryByRole('link', { name: copy.topUp })).toBeNull()
  expect(screen.queryByText(copy.balance)).toBeNull()
  expect(screen.queryByRole('button', { name: copy.signOut })).toBeNull()
  expect(document.body.textContent).not.toContain('209.00')
  await expect(`${screen.getByRole('region').textContent}\n`).toMatchFileSnapshot(`./expected/account-${copy === en ? 'en' : 'zh'}.txt`)
})

it.each([en, zh])('shows an unconnected Platform wallet for an identity-only balance outcome', (copy) => {
  const signedIn = { status: 'credential-stored', attempt: null } as const
  mount(signedIn, copy, { balance: { status: 'not-provided' } })
  expect(screen.getByText(copy.balanceNotProvided).getAttribute('role')).toBe('status')
  expect(screen.queryByText(copy.balance)).toBeNull()
})

it('confirms the browser top-up destination before exposing the link', () => {
  mount({ status: 'credential-stored', attempt: null }, en, {
    balance: { status: 'ready', value: [{ currency: 'USD', balance: '1.00' }], bonusWallets: [] },
  })
  expect(screen.queryByRole('link', { name: en.topUpOpenBrowser })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en.topUp }))
  const dialog = screen.getByRole('dialog', { name: en.topUpDialogTitle })
  const link = within(dialog).getByRole('link', { name: en.topUpOpenBrowser })
  expect(link.getAttribute('href')).toBe('http://localhost:8081/top_up')
  expect(link.getAttribute('target')).toBe('_blank')
  fireEvent.click(within(dialog).getByRole('button', { name: en.cancel }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('requests the shared native top-up view after confirmation', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const bridge = {
    open: vi.fn(async () => undefined), setBounds: vi.fn(async () => undefined), close: vi.fn(async () => undefined),
  }
  const operations = mount({ status: 'credential-stored', attempt: null }, en, {
    balance: { status: 'ready', value: [], bonusWallets: [] },
  }, bridge)
  fireEvent.click(screen.getByRole('button', { name: en.topUp }))
  const dialog = screen.getByRole('dialog', { name: en.topUpDialogTitle })
  expect(bridge.open).not.toHaveBeenCalled()
  fireEvent.click(within(dialog).getByRole('button', { name: en.topUpOpenPlatform }))
  await vi.waitFor(() => { expect(bridge.open).toHaveBeenCalledExactlyOnceWith('top-up', expect.any(Object)) })
  fireEvent.click(screen.getByRole('button', { name: en.backToHarness }))
  expect(bridge.close).toHaveBeenCalledOnce()
  expect(operations.refreshAccount).toHaveBeenCalledOnce()
})

it('does not show an unconnected wallet for a failed Platform balance query', () => {
  mount({ status: 'credential-stored', attempt: null }, en, { balance: { status: 'failed' } })
  expect(screen.queryByText(en.balanceNotProvided)).toBeNull()
})

it('starts sign-in and disables cancellation during persistence', async () => {
  const operations = mount({ status: 'signed-out', attempt: null })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.signIn })) })
  expect(operations.showLogin).toHaveBeenCalledExactlyOnceWith(true)
  expect(operations.start).not.toHaveBeenCalled()
  cleanup()
  mount({ status: 'signed-out', attempt: { id: 'attempt' as SignInAttemptId, phase: 'committing' } })
  expect(screen.getByRole('button', { name: en.cancel }).hasAttribute('disabled')).toBe(true)
  expect(screen.queryByRole('button', { name: en.signIn })).toBeNull()
  cleanup()
  mount({ status: 'credential-stored', attempt: {
    id: 'attempt' as SignInAttemptId, phase: 'waiting-browser', authorizeUrl: 'https://example.test/authorize',
  } })
  expect(screen.getByRole('link', { name: en.open })).toBeTruthy()
  expect(screen.getByRole('button', { name: en.cancel }).hasAttribute('disabled')).toBe(false)
})

it.each([en, zh].flatMap(copy => ([false, true, 'unknown'] as const).map(running => ({ copy, running }))))('confirms sidebar sign-out with task impact $running', async ({ copy, running }) => {
  const signOut = vi.fn(() => Promise.resolve())
  const openSettings = vi.fn()
  const operations = mount({ status: 'credential-stored', attempt: null }, copy)
  cleanup()
  const { AccountMenu } = await import('../src/client/AccountMenu.tsx')
  render(<AccountMenu {...({} as GlobalStandardProps)} {...operations} settingsOpen={false} signOut={signOut}
    hasRunningAccountTasks={async () => { if (running === 'unknown') throw new Error('offline'); return running }}
    useAccount={selector => selector(operations.hooks.account.getSnapshot())}
    useTheme={selector => selector(operations.hooks.theme.getSnapshot())} wide openOnboarding={() => {}} openSettings={openSettings}
    t={key => key in copy ? copy[key as AccountKey] : key} />)
  fireEvent.click(screen.getByRole('button', { name: copy.menu }))
  expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([copy.settings, copy.switchAccount, copy.signOut])
  await expect(`${screen.getByRole('menu').textContent}\n`).toMatchFileSnapshot(`./expected/menu-${copy === en ? 'en' : 'zh'}.txt`)
  fireEvent.click(screen.getByRole('menuitem', { name: copy.settings }))
  expect(openSettings).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: copy.menu }))
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: copy.signOut })) })
  expect(signOut).not.toHaveBeenCalled()
  expect(screen.getByText(running === 'unknown' ? copy.signOutUnknownDescription : running ? copy.signOutRunningDescription : copy.signOutDescription)).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.signOut })) })
  expect(signOut).toHaveBeenCalledOnce()
  expect(screen.queryByRole('menu')).toBeNull()
})

it.each([en, zh])('does not render a redundant Customize item in the account menu', async (copy) => {
  const operations = mount({ status: 'signed-out', attempt: null }, copy)
  cleanup()
  const { AccountMenu } = await import('../src/client/AccountMenu.tsx')
  render(<AccountMenu {...({} as GlobalStandardProps)} {...operations}
    wide settingsOpen={false} useAccount={selector => selector(operations.hooks.account.getSnapshot())}
    useTheme={selector => selector(operations.hooks.theme.getSnapshot())} openOnboarding={() => {}} openSettings={() => {}}
    t={key => key in copy ? copy[key as AccountKey] : key} />)
  fireEvent.click(screen.getByRole('button', { name: copy.menu }))
  expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([copy.settings, copy.signIn])
})

it.each([en, zh])('updates the Settings menu keycaps and accessible combination from its owner', async (copy) => {
  const operations = mount({ status: 'signed-out', attempt: null }, copy)
  cleanup()
  const { AccountMenu } = await import('../src/client/AccountMenu.tsx')
  const props: AccountMenuProps = {
    ...({} as GlobalStandardProps), ...operations, wide: true, settingsOpen: false,
    useAccount: selector => selector(operations.hooks.account.getSnapshot()),
    useTheme: selector => selector(operations.hooks.theme.getSnapshot()),
    openSettings: vi.fn(() => { expect(document.activeElement).toBe(screen.getByRole('button', { name: copy.menu })) }),
    openOnboarding: vi.fn(),
    t: key => key in copy ? copy[key as AccountKey] : key,
  }
  const view = render(<AccountMenu {...props} settingsShortcut={{ keys: ['⌘', ','], aria: 'Meta+,' }} />)
  fireEvent.click(screen.getByRole('button', { name: copy.menu }))
  const settings = screen.getByRole('menuitem', { name: copy.settings })
  expect(settings.getAttribute('aria-keyshortcuts')).toBe('Meta+,')
  expect([...settings.querySelectorAll('kbd')].map(key => key.textContent)).toEqual(['⌘', ','])

  view.rerender(<AccountMenu {...props} settingsShortcut={{ keys: ['Ctrl', 'Shift', 'S'], aria: 'Control+Shift+S' }} />)
  expect(settings.getAttribute('aria-keyshortcuts')).toBe('Control+Shift+S')
  expect([...settings.querySelectorAll('kbd')].map(key => key.textContent)).toEqual(['Ctrl', 'Shift', 'S'])

  view.rerender(<AccountMenu {...props} />)
  expect(settings.hasAttribute('aria-keyshortcuts')).toBe(false)
  expect(settings.querySelector('kbd')).toBeNull()
  fireEvent.click(settings)
  expect(props.openSettings).toHaveBeenCalledOnce()
})

it('shows the account picture beside the name in the menu header', async () => {
  const operations = operationsOf({ status: 'credential-stored', attempt: null },
    { profile: { name: 'Ada', contact: 'ada@example.com' } } as never, undefined, { status: 'ready', url: 'blob:ada' } as never)
  const { AccountMenu } = await import('../src/client/AccountMenu.tsx')
  render(<AccountMenu {...({} as GlobalStandardProps)} {...operations} wide settingsOpen={false}
    useAccount={select => select({ ...operations.hooks.account.getSnapshot(), avatar: { status: 'ready', url: 'blob:ada' } as never })}
    useTheme={select => select(operations.hooks.theme.getSnapshot())}
    openSettings={vi.fn()} openOnboarding={vi.fn()} spaceName={createSnapshotStore<string | null>('Ada')}
    t={key => key in en ? en[key as AccountKey] : key} />)
  fireEvent.click(screen.getByRole('button', { name: en.menu }))
  expect(document.querySelector('[class*="identityHeader"] img')?.getAttribute('src')).toBe('blob:ada')
})

it('shows the verified Space member identity header while still keeping Sign in available when not signed in', async () => {
  const operations = operationsOf({ status: 'signed-out', attempt: null })
  const { AccountMenu } = await import('../src/client/AccountMenu.tsx')
  const spaceName = createSnapshotStore<string | null>('Local Member')
  render(<AccountMenu {...({} as GlobalStandardProps)} {...operations} wide settingsOpen={false}
    useAccount={select => select(operations.hooks.account.getSnapshot())}
    useTheme={select => select(operations.hooks.theme.getSnapshot())}
    openSettings={vi.fn()} openOnboarding={vi.fn()} spaceName={spaceName}
    t={key => key in en ? en[key as AccountKey] : key} />)
  const launcher = screen.getByRole('button', { name: en.menu })
  expect(within(launcher).getByRole('img', { name: 'Local Member' })).toBeTruthy()
  fireEvent.click(launcher)
  const menu = screen.getByRole('menu')
  expect(within(menu).getByText('Local Member')).toBeTruthy()
  expect(screen.queryByRole('menuitem', { name: en.signOut })).toBeNull()
  expect(screen.getByRole('menuitem', { name: en.signIn })).toBeTruthy()
  act(() => { spaceName.set(null) })
  expect(within(launcher).getByText(en.settings)).toBeTruthy()
  expect(screen.getByRole('menuitem', { name: en.signIn })).toBeTruthy()
})

it('shows the signed-in profile header with name, contact metadata, Switch account, and Sign out', async () => {
  const operations = operationsOf({ status: 'credential-stored', attempt: null }, {
    profile: { status: 'ready', value: { id: null, name: 'Chika Komari', contact: 'chika@acme.dev' } },
  })
  const { AccountMenu } = await import('../src/client/AccountMenu.tsx')
  render(<AccountMenu {...({} as GlobalStandardProps)} {...operations} wide settingsOpen={false}
    useAccount={select => select(operations.hooks.account.getSnapshot())}
    useTheme={select => select(operations.hooks.theme.getSnapshot())}
    openSettings={vi.fn()} openOnboarding={vi.fn()}
    t={key => key in en ? en[key as AccountKey] : key} />)
  fireEvent.click(screen.getByRole('button', { name: en.menu }))
  const menu = screen.getByRole('menu')
  expect(within(menu).getByText('Chika Komari')).toBeTruthy()
  expect(within(menu).getByText('chika@acme.dev')).toBeTruthy()
  expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([en.settings, en.switchAccount, en.signOut])
})

it.each([en, zh])('offers settings and sign-in from the signed-out account menu', async (copy) => {
  const openSettings = vi.fn()
  const operations = operationsOf({ status: 'signed-out', attempt: null })
  const { AccountMenu } = await import('../src/client/AccountMenu.tsx')
  render(<AccountMenu {...({} as GlobalStandardProps)} {...operations} settingsOpen={false}
    useAccount={selector => selector(operations.hooks.account.getSnapshot())}
    useTheme={selector => selector(operations.hooks.theme.getSnapshot())} wide openOnboarding={() => {}} openSettings={openSettings}
    t={key => key in copy ? copy[key as AccountKey] : key} />)
  const trigger = screen.getByRole('button', { name: copy.menu })
  expect(trigger.textContent).toBe(copy.settings)
  expect(trigger.querySelector('svg')).not.toBeNull()
  fireEvent.click(trigger)
  expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([copy.settings, copy.signIn])
  await expect(`${screen.getByRole('menu').textContent}\n`).toMatchFileSnapshot(`./expected/menu-signed-out-${copy === en ? 'en' : 'zh'}.txt`)
  fireEvent.click(screen.getByRole('menuitem', { name: copy.settings }))
  expect(openSettings).toHaveBeenCalledOnce()
})

it('reports a failed start in the login dialog, not as a sidebar alert', async () => {
  const operations = mount({ status: 'signed-out', attempt: null })
  cleanup()
  const { AccountMenu } = await import('../src/client/AccountMenu.tsx')
  const links = { usageUrl: 'http://localhost:8081/usage', topUpUrl: 'http://localhost:8081/top_up' }
  let snapshot: AccountSnapshot = { view: { status: 'signed-out', attempt: null, links }, details: undefined, avatar: undefined, failed: false }
  const showLogin = vi.fn((visible: boolean) => { snapshot = { ...snapshot, loginVisible: visible } })
  const view = render(<AccountMenu {...({} as GlobalStandardProps)} {...operations} settingsOpen={false} showLogin={showLogin}
    useAccount={selector => selector(snapshot)} useTheme={selector => selector(operations.hooks.theme.getSnapshot())}
    wide openOnboarding={() => {}} openSettings={() => {}}
    t={key => key in en ? en[key as AccountKey] : key} />)
  fireEvent.click(screen.getByRole('button', { name: en.menu }))
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: en.signIn })) })
  expect(showLogin).toHaveBeenCalledExactlyOnceWith(true)
  expect(screen.queryByRole('alert')).toBeNull()
  snapshot = { ...snapshot, loginFailed: true }
  view.rerender(<AccountMenu {...({} as GlobalStandardProps)} {...operations} settingsOpen={false} showLogin={showLogin}
    useAccount={selector => selector(snapshot)} useTheme={selector => selector(operations.hooks.theme.getSnapshot())}
    wide openOnboarding={() => {}} openSettings={() => {}}
    t={key => key in en ? en[key as AccountKey] : key} />)
  expect(screen.getByRole('dialog').textContent).toContain(en.failed)
  expect(screen.queryByRole('alert')).toBeNull()
  // The dialog is the only place that reports the failure, so its copy appears once.
  expect(document.body.textContent.split(en.failed)).toHaveLength(2)
  await expect(`${document.body.textContent}\n`).toMatchFileSnapshot('./expected/login-failed-en.txt')
})

it('keeps the work view open until the user chooses to reauthenticate', async () => {
  const operations = operationsOf({ status: 'credential-stored', attempt: null })
  let snapshot = operations.hooks.account.getSnapshot()
  const showLogin = vi.fn()
  const form = { ...operations, showLogin }
  const view = render(await accountMenu(form, () => snapshot, false))
  snapshot = { ...snapshot, view: operationsOf({ status: 'signed-out', expired: true, attempt: null }).hooks.account.getSnapshot().view }
  view.rerender(await accountMenu(form, () => snapshot, false))
  expect(showLogin).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
  snapshot = { ...snapshot, loginVisible: true }
  view.rerender(await accountMenu(form, () => snapshot, false))
  const dialog = screen.getByRole('dialog', { name: en.reauthTitle })
  expect(dialog.textContent).toContain(en.sessionExpiredDescription)
  fireEvent.click(within(dialog).getByRole('button', { name: en.later }))
  expect(showLogin).toHaveBeenCalledExactlyOnceWith(false)
})

it('keeps a sign-in action visible until the expired account state changes', () => {
  const operations = operationsOf({ status: 'signed-out', attempt: null, expired: true })
  let snapshot = operations.hooks.account.getSnapshot()
  const messages: Readonly<Partial<Record<string, string>>> = en
  const notice = () => <AccountExpiryNotice showLogin={operations.showLogin}
    useAccount={selector => selector(snapshot)} t={key => messages[key] ?? key} />
  const view = render(notice())
  const status = screen.getByRole('status')
  expect(status.textContent).toContain(en.sessionExpired)
  fireEvent.click(within(status).getByRole('button', { name: en.reauthTitle }))
  expect(operations.showLogin).toHaveBeenCalledWith(true)
  expect(screen.getByRole('status')).toBe(status)
  snapshot = { ...snapshot, view: operationsOf({ status: 'credential-stored', attempt: null }).hooks.account.getSnapshot().view }
  view.rerender(notice())
  expect(screen.queryByRole('status')).toBeNull()
})

it('keeps the confirmation dialog open after a failed sign-out', async () => {
  const operations = mount({ status: 'credential-stored', attempt: null })
  cleanup()
  const { AccountMenu } = await import('../src/client/AccountMenu.tsx')
  const signOut = vi.fn((): Promise<void> => Promise.reject(new Error('account sign-out failed')))
  render(<AccountMenu {...({} as GlobalStandardProps)} {...operations} settingsOpen={false}
    signOut={signOut}
    useAccount={selector => selector(operations.hooks.account.getSnapshot())}
    useTheme={selector => selector(operations.hooks.theme.getSnapshot())} wide
    openOnboarding={() => {}} openSettings={() => {}} t={key => key in en ? en[key as AccountKey] : key} />)
  fireEvent.click(screen.getByRole('button', { name: en.menu }))
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: en.signOut })) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.signOut })) })
  // The confirmation dialog owns the failure; the launcher renders no error of its own.
  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByRole('alert').textContent).toBe(en.failed)
})

it.each([en, zh])('renders Platform profile and recharge wallet balances', async (copy) => {
  pinSnapshotDate()
  mount({ status: 'credential-stored', attempt: null }, copy, {
    profile: { status: 'ready', value: { id: null, name: 'Harness Mock (TEST ONLY)', contact: '138****0000' } },
    balance: { status: 'ready', bonusWallets: [], value: [{ currency: 'CNY', balance: '1234.56000000' }, { currency: 'USD', balance: '0.00000100' }] },
  })
  expect(screen.getByText('Harness Mock (TEST ONLY)')).toBeTruthy()
  expect(screen.getByText('138****0000')).toBeTruthy()
  const wallet = screen.getByRole('region', { name: copy.walletTitle })
  expect(wallet.textContent).toContain(copy.balance)
  expect(wallet.textContent).toContain('¥1,234.56')
  expect(wallet.textContent).toContain('<$0.01')
  expect(screen.getByText(copy.usageHeatTitle)).toBeTruthy()
  await expect(`${screen.getByRole('region', { name: copy.nav }).textContent}\n`).toMatchFileSnapshot(`./expected/details-${copy === en ? 'en' : 'zh'}.txt`)
})

it.each([en, zh])('shows the signed-out settings prompt without balance or Platform links', async (copy) => {
  mount({ status: 'signed-out', attempt: null }, copy)
  expect(screen.getByText(copy.settingsSignedOutTitle)).toBeTruthy()
  expect(screen.getByText(copy.settingsSignedOutDescription)).toBeTruthy()
  expect(screen.queryByText(copy.balance)).toBeNull()
  expect(screen.queryByRole('link')).toBeNull()
  await expect(`${screen.getByRole('region').textContent}\n`)
    .toMatchFileSnapshot(`./expected/account-signed-out-${copy === en ? 'en' : 'zh'}.txt`)
})


it('shows the profile while the balance is still loading', async () => {
  pinSnapshotDate()
  mount({ status: 'credential-stored', attempt: null }, en, {
    profile: { status: 'ready', value: { id: null, name: 'Ready User', contact: '138****0000' } },
  })
  expect(screen.getByText('Ready User')).toBeTruthy()
  expect(screen.queryByText(en.balance)).toBeNull()
  expect(screen.getByText(en.usageHeatTitle)).toBeTruthy()
  await expect(`${screen.getByRole('region').textContent}\n`).toMatchFileSnapshot('./expected/profile-before-balance.txt')
})

it.each([en, zh])('shows live model sign-in guidance without replaying it after remount', async (copy) => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const operations = operationsOf({ status: 'signed-out', attempt: null })
  let listener: (() => void) | undefined
  const unsubscribe = vi.fn(() => { listener = undefined })
  operations.subscribeModelSignInRequired = (next) => { listener = next; return unsubscribe }
  const { AccountMenu } = await import('../src/client/AccountMenu.tsx')
  const element = <AccountMenu {...({} as GlobalStandardProps)} {...operations}
    settingsOpen={false}
    useAccount={selector => selector(operations.hooks.account.getSnapshot())}
    useTheme={selector => selector(operations.hooks.theme.getSnapshot())} wide openOnboarding={() => {}} openSettings={() => {}}
    t={key => key in copy ? copy[key as AccountKey] : key} />
  const view = render(element)
  expect(screen.queryByRole('alert')).toBeNull()
  act(() => { listener?.() })
  expect(screen.getByRole('alert').textContent).toBe(copy.modelSignInRequired)
  act(() => { listener?.() })
  expect(screen.getAllByRole('alert')).toHaveLength(1)
  await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
  expect(screen.queryByRole('alert')).toBeNull()
  act(() => { listener?.() })
  expect(screen.getByRole('alert').textContent).toBe(copy.modelSignInRequired)
  view.unmount()
  expect(unsubscribe).toHaveBeenCalledOnce()
  render(element)
  expect(screen.queryByRole('alert')).toBeNull()
})

it.each(['desktopOnboardingVisible', 'onboarding'] as const)('defers bonus display and acknowledgement until %s ends', async (field) => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const operations = operationsOf({ status: 'credential-stored', attempt: null })
  const notice = { orderId: 'order-onboarding' as BonusNotice['orderId'], message: 'Awarded 5.00', expiresAt: '2099-01-01T00:00:00Z' }
  let snapshot: AccountSnapshot = { ...operations.hooks.account.getSnapshot(), notices: [notice], [field]: true }
  const view = render(await accountMenu(operations, () => snapshot, false))
  expect(screen.queryByText(notice.message)).toBeNull()
  expect(operations.bonusNoticeShown).not.toHaveBeenCalled()
  view.unmount()
  expect(operations.bonusNoticeShown).not.toHaveBeenCalled()
  const reopened = render(await accountMenu(operations, () => snapshot, false))
  expect(screen.queryByText(notice.message)).toBeNull()
  snapshot = { ...snapshot, [field]: false }
  reopened.rerender(await accountMenu(operations, () => snapshot, false))
  await vi.waitFor(() => { expect(operations.bonusNoticeShown).toHaveBeenCalledExactlyOnceWith(notice.orderId) })
  expect(screen.getByText(notice.message)).toBeTruthy()
})

it('shows the signed-in contact and handle in the unified account card without a duplicate session row', () => {
  mount({ status: 'credential-stored', attempt: null }, en, {
    profile: { status: 'ready', value: { id: null, name: 'Chika Komari', contact: 'chika@acme.dev', handle: 'chika', providers: ['github'] } },
  }, undefined, undefined, undefined, true)
  expect(screen.getByText('@chika')).toBeTruthy()
  expect(screen.getByText('chika@acme.dev')).toBeTruthy()
  expect(screen.getByText(en.providerNameGitHub)).toBeTruthy()
  expect(screen.queryByText(en.sessionRowTitle)).toBeNull()
  expect(screen.queryByText(en.signOutRowDescription)).toBeNull()
})

const usageProfile: AccountDetails['profile'] = { status: 'ready', value: { id: null, name: 'Usage User', contact: '138****0000' } }
const balances: (AccountDetails['balance'])[] = [
  { status: 'ready', bonusWallets: [], value: [] }, { status: 'failed' }, { status: 'not-provided' },
]

it.each(balances)('links to the hosted usage page with a $status balance', (balance) => {
  mount({ status: 'credential-stored', attempt: null }, en, { profile: usageProfile, balance })
  const link = screen.getByRole('link', { name: en.usage })
  expect(link.getAttribute('href')).toBe('http://localhost:8081/usage')
  expect(link.getAttribute('target')).toBe('_blank')
  expect(link.getAttribute('rel')).toBe('noreferrer')
})

it('offers no usage link when the account has no hosted usage page', () => {
  const operations = operationsOf({ status: 'credential-stored', attempt: null }, { profile: usageProfile, balance: { status: 'failed' } })
  const snapshot = operations.hooks.account.getSnapshot()
  const view = snapshot.view === undefined ? undefined : { ...snapshot.view, links: { usageUrl: '', topUpUrl: '' } }
  render(<AccountSection {...{} as GlobalStandardProps} {...operations}
    useAccount={selector => selector({ ...snapshot, view })} useTheme={selector => selector(themeOf('light'))}
    close={() => {}} t={key => key in en ? en[key as AccountKey] : key} />)
  expect(screen.queryByRole('link', { name: en.usage })).toBeNull()
})

it('opens the usage page in the native Platform view where the Desktop provides one', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const bridge = {
    open: vi.fn(async () => undefined), setBounds: vi.fn(async () => undefined), close: vi.fn(async () => undefined),
  }
  mount({ status: 'credential-stored', attempt: null }, en, { balance: { status: 'ready', value: [], bonusWallets: [] } }, bridge)
  expect(screen.queryByRole('link', { name: en.usage })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en.usage }))
  await vi.waitFor(() => { expect(bridge.open).toHaveBeenCalledExactlyOnceWith('usage', expect.any(Object)) })
})

it('renders only one clean signed-out card without stacking a duplicate Space member card', () => {
  const operations = operationsOf({ status: 'signed-out', attempt: null })
  const snapshot = operations.hooks.account.getSnapshot()
  render(<AccountSection {...{} as GlobalStandardProps} {...operations}
    useAccount={selector => selector({
      ...snapshot,
      spaceProfile: { name: 'Guest Reader', email: 'guest@acme.dev', verified: false, role: 'guest' },
    })}
    useTheme={selector => selector(themeOf('light'))}
    close={() => {}}
    t={key => key in en ? en[key as AccountKey] : key} />)
  expect(screen.getByText(en.settingsSignedOutTitle)).toBeTruthy()
  expect(screen.queryByText(en.roleGuest)).toBeNull()
  expect(screen.queryByText(en.verified)).toBeNull()
})
