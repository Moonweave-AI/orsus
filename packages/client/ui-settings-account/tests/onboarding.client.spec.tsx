// @vitest-environment jsdom
/** The credential onboarding step owns login until dismissal or completion. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GlobalStandardProps } from '@moonweaveai/orsus-client-ui-slots'
import type { ThemeSnapshot } from '@moonweaveai/orsus-client-ui-theme/client'
import { AccountOnboarding } from '../src/client/AccountOnboarding.tsx'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import { allowAllAccess, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const theme: ThemeSnapshot = {
  preference: 'light', fontSizes: { text: 14, code: 11, terminal: 13 }, fontFamilies: { text: '', code: '', terminal: '' },
  active: { id: 'light', colorScheme: 'light', tokens: {} }, themes: [], revision: 0,
}

it('claims onboarding while loading, offers API key fallback, and completes after login', () => {
  let account: AccountSnapshot = { view: undefined, details: undefined, avatar: undefined, failed: false }
  const unused = (): never => { throw new Error('AccountOnboarding does not consume global hooks') }
  const globals: GlobalStandardProps = {
    usePanelInfo: unused, useSessions: unused, useSessionStatus: unused,
    useSessionRetainInfo: unused, useResource: unused, useWorkspaces: unused,
    ...allowAllAccess,
  }
  const props = {
    ...globals,
    clearLoginFailure: () => { account = { ...account, loginFailed: false } },
    hasRunningAccountTasks: vi.fn(async () => false),
    complete: vi.fn(), useApiKey: vi.fn(), setOnboarding: vi.fn(), showLogin: vi.fn(), openStart: vi.fn(),
    useAccount: <T,>(select: (snapshot: AccountSnapshot) => T) => select(account),
    useTheme: <T,>(select: (snapshot: ThemeSnapshot) => T) => select(theme),
    start: vi.fn(async () => {}), cancel: vi.fn(async () => {}), signOut: vi.fn(async () => {}),
    registerAccount: vi.fn(async () => {}), signInWithPassword: vi.fn(async () => {}), startOAuth: vi.fn(async () => {}),
    recovery: { requestPasswordReset: vi.fn(async () => 60), resetPassword: vi.fn(async () => undefined) },
    loadUsage: vi.fn(async () => ({ points: [], calls: [], messages: [] })),
    contactUs: vi.fn(), t: makeTranslate(en),
    refreshAccount: vi.fn(async () => {}), bonusNoticeShown: vi.fn(), bonusNoticeDismissed: vi.fn(),
    avatarFailed: vi.fn(),
  }
  const view = render(<AccountOnboarding {...props} />)
  expect(props.setOnboarding).toHaveBeenCalledExactlyOnceWith(true)
  expect(screen.queryByRole('dialog')).toBeNull()
  account = { ...account, view: { status: 'signed-out', attempt: null, links: { usageUrl: '', topUpUrl: '' } } }
  view.rerender(<AccountOnboarding {...props} />)
  fireEvent.click(screen.getByRole('button', { name: en.addApiKey }))
  expect(props.showLogin).toHaveBeenLastCalledWith(false)
  expect(props.useApiKey).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: en.close }))
  expect(props.complete).toHaveBeenCalledOnce()
  account = { ...account, view: { ...account.view!, status: 'credential-stored' } }
  view.rerender(<AccountOnboarding {...props} />)
  expect(props.complete).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('dialog')).toBeNull()
  view.unmount()
  expect(props.setOnboarding).toHaveBeenLastCalledWith(false)
})
