// @vitest-environment jsdom
/**
 * The account takeover inside the shipped composition: the frame-wide notice
 * chain, the account settings page, and the one shared native Platform host.
 */
import { createSnapshotStore } from '@moonweaveai/cantilune-client-store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, screen } from '@testing-library/react'
import { SlotTestRuntime, stubConfigForm, usePinnedBrowserLanguages } from '@moonweaveai/cantilune-client-test-runtime'
import { LocaleRuntime } from '@moonweaveai/cantilune-client-locale/client'
import type { SessionLiveEventEntry, SessionReference } from '@moonweaveai/cantilune-api-session-controller/client'
import type { SessionId, SessionSeq } from '@moonweaveai/cantilune-session/types'
import type { WorkspaceId } from '@moonweaveai/cantilune-workspace/types'
import type { AccountView } from '@moonweaveai/cantilune-cantilune-account/types'
import type { ThemeSnapshot } from '@moonweaveai/cantilune-client-ui-theme/client'
import {
  apply as applyConversation, inject as injectConversation,
} from '@moonweaveai/cantilune-client-ui-conversation/client'
import { apply as applyChat, inject as injectChat } from '@moonweaveai/cantilune-client-ui-chat/client'
import { AccountPlatformHost, type AccountPlatformHostInjected } from '../src/client/AccountPlatformHost.tsx'
import { AccountQuotaNotice, type AccountQuotaNoticeInjected } from '../src/client/AccountQuotaNotice.tsx'
import { AccountSection, type AccountSectionInjected, type AccountSnapshot } from '../src/client/AccountSection.tsx'
import { DesktopOnboardingEntry, type DesktopOnboardingInjected } from '../src/client/DesktopOnboardingEntry.tsx'
import type { DesktopOnboardingState } from '../src/client/onboarding-contract.ts'
import { createPlatformPages, type PlatformPages } from '../src/client/platform-pages.ts'
import type { PlatformBridge } from '../src/client/PlatformOverlay.tsx'
import { en, zh } from '../src/client/locales.ts'

usePinnedBrowserLanguages('en')

const SID = 'session-1' as SessionId
const NOTICE = 'Request quota exhausted.'
const disposers: Array<() => Promise<void>> = []
const references: SessionReference[] = []

afterEach(async () => {
  for (const reference of references.splice(0)) reference.release()
  for (const dispose of disposers.splice(0).reverse()) await dispose()
  vi.unstubAllGlobals()
})

/** One live `turn/end` failure entry for a session event window. */
const quotaEntry = (seq: number, code: string): SessionLiveEventEntry => ({
  type: 'event', event: {
    type: 'turn/end', seq: seq as SessionSeq, time: seq,
    data: { turn: 0, reason: { kind: 'error', error: { code, message: 'balance' } } },
  },
})

const storedView: AccountView = {
  status: 'credential-stored', attempt: null,
  links: { usageUrl: 'http://localhost:8081/usage', topUpUrl: 'http://localhost:8081/top_up' },
}
const theme: ThemeSnapshot = {
  preference: 'light', fontSizes: { text: 14, code: 11, terminal: 13 }, fontFamilies: { text: '', code: '', terminal: '' }, active: { id: 'light', colorScheme: 'light', tokens: {} }, themes: [], revision: 0,
}

/** The account settings commands, trimmed to what this composition renders. */
function sectionOperations(account: AccountSnapshot, pages: PlatformPages): AccountSectionInjected {
  return {
    hooks: {
      account: { getSnapshot: () => account, subscribe: () => () => {} },
      theme: { getSnapshot: () => theme, subscribe: () => () => {} },
    },
    clearLoginFailure: () => { account = { ...account, loginFailed: false } },
    openPlatformPage: pages.open,
    refreshAccount: async () => {},
    avatarFailed: () => {},
    bonusNoticeShown: () => {}, bonusNoticeDismissed: () => {},
    hasRunningAccountTasks: async () => false,
    contactUs: () => {}, showLogin: () => {}, setOnboarding: () => {},
    start: async () => {}, cancel: async () => {}, signOut: async () => {},
    registerAccount: async () => {}, signInWithPassword: async () => {}, startOAuth: async () => {},
    recovery: { requestPasswordReset: vi.fn(async () => 60), resetPassword: vi.fn(async () => undefined) },
    loadUsage: async () => ({ points: [], calls: [], messages: [] }),
  }
}

/**
 * Mount the real Chat quota host, this package's own shared Platform host, and
 * the account settings page, registered as the account plugin registers them.
 * @returns the runtime, the live account store, the page channel, and the bridge.
 */
async function bench() {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const runtime = await SlotTestRuntime.create()
  disposers.push(() => runtime.dispose())
  const forms = new Map<string, ReturnType<typeof stubConfigForm>['scope']>()
  const formFor = (namespace: string) => {
    let scope = forms.get(namespace)
    if (scope === undefined) {
      scope = stubConfigForm().scope
      forms.set(namespace, scope)
    }
    return scope
  }
  runtime.ctx.provide('configForms', {
    developerTools: { enabled: createSnapshotStore(true) },
    get: formFor,
  } as never)
  runtime.ctx.provide('layout', { openRightbar: () => {}, closeRightbar: () => {} } as never)
  runtime.ctx.provide('sidebarRight', { openResource: () => {}, openTab: () => {} } as never)
  runtime.ctx.provide('sidebarRightTabs', {
    register: () => () => {}, get: () => ({}), subscribe: () => () => {},
  } as never)
  runtime.ctx.provide('resources', { register: () => () => {} } as never)
  runtime.ctx.provide('uiWorkspace', {
    openWorkspace: async (_workspaceId: WorkspaceId, beforeOpen: (id: SessionId) => void) => { beforeOpen(SID) },
    openSession: () => {},
  } as never)
  runtime.remote.provideNamespaces({ session: { openWorkspacePath: async () => ({ ok: true, value: { opened: true } }) } })
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.effect(() => locale.register('settings.account', { en, zh }), 'spec: account dictionaries')
  await runtime.declare({
    'shell.overlay': { kind: 'list', scope: 'root' },
    'settings.section': { kind: 'list', scope: 'root' },
    'conversation.approval.detail': { kind: 'single', scope: 'session' },
  })
  await runtime.mount({ inject: [...injectConversation], apply: applyConversation })
  let descriptor: Parameters<typeof runtime.ctx.uiSession.provide>[0] | undefined
  const provide = runtime.ctx.uiSession.provide.bind(runtime.ctx.uiSession)
  runtime.ctx.uiSession.provide = (next) => { descriptor ??= next; return provide(next) }
  await runtime.mount({ inject: [...injectChat], apply: applyChat })
  if (descriptor === undefined) throw new Error('ui-chat did not provide its standard source')
  const accountSnapshot = createSnapshotStore<AccountSnapshot>({ view: storedView, details: undefined, avatar: undefined, failed: false })
  const account = {
    getSnapshot: () => accountSnapshot.getSnapshot(),
    subscribe: (listener: () => void) => accountSnapshot.subscribe(listener),
  }
  const platform = {
    open: vi.fn<PlatformBridge['open']>(async () => {}),
    setBounds: vi.fn<PlatformBridge['setBounds']>(async () => {}),
    close: vi.fn<PlatformBridge['close']>(async () => {}),
  }
  const pages = createPlatformPages()
  disposers.push(async () => { pages.dispose() })
  // The onboarding recharge flow is a third caller of the same page channel.
  const onboarding = createSnapshotStore<DesktopOnboardingState>({
    status: 'ready', visible: false, creditFunded: false, error: null,
    progress: { version: 1, step: 'welcome', purpose: null, process: null, completion: null, usage: 'compact', developerTools: false },
  })
  let unregisterNotice: (() => void) | undefined
  runtime.ctx.slots.inject('shell.overlay', () => runtime.ctx.slots.register({
    name: 'shell.overlay', id: 'account.platform-page', locale: 'settings.account',
    inject: (): AccountPlatformHostInjected => ({
      platform, hooks: { page: pages }, closePage: () => { pages.close() },
    }),
  }, AccountPlatformHost))
  runtime.ctx.slots.inject('shell.quota-notice', () => {
    const dispose = runtime.ctx.slots.register({
      name: 'shell.quota-notice', locale: 'settings.account',
      select: owner => owner.code === 'ACCOUNT_QUOTA' ? owner : null,
      inject: (): AccountQuotaNoticeInjected => ({ hooks: { account, platformPage: pages }, openPlatformPage: pages.open }),
    }, AccountQuotaNotice)
    unregisterNotice = dispose
    return dispose
  })
  runtime.ctx.slots.inject('settings.section', () => runtime.ctx.slots.register({
    name: 'settings.section', id: 'account', locale: 'settings.account',
    inject: () => sectionOperations(accountSnapshot.getSnapshot(), pages),
  }, AccountSection))
  runtime.ctx.slots.inject('shell.overlay', () => runtime.ctx.slots.register({
    name: 'shell.overlay', id: 'desktop-onboarding', locale: 'settings.account',
    inject: (): DesktopOnboardingInjected => ({
      hooks: { onboarding, account },
      setVisible: () => {},
      openPlatformPage: pages.open,
      update: async () => true, complete: async () => true, retry: async () => true,
    }),
  }, DesktopOnboardingEntry))
  // Retaining the Session subscribes the Chat source, so live failures publish.
  await runtime.sessions.add({ id: SID })
  const reference = runtime.sessions.retain(SID)
  references.push(reference)
  descriptor.resolve(reference.binding)
  runtime.renderSlot('shell.overlay', {})
  runtime.renderSlot('settings.section', { close: () => {} })
  return {
    runtime,
    pages,
    platform,
    account: accountSnapshot,
    onboarding,
    /** Drop the claiming account entry the way a higher-priority one would replace it. */
    removeNoticeEntry: () => { unregisterNotice?.(); unregisterNotice = undefined },
  }
}

/** Publish one live quota failure and flush the resulting React work. */
async function fail(runtime: SlotTestRuntime, seq: number, code: string): Promise<void> {
  await act(async () => { await runtime.sessions.appendEvent(SID, quotaEntry(seq, code)) })
}

describe('quota notice', () => {
  it('shows a quota failure as a toast and does not open a billing page', async () => {
    const b = await bench()
    await fail(b.runtime, 0, 'ACCOUNT_QUOTA')
    expect(screen.getByRole('alert').textContent).toBe(NOTICE)
    expect(b.platform.open).not.toHaveBeenCalled()
    act(() => { b.account.set({ view: { ...storedView, status: 'signed-out' }, details: undefined, avatar: undefined, failed: false }) })
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
