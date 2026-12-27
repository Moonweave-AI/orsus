// @vitest-environment jsdom
import type { GlobalStandardProps } from '@moonweaveai/orsus-client-ui-slots'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { allowAllAccess, bindSnapshotSelector, RemoteError } from '@moonweaveai/orsus-client-test-runtime'
import { Context } from '@moonweaveai/cordis'
import { SettingsSchemaService } from '@moonweaveai/orsus-client-ui-settings/src/client/schema.ts'
import { SettingsDescribeMirror } from '@moonweaveai/orsus-client-ui-settings/src/client/settings-mirror.ts'
import { ConfigFormController } from '@moonweaveai/orsus-client-ui-settings/src/client/config-form.ts'

// Every fixture carries the resource hook the resources plugin merges into GlobalStandardProps.
const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined, reload: () => {} })) as GlobalStandardProps['useResource']
const usePanelInfo: GlobalStandardProps['usePanelInfo'] = selector => selector({ activePanelId: null })

/** Stateless schema service for scope construction in this jsdom fixture. */
const schemaService = new SettingsSchemaService(new Context())
import { WelcomeNotice } from '../src/client/WelcomeNotice.tsx'
import type { WelcomeNoticeProps } from '../src/client/WelcomeNotice.tsx'
import { decodeWelcomeSection, WelcomeNoticeStore } from '../src/client/welcome-store.ts'
import type { WelcomeSection } from '../src/client/welcome-store.ts'
import { zh } from '../src/client/locales.ts'
import {
  WELCOME_NOTICE_ACK_FIELD, WELCOME_NOTICE_SETTINGS_NAMESPACE,
  WELCOME_NOTICE_VERSION,
} from '../src/onboarding-copy.ts'


afterEach(() => {
  cleanup()
  document.getElementById('root')?.remove()
})

/** The settings namespace answers over the Remote carrier, which has no envelope. */
function remoteAnswer<T>(value: T) {
  return { ok: true as const, value }
}

function welcomeView(value: unknown, revision = 0) {
  return {
    ns: WELCOME_NOTICE_SETTINGS_NAMESPACE,
    schema: {},
    value,
    base: {},
    user: {},
    autoGenerate: true, applies: 'live' as const,
    secrets: [],
    revision,
  }
}

type AttentionSnapshot = Parameters<Parameters<WelcomeNoticeProps['useSessionStatus']>[0]>[0]
const noAttention: AttentionSnapshot = new Map()
const useSessionStatus: WelcomeNoticeProps['useSessionStatus'] = selector => selector(noAttention)

function mount(
  version?: string,
  mutateImpl: () => Promise<unknown> = () =>
    Promise.resolve(remoteAnswer(welcomeView({ [WELCOME_NOTICE_ACK_FIELD]: WELCOME_NOTICE_VERSION }, 1))),
) {
  const appRoot = document.createElement('div')
  appRoot.id = 'root'
  document.body.append(appRoot)
  const mutate = vi.fn(mutateImpl)
  const api = {
    settings: {
      describe: () => Promise.resolve(remoteAnswer({
        writable: true,
        hasDocument: false,
        namespaces: [welcomeView(version === undefined ? {} : { [WELCOME_NOTICE_ACK_FIELD]: version })],
      })),
      mutate,
    },
  }
  const ctx = { remote: api } as never
  const mirror = new SettingsDescribeMirror(ctx)
  const scope = new ConfigFormController<WelcomeSection>(
    ctx,
    { namespace: WELCOME_NOTICE_SETTINGS_NAMESPACE, decode: decodeWelcomeSection },
    mirror,
    schemaService,
  )
  const controller = new WelcomeNoticeStore(scope)
  void mirror.load()
  const complete = vi.fn()
  const unusedHook = (() => { throw new Error('unused standard hook') }) as never
  const props: WelcomeNoticeProps = {
    stepId: 'welcome-notice',
    complete,
    openSection: vi.fn(),
    useSessions: unusedHook,
    useSessionStatus,
    usePanelInfo, useSessionRetainInfo: () => undefined, useResource,
    useWorkspaces: unusedHook,
    ...allowAllAccess,
    controller,
    useWelcome: bindSnapshotSelector(controller.store),
    t: (key, params) => Object.entries(params ?? {}).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), zh[key]),
  }
  return { ...render(<WelcomeNotice {...props} />), complete, controller, mirror, mutate, appRoot }
}

describe('WelcomeNotice', () => {
  it('greets, focuses the title and cannot be dismissed by accident', async () => {
    const h = mount()
    const dialog = await screen.findByRole('dialog', { name: zh.welcomeTitle })
    expect(screen.getByText(zh.welcomeBody, { exact: true })).toBeTruthy()
    expect([...dialog.querySelectorAll('button')].map(button => button.textContent)).toEqual([zh.welcomeSkip, zh.welcomeStart])
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: zh.welcomeTitle }))
    expect(h.appRoot.inert).toBe(true)

    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(document.querySelector('[class*="mask"]')!)
    expect(h.complete).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('leads through every card, back and forth, and records the end once', async () => {
    const h = mount()
    await screen.findByRole('dialog')
    const press = (name: string): void => { fireEvent.click(screen.getByRole('button', { name })) }
    press(zh.welcomeStart)
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: zh.guideModelTitle }))
    press(zh.welcomeBack)
    press(zh.welcomeStart)
    const later = [zh.guideWorkTitle, zh.guideFriendsTitle, zh.guidePlacesTitle, zh.guideRulesTitle]
    for (const [index, title] of later.entries()) {
      expect(screen.getByRole('button', { name: zh.welcomeSkip })).toBeTruthy()
      press(zh.welcomeNext)
      expect(screen.getByRole('dialog', { name: title })).toBeTruthy()
      expect(screen.getByRole('img').getAttribute('aria-label')).toBe(`第 ${index + 3} 张，共 6 张`)
    }
    expect(screen.queryByRole('button', { name: zh.welcomeSkip })).toBeNull()
    expect(h.mutate).not.toHaveBeenCalled()
    press(zh.welcomeContinue)
    await act(async () => { await Promise.resolve() })
    expect(h.mutate).toHaveBeenCalledOnce()
    expect(h.complete).toHaveBeenCalledOnce()
  })

  it('requires a fresh acknowledgement after the 0.1 notice', async () => {
    const h = mount('2026-08-13.1')
    await screen.findByRole('dialog')
    fireEvent.click(screen.getByRole('button', { name: zh.welcomeSkip }))
    await act(async () => { await Promise.resolve() })
    expect(h.mutate).toHaveBeenCalledOnce()
    expect(h.complete).toHaveBeenCalledOnce()
  })

  it('skips itself when this exact version was already acknowledged', async () => {
    const h = mount(WELCOME_NOTICE_VERSION)
    await act(async () => {
      await h.mirror.load()
      await h.controller.load()
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(h.complete).toHaveBeenCalledOnce()
  })

  it('keeps the sole action disabled while saving and reports a refused write', async () => {
    let resolveWrite!: (value: unknown) => void
    const write = new Promise<unknown>((resolve) => { resolveWrite = resolve })
    const h = mount(undefined, () => write)
    await screen.findByRole('dialog')
    const action = screen.getByRole<HTMLButtonElement>('button', { name: zh.welcomeSkip })
    fireEvent.click(action)
    expect(action.disabled).toBe(true)
    resolveWrite({
      ok: false,
      error: new RemoteError('settings/rejected', 'read only', { ns: WELCOME_NOTICE_SETTINGS_NAMESPACE }),
    })
    expect((await screen.findByRole('alert')).textContent).toBe(zh.welcomeError)
    expect(h.complete).not.toHaveBeenCalled()
  })
})
