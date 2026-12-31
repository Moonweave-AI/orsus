// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Welcome } from '../src/client/WelcomePage.tsx'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveDesktopLocale } from '../src/locale.ts'
import type { AccountView, SignInAttemptId } from '@moonweaveai/orsus-account/types'
import type { WelcomeNotice, WelcomeProfileChange, WelcomeProfileStart, WelcomeSaveResult } from '../src/welcome-api.ts'

const html = readFileSync(join(import.meta.dirname, '../renderer/welcome.html'), 'utf8')
afterEach(cleanup)

function mount(language = 'zh-CN', takeNotice = vi.fn<() => Promise<WelcomeNotice | undefined>>().mockResolvedValue(undefined)) {
  cleanup()
  const stopAccount = vi.fn()
  const api = {
    buildVersion: '0.2.1-qa.1',
    takeNotice,
    analytics: vi.fn(async (_event: string, _attributes: object) => {}),
    analyticsEnabled: async () => true,
    onAccountState: vi.fn((_listener: (state: AccountView) => void) => stopAccount),
    startSignIn: vi.fn(async (): Promise<AccountView> => ({ links: { usageUrl: 'http://localhost/usage', topUpUrl: 'http://localhost/top_up' }, status: 'signed-out', attempt: null })),
    register: vi.fn(async (): Promise<AccountView> => ({ links: { usageUrl: 'http://localhost/usage', topUpUrl: 'http://localhost/top_up' }, status: 'signed-out', attempt: null })),
    signInWithPassword: vi.fn(async (): Promise<AccountView> => ({ links: { usageUrl: 'http://localhost/usage', topUpUrl: 'http://localhost/top_up' }, status: 'signed-out', attempt: null })),
    requestPasswordReset: vi.fn(async () => 60), resetPassword: vi.fn(async () => undefined),
    startOAuth: vi.fn(async (): Promise<AccountView> => ({ links: { usageUrl: 'http://localhost/usage', topUpUrl: 'http://localhost/top_up' }, status: 'signed-out', attempt: null })),
    cancelSignIn: vi.fn(async (): Promise<AccountView> => ({ links: { usageUrl: 'http://localhost/usage', topUpUrl: 'http://localhost/top_up' }, status: 'signed-out', attempt: null })),
    copySignInLink: vi.fn(async () => undefined),
    reopenSignInLink: vi.fn(async () => undefined),
    readProfile: vi.fn(async (): Promise<WelcomeProfileStart> => ({ name: 'QA Name', picture: false })),
    readAccountPicture: vi.fn(async (): Promise<string | null> => null),
    finishProfile: vi.fn(async (_change: WelcomeProfileChange | null) => undefined),
    ...resolveDesktopLocale(language),
    listProviders: vi.fn(async () => [{ id: 'deepseek', name: 'DeepSeek' }]),
    listModels: vi.fn(async () => [{ id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash' }]),
    saveApiKey: vi.fn<(providerId: string, value: string) => Promise<WelcomeSaveResult>>().mockResolvedValue({ ok: true }),
    skip: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  }
  const mounted = render(<Welcome api={api} />)
  const input = document.querySelector('input')!
  const button = (id: string) => document.querySelector<HTMLButtonElement>(id)!
  const enterKey = (value: string) => {
    fireEvent.change(input, { target: { value } })
  }
  const submit = () => fireEvent.submit(document.querySelector('form')!)
  const copy = () => {
    const heading = document.querySelector('main')!.getAttribute('aria-labelledby')!
    return [
      document.title, document.querySelector('img')!.alt, document.getElementById(heading)!.textContent,
      ...heading === 'welcome-heading' ? [document.querySelector('#welcome-description')!.textContent] : [],
      ...heading === 'key-title' ? [document.querySelector('#key-description')!.textContent, `${input.placeholder} [password]`] : [],
      ...[...document.querySelectorAll('button')].filter(item => item.closest('[hidden]') === null)
        .map(item => `${item.textContent || item.getAttribute('aria-label')}${item.disabled ? ' [disabled]' : ''}`),
      '',
    ].join('\n')
  }
  return { document, api, input, button, enterKey, submit, copy, unmount: mounted.unmount, stopAccount }
}

describe('desktop welcome theme', () => {
  it('loads the token sheet that defines every color the renderer reads, so text and surfaces share one scheme', () => {
    const entry = readFileSync(join(import.meta.dirname, '../src/client/welcome.tsx'), 'utf8')
    for (const sheet of ['tokens.css', 'base.css', 'design-platform.css']) expect(entry).toContain(`ui-theme/src/styles/${sheet}'`)
    const css = readFileSync(join(import.meta.dirname, '../renderer/welcome.css'), 'utf8')
    expect(css).toContain('body[data-ds-dark-theme] { color-scheme: dark; }')
    expect(css).not.toContain('window-material')
  })

  it('centers reveal toggles inside reveal-wrap and divides provider buttons evenly', () => {
    const css = readFileSync(join(import.meta.dirname, '../renderer/welcome.css'), 'utf8')
    expect(css).toContain('.reveal-wrap { position: relative; display: flex; align-items: center; }')
    expect(css).toContain('.reveal { position: absolute; top: 50%; right: 8px; transform: translateY(-50%);')
    expect(css).toContain('.providers { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 10px; }')

    const view = mount()
    fireEvent.click(view.button('#api-key'))
    const keyInput = view.document.querySelector<HTMLInputElement>('#key-input')!
    expect(keyInput.parentElement?.className).toBe('reveal-wrap')
    const keyToggle = keyInput.parentElement!.querySelector<HTMLButtonElement>('button.reveal')!
    expect(keyInput.type).toBe('password')
    fireEvent.click(keyToggle)
    expect(keyInput.type).toBe('text')

    fireEvent.click(view.button('#back-to-login'))
    fireEvent.click(view.button('#sign-in'))
    const passwordInput = view.document.querySelector<HTMLInputElement>('#account-password')!
    expect(passwordInput.parentElement?.className).toBe('reveal-wrap')
    const passwordToggle = passwordInput.parentElement!.querySelector<HTMLButtonElement>('button.reveal')!
    expect(passwordInput.type).toBe('password')
    fireEvent.click(passwordToggle)
    expect(passwordInput.type).toBe('text')
  })
})

describe('desktop welcome presentation', () => {
  it.each(['zh-CN', 'en'])('renders the %s entry and API-key step', async (language) => {
    const view = mount(language)
    expect(view.document.documentElement.lang).toBe(language)
    expect(view.document.querySelector('img')!.getAttribute('src')).toBe('assets/welcome-brand.svg')
    expect(screen.getByText(view.api.messages.welcomeBuildVersion.replace('{version}', view.api.buildVersion))).toBeTruthy()
    await expect(view.copy()).toMatchFileSnapshot(`./expected/welcome/${language}.expected.txt`)
    fireEvent.click(view.button('#api-key'))
    expect(view.document.activeElement).toBe(view.input)
    expect(view.input.type).toBe('password')
    await expect(view.copy()).toMatchFileSnapshot(`./expected/welcome/${language}-api-key.expected.txt`)
  })

  it('sends one trimmed key, prevents competing actions, and clears it after saving', async () => {
    const view = mount()
    const saved = Promise.withResolvers<WelcomeSaveResult>()
    view.api.saveApiKey.mockReturnValue(saved.promise)
    fireEvent.click(view.button('#api-key'))
    await vi.waitFor(() => { expect(view.document.querySelector('#provider-models')!.textContent).toContain('DeepSeek-V4.1-Flash') })
    view.enterKey('  sk-desktop-example  ')
    view.submit()
    view.submit()
    fireEvent.click(view.button('#skip-key'))
    fireEvent.click(view.button('#back-to-login'))
    expect(view.api.saveApiKey).toHaveBeenCalledExactlyOnceWith('deepseek', 'sk-desktop-example')
    expect(view.api.skip).not.toHaveBeenCalled()
    expect(view.button('#save-key').disabled).toBe(true)
    expect(view.button('#save-key').textContent).toBe(view.api.messages.welcomeKeySave)
    expect(view.button('#back-to-login').disabled).toBe(true)
    expect(view.document.querySelector<HTMLElement>('#key-form')!.hidden).toBe(false)
    saved.resolve({ ok: true })
    await vi.waitFor(() => { expect(view.input.value).toBe('') })
    expect(view.document.body.textContent).not.toContain('sk-desktop-example')
  })

  it('shows the enforced password length on the registration form', () => {
    const view = mount()
    fireEvent.click(view.button('#register'))
    const password = screen.getByLabelText(view.api.messages.welcomePassword, { exact: true })
    const guidance = screen.getByText(view.api.messages.welcomePasswordLength)
    expect(password.getAttribute('aria-describedby')).toBe(guidance.id)
    expect(guidance.getAttribute('data-valid')).toBe('false')
    fireEvent.change(password, { target: { value: 'valid-length' } })
    expect(guidance.getAttribute('data-valid')).toBe('true')
    fireEvent.change(password, { target: { value: 'x'.repeat(129) } })
    expect(guidance.getAttribute('data-valid')).toBe('false')
  })

  it.each(['', 'bad key', '密钥', 'ORSUS_API_KEY=sk-example', '"sk-example"', '`sk-example`'])(
    'rejects invalid input before sending it: %s', (value) => {
      const view = mount()
      fireEvent.click(view.button('#api-key'))
      view.enterKey(value)
      view.submit()
      expect(view.api.saveApiKey).not.toHaveBeenCalled()
      expect(view.document.querySelector<HTMLElement>('#key-error')!.hidden).toBe(false)
      expect(view.input.getAttribute('aria-invalid')).toBe('true')
    },
  )

  it('retains an unsaved draft and allows retry after a refused save', async () => {
    const view = mount()
    view.api.saveApiKey.mockResolvedValue({ ok: false })
    fireEvent.click(view.button('#api-key'))
    await vi.waitFor(() => { expect(view.document.querySelector('#provider-models')!.textContent).toContain('DeepSeek-V4.1-Flash') })
    view.enterKey('sk-retry')
    view.submit()
    await vi.waitFor(() => { expect(view.button('#save-key').disabled).toBe(false) })
    expect(view.input.value).toBe('sk-retry')
    expect(view.document.querySelector('#key-error')!.textContent).toBe(view.api.messages.welcomeKeyFailed)
    view.api.saveApiKey.mockResolvedValue({ ok: true })
    view.submit()
    await vi.waitFor(() => { expect(view.input.value).toBe('') })
  })

  it('skips without saving and starts a fresh renderer at the entry again', async () => {
    const view = mount()
    const skipped = Promise.withResolvers<undefined>()
    view.api.skip.mockReturnValue(skipped.promise)
    fireEvent.click(view.button('#api-key'))
    view.enterKey('sk-not-saved')
    fireEvent.click(view.button('#skip-key'))
    try {
      expect(view.button('#save-key').textContent).toBe(view.api.messages.welcomeKeySave)
      expect(view.button('#skip-key').textContent).toBe(view.api.messages.welcomeKeyLater)
      expect(view.button('#save-key').disabled).toBe(true)
      expect(view.button('#skip-key').disabled).toBe(true)
      expect(view.button('#back-to-login').disabled).toBe(true)
      fireEvent.click(view.button('#skip-key'))
      view.submit()
      expect(view.api.skip).toHaveBeenCalledOnce()
      expect(view.api.saveApiKey).not.toHaveBeenCalled()
    } finally {
      skipped.resolve(undefined)
    }
    await vi.waitFor(() => { expect(view.input.value).toBe('') })
    expect(view.api.skip).toHaveBeenCalledOnce()
    expect(view.api.saveApiKey).not.toHaveBeenCalled()
    expect(mount().document.querySelector<HTMLElement>('#key-form')!.hidden).toBe(true)
  })

  it('returns to the entry without saving and clears the draft and validation error', () => {
    const view = mount()
    fireEvent.click(view.button('#api-key'))
    view.enterKey('invalid key')
    view.submit()
    fireEvent.click(view.button('#back-to-login'))
    expect(view.document.querySelector<HTMLElement>('#key-form')!.hidden).toBe(true)
    expect(view.document.activeElement).toBe(view.button('#api-key'))
    expect(view.input.value).toBe('')
    expect(view.api.saveApiKey).not.toHaveBeenCalled()
    expect(view.api.skip).not.toHaveBeenCalled()
    fireEvent.click(view.button('#api-key'))
    expect(view.input.value).toBe('')
    expect(view.document.querySelector<HTMLElement>('#key-error')!.hidden).toBe(true)
    expect(view.button('#save-key').disabled).toBe(true)
  })

  it('keeps visible copy in the shell dictionaries and denies network access', () => {
    expect([...html.matchAll(/>([^<]*\p{L}[^<]*)</gu)]).toEqual([])
    expect(html).toContain("default-src 'none'")
    expect(html).toContain("form-action 'none'")
  })
})

it('returns from a failed sign-in to the account form and stays there', async () => {
  const view = mount()
  const receive = (state: AccountView) => { act(() => { view.api.onAccountState.mock.calls[0]![0](state) }) }
  const failed: AccountView = { status: 'signed-out', links: { usageUrl: '', topUpUrl: '' },
    attempt: { id: 'failed' as NonNullable<AccountView['attempt']>['id'], phase: 'failed', errorCode: 'protocol' } }
  receive(failed)
  expect(view.button('#auth-retry').hidden).toBe(false)
  await act(async () => { fireEvent.click(view.button('#auth-retry')) })
  expect(view.api.cancelSignIn).toHaveBeenCalledWith('failed')
  expect(view.document.querySelector('#account-form')!.hasAttribute('hidden')).toBe(false)
  receive(failed)
  expect(view.document.querySelector('#account-form')!.hasAttribute('hidden')).toBe(false)
  expect(view.document.querySelector('#auth-page')!.hasAttribute('hidden')).toBe(true)
})

it.each(['zh-CN', 'en'])('renders %s timeout with manual retry and API-key alternative', async (language) => {
  const view = mount(language)
  const receive = (state: AccountView) => { act(() => { view.api.onAccountState.mock.calls[0]![0](state) }) }
  receive({ status: 'signed-out', links: { usageUrl: '', topUpUrl: '' }, attempt: { id: 'expired' as NonNullable<AccountView['attempt']>['id'], phase: 'expired' } })
  expect(view.button('#auth-retry').hidden).toBe(false)
  expect(view.button('#auth-api-key').hidden).toBe(false)
  expect(view.api.startSignIn).not.toHaveBeenCalled()
  await expect(view.copy() + view.document.querySelector('#auth-description')!.textContent + '\n').toMatchFileSnapshot(`./expected/welcome/${language}-timeout.expected.txt`)
  fireEvent.click(view.button('#auth-api-key'))
  expect(view.document.querySelector('#auth-page')!.hasAttribute('hidden')).toBe(true)
  expect(view.document.querySelector('#key-form')!.hasAttribute('hidden')).toBe(false)
})

it.each(['zh-CN', 'en'])('renders %s browser fallback and copies only the active login link', async (language) => {
  const view = mount(language)
  const receive = (state: AccountView) => { act(() => { view.api.onAccountState.mock.calls[0]![0](state) }) }
  const waiting: AccountView = { status: 'signed-out', links: { usageUrl: '', topUpUrl: '' },
    attempt: { id: 'waiting' as NonNullable<AccountView['attempt']>['id'], phase: 'waiting-browser', authorizeUrl: 'https://example.test/login' } }
  receive(waiting)
  await expect(view.copy() + view.document.querySelector('#auth-description')!.textContent + '\n')
    .toMatchFileSnapshot(`./expected/welcome/${language}-waiting.expected.txt`)
  fireEvent.click(view.button('#auth-copy'))
  await vi.waitFor(() => { expect(view.button('#auth-copy').textContent).toBe(view.api.messages.welcomeAuthCopied) })
  expect(view.api.copySignInLink).toHaveBeenCalledWith('waiting')
  await vi.waitFor(() => { expect(view.button('#auth-copy').disabled).toBe(false) }, { timeout: 3000 })
  view.api.copySignInLink.mockRejectedValueOnce(new Error('clipboard unavailable'))
  fireEvent.click(view.button('#auth-copy'))
  await vi.waitFor(() => { expect(view.button('#auth-copy').textContent).toBe(view.api.messages.welcomeAuthCopyFailed) })
  expect(view.button('#auth-cancel').disabled).toBe(false)
  receive({ ...waiting, attempt: { ...waiting.attempt!, phase: 'exchanging' } })
  expect(view.button('#auth-copy').hidden).toBe(true)
  expect(view.button('#auth-loading').hidden).toBe(false)
  receive({ ...waiting, attempt: { ...waiting.attempt!, phase: 'cancelled' } })
  expect(view.document.querySelector('main')!.classList.contains('waiting-page')).toBe(false)
})

it('keeps registration open until the new account saves or skips its local profile', async () => {
  const view = mount('en')
  const newAccount: AccountView = {
    status: 'credential-stored', attempt: null,
    links: { usageUrl: 'http://localhost/usage', topUpUrl: 'http://localhost/top_up' },
  }
  view.api.register.mockResolvedValueOnce(newAccount)
  fireEvent.click(view.button('#register'))
  fireEvent.change(view.document.querySelector('#account-email')!, { target: { value: 'new@example.invalid' } })
  fireEvent.change(view.document.querySelector('#account-password')!, { target: { value: 'Correct-horse1' } })
  fireEvent.change(view.document.querySelector('#account-confirm')!, { target: { value: 'Correct-horse1' } })
  fireEvent.click(view.button('#account-submit'))
  const name = await screen.findByRole('textbox', { name: view.api.messages.welcomeProfileName })
  await vi.waitFor(() => { expect(name).toHaveProperty('value', 'QA Name') })
  expect(view.api.finishProfile).not.toHaveBeenCalled()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect: vi.fn(), fillText: vi.fn() } as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AAAA')
  fireEvent.change(name, { target: { value: 'New name' } })
  await act(async () => fireEvent.click(screen.getByRole('button', { name: view.api.messages.welcomeProfileSave })))
  expect(view.api.finishProfile).toHaveBeenCalledWith({ name: 'New name', avatar: 'data:image/png;base64,AAAA' })
  await act(async () => fireEvent.click(screen.getByRole('button', { name: view.api.messages.welcomeProfileSkip })))
  expect(view.api.finishProfile).toHaveBeenLastCalledWith(null)
})

it('offers the name and picture of a GitHub account and leaves both to that account when nothing is changed', async () => {
  const view = mount('en')
  view.api.readProfile.mockResolvedValueOnce({ name: 'Octo', provider: 'github', picture: true })
  view.api.readAccountPicture.mockResolvedValueOnce('data:image/png;base64,AAAA')
  const signedIn: AccountView = { status: 'credential-stored', links: { usageUrl: '', topUpUrl: '' }, attempt: { id: 'a' as SignInAttemptId, phase: 'succeeded', created: true } }
  act(() => { view.api.onAccountState.mock.calls.at(-1)![0](signedIn) })
  await vi.waitFor(() => { expect(view.document.querySelector('.profile-person img')?.getAttribute('src')).toBe('data:image/png;base64,AAAA') })
  expect(screen.getByRole('button', { name: 'GitHub' }).getAttribute('aria-pressed')).toBe('true')
  await act(async () => fireEvent.click(screen.getByRole('button', { name: view.api.messages.welcomeProfileSave })))
  expect(view.api.finishProfile).toHaveBeenCalledWith({ name: null, avatar: null })
})

it('leaves the picture to the account when it could not be loaded and the person chose none', async () => {
  const view = mount('en')
  view.api.readProfile.mockResolvedValueOnce({ name: 'Octo', provider: 'github', picture: true })
  const loading = Promise.withResolvers<string | null>()
  view.api.readAccountPicture.mockReturnValueOnce(loading.promise)
  const signedIn: AccountView = { status: 'credential-stored', links: { usageUrl: '', topUpUrl: '' }, attempt: { id: 'a' as SignInAttemptId, phase: 'succeeded', created: true } }
  act(() => { view.api.onAccountState.mock.calls.at(-1)![0](signedIn) })
  await vi.waitFor(() => { expect(view.api.readAccountPicture).toHaveBeenCalled() })
  fireEvent.click(screen.getByRole('button', { name: 'GitHub' }))
  await act(async () => { loading.resolve(null); await loading.promise })
  await vi.waitFor(() => { expect(screen.queryByRole('button', { name: 'GitHub' })).toBeNull() })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect: vi.fn(), fillText: vi.fn() } as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AAAA')
  const save = screen.getByRole('button', { name: view.api.messages.welcomeProfileSave })
  await act(async () => fireEvent.click(save))
  expect(view.api.finishProfile).toHaveBeenLastCalledWith({ name: null, avatar: null })
  fireEvent.click(screen.getByRole('radio', { name: 'Green' }))
  await act(async () => fireEvent.click(save))
  expect(view.api.finishProfile).toHaveBeenLastCalledWith({ name: null, avatar: 'data:image/png;base64,AAAA' })
})

it('keeps a newer account notification when the start response arrives late', async () => {
  const view = mount()
  const started = Promise.withResolvers<AccountView>()
  view.api.signInWithPassword.mockReturnValueOnce(started.promise)
  fireEvent.click(view.button('#sign-in'))
  fireEvent.change(view.document.querySelector('#account-email')!, { target: { value: 'person@example.com' } })
  fireEvent.change(view.document.querySelector('#account-password')!, { target: { value: 'correct-horse' } })
  fireEvent.click(view.button('#account-submit'))
  expect(view.button('#auth-cancel').disabled).toBe(true)
  const state: AccountView = { status: 'signed-out', links: { usageUrl: '', topUpUrl: '' },
    attempt: { id: 'attempt' as NonNullable<AccountView['attempt']>['id'], phase: 'expired' } }
  act(() => { view.api.onAccountState.mock.calls[0]![0](state) })
  await act(async () => { started.resolve({ ...state, attempt: { ...state.attempt!, phase: 'waiting-browser' } }); await started.promise })
  expect(view.document.querySelector('#auth-status')!.textContent).toBe(view.api.messages.welcomeAuthExpired)
  expect(view.button('#auth-retry').hidden).toBe(false)
})

it('does not restore a copied-link status after leaving the waiting phase', async () => {
  const view = mount()
  const copied = Promise.withResolvers<undefined>()
  view.api.copySignInLink.mockReturnValueOnce(copied.promise)
  const waiting: AccountView = { status: 'signed-out', links: { usageUrl: '', topUpUrl: '' },
    attempt: { id: 'attempt' as NonNullable<AccountView['attempt']>['id'], phase: 'waiting-browser' } }
  act(() => { view.api.onAccountState.mock.calls[0]![0](waiting) })
  fireEvent.click(view.button('#auth-copy'))
  expect(view.button('#auth-copy').disabled).toBe(true)
  act(() => { view.api.onAccountState.mock.calls[0]![0]({ ...waiting, attempt: { ...waiting.attempt!, phase: 'exchanging' } }) })
  await act(async () => { copied.resolve(undefined); await copied.promise })
  expect(view.button('#auth-copy').hidden).toBe(true)
  expect(view.button('#auth-copy').textContent).toBe(view.api.messages.welcomeAuthCopyLink)
})

it('keeps the key draft while account notifications arrive and releases the subscription on unmount', () => {
  const view = mount()
  fireEvent.click(view.button('#api-key'))
  view.enterKey('sk-draft')
  act(() => { view.api.onAccountState.mock.calls[0]![0]({ status: 'signed-out', links: { usageUrl: '', topUpUrl: '' },
    attempt: { id: 'expired' as NonNullable<AccountView['attempt']>['id'], phase: 'expired' } }) })
  expect(view.document.querySelector<HTMLElement>('#key-form')!.hidden).toBe(false)
  expect(view.input.value).toBe('sk-draft')
  view.unmount()
  expect(view.stopAccount).toHaveBeenCalledOnce()
})

it.each(['copied', 'failed'] as const)('restores the copy action after %s feedback and cleans up on unmount', async (result) => {
  vi.useFakeTimers()
  try {
    const view = mount('en')
    if (result === 'failed') view.api.copySignInLink.mockRejectedValue(new Error('clipboard unavailable'))
    const waiting: AccountView = { status: 'signed-out', links: { usageUrl: '', topUpUrl: '' },
      attempt: { id: 'waiting' as NonNullable<AccountView['attempt']>['id'], phase: 'waiting-browser' } }
    act(() => { view.api.onAccountState.mock.calls[0]![0](waiting) })
    const feedback = result === 'copied' ? view.api.messages.welcomeAuthCopied : view.api.messages.welcomeAuthCopyFailed
    const copy = async () => { await act(async () => { fireEvent.click(view.button('#auth-copy')) }) }
    await copy()
    expect(view.button('#auth-copy').textContent).toBe(feedback)
    expect(view.button('#auth-copy').disabled).toBe(result === 'copied')
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    await copy()
    expect(view.api.copySignInLink).toHaveBeenCalledTimes(result === 'copied' ? 1 : 2)
    await act(async () => { await vi.advanceTimersByTimeAsync(result === 'copied' ? 499 : 1999) })
    expect(view.button('#auth-copy').textContent).toBe(feedback)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(view.button('#auth-copy').textContent).toBe(view.api.messages.welcomeAuthCopyLink)
    expect(view.button('#auth-copy').disabled).toBe(false)
    await copy()
    expect(view.api.copySignInLink).toHaveBeenCalledTimes(result === 'copied' ? 2 : 3)
    view.unmount()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    cleanup()
    vi.useRealTimers()
  }
})

it.each(['zh-CN', 'en'])('keeps the expiry notice visible after returning to Welcome: %s', async (language) => {
  vi.useFakeTimers()
  try {
    const takeNotice = vi.fn<() => Promise<WelcomeNotice | undefined>>().mockResolvedValue(undefined).mockResolvedValueOnce('session-expired')
    const view = mount(language, takeNotice)
    await act(async () => {})
    const publish = view.api.onAccountState.mock.calls[0]![0]
    const expired: AccountView = { status: 'signed-out', attempt: null,
      links: { usageUrl: 'http://localhost/usage', topUpUrl: 'http://localhost/top_up' } }
    await act(async () => { publish(expired) })
    const notice = screen.getByRole('alert')
    expect(notice.textContent).toBe(view.api.messages.welcomeSessionExpired)
    await expect(`${notice.textContent}\n`).toMatchFileSnapshot(`./expected/welcome/${language}-expired.expected.txt`)
    expect(view.button('#sign-in').closest('[hidden]')).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => { publish(expired) })
    expect(screen.queryByRole('alert')).toBeNull()
    view.unmount()
    mount(language, takeNotice)
    await act(async () => {})
    expect(screen.queryByRole('alert')).toBeNull()
  } finally { cleanup(); vi.useRealTimers() }
})

it('does not infer a notification from a retained expired account snapshot', async () => {
  const view = mount()
  await act(async () => {
    view.api.onAccountState.mock.calls[0]![0]({ status: 'signed-out', attempt: null,
      links: { usageUrl: 'http://localhost/usage', topUpUrl: 'http://localhost/top_up' } })
  })
  expect(screen.queryByRole('alert')).toBeNull()
})

it('keeps the entry usable when notification IPC fails', async () => {
  const view = mount('en', vi.fn<() => Promise<WelcomeNotice | undefined>>().mockRejectedValue(new Error('closed')))
  await act(async () => {})
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(view.button('#api-key'))
  expect(view.input.closest('[hidden]')).toBeNull()
})

it('ignores a notification received after its renderer unmounts', async () => {
  const pending = Promise.withResolvers<WelcomeNotice | undefined>()
  const view = mount('en', vi.fn<() => Promise<WelcomeNotice | undefined>>().mockReturnValue(pending.promise))
  view.unmount()
  mount('en')
  await act(async () => { pending.resolve('session-expired') })
  expect(screen.queryByRole('alert')).toBeNull()
})


it.each(['zh-CN', 'en'])('returns from completed sign-in to the initial page after sign-out: %s', async (language) => {
  const view = mount(language)
  const publish = view.api.onAccountState.mock.calls[0]![0]
  const links = { usageUrl: 'https://example.test/usage', topUpUrl: 'https://example.test/top_up' }
  act(() => { publish({ status: 'credential-stored', links,
    attempt: { id: 'completed' as NonNullable<AccountView['attempt']>['id'], phase: 'succeeded' } }) })
  expect(view.document.querySelector<HTMLElement>('#auth-page')!.hidden).toBe(false)
  act(() => { publish({ status: 'signed-out', links, attempt: null }) })
  expect(view.button('#sign-in').closest('[hidden]')).toBeNull()
  expect(view.document.querySelector<HTMLElement>('#auth-page')!.hidden).toBe(true)
  await expect(view.copy()).toMatchFileSnapshot(`./expected/welcome/${language}.expected.txt`)
})

it('reports each return to the welcome entry once, including account cancellation', async () => {
  const view = mount()
  expect(view.api.analytics).not.toHaveBeenCalled()
  fireEvent.click(view.button('#api-key'))
  fireEvent.click(view.button('#back-to-login'))
  expect(view.api.analytics.mock.calls.map(([action]) => action)).toEqual(['auth_page_click', 'auth_page_view'])
  const pending = Promise.withResolvers<AccountView>()
  view.api.signInWithPassword.mockReturnValueOnce(pending.promise)
  fireEvent.click(view.button('#sign-in'))
  fireEvent.change(view.document.querySelector('#account-email')!, { target: { value: 'person@example.com' } })
  fireEvent.change(view.document.querySelector('#account-password')!, { target: { value: 'correct-horse' } })
  fireEvent.click(view.button('#account-submit'))
  await act(async () => { pending.resolve({ links: { usageUrl: 'http://localhost/usage', topUpUrl: 'http://localhost/top_up' }, status: 'signed-out', attempt: null }) })
  expect(view.api.analytics.mock.calls.map(([action]) => action)).toEqual(['auth_page_click', 'auth_page_view', 'auth_page_click', 'auth_page_view'])
})


it.each([
  ['success', 'en', 'Sign-in is complete'],
  ['expired', 'zh-CN', '登录链接已过期'],
  ['denied', 'en', 'Sign-in was denied'],
  ['timeout', 'en', 'Sign-in timed out'],
] as const)('shows the confirmed OAuth %s outcome and keeps a manual close action', (outcome, lang, title) => {
  const template = readFileSync(join(import.meta.dirname, '../renderer/auth-return.html'), 'utf8')
  const values: Record<string, string> = { outcome, lang, title, body: 'Status from Host', hint: 'Return to the app', close: 'Close window', return: 'Return to Orsus', nonce: 'issued-test-nonce' }
  const tokens = [...template.matchAll(/{{([a-z]+)}}/g)].map(token => token[1])
  expect([...new Set(tokens)].sort()).toEqual(Object.keys(values).sort())
  const page = new DOMParser().parseFromString(template.replace(/{{([a-z]+)}}/g, (_, key: string) => values[key] ?? ''), 'text/html')
  expect(page.documentElement.lang).toBe(lang)
  expect(page.title).toBe(title)
  expect(page.querySelector('h1')?.textContent).toBe(title)
  expect(page.querySelector('main p')?.textContent).toBe(values.body)
  expect(page.querySelector('[onclick], [src], form')).toBeNull()
  expect(page.querySelector('a')?.getAttribute('href')).toBe('orsus://open')
  const inline = [...page.querySelectorAll('style, script')]
  expect(inline.map(node => node.getAttribute('nonce'))).toEqual([values.nonce, values.nonce])
  const script = page.querySelector('script')?.textContent ?? ''
  expect(script).not.toMatch(/location|searchParams|fetch|storage/u)
  const close = vi.fn()
  vi.useFakeTimers()
  try {
    // oxlint-disable-next-line typescript/no-implied-eval, typescript/no-unsafe-call -- Runs the page's own inline script under test.
    new Function('document', 'window', script)(page, { close })
    vi.advanceTimersByTime(5000)
    expect(close).toHaveBeenCalledTimes(outcome === 'success' ? 1 : 0)
    const button = page.querySelector('button')!
    expect(button.hidden).toBe(false)
    button.click()
    expect(close).toHaveBeenCalledTimes(outcome === 'success' ? 2 : 1)
  } finally { vi.useRealTimers() }
})

describe('welcome page before the Host is ready', () => {
  const links = { usageUrl: 'http://localhost/usage', topUpUrl: 'http://localhost/top_up' }

  it('says that Orsus is getting ready until the account is known', async () => {
    vi.useFakeTimers()
    try {
      const known = Promise.withResolvers<AccountView>()
      const { api } = mount('en')
      cleanup()
      render(<Welcome api={{ ...api, getAccountState: () => known.promise }} />)
      expect(screen.queryByText('Getting Orsus ready…')).toBeNull()
      await act(async () => { await vi.advanceTimersByTimeAsync(600) })
      expect(screen.getByRole('status').textContent).toBe('Getting Orsus ready…')
      await act(async () => { known.resolve({ links, status: 'signed-out', attempt: null }); await known.promise })
      expect(screen.queryByText('Getting Orsus ready…')).toBeNull()
      expect(screen.getByText('Version 0.2.1-qa.1')).toBeTruthy()
    } finally { vi.useRealTimers() }
  })

  it('keeps a sign-in that waits for the Host while the first account snapshot arrives', async () => {
    const known = Promise.withResolvers<AccountView>()
    const { api } = mount('en')
    cleanup()
    render(<Welcome api={{ ...api, getAccountState: () => known.promise }} />)
    fireEvent.click(document.querySelector('#account-google')!)
    expect(document.querySelector('main')!.dataset.page).toBe('account')
    const listener = api.onAccountState.mock.lastCall![0]
    const snapshot: AccountView = { links, status: 'signed-out', attempt: null }
    act(() => { listener(snapshot) })
    expect(document.querySelector('main')!.dataset.page).toBe('account')
    api.startOAuth.mockResolvedValueOnce({ links, status: 'signed-out',
      attempt: { id: 'early' as SignInAttemptId, phase: 'waiting-browser', authorizeUrl: 'http://127.0.0.1/authorize' } })
    await act(async () => { known.resolve(snapshot); await known.promise })
    expect(api.startOAuth).toHaveBeenCalledExactlyOnceWith('google', 'login')
    expect(document.querySelector('main')!.dataset.page).toBe('account')
  })
})
