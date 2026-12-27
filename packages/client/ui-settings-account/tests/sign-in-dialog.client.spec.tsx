// @vitest-environment jsdom
/** Login choices, timeout recovery, and manual cancellation. */
import { cleanup, fireEvent, render, screen, act } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AccountView, SignInAttemptId } from '@moonweaveai/orsus-account/types'
import { SignInDialog, pickAccountOAuthProps } from '../src/client/SignInDialog.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(cleanup)
const id = 'login-attempt' as SignInAttemptId
function dialogProps(attempt: AccountView['attempt'], copy: typeof en | typeof zh = en, colorScheme: 'light' | 'dark' = 'dark') {
  const cancel = vi.fn(async () => {})
  const close = vi.fn()
  const useApiKey = vi.fn()
  const clearLoginFailure = vi.fn()
  const registerAccount = vi.fn(async () => {})
  const signInWithPassword = vi.fn(async () => {})
  const startOAuth = vi.fn(async () => {})
  const recovery = {
    requestPasswordReset: vi.fn(async (_email: string) => 60),
    resetPassword: vi.fn(async (_token: string, _password: string) => undefined),
  }
  return { cancel, close, useApiKey, clearLoginFailure, registerAccount, signInWithPassword, startOAuth, colorScheme, recovery,
    t: (key: keyof typeof en) => copy[key],
    account: { view: { status: 'signed-out' as const, attempt, links: { usageUrl: 'https://platform.deepseek.com/usage', topUpUrl: 'https://platform.deepseek.com/top_up' } } as AccountView, details: undefined, avatar: undefined, failed: false } }
}
function mount(attempt: AccountView['attempt'], copy: typeof en | typeof zh = en, colorScheme: 'light' | 'dark' = 'dark') {
  const props = dialogProps(attempt, copy, colorScheme)
  render(<SignInDialog {...props} />)
  return props
}
it.each([en, zh])('offers sign in or the existing API key editor', async (copy) => {
  const props = mount(null, copy)
  await expect(`${screen.getByRole('dialog').textContent}\n`).toMatchFileSnapshot(`./expected/login-${copy === en ? 'en' : 'zh'}.txt`)
  fireEvent.click(screen.getByRole('button', { name: copy.addApiKey }))
  expect(props.useApiKey).toHaveBeenCalledOnce()
})
it.each([en, zh])('requires a user action after timeout', async (copy) => {
  const props = mount({ id, phase: 'expired', errorCode: 'expired' }, copy)
  await expect(`${screen.getByRole('dialog').textContent}\n`).toMatchFileSnapshot(`./expected/login-timeout-${copy === en ? 'en' : 'zh'}.txt`)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.retry })) })
  expect(props.clearLoginFailure).toHaveBeenCalledOnce()
  expect(props.cancel).toHaveBeenCalledExactlyOnceWith(id)
  expect(screen.getByLabelText(copy.email)).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: copy.timeoutTitle })).toBeNull()
})
it.each([en, zh])('shows waiting actions and cancels before dismissing', async (copy) => {
  const props = mount({ id, phase: 'waiting-browser', authorizeUrl: 'https://platform.deepseek.com/dsh/authorize?state=example' }, copy)
  expect(screen.getByRole('button', { name: copy.waiting }).hasAttribute('disabled')).toBe(true)
  await expect(`${screen.getByRole('dialog').textContent}\n`).toMatchFileSnapshot(`./expected/login-waiting-${copy === en ? 'en' : 'zh'}.txt`)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.cancel })) })
  expect(props.cancel).toHaveBeenCalledExactlyOnceWith(id)
  expect(props.close).toHaveBeenCalledOnce()
})
it('keeps an admitted credential commit open on Escape and close', () => {
  const props = mount({ id, phase: 'committing' })
  fireEvent.keyDown(document, { key: 'Escape' })
  fireEvent.click(screen.getByRole('button', { name: en.close }))
  expect(props.close).not.toHaveBeenCalled()
  expect(props.cancel).not.toHaveBeenCalled()
})

it.each([en, zh])('restores the copy label two seconds after the latest successful copy', async (copy) => {
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  const writeText = vi.fn(async () => {})
  vi.useFakeTimers()
  try {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const authorizeUrl = 'https://platform.deepseek.com/dsh/authorize?state=example'
    mount({ id, phase: 'waiting-browser', authorizeUrl }, copy)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.copyLink })) })
    expect(writeText).toHaveBeenLastCalledWith('https://platform.deepseek.com/dsh/authorize?state=example&theme=dark')
    act(() => { vi.advanceTimersByTime(1000) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.copiedLink })) })
    expect(writeText).toHaveBeenCalledTimes(2)
    act(() => { vi.advanceTimersByTime(1999) })
    expect(screen.getByRole('button', { name: copy.copiedLink })).toBeTruthy()
    act(() => { vi.advanceTimersByTime(1) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.copyLink })) })
    expect(writeText).toHaveBeenCalledTimes(3)
  } finally {
    cleanup()
    vi.useRealTimers()
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
    else Reflect.deleteProperty(navigator, 'clipboard')
  }
})

it('copies the authorization link with the palette of the current render', async () => {
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  const writeText = vi.fn(async () => {})
  try {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const attempt = { id, phase: 'waiting-browser' as const, authorizeUrl: 'https://platform.deepseek.com/dsh/authorize?state=example' }
    const props = dialogProps(attempt, en, 'dark')
    const view = render(<SignInDialog {...props} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.copyLink })) })
    expect(writeText).toHaveBeenLastCalledWith('https://platform.deepseek.com/dsh/authorize?state=example&theme=dark')
    view.rerender(<SignInDialog {...props} colorScheme="light" />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.copiedLink })) })
    expect(writeText).toHaveBeenLastCalledWith('https://platform.deepseek.com/dsh/authorize?state=example&theme=light')
  } finally {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
    else Reflect.deleteProperty(navigator, 'clipboard')
  }
})

it.each([en, zh])('shows a temporary copy failure without interrupting sign-in', async (copy) => {
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  vi.useFakeTimers()
  try {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: vi.fn(async () => { throw new Error('Clipboard denied') }),
    } })
    const props = mount({ id, phase: 'waiting-browser', authorizeUrl: 'https://platform.deepseek.com/dsh/authorize?state=example' }, copy)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.copyLink })) })
    expect(screen.getByRole('dialog', { name: copy.browserTitle })).toBeTruthy()
    expect(screen.getByRole('button', { name: copy.copyFailed })).toBeTruthy()
    await expect(`${screen.getByRole('dialog').textContent}\n`).toMatchFileSnapshot(`./expected/login-copy-failed-${copy === en ? 'en' : 'zh'}.txt`)
    act(() => { vi.advanceTimersByTime(1000) })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.copyFailed })) })
    act(() => { vi.advanceTimersByTime(1999) })
    expect(screen.getByRole('button', { name: copy.copyFailed })).toBeTruthy()
    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.getByRole('button', { name: copy.copyLink })).toBeTruthy()
    expect(props.cancel).not.toHaveBeenCalled()
  } finally {
    cleanup()
    vi.useRealTimers()
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
    else Reflect.deleteProperty(navigator, 'clipboard')
  }
})

it.each([en, zh])('shows an error during an active attempt and waits for cancellation before retrying', async (copy) => {
  const props = mount({ id, phase: 'waiting-browser' }, copy)
  cleanup()
  props.account.failed = true
  render(<SignInDialog {...props} />)
  expect(screen.getByRole('dialog', { name: copy.failureTitle })).toBeTruthy()
  expect(screen.queryByRole('button', { name: copy.waiting })).toBeNull()
  await expect(`${screen.getByRole('dialog').textContent}\n`).toMatchFileSnapshot(`./expected/login-active-error-${copy === en ? 'en' : 'zh'}.txt`)
  const cancelled = Promise.withResolvers<undefined>()
  props.cancel.mockReturnValueOnce(cancelled.promise)
  fireEvent.click(screen.getByRole('button', { name: copy.retry }))
  expect(props.cancel).toHaveBeenCalledExactlyOnceWith(id)
  expect(props.clearLoginFailure).toHaveBeenCalledOnce()
  expect(screen.getByRole('button', { name: copy.retry }).hasAttribute('disabled')).toBe(true)
  await act(async () => { cancelled.resolve(undefined); await cancelled.promise })
  expect(screen.getByRole('button', { name: copy.retry }).hasAttribute('disabled')).toBe(false)
})

it('does not start another attempt when cancellation fails', async () => {
  const props = mount({ id, phase: 'waiting-browser' })
  cleanup()
  props.account.failed = true
  props.cancel.mockRejectedValueOnce(new Error('cancel unavailable'))
  render(<SignInDialog {...props} />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.retry })) })
  expect(screen.getByRole('dialog', { name: en.failureTitle })).toBeTruthy()
  expect(screen.getByRole('button', { name: en.retry }).hasAttribute('disabled')).toBe(false)
})

it('dismisses an idle dialog and closes after the account becomes signed in', () => {
  const props = mount(null)
  fireEvent.keyDown(document, { key: 'Enter' })
  expect(props.close).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: en.close }))
  expect(props.close).toHaveBeenCalledOnce()
  cleanup()
  render(<SignInDialog {...props} account={{ ...props.account, view: { ...props.account.view, status: 'credential-stored' } }} />)
  expect(props.close).toHaveBeenCalledTimes(2)
})

it('keeps an outstanding start open until the request settles', async () => {
  const props = mount(null)
  cleanup()
  const pending = Promise.withResolvers<undefined>()
  props.signInWithPassword.mockReturnValueOnce(pending.promise)
  render(<SignInDialog {...props} />)
  fireEvent.change(screen.getByLabelText(en.email), { target: { value: 'person@example.com' } })
  fireEvent.change(screen.getByLabelText(en.password), { target: { value: 'correct-horse' } })
  fireEvent.click(screen.getByRole('button', { name: en.signIn }))
  fireEvent.click(screen.getByRole('button', { name: en.close }))
  expect(props.close).not.toHaveBeenCalled()
  await act(async () => { pending.resolve(undefined); await pending.promise })
  expect(screen.getByRole('button', { name: en.signIn }).hasAttribute('disabled')).toBe(false)
})

// Workspace login remains outside native welcome analytics even if a caller forwards a sender.
it('does not report workspace login views or login choices', async () => {
  const track = vi.fn()
  const props = { ...dialogProps(null), track }
  const view = render(<SignInDialog {...props} />)
  view.rerender(<SignInDialog {...props} colorScheme="light" />)
  fireEvent.change(screen.getByLabelText(en.email), { target: { value: 'person@example.com' } })
  fireEvent.change(screen.getByLabelText(en.password), { target: { value: 'correct-horse' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.signIn })) })
  expect(props.signInWithPassword).toHaveBeenCalledOnce()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.addApiKey })) })
  expect(props.useApiKey).toHaveBeenCalledOnce()
  expect(track).not.toHaveBeenCalled()
})

it.each([en, zh])('shows network advice only when the login request received no response', async (copy) => {
  const props = mount({ id, phase: 'failed', errorCode: 'no-response' }, copy)
  await expect(`${screen.getByRole('dialog').textContent}\n`).toMatchFileSnapshot(`./expected/login-no-response-${copy === en ? 'en' : 'zh'}.txt`)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.retry })) })
  expect(props.clearLoginFailure).toHaveBeenCalledOnce()
  expect(props.cancel).toHaveBeenCalledExactlyOnceWith(id)
})

it.each(['network', 'protocol', 'storage'] as const)('keeps generic copy for %s failures', (errorCode) => {
  mount({ id, phase: 'failed', errorCode })
  expect(screen.getByText(en.failed)).toBeTruthy()
  expect(screen.queryByText(en.noResponse)).toBeNull()
})

it('switches to registration, then starts a provider sign-in', async () => {
  const props = mount(null)
  expect(screen.getByRole('button', { name: en.google }).querySelector('svg')).not.toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en.needAccountAction }))
  expect(screen.getByText(en.confirmPassword)).toBeTruthy()
  expect(screen.getByRole('button', { name: en.haveAccountAction })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.register }))
  expect(screen.getByRole('alert').textContent).toBe(en.emailInvalid)
  fireEvent.change(screen.getByLabelText(en.email), { target: { value: 'person@example.com' } })
  fireEvent.change(screen.getByLabelText(en.password), { target: { value: 'short' } })
  fireEvent.click(screen.getByRole('button', { name: en.register }))
  expect(screen.getByRole('alert').textContent).toBe(en.passwordShort)
  fireEvent.change(screen.getByLabelText(en.password), { target: { value: 'correct-horse' } })
  fireEvent.change(screen.getByLabelText(en.confirmPassword), { target: { value: 'other-horse' } })
  fireEvent.click(screen.getByRole('button', { name: en.register }))
  expect(screen.getByRole('alert').textContent).toBe(en.passwordMismatch)
  fireEvent.change(screen.getByLabelText(en.confirmPassword), { target: { value: 'correct-horse' } })
  await act(async () => { fireEvent.submit(document.querySelector('form')!) })
  expect(props.registerAccount).toHaveBeenCalledExactlyOnceWith('person@example.com', 'correct-horse')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.github })) })
  expect(props.startOAuth).toHaveBeenCalledExactlyOnceWith('github', 'register')
  fireEvent.click(screen.getByRole('button', { name: en.haveAccountAction }))
  expect(screen.queryByText(en.confirmPassword)).toBeNull()
})

it('returns to the email form after a failed attempt', async () => {
  const props = dialogProps({ id, phase: 'failed', errorCode: 'no-response' })
  const view = render(<SignInDialog {...props} />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.retry })) })
  expect(props.cancel).toHaveBeenCalledExactlyOnceWith(id)
  expect(props.clearLoginFailure).toHaveBeenCalledOnce()
  expect(screen.getByLabelText(en.email)).toBeTruthy()
  expect(screen.queryByText(en.noResponse)).toBeNull()
  view.rerender(<SignInDialog {...props} account={{ ...props.account, loginFailed: false }} />)
  expect(screen.getByLabelText(en.email)).toBeTruthy()
})

it('waits for confirmed recovery steps and rejects a wrong code without leaving the form', async () => {
  const props = mount(null)
  props.recovery.requestPasswordReset.mockRejectedValueOnce(new Error('unavailable'))
  props.recovery.resetPassword.mockRejectedValueOnce(new Error('invalid code'))
  fireEvent.click(screen.getByRole('button', { name: en.forgotPassword }))
  fireEvent.change(screen.getByLabelText(en.email), { target: { value: 'member@example.com' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.resetSend })) })
  expect(screen.getByRole('alert').textContent).toBe(en.resetRequestFailed)
  expect(screen.queryByLabelText(en.resetCode)).toBeNull()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.resetSend })) })
  expect(props.recovery.requestPasswordReset).toHaveBeenLastCalledWith('member@example.com')
  expect(screen.getByRole('button', { name: 'Resend in 60s' }).hasAttribute('disabled')).toBe(true)
  fireEvent.change(screen.getByLabelText(en.resetCode), { target: { value: 'code-test-1' } })
  expect(screen.getByRole('meter', { name: en.resetStrength }).getAttribute('value')).toBe('0')
  fireEvent.change(screen.getByLabelText(en.resetNewPassword), { target: { value: 'new-password' } })
  expect(screen.getByRole('meter', { name: en.resetStrength }).getAttribute('value')).toBe('2')
  fireEvent.change(screen.getByLabelText(en.confirmPassword), { target: { value: 'new-password' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.resetSave })) })
  expect(screen.getByRole('alert').textContent).toBe(en.resetFailed)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.resetSave })) })
  expect(props.recovery.resetPassword).toHaveBeenLastCalledWith('code-test-1', 'new-password')
  expect(screen.getByRole('status').textContent).toBe(en.resetSuccess)
})

it('counts the resend cooldown down each second and re-enables resending when it ends', async () => {
  vi.useFakeTimers()
  try {
    const props = mount(null)
    props.recovery.requestPasswordReset.mockResolvedValueOnce(3)
    fireEvent.click(screen.getByRole('button', { name: en.forgotPassword }))
    fireEvent.change(screen.getByLabelText(en.email), { target: { value: 'member@example.com' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.resetSend })) })
    expect(screen.getByRole('button', { name: 'Resend in 3s' }).hasAttribute('disabled')).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(screen.getByRole('button', { name: 'Resend in 2s' }).hasAttribute('disabled')).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(screen.getByRole('button', { name: 'Resend in 1s' }).hasAttribute('disabled')).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(screen.getByRole('button', { name: en.resetResend }).hasAttribute('disabled')).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

it('shows OAuth setup and verified token panel when a provider is unconfigured and displays device code', async () => {
  const configureOAuthProvider = vi.fn(async () => {})
  const configureAndStartOAuth = vi.fn(async () => {})
  const signInWithVerifiedToken = vi.fn(async () => {})
  const startDeviceFlow = vi.fn(async () => {})
  const props = dialogProps(null, en, 'dark')
  props.account = {
    ...props.account,
    view: {
      ...props.account.view,
      providers: {
        google: { mode: 'unconfigured', configured: false },
        github: { mode: 'unconfigured', configured: false, supportsDeviceFlow: true },
        apple: { mode: 'unconfigured', configured: false },
      },
    },
  }
  const view = render(<SignInDialog {...props} configureOAuthProvider={configureOAuthProvider}
    configureAndStartOAuth={configureAndStartOAuth}
    signInWithVerifiedToken={signInWithVerifiedToken} startDeviceFlow={startDeviceFlow} />)
  expect(screen.queryByRole('button', { name: en.apple })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en.github }))
  expect(props.startOAuth).not.toHaveBeenCalled()
  expect(screen.getByText(en.oauthSetupTitle.replace('{provider}', 'GitHub'))).toBeTruthy()
  fireEvent.change(screen.getByLabelText(en.oauthClientIdLabel), { target: { value: 'gh-client-123' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.oauthSaveAndSignIn.replace('{provider}', 'GitHub') })) })
  expect(configureAndStartOAuth).toHaveBeenCalledExactlyOnceWith({ provider: 'github', clientId: 'gh-client-123' }, 'login')

  fireEvent.click(screen.getByRole('button', { name: en.customOAuthOrToken }))
  fireEvent.change(screen.getByLabelText(en.oauthTokenLabel), { target: { value: 'ghp_live_token' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.oauthVerifyTokenAction })) })
  expect(signInWithVerifiedToken).toHaveBeenCalledExactlyOnceWith('github', 'ghp_live_token')

  // Device code UI renders the user code and verification link cleanly.
  view.rerender(<SignInDialog {...props} account={{
    ...props.account,
    view: {
      ...props.account.view,
      attempt: {
        id,
        phase: 'waiting-browser',
        provider: 'github',
        authorizeUrl: 'https://github.com/login/device',
        deviceCode: { userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device', expiresAt: Date.now() + 600_000 },
      },
    },
  }} />)
  expect(screen.getByText('ABCD-1234')).toBeTruthy()
  expect(screen.getByRole('link', { name: en.deviceFlowOpenPage }).getAttribute('href')).toBe('https://github.com/login/device')
})

it('opens OAuth setup instead of hijacking into browser start when an unconfigured provider is clicked', async () => {
  const start = vi.fn(async () => {})
  const configureOAuthProvider = vi.fn(async () => {})
  const props = dialogProps(null, en, 'dark')
  props.account = {
    ...props.account,
    view: {
      ...props.account.view,
      providers: {
        google: { mode: 'unconfigured', configured: false },
        github: { mode: 'oauth-pkce', configured: true, supportsDeviceFlow: true },
        apple: { mode: 'oauth-pkce', configured: true },
      },
    },
  }
  const view = render(<SignInDialog {...props} start={start} configureOAuthProvider={configureOAuthProvider} />)
  expect(screen.getByRole('button', { name: en.apple })).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.continueInBrowser })) })
  expect(start).toHaveBeenCalledTimes(1)
  // Clicking configured GitHub starts real OAuth directly
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.github })) })
  expect(props.startOAuth).toHaveBeenCalledExactlyOnceWith('github', 'login')
  expect(start).toHaveBeenCalledTimes(1)
  // Clicking unconfigured Google NEVER hijacks into start(); opens inline OAuth setup panel instead
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.google })) })
  expect(start).toHaveBeenCalledTimes(1)
  expect(screen.getByText(en.oauthSetupTitle.replace('{provider}', 'Google'))).toBeTruthy()
  view.rerender(<SignInDialog {...props} start={start} configureOAuthProvider={configureOAuthProvider} account={{
    ...props.account,
    view: {
      ...props.account.view,
      attempt: { id, phase: 'waiting-browser', authorizeUrl: 'https://platform.deepseek.com/dsh/authorize?authorize_id=abc' },
    },
  }} />)
  expect(screen.getByRole('link', { name: en.open }).getAttribute('href')).toBe('https://platform.deepseek.com/dsh/authorize?authorize_id=abc&theme=dark')
})

it('does not append theme query parameter to external Google or GitHub OAuth URLs', async () => {
  const { authorizeUrlWithTheme } = await import('../src/client/authorize-url.ts')
  expect(authorizeUrlWithTheme('https://accounts.google.com/o/oauth2/v2/auth?client_id=abc', 'dark', 'https://platform.deepseek.com/usage'))
    .toBe('https://accounts.google.com/o/oauth2/v2/auth?client_id=abc')
  expect(authorizeUrlWithTheme('https://github.com/login/oauth/authorize?client_id=abc', 'light', 'https://platform.deepseek.com/usage'))
    .toBe('https://github.com/login/oauth/authorize?client_id=abc')
  expect(authorizeUrlWithTheme('https://platform.deepseek.com/dsh/authorize?state=1', 'dark', 'https://platform.deepseek.com/usage'))
    .toBe('https://platform.deepseek.com/dsh/authorize?state=1&theme=dark')
  expect(authorizeUrlWithTheme('http://127.0.0.1:4321/auth/authorize?state=1&code_challenge=abc', 'dark', ''))
    .toBe('http://127.0.0.1:4321/auth/authorize?state=1&code_challenge=abc&theme=dark')
  expect(authorizeUrlWithTheme('http://localhost:4321/auth/authorize?state=1', 'light'))
    .toBe('http://localhost:4321/auth/authorize?state=1&theme=light')
  expect(authorizeUrlWithTheme('http://127.0.0.1:4321/other?state=1', 'dark', ''))
    .toBe('http://127.0.0.1:4321/other?state=1')
})

it('keeps only the OAuth callbacks that are defined', () => {
  const startOAuth = vi.fn(async () => {})
  const configureOAuthProvider = vi.fn(async () => {})
  const configureAndStartOAuth = vi.fn(async () => {})
  const signInWithVerifiedToken = vi.fn(async () => {})
  const startDeviceFlow = vi.fn(async () => {})
  expect(pickAccountOAuthProps({ startOAuth })).toEqual({ startOAuth })
  expect(pickAccountOAuthProps({ startOAuth, configureOAuthProvider, configureAndStartOAuth, signInWithVerifiedToken, startDeviceFlow }))
    .toEqual({ startOAuth, configureOAuthProvider, configureAndStartOAuth, signInWithVerifiedToken, startDeviceFlow })
})

it('re-shows password recovery validation errors after dismissing the error bar', async () => {
  mount(null)
  fireEvent.click(screen.getByRole('button', { name: en.forgotPassword }))
  fireEvent.change(screen.getByLabelText(en.email), { target: { value: 'invalid-email' } })
  await act(async () => { fireEvent.submit(screen.getByLabelText(en.email).closest('form')!) })
  const alert = screen.getByRole('alert')
  expect(alert.textContent).toBe(en.emailInvalid)
  fireEvent.click(alert.querySelector('button')!)
  expect(screen.queryByRole('alert')).toBeNull()
  await act(async () => { fireEvent.submit(screen.getByLabelText(en.email).closest('form')!) })
  expect(screen.getByRole('alert').textContent).toBe(en.emailInvalid)
})
