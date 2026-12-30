// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { Context, Service } from '@moonweaveai/cordis'
import { LocaleRuntime, type TranslateNS } from '@moonweaveai/orsus-client-locale/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'
import type { SidebarRightTabDefinition } from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { TypertRemoteContribution } from '@moonweaveai/orsus-typert-protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComputerUseSettingsSnapshot } from '../src/types.ts'
import { ComputerUseSettingsSection } from '../src/client/ComputerUseSettings.tsx'
import { en, NS, zh, type EnvironmentViewKey } from '../src/client/locales.ts'
import type { EnvironmentViewRemote } from '../src/client/model.ts'
import { mountEnvironmentView } from '../src/client/mount.ts'
import { fakeOf, FakeRemote, ok, SESSION, sid } from './support/client-fakes.client.ts'

// jsdom has no CSS.escape, which the shared Select's popover needs.
beforeEach(() => {
  if (typeof CSS === 'undefined') vi.stubGlobal('CSS', { escape: (value: string) => value })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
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
      modes: ['builtin-tab', 'external-browser'],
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
      preferencesText: 'Keep terminal on the right display.',
      voiceMode: 'local',
      voiceModes: ['local', 'cloud'],
      voiceModelStatus: 'ready',
      voiceModelLabel: 'Offline streaming provider',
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
      'pane.open.environment',
      'computer.dock.toggle',
      'computer.fullscreen.toggle',
      'computer.desk.previous',
      'computer.desk.next',
    ])
    expect(registeredShortcuts[1]?.defaults).toEqual({})
    expect(registeredShortcuts[3]?.defaults['desktop:linux']).toEqual({ code: 'PageUp', modifiers: ['control', 'alt'] })
    expect(registeredShortcuts[4]?.defaults['desktop:linux']).toEqual({ code: 'PageDown', modifiers: ['control', 'alt'] })

    await dispose()
    await ctx.fiber.dispose()
  })

  it('keeps edits and performs one read across repeated injections of the same session', async () => {
    const snapshot = makeSettingsSnapshot()
    const getComputerUseSettings = vi.fn<NonNullable<EnvironmentViewRemote['getComputerUseSettings']>>()
      .mockResolvedValue(ok(snapshot))
    const remote = Object.assign(new FakeRemote(), { getComputerUseSettings })
    const section = () => (
      <ComputerUseSettingsSection
        useMountedSession={select => select(undefined)}
        remote={remote}
        resolveSessionId={() => Promise.resolve(SESSION)}
        t={makeTranslator(en)}
      />
    )
    const view = render(section())
    await view.findByDisplayValue(snapshot.fullScreen.preferencesText)
    const mirror = view.container.querySelector<HTMLInputElement>('[data-cu-registry-mirror]')!
    fireEvent.change(mirror, { target: { value: 'https://editing.example' } })
    for (let i = 0; i < 8; i++) {
      await act(async () => { view.rerender(section()) })
    }
    expect(getComputerUseSettings).toHaveBeenCalledTimes(1)
    expect(view.getByDisplayValue('https://editing.example')).toBe(mirror)
  })

  it('runs the computer-use check and shows each step in the same words as the desktop notices', async () => {
    const snapshot = makeSettingsSnapshot()
    const getComputerUseSettings = vi.fn<NonNullable<EnvironmentViewRemote['getComputerUseSettings']>>()
      .mockResolvedValue(ok(snapshot))
    const checkComputerUse = vi.fn<NonNullable<EnvironmentViewRemote['checkComputerUse']>>().mockResolvedValue(ok([
      { id: 'load', ok: true },
      { id: 'picture', ok: false, screenState: 'HOST_SCREEN_NO_DISPLAY', detail: 'EnumDisplayDevicesW' },
    ]))
    const view = render(
      <ComputerUseSettingsSection
        useMountedSession={select => select(undefined)}
        remote={Object.assign(new FakeRemote(), { getComputerUseSettings, checkComputerUse })}
        resolveSessionId={() => Promise.resolve(SESSION)}
        t={makeTranslator(en)}
      />,
    )
    await view.findByDisplayValue(snapshot.fullScreen.preferencesText)
    await act(async () => { fireEvent.click(view.container.querySelector('[data-cu-check]')!) })
    const steps = view.container.querySelectorAll('[data-check-step]')
    expect(steps[0]?.textContent).toContain('Works')
    expect(steps[1]?.textContent).toContain(en['dockSize.hostNoDisplay'])
    expect(steps[1]?.querySelector('details')?.open).toBe(false)
  })

  it('shows the progress of a computer setup by itself and keeps what is being typed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const snapshot = makeSettingsSnapshot()
      const at = (percent: number): ComputerUseSettingsSnapshot => ({
        ...snapshot,
        agentsComputers: {
          ...snapshot.agentsComputers,
          containerRuntime: { ...snapshot.agentsComputers.containerRuntime, setup: { stage: 'download-image', percent } },
        },
      })
      const getComputerUseSettings = vi.fn<NonNullable<EnvironmentViewRemote['getComputerUseSettings']>>()
        .mockResolvedValueOnce(ok(snapshot)).mockResolvedValueOnce(ok(at(10))).mockResolvedValue(ok(at(60)))
      const view = render(<ComputerUseSettingsSection
        useMountedSession={select => select(undefined)}
        remote={Object.assign(new FakeRemote(), { getComputerUseSettings })}
        resolveSessionId={() => Promise.resolve(SESSION)}
        t={makeTranslator(en)}
      />)
      await view.findByDisplayValue(snapshot.fullScreen.preferencesText)
      const mirror = view.container.querySelector<HTMLInputElement>('[data-cu-registry-mirror]')!
      fireEvent.change(mirror, { target: { value: 'https://editing.example' } })
      await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
      expect(view.container.textContent).toContain('10%')
      await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
      expect(view.container.textContent).toContain('60%')
      expect(view.getByDisplayValue('https://editing.example')).toBe(mirror)
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancels obsolete probes and ignores late results after the active session changes', async () => {
    const snapshot = makeSettingsSnapshot()
    const pending = Promise.withResolvers<ReturnType<typeof ok<ComputerUseSettingsSnapshot>>>()
    const getComputerUseSettings = vi.fn<NonNullable<EnvironmentViewRemote['getComputerUseSettings']>>()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(ok(snapshot))
    const remote = Object.assign(new FakeRemote(), { getComputerUseSettings })
    const section = (id: typeof SESSION) => (
      <ComputerUseSettingsSection
        useMountedSession={select => select(undefined)}
        remote={remote}
        resolveSessionId={() => Promise.resolve(id)}
        t={makeTranslator(en)}
      />
    )
    const view = render(section(SESSION))
    await waitFor(() => { expect(getComputerUseSettings).toHaveBeenCalledTimes(1) })
    view.rerender(section(sid('second')))
    await view.findByDisplayValue(snapshot.fullScreen.preferencesText)
    expect(getComputerUseSettings.mock.calls[0]?.[1].aborted).toBe(true)
    await act(async () => {
      pending.resolve(ok({ ...snapshot, fullScreen: { ...snapshot.fullScreen, preferencesText: 'old session' } }))
    })
    expect(view.queryByDisplayValue('old session')).toBeNull()
    expect(view.getByDisplayValue(snapshot.fullScreen.preferencesText)).toBeDefined()
  })

  it('reads only the capturing frame microphone status and observes grant and revocation without recording', async () => {
    const status = Object.assign(new EventTarget(), { state: 'prompt' })
    const query = vi.fn(async () => status)
    const getUserMedia = vi.fn()
    const off = vi.spyOn(status, 'removeEventListener')
    vi.stubGlobal('navigator', { permissions: { query }, mediaDevices: { getUserMedia } })
    const snapshot = makeSettingsSnapshot()
    const getComputerUseSettings = vi.fn<NonNullable<EnvironmentViewRemote['getComputerUseSettings']>>()
      .mockResolvedValue(ok({ ...snapshot, fullScreen: {
        ...snapshot.fullScreen, permissions: [{ id: 'microphone', required: false, granted: true }],
      } }))
    const remote = Object.assign(new FakeRemote(), { getComputerUseSettings })
    const view = render(
      <ComputerUseSettingsSection
        useMountedSession={select => select(SESSION)}
        remote={remote}
        resolveSessionId={() => Promise.resolve(SESSION)}
        t={makeTranslator(en)}
      />,
    )
    await view.findByText(en['settings.fullScreen.perm.missing'])
    expect(query).toHaveBeenCalledWith({ name: 'microphone' })
    const row = view.container.querySelector('[data-perm-id="microphone"]')
    for (const state of ['granted', 'denied']) {
      status.state = state
      act(() => { status.dispatchEvent(new Event('change')) })
      expect(row?.hasAttribute('data-granted')).toBe(state === 'granted')
    }
    expect(getUserMedia).not.toHaveBeenCalled()
    view.unmount()
    expect(off).toHaveBeenCalledWith('change', expect.any(Function))
  })

  it('clears prior drafts before resolving an unmounted session and retries a failed resolution', async () => {
    const snapshot = makeSettingsSnapshot()
    const getComputerUseSettings = vi.fn<NonNullable<EnvironmentViewRemote['getComputerUseSettings']>>()
      .mockResolvedValue(ok(snapshot))
    const remote = Object.assign(new FakeRemote(), { getComputerUseSettings })
    const resolveSessionId = vi.fn<() => Promise<typeof SESSION>>()
      .mockRejectedValueOnce(new Error('Session unavailable'))
      .mockResolvedValueOnce(sid('next'))
    const section = (mounted?: typeof SESSION) => (
      <ComputerUseSettingsSection
        useMountedSession={select => select(mounted)}
        remote={remote}
        resolveSessionId={resolveSessionId}
        t={makeTranslator(en)}
      />
    )
    const view = render(section(SESSION))
    await view.findByDisplayValue(snapshot.fullScreen.preferencesText)
    expect(resolveSessionId).not.toHaveBeenCalled()
    view.rerender(section())
    expect(view.queryByDisplayValue(snapshot.fullScreen.preferencesText)).toBeNull()
    await view.findByText(en['settings.loadFailed'])
    fireEvent.click(view.getByRole('button', { name: en['settings.retry'] }))
    await view.findByDisplayValue(snapshot.fullScreen.preferencesText)
    expect(getComputerUseSettings).toHaveBeenLastCalledWith(sid('next'), expect.any(AbortSignal))
  })

  it('reports unavailable without an error retry when getComputerUseSettings is absent, and times out when resolveSessionId hangs', async () => {
    const resolveNever = vi.fn<() => Promise<typeof SESSION>>(() => new Promise(() => {}))
    const absent = render(
      <ComputerUseSettingsSection
        useMountedSession={select => select(undefined)}
        remote={new FakeRemote()}
        resolveSessionId={resolveNever}
        t={makeTranslator(en)}
      />,
    )
    await absent.findByText(en['settings.unavailable'])
    expect(absent.queryByRole('alert')).toBeNull()
    expect(absent.queryByRole('button', { name: en['settings.retry'] })).toBeNull()
    expect(resolveNever).not.toHaveBeenCalled()
    absent.unmount()

    vi.useFakeTimers()
    try {
      const getComputerUseSettings = vi.fn<NonNullable<EnvironmentViewRemote['getComputerUseSettings']>>()
      const remote = Object.assign(new FakeRemote(), { getComputerUseSettings })
      const view = render(
        <ComputerUseSettingsSection
          useMountedSession={select => select(undefined)}
          remote={remote}
          resolveSessionId={resolveNever}
          t={makeTranslator(en)}
        />,
      )
      await act(async () => { await vi.advanceTimersByTimeAsync(10_100) })
      expect(view.getByText(en['settings.loadFailed'])).toBeTruthy()
      expect(view.getByRole('button', { name: en['settings.retry'] })).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['closed', en['settings.saveFailed']],
    [new Error('Only a manager can remove it'), 'Only a manager can remove it'],
  ])('says why removing an agent computer failed: %s', async (thrown, shown) => {
    const getComputerUseSettings = vi.fn<NonNullable<EnvironmentViewRemote['getComputerUseSettings']>>()
      .mockResolvedValue(ok(makeSettingsSnapshot()))
    const deskLifecycle = vi.fn<NonNullable<EnvironmentViewRemote['deskLifecycle']>>().mockRejectedValue(thrown)
    const view = render(
      <ComputerUseSettingsSection
        useMountedSession={select => select(SESSION)}
        remote={Object.assign(new FakeRemote(), { getComputerUseSettings, deskLifecycle })}
        resolveSessionId={() => Promise.resolve(SESSION)}
        t={makeTranslator(en)}
      />,
    )
    fireEvent.click(await view.findByRole('switch', { name: 'Scout' }))
    fireEvent.click(await view.findByRole('button', { name: en['settings.computers.removeAgentConfirm'] }))
    await view.findByText(shown)
    expect(view.queryByText(en['settings.saved'])).toBeNull()
  })

  it('disables unavailable voice modes and never claims a failed provider change was saved', async () => {
    const snap = makeSettingsSnapshot()
    const getComputerUseSettings = vi.fn<NonNullable<EnvironmentViewRemote['getComputerUseSettings']>>()
      .mockResolvedValue(ok({ ...snap, fullScreen: { ...snap.fullScreen, voiceModes: ['local'] } }))
    const updateComputerUseSettings = vi.fn<NonNullable<EnvironmentViewRemote['updateComputerUseSettings']>>()
      .mockRejectedValue(new Error('Provider change refused'))
    const remote = Object.assign(new FakeRemote(), { getComputerUseSettings, updateComputerUseSettings })
    const section = (id: typeof SESSION) => (
      <ComputerUseSettingsSection
        useMountedSession={select => select(id)}
        remote={remote}
        resolveSessionId={() => Promise.resolve(id)}
        t={makeTranslator(en)}
      />
    )
    const view = render(section(SESSION))
    await view.findAllByText(en['settings.fullScreen.voiceLabel'])
    fireEvent.click(view.container.querySelector('[data-cu-voice-mode] button')!)
    const option = await view.findByRole('option', { name: en['settings.fullScreen.voice.cloud'] })
    expect(option.getAttribute('aria-disabled')).toBe('true')
    fireEvent.keyDown(option, { key: 'Escape' })
    expect(updateComputerUseSettings).not.toHaveBeenCalled()
    getComputerUseSettings.mockResolvedValue(ok(snap))
    const next = sid('with-cloud')
    view.rerender(section(next))
    await view.findAllByText(en['settings.fullScreen.voiceLabel'])
    const mode = view.container.querySelector('[data-cu-voice-mode] button')!
    fireEvent.click(mode)
    fireEvent.click(await view.findByRole('option', { name: en['settings.fullScreen.voice.cloud'] }))
    await view.findByText(en['settings.fullScreen.voiceSaveFailed'])
    expect(mode.textContent).toContain(en['settings.fullScreen.voice.local'])
    expect(mode.textContent).not.toContain(en['settings.fullScreen.voice.cloud'])
    expect(updateComputerUseSettings).toHaveBeenCalledWith(next, { fullScreen: { voiceMode: 'cloud' } }, expect.any(AbortSignal))
    expect(view.queryByText(en['settings.saved'])).toBeNull()
  })

  it('leaves other settings available and retries a failed preference read before allowing saves', async () => {
    const snapshot = makeSettingsSnapshot()
    const getComputerUseSettings = vi.fn<NonNullable<EnvironmentViewRemote['getComputerUseSettings']>>()
      .mockResolvedValueOnce(ok({
        ...snapshot, fullScreen: { ...snapshot.fullScreen, preferencesText: '', preferencesUnavailable: true },
      }))
      .mockResolvedValueOnce(ok(snapshot))
    const remote = Object.assign(new FakeRemote(), { getComputerUseSettings })
    const view = render(
      <ComputerUseSettingsSection
        useMountedSession={select => select(undefined)}
        remote={remote}
        resolveSessionId={() => Promise.resolve(SESSION)}
        t={makeTranslator(en)}
      />,
    )
    await view.findByText(en['settings.fullScreen.prefsUnavailable'])
    expect(view.container.querySelector('[data-cu-browser-mode]')).not.toBeNull()
    expect(view.container.querySelector<HTMLButtonElement>('[data-cu-preferences-save]')?.disabled).toBe(true)
    fireEvent.click(view.getByRole('button', { name: en['settings.retry'] }))
    await view.findByDisplayValue(snapshot.fullScreen.preferencesText)
    expect(view.container.querySelector<HTMLButtonElement>('[data-cu-preferences-save]')?.disabled).toBe(false)
  })

  it('lists always-allowed apps with their place, removes one, and then shows the empty state', async () => {
    const snapshot = makeSettingsSnapshot()
    const app = { id: 'a'.repeat(64), name: 'Editor', executablePath: 'C:\\Program Files\\Editor\\editor.exe', grantedAt: Date.UTC(2026, 11, 27) }
    const updateComputerUseSettings = vi.fn<NonNullable<EnvironmentViewRemote['updateComputerUseSettings']>>()
      .mockResolvedValue(ok({ ...snapshot, allowedApps: [] }))
    const remote = Object.assign(new FakeRemote(), {
      getComputerUseSettings: vi.fn<NonNullable<EnvironmentViewRemote['getComputerUseSettings']>>()
        .mockResolvedValue(ok({ ...snapshot, allowedApps: [app] })),
      updateComputerUseSettings,
    })
    const view = render(
      <ComputerUseSettingsSection
        useMountedSession={select => select(SESSION)}
        remote={remote}
        resolveSessionId={() => Promise.resolve(SESSION)}
        t={makeTranslator(zh)}
      />,
    )
    await view.findByText(zh['settings.apps.title'])
    expect(view.getByText(app.executablePath)).toBeTruthy()
    expect(view.getByText(zh['settings.apps.since'].replace('{date}', new Date(app.grantedAt).toLocaleDateString()))).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: '移除 Editor' }))
    await view.findByText(zh['settings.apps.emptyTitle'])
    expect(updateComputerUseSettings).toHaveBeenCalledWith(SESSION, { removeAllowedApp: app.id }, expect.any(AbortSignal))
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
    const saveScreenPreferences = vi.fn<NonNullable<EnvironmentViewRemote['saveScreenPreferences']>>((_sid, text) => Promise.resolve(ok(text.trim())))
    const resetFirstUseSheet = vi.fn<NonNullable<EnvironmentViewRemote['resetFirstUseSheet']>>(() => Promise.resolve(ok(undefined)))
    const reprobeContainerRuntime = vi.fn<NonNullable<EnvironmentViewRemote['reprobeContainerRuntime']>>(() =>
      Promise.resolve(ok({ ...state.agentsComputers.containerRuntime, available: true, runtime: 'OrbStack', canProvisionLocalContainer: true })))
    const deskLifecycle = vi.fn<NonNullable<EnvironmentViewRemote['deskLifecycle']>>(() =>
      Promise.resolve(ok({
        desks: [],
        activeDeskId: 'mine',
        agentsWithoutComputer: [],
        containerRuntime: state.agentsComputers.containerRuntime,
        newComputer: { sizePreset: 'medium', source: 'local-docker', registryMirror: '' },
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
        useMountedSession={select => select(SESSION)}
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

    const prefsArea = view.container.querySelector<HTMLTextAreaElement>('[data-cu-preferences-editor] textarea')!
    // Every row of the hairline lists is named for the row padding, the preferences block included.
    expect(prefsArea.closest('[data-cu-preferences-editor]')?.parentElement?.className).toContain('flatRow')
    fireEvent.change(prefsArea, { target: { value: ' Ask before sending email. ' } })
    // 1. Browser (BT-3): site policy, origins, downloads path, partition clear.
    expect(view.container.querySelector('[data-cu-downloads-folder]')?.textContent).toBe('/Users/demo/workspace/downloads')
    fireEvent.change(view.container.querySelector('[data-cu-site-policy] select')!, { target: { value: 'listed-only' } })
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

    expect(prefsArea.value).toBe(' Ask before sending email. ')
    fireEvent.click(view.container.querySelector('[data-cu-preferences-save]')!)
    await vi.waitFor(() => {
      expect(saveScreenPreferences).toHaveBeenCalledWith(SESSION, ' Ask before sending email. ', expect.any(AbortSignal))
      expect(prefsArea.value).toBe('Ask before sending email.')
    })

    expect(view.container.querySelector('[data-cu-privacy-notice]')?.textContent).toContain('excludes its own windows')

    // 3. Agents' computers (DK-7): DK-4 runtime onboarding + Re-probe, default size/source, agent removal ConfirmDialog.
    expect(view.container.querySelector('[data-cu-runtime-guidance]')).not.toBeNull()
    fireEvent.click(view.container.querySelector('[data-cu-reprobe-runtime]')!)
    await vi.waitFor(() => {
      expect(reprobeContainerRuntime).toHaveBeenCalledWith(SESSION, expect.any(AbortSignal))
    })

    fireEvent.change(view.container.querySelector('[data-cu-default-size] select')!, { target: { value: 'large' } })
    await vi.waitFor(() => {
      expect(updateComputerUseSettings).toHaveBeenCalledWith(SESSION, { agentsComputers: { defaultSizePreset: 'large' } }, expect.any(AbortSignal))
    })

    // The Host always keeps these two on; switching one off says why and changes nothing.
    const calls = updateComputerUseSettings.mock.calls.length
    for (const [name, reason] of [
      [en['settings.browser.profileLabel'], en['settings.browser.profileAlways']],
      [en['settings.computers.keepFilesLabel'], en['settings.computers.keepFilesAlways']],
    ] as const) {
      fireEvent.click(view.getByRole('switch', { name }))
      expect(view.getAllByRole('status').map(notice => notice.textContent)).toContain(reason)
      expect(view.getByRole('switch', { name }).getAttribute('aria-checked')).toBe('true')
    }
    expect(updateComputerUseSettings.mock.calls).toHaveLength(calls)

    const mirror = view.container.querySelector<HTMLInputElement>('[data-cu-registry-mirror]')!
    fireEvent.blur(mirror)
    expect(updateComputerUseSettings).toHaveBeenCalledTimes(calls)
    fireEvent.change(mirror, { target: { value: ' mirror.example.com ' } })
    fireEvent.blur(mirror)
    await vi.waitFor(() => {
      expect(updateComputerUseSettings).toHaveBeenLastCalledWith(SESSION, { agentsComputers: { registryMirror: 'mirror.example.com' } }, expect.any(AbortSignal))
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
        useMountedSession={select => select(SESSION)}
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

  it('shows Status unavailable without warning banners or dead buttons when permissions are unknown and surfaces Try it failures', async () => {
    const baseSnapshot = makeSettingsSnapshot()
    const webSnapshot: ComputerUseSettingsSnapshot = {
      ...baseSnapshot,
      browser: { ...baseSnapshot.browser, partitions: [] },
      fullScreen: {
        ...baseSnapshot.fullScreen,
        permissions: [
          { id: 'screen-recording', granted: false, status: 'unknown', required: true },
          { id: 'accessibility', granted: false, status: 'unknown', required: true },
        ],
      },
    }
    const remote: EnvironmentViewRemote = Object.assign(new FakeRemote(), {
      getComputerUseSettings: vi.fn<NonNullable<EnvironmentViewRemote['getComputerUseSettings']>>(() => Promise.resolve(ok(webSnapshot))),
    })
    const onTryFullScreen = vi.fn(async () => {
      throw new Error('Full-screen mode unavailable')
    })
    const view = render(
      <ComputerUseSettingsSection
        useMountedSession={select => select(SESSION)}
        remote={remote}
        resolveSessionId={() => Promise.resolve(SESSION)}
        onTryFullScreen={onTryFullScreen}
        t={makeTranslator(en)}
      />,
    )
    await view.findByTestId('settings-computer-use-section')
    await waitFor(() => {
      expect(view.getAllByText(en['settings.fullScreen.perm.unknown']).length).toBeGreaterThanOrEqual(2)
    })
    expect(view.container.querySelector('[data-cu-perm-banner]')).toBeNull()
    expect(view.container.querySelector('[data-open-system-settings]')).toBeNull()
    expect(view.queryByText(en['settings.browser.partitionsLabel'])).toBeNull()

    fireEvent.click(view.container.querySelector('[data-cu-try-it]')!)
    await waitFor(() => {
      expect(view.getByRole('alert').textContent).toBe('Full-screen mode unavailable')
    })
    fireEvent.click(view.getByRole('button', { name: 'Dismiss error' }))
    expect(view.queryByRole('alert')).toBeNull()
    fireEvent.click(view.container.querySelector('[data-cu-try-it]')!)
    await waitFor(() => {
      expect(view.getByRole('alert').textContent).toBe('Full-screen mode unavailable')
    })
  })

  it('ignores Chinese IME composition and Windows AltGraph while recording a shortcut', async () => {
    const updateComputerUseSettings = vi.fn<NonNullable<EnvironmentViewRemote['updateComputerUseSettings']>>(
      () => Promise.resolve(ok(makeSettingsSnapshot())),
    )
    const remote: EnvironmentViewRemote = Object.assign(new FakeRemote(), {
      getComputerUseSettings: vi.fn<NonNullable<EnvironmentViewRemote['getComputerUseSettings']>>(
        () => Promise.resolve(ok(makeSettingsSnapshot())),
      ),
      updateComputerUseSettings,
    })
    const view = render(
      <ComputerUseSettingsSection
        useMountedSession={select => select(SESSION)}
        remote={remote}
        resolveSessionId={() => Promise.resolve(SESSION)}
        t={makeTranslator(en)}
      />,
    )
    const recordBtn = await vi.waitFor(() => {
      const btn = view.container.querySelector<HTMLButtonElement>('[data-cu-shortcut-record]')
      expect(btn).not.toBeNull()
      return btn!
    })
    expect(en['settings.fullScreen.openSystemSettings']).toBe('Open system settings')
    fireEvent.click(recordBtn)
    fireEvent.keyDown(recordBtn, { code: 'ShiftLeft', key: 'Process', shiftKey: true, keyCode: 229 })
    fireEvent.keyDown(recordBtn, { code: 'AltRight', key: 'AltGraph', ctrlKey: true, altKey: true })
    const altGrKey = new KeyboardEvent('keydown', {
      bubbles: true, cancelable: true, code: 'KeyG', key: 'g', ctrlKey: true, altKey: true, modifierAltGraph: true,
    })
    recordBtn.dispatchEvent(altGrKey)
    expect(updateComputerUseSettings).not.toHaveBeenCalled()
    fireEvent.keyDown(recordBtn, { code: 'Space', key: ' ', ctrlKey: true, shiftKey: true })
    await waitFor(() => {
      expect(updateComputerUseSettings).toHaveBeenCalledWith(
        SESSION, { fullScreen: { shortcut: 'Control+Shift+Space' } }, expect.any(AbortSignal),
      )
    })
  })
})

it('tells the person how to leave a stale macOS grant and probes again on request', async () => {
  const snapshot = makeSettingsSnapshot()
  const getComputerUseSettings = vi.fn<NonNullable<EnvironmentViewRemote['getComputerUseSettings']>>()
    .mockResolvedValue(ok({ ...snapshot, fullScreen: {
      ...snapshot.fullScreen, screenState: 'HOST_SCREEN_PERMISSION_REQUIRED', grantHolder: { kind: 'app', path: '/Applications/Orsus.app' },
    } }))
  const remote = Object.assign(new FakeRemote(), { getComputerUseSettings })
  const view = render(
    <ComputerUseSettingsSection
      useMountedSession={select => select(SESSION)}
      remote={remote}
      resolveSessionId={() => Promise.resolve(SESSION)}
      t={makeTranslator(en)}
    />,
  )
  await view.findByText(/press the minus .* This copy: \/Applications\/Orsus\.app/u)
  const before = getComputerUseSettings.mock.calls.length
  fireEvent.click(view.container.querySelector('[data-cu-check-again]')!)
  await waitFor(() => { expect(getComputerUseSettings.mock.calls.length).toBeGreaterThan(before) })
})
