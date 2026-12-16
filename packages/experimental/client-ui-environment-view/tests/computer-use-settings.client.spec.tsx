// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { Context, Service } from '@moonweaveai/cordis'
import { LocaleRuntime, type TranslateNS } from '@moonweaveai/orsus-client-locale/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'
import type { SidebarRightTabDefinition } from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { TypertRemoteContribution } from '@moonweaveai/orsus-typert-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ComputerUseSettingsSnapshot } from '../src/types.ts'
import { ComputerUseSettingsSection } from '../src/client/ComputerUseSettings.tsx'
import { en, NS, zh, type EnvironmentViewKey } from '../src/client/locales.ts'
import type { EnvironmentViewRemote } from '../src/client/model.ts'
import { mountEnvironmentView } from '../src/client/mount.ts'
import { fakeOf, FakeRemote, ok, SESSION, sid } from './support/client-fakes.client.ts'

afterEach(() => {
  cleanup()
})

function makeTranslator(dict: Record<EnvironmentViewKey, string>): TranslateNS<'environmentView'> {
  const table: Record<string, string> = dict
  return ((key: string, params?: Readonly<Record<string, string | number>>): string => {
    let text = table[key] ?? key
    if (params !== undefined) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replaceAll(`{${k}}`, String(v))
      }
    }
    return text
  }) as TranslateNS<'environmentView'>
}

function makeSettingsSnapshot(): ComputerUseSettingsSnapshot {
  return {
    browser: {
      mode: 'builtin-tab',
      separateProfile: true,
      sitePolicyMode: 'any',
      allowedOrigins: ['github.com'],
      blockedOrigins: ['bank.example.com'],
      downloadFolder: '/Users/demo/workspace/downloads',
      partitions: [
        { residentId: 'res-scout', name: 'Scout', partitionKey: 'res-scout', activeTab: true },
      ],
    },
    fullScreen: {
      enabled: true,
      shortcut: 'Control+Alt+Space',
      permissions: [
        { id: 'screen-recording', granted: true, required: true },
        { id: 'accessibility', granted: false, required: true },
        { id: 'microphone', granted: false, required: false },
      ],
      speed: 'balanced',
      confirmationPosture: 'always-confirm-sensitive',
      preferencesText: 'Keep terminal on the right display.',
      voiceMode: 'local',
      voiceModelStatus: 'ready',
      voiceModelLabel: 'Whisper Small (local)',
      firstUseSheetSeen: true,
    },
    agentsComputers: {
      containerRuntime: {
        available: false,
        errorCode: 'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        platform: 'macos',
        message: 'No local container runtime was detected.',
        installOptions: [
          { id: 'orbstack', label: 'OrbStack', command: 'brew install --cask orbstack', recommended: true },
        ],
        canProvisionLocalContainer: false,
        hasAlternativeIsolatedProvider: true,
        otherProviders: ['ssh'],
        defaultSizePreset: 'medium',
      },
      defaultSizePreset: 'medium',
      defaultSource: 'local-docker',
      registryMirror: '',
      idleSleep: '15m',
      keepFilesAndSignIns: true,
      agents: [
        {
          residentId: 'res-scout',
          name: 'Scout',
          hasComputer: true,
          environmentId: 'env-scout-1',
          status: 'running',
          sizePreset: 'medium',
          source: 'local-docker',
        },
        {
          residentId: 'res-analyst',
          name: 'Analyst',
          hasComputer: false,
        },
      ],
    },
  }
}

describe('CU-11 / BT-3 / DK-7 Settings -> Computer use slot and subsections', () => {
  it('registers settings.section (id: computer-use, order: 25) and dock/desk shortcuts in mountEnvironmentView', async () => {
    const ctx = new Context()
    class TestRemote extends Service {
      constructor() { super(ctx, 'remote') }
      async $mount() { return async () => {} }
    }
    new TestRemote()
    ctx.provide('remote.environmentView', new FakeRemote())
    const locale = new LocaleRuntime(ctx)
    ctx.provide('locale', locale)
    ctx.provide('sidebarRightTabs', fakeOf<Context['sidebarRightTabs']>({
      register: (_def: SidebarRightTabDefinition) => () => {},
    }))
    ctx.provide('sidebarRight', fakeOf<Context['sidebarRight']>({
      mounted: createSnapshotStore(SESSION),
      openTab: vi.fn(),
      openTabIn: vi.fn(),
      openSessionTab: vi.fn(),
      resolveOrCreateSession: vi.fn(async () => sid('created')),
    }))
    ctx.provide('uiWorkspace', fakeOf<Context['uiWorkspace']>({ openSession: vi.fn() }))

    const registeredShortcuts: Array<{ readonly id: string; readonly defaults: Record<string, unknown> }> = []
    ctx.provide('shortcuts' as never, {
      register: (cmd: { readonly id: string; readonly defaults: Record<string, unknown> }) => {
        registeredShortcuts.push(cmd)
        return () => {}
      },
    } as never)

    await ctx.plugin(SlotRegistry)
    ctx.slots.register({
      name: 'root',
      children: {
        'sidebar.right.pane.tab': { kind: 'keyed', scope: 'session' },
        'settings.section': { kind: 'list', scope: 'app' },
      },
    } as never, () => null)

    const contribution: TypertRemoteContribution = {
      package: '@moonweaveai/orsus-experimental-client-ui-environment-view',
      descriptors: [],
    }
    const dispose = await mountEnvironmentView(ctx, contribution)

    const settingsEntries = ctx.slots.entries('settings.section')
    expect(settingsEntries).toHaveLength(1)
    expect(settingsEntries[0]?.options).toMatchObject({ id: 'computer-use', order: 25 })
    expect(settingsEntries[0]?.locale).toBe(NS)
    const labelFn = (settingsEntries[0]?.options as { readonly label?: () => string })?.label
    expect(labelFn?.()).toBe(en['settings.sectionTitle'])
    locale.setLocale('zh')
    expect(labelFn?.()).toBe(zh['settings.sectionTitle'])

    expect(registeredShortcuts.map(cmd => cmd.id)).toEqual([
      'computer.dock.toggle',
      'computer.desk.previous',
      'computer.desk.next',
    ])
    expect(registeredShortcuts[0]?.defaults['desktop:macos']).toEqual({ code: 'Backslash', modifiers: ['primary', 'shift'] })
    expect(registeredShortcuts[1]?.defaults['desktop:linux']).toEqual({ code: 'PageUp', modifiers: ['control', 'alt'] })
    expect(registeredShortcuts[2]?.defaults['desktop:linux']).toEqual({ code: 'PageDown', modifiers: ['control', 'alt'] })

    await dispose()
    await ctx.fiber.dispose()
  })

  it('renders Browser (BT-3), Full screen (CU-11), and Agents computers (DK-7) controls and wires all actions', async () => {
    let state = makeSettingsSnapshot()
    const base = new FakeRemote()
    const updateComputerUseSettings = vi.fn<NonNullable<EnvironmentViewRemote['updateComputerUseSettings']>>((_sid, patch) => {
      state = {
        browser: { ...state.browser, ...patch.browser },
        fullScreen: { ...state.fullScreen, ...patch.fullScreen },
        agentsComputers: { ...state.agentsComputers, ...patch.agentsComputers },
      }
      return Promise.resolve(ok(state))
    })
    const clearAgentBrowserPartition = vi.fn<NonNullable<EnvironmentViewRemote['clearAgentBrowserPartition']>>(() => Promise.resolve(ok(undefined)))
    const saveScreenPreferences = vi.fn<NonNullable<EnvironmentViewRemote['saveScreenPreferences']>>((_sid, text) => Promise.resolve(ok(text)))
    const resetFirstUseSheet = vi.fn<NonNullable<EnvironmentViewRemote['resetFirstUseSheet']>>(() => Promise.resolve(ok(undefined)))
    const reprobeContainerRuntime = vi.fn<NonNullable<EnvironmentViewRemote['reprobeContainerRuntime']>>(() =>
      Promise.resolve(ok({ ...state.agentsComputers.containerRuntime, available: true, runtime: 'OrbStack', canProvisionLocalContainer: true })))
    const deskLifecycle = vi.fn<NonNullable<EnvironmentViewRemote['deskLifecycle']>>(() =>
      Promise.resolve(ok({
        desks: [],
        activeDeskId: 'mine',
        agentsWithoutComputer: [],
        containerRuntime: state.agentsComputers.containerRuntime,
        thumbnailIntervalMs: 2000,
        thumbnailWidth: 152,
        thumbnailHeight: 95,
      })))
    const remote: EnvironmentViewRemote = Object.assign(base, {
      getComputerUseSettings: vi.fn<NonNullable<EnvironmentViewRemote['getComputerUseSettings']>>(() => Promise.resolve(ok(state))),
      updateComputerUseSettings,
      clearAgentBrowserPartition,
      saveScreenPreferences,
      resetFirstUseSheet,
      reprobeContainerRuntime,
      deskLifecycle,
    })
    const onOpenSystemSettings = vi.fn()
    const onTryFullScreen = vi.fn()

    const view = render(
      <ComputerUseSettingsSection
        remote={remote}
        resolveSessionId={() => Promise.resolve(SESSION)}
        onOpenSystemSettings={onOpenSystemSettings}
        onTryFullScreen={onTryFullScreen}
        t={makeTranslator(en)}
      />,
    )

    await view.findByTestId('settings-computer-use-section')
    await vi.waitFor(() => {
      expect(view.container.querySelector('[data-cu-browser-mode]')).not.toBeNull()
    })

    // 1. Browser (BT-3): site policy, origins, downloads path, partition clear.
    expect(view.container.querySelector('[data-cu-downloads-folder]')?.textContent).toBe('/Users/demo/workspace/downloads')
    fireEvent.change(view.container.querySelector('[data-cu-site-policy]')!, { target: { value: 'listed-only' } })
    await vi.waitFor(() => {
      expect(updateComputerUseSettings).toHaveBeenCalledWith(SESSION, { browser: { sitePolicyMode: 'listed-only' } }, expect.any(AbortSignal))
    })
    fireEvent.click(view.container.querySelector('[data-cu-clear-partition="res-scout"]')!)
    await vi.waitFor(() => {
      expect(clearAgentBrowserPartition).toHaveBeenCalledWith(SESSION, 'res-scout', expect.any(AbortSignal))
    })

    // 2. Full screen (CU-11): shortcut recorder, OS permissions + Open System Settings, Show again, preferences, voice, privacy notice.
    const recordBtn = view.container.querySelector<HTMLButtonElement>('[data-cu-shortcut-record]')!
    fireEvent.click(recordBtn)
    fireEvent.keyDown(recordBtn, { code: 'KeyG', key: 'g', ctrlKey: true, altKey: true })
    await vi.waitFor(() => {
      expect(updateComputerUseSettings).toHaveBeenCalledWith(SESSION, { fullScreen: { shortcut: 'Control+Alt+G' } }, expect.any(AbortSignal))
    })

    fireEvent.click(view.container.querySelector('[data-open-system-settings="accessibility"]')!)
    expect(onOpenSystemSettings).toHaveBeenCalledWith('accessibility')

    fireEvent.click(view.container.querySelector('[data-cu-try-it]')!)
    expect(onTryFullScreen).toHaveBeenCalledTimes(1)

    fireEvent.click(view.container.querySelector('[data-cu-show-again]')!)
    await vi.waitFor(() => {
      expect(resetFirstUseSheet).toHaveBeenCalledWith(SESSION, expect.any(AbortSignal))
      expect(onTryFullScreen).toHaveBeenCalledTimes(2)
    })

    // Per Chapter 01, confirmation posture is fixed by autonomy/product and not a Settings control here.
    expect(view.queryByLabelText(en['settings.fullScreen.confirmPostureLabel'])).toBeNull()

    const prefsArea = view.container.querySelector<HTMLTextAreaElement>('[data-cu-preferences-editor] textarea')!
    fireEvent.change(prefsArea, { target: { value: 'Ask before sending email.' } })
    fireEvent.click(view.container.querySelector('[data-cu-preferences-save]')!)
    await vi.waitFor(() => {
      expect(saveScreenPreferences).toHaveBeenCalledWith(SESSION, 'Ask before sending email.', expect.any(AbortSignal))
    })

    expect(view.container.querySelector('[data-cu-privacy-notice]')?.textContent).toContain('excludes its own windows')

    // 3. Agents' computers (DK-7): DK-4 runtime onboarding + Re-probe, default size/source, agent removal ConfirmDialog.
    expect(view.container.querySelector('[data-cu-runtime-guidance]')).not.toBeNull()
    fireEvent.click(view.container.querySelector('[data-cu-reprobe-runtime]')!)
    await vi.waitFor(() => {
      expect(reprobeContainerRuntime).toHaveBeenCalledWith(SESSION, expect.any(AbortSignal))
    })

    fireEvent.change(view.container.querySelector('[data-cu-default-size]')!, { target: { value: 'large' } })
    await vi.waitFor(() => {
      expect(updateComputerUseSettings).toHaveBeenCalledWith(SESSION, { agentsComputers: { defaultSizePreset: 'large' } }, expect.any(AbortSignal))
    })

    // Toggling off Scout's computer opens ConfirmDialog instead of deleting immediately.
    const scoutSwitch = view.getByRole('switch', { name: 'Scout' })
    fireEvent.click(scoutSwitch)
    const confirmRemove = await view.findByRole('button', { name: en['settings.computers.removeAgentConfirm'] })
    expect(deskLifecycle).not.toHaveBeenCalled()
    fireEvent.click(confirmRemove)
    await vi.waitFor(() => {
      expect(deskLifecycle).toHaveBeenCalledWith(
        SESSION,
        { action: 'remove', residentId: 'res-scout', environmentId: 'env-scout-1', confirmed: true },
        expect.any(AbortSignal),
      )
    })
  })

  it('shows a calm Screen Recording warning banner when Screen Recording permission is missing', async () => {
    const baseSnapshot = makeSettingsSnapshot()
    const missing = {
      ...baseSnapshot,
      fullScreen: {
        ...baseSnapshot.fullScreen,
        permissions: baseSnapshot.fullScreen.permissions.map(p =>
          p.id === 'screen-recording' ? { ...p, granted: false } : p),
      },
    }
    const base = new FakeRemote()
    const remote: EnvironmentViewRemote = Object.assign(base, {
      getComputerUseSettings: vi.fn<NonNullable<EnvironmentViewRemote['getComputerUseSettings']>>(() => Promise.resolve(ok(missing))),
    })
    const onOpenSystemSettings = vi.fn()
    const view = render(
      <ComputerUseSettingsSection
        remote={remote}
        resolveSessionId={() => Promise.resolve(SESSION)}
        onOpenSystemSettings={onOpenSystemSettings}
        t={makeTranslator(en)}
      />,
    )
    const banner = await vi.waitFor(() => {
      const node = view.container.querySelector('[data-cu-perm-banner]')
      expect(node).not.toBeNull()
      return node!
    })
    expect(banner.textContent).toContain(en['settings.fullScreen.permBannerMissing'])
    fireEvent.click(view.container.querySelector('[data-cu-perm-banner-open]')!)
    expect(onOpenSystemSettings).toHaveBeenCalledWith('screen-recording')
  })
})
