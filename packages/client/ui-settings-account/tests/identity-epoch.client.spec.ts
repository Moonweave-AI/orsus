// @vitest-environment jsdom
/** Direct User A -> User B account switches refresh sessions and publish a new client identity epoch. */
import { afterEach, expect, it, vi } from 'vitest'
import type { AccountDetails, AccountUserId, AccountView } from '@moonweaveai/cantilune-cantilune-account/types'
import { apply } from '../src/client/index.ts'

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

it('refreshes sessions and emits ui-settings-account/identity-changed on direct User A to User B switch', async () => {
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  const links = { usageUrl: 'https://example.test/usage', topUpUrl: 'https://example.test/top_up' }
  const signedIn: AccountView = { status: 'credential-stored', links, attempt: null }
  const signedOut: AccountView = { status: 'signed-out', links, attempt: null }
  const profiles: AccountDetails['profile'][] = [
    { status: 'ready', value: { id: 'user-a' as AccountUserId, name: 'Alice', contact: 'alice@example.com', avatarUrl: null } },
    { status: 'ready', value: { id: 'user-a' as AccountUserId, name: 'Alice', contact: 'alice@example.com', avatarUrl: null } },
    { status: 'ready', value: { id: 'user-b' as AccountUserId, name: 'Bob', contact: 'bob@example.com', avatarUrl: null } },
  ]
  let profileIndex = 0
  const queue: AccountView[] = []
  let wake: (() => void) | undefined
  const pushFrame = (view: AccountView): void => {
    queue.push(view)
    wake?.()
    wake = undefined
  }
  const abort = new AbortController()
  const disposers: (() => void)[] = []
  const refreshSessions = vi.fn(() => Promise.resolve())
  const emittedEpochs: string[] = []
  const ctx = {
    effect: (install: () => (() => void) | undefined) => { const dispose = install(); if (dispose) disposers.push(dispose) },
    provide: () => () => {},
    emit: (event: string, payload: string) => {
      if (event === 'ui-settings-account/identity-changed') emittedEpochs.push(payload)
    },
    inject: () => {},
    get: () => undefined,
    locale: { register: () => () => {}, bind: () => (key: string) => key, getSnapshot: () => ({ active: 'en' }) },
    theme: { getTheme: () => ({ active: { colorScheme: 'light' } }) },
    configForms: {
      get: () => ({ subscribe: () => () => {}, getSnapshot: () => ({ status: 'loading', value: undefined }) }),
      describe: () => ({ subscribe: () => () => {}, getSnapshot: () => ({ error: null }) }),
    },
    slots: {
      inject: (_name: string, install: () => (() => void) | undefined) => {
        const dispose = install()
        if (dispose) disposers.push(dispose)
      },
      register: () => () => {},
    },
    sessions: { refresh: refreshSessions },
    remote: {
      $on: () => () => {},
      session: { initializeDefaultModel: vi.fn(async () => ({ ok: true, value: undefined })) },
      account: {
        getProfile: vi.fn(async () => ({ ok: true, value: profiles[profileIndex++] ?? null })),
        getBalance: vi.fn(async () => ({ ok: true, value: { status: 'not-provided' as const } })),
      },
      $stream: () => ({
        signal: abort.signal,
        dispose: () => { abort.abort(); wake?.() },
        async *[Symbol.asyncIterator]() {
          while (!abort.signal.aborted) {
            if (queue.length === 0) {
              await new Promise<void>((resolve) => { wake = resolve })
              continue
            }
            const value = queue.shift()!
            yield { value, accept: () => {} }
          }
        },
      }),
    },
  }

  try {
    apply(ctx as never)
    // Frame 1: User A signs in -> one refresh.
    pushFrame(signedIn)
    await vi.waitFor(() => { expect(refreshSessions).toHaveBeenCalledTimes(1) })
    await Promise.resolve()

    // Frame 2: Same User A re-emits -> no duplicate refresh.
    pushFrame(signedIn)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(refreshSessions).toHaveBeenCalledTimes(1)

    // Frame 3: Direct User A -> User B switch (status stays credential-stored) -> triggers refresh & epoch event!
    pushFrame(signedIn)
    await vi.waitFor(() => { expect(refreshSessions).toHaveBeenCalledTimes(2) })
    expect(emittedEpochs).toContain('user-b')

    // Frame 4: Sign out -> triggers refresh & signed-out epoch event.
    pushFrame(signedOut)
    await vi.waitFor(() => { expect(refreshSessions).toHaveBeenCalledTimes(3) })
    expect(emittedEpochs.at(-1)).toBe('signed-out')
  } finally {
    for (const dispose of disposers.reverse()) dispose()
  }
})
