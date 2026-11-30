// @vitest-environment jsdom
/** Account frames continue while eligible Platform logins initialize model defaults. */
import { expect, it, vi, afterEach } from 'vitest'
import type { AccountView, SignInAttemptId } from '@moonweaveai/dsh-cantilune-account/types'
import { apply, type AccountSectionInjected } from '../src/client/index.ts'

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

it.each(['accepted', 'refused', 'disconnected', 'pending', 'identity-only', 'unknown-grant'] as const)('initializes eligible account models and keeps reading account state: %s', async (outcome) => {
  vi.stubGlobal('dshDesktop', {})
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const observed: { status: string | undefined; failed: boolean | undefined }[] = []
  const abort = new AbortController()
  const done = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const initialization = Promise.withResolvers<undefined>()
  const initializeDefaultModel = vi.fn(async () => {
    if (outcome === 'pending') await initialization.promise
    if (outcome === 'disconnected') throw new Error('connection lost')
    return { ok: outcome === 'accepted' || outcome === 'pending', value: undefined }
  })
  const links = { usageUrl: 'https://example.test/usage', topUpUrl: 'https://example.test/top_up' }
  const eligible = outcome !== 'identity-only' && outcome !== 'unknown-grant'
  const signedIn: AccountView = {
    status: 'credential-stored', links, attempt: { id: 'login' as SignInAttemptId, phase: 'succeeded' },
    ...(outcome === 'unknown-grant' ? {} : { hasPlatformGrant: eligible }),
  }
  const frames: AccountView[] = [signedIn, signedIn, { status: 'signed-out', links, attempt: null }]
  const disposers: (() => void)[] = []
  const refreshSessions = vi.fn(() => Promise.resolve())
  const selectPanel = vi.fn()
  let operations: AccountSectionInjected | undefined
  let launcher: AccountSectionInjected | undefined
  const ctx = {
    effect: (install: () => (() => void) | undefined) => { const dispose = install(); if (dispose) disposers.push(dispose) },
    // This composition does not provide the optional Space and conversation services.
    inject: () => {},
    get: (name: string) => name === 'layout' && outcome !== 'pending' ? { selectPanel } : undefined,
    locale: { register: () => () => {}, bind: () => (key: string) => key, getSnapshot: () => ({ active: 'en' }) },
    configForms: {
      get: () => ({ subscribe: () => () => {}, getSnapshot: () => ({ status: 'loading', value: undefined }) }),
      describe: () => ({ subscribe: () => () => {}, getSnapshot: () => ({ error: null }) }),
    },
    slots: {
      entries: () => outcome === 'accepted' ? [{ options: { key: 'customize' } }] : [],
      inject: (_name: string, install: () => (() => void) | undefined) => {
        const dispose = install()
        if (dispose) disposers.push(dispose)
      },
      register: (entry: { name?: string; inject?: () => AccountSectionInjected }) => {
        if (entry.inject) operations = entry.inject()
        if (entry.name === 'settings.launcher') launcher = operations
        return () => {}
      },
    },
    sessions: { refresh: refreshSessions },
    remote: {
      $on: () => () => {},
      session: { initializeDefaultModel },
      account: { getProfile: async () => ({ ok: true, value: null }), getBalance: async () => ({ ok: true, value: null }) },
      $stream: () => ({
        signal: abort.signal, dispose: () => { abort.abort(); release.resolve(undefined) },
        async *[Symbol.asyncIterator]() {
          for (const value of frames) yield { value, accept: () => {
            const snapshot = operations?.hooks.account.getSnapshot()
            observed.push({ status: snapshot?.view?.status, failed: snapshot?.failed })
            if (value.status === 'signed-out') done.resolve(undefined)
          } }
          await release.promise
        },
      }),
    },
  }
  try {
    apply(ctx as never)
    await done.promise
    expect(initializeDefaultModel).toHaveBeenCalledTimes(eligible ? 1 : 0)
    // The Customize page opens from the account menu only once its panel is registered and a layout exists.
    expect(launcher?.openCustomize === undefined).toBe(outcome !== 'accepted')
    launcher?.openCustomize?.()
    expect(selectPanel.mock.calls).toEqual(outcome === 'accepted' ? [['customize']] : [])
    expect(refreshSessions).toHaveBeenCalledTimes(2)
    expect(observed).toEqual([
      { status: 'credential-stored', failed: false },
      { status: 'credential-stored', failed: false },
      { status: 'signed-out', failed: false },
    ])
    if (!eligible || outcome === 'accepted' || outcome === 'pending') expect(log).not.toHaveBeenCalled()
    else expect(log).toHaveBeenCalledWith('[cantilune-account] default model initialization failed', {
      reason: outcome === 'refused' ? 'refused' : 'disconnected',
    })
    expect(operations?.hooks.account.getSnapshot()).toMatchObject({ view: { status: 'signed-out' }, failed: false })
  } finally {
    initialization.resolve(undefined)
    await Promise.resolve()
    for (const dispose of disposers.reverse()) dispose()
    log.mockRestore()
  }
})
