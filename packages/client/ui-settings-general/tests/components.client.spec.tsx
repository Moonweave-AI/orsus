// @vitest-environment jsdom
import type { GlobalStandardProps } from '@moonweaveai/orsus-client-ui-slots'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { allowAllAccess, bindSnapshotSelector, RemoteError } from '@moonweaveai/orsus-client-test-runtime'
import type { GeneralSectionComponentProps } from '../src/client/GeneralSection.tsx'
import { GeneralSection } from '../src/client/GeneralSection.tsx'
import {
  fromMemberWeekStart,
  toMemberWeekStart,
  WeekStartRow,
  weekStartToIsoWeekday,
  type MemberWeekStartState,
} from '../src/client/WeekStartRow.tsx'
import { PRIVACY_NAMESPACE } from '../src/client/PrivacySection.tsx'
import { CloseLabel, HeaderContent, TriggerContent } from '../src/client/chrome.tsx'
import type { TriggerContentProps } from '../src/client/chrome.tsx'
import { SettingsDocumentAction } from '../src/client/SettingsDocumentAction.tsx'
import { DeveloperToolsRow } from '../src/client/DeveloperToolsRow.tsx'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { SettingsDescribeMirror } from '@moonweaveai/orsus-client-ui-settings/src/client/settings-mirror.ts'
import { SettingsDocumentStore } from '../src/client/settings-document-store.ts'

// Every fixture carries the resource hook the resources plugin merges into GlobalStandardProps.
const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined, reload: () => {} })) as GlobalStandardProps['useResource']
const usePanelInfo: GlobalStandardProps['usePanelInfo'] = selector => selector({ activePanelId: null })

/** Store over a real mirror derived from the same scripted context. */
function derivedDocumentStore(remote: object) {
  const ctx = { remote } as never
  return new SettingsDocumentStore(ctx, new SettingsDescribeMirror(ctx))
}
import { en, zh } from '../src/client/locales.ts'
import { CurrentVersionRow, type SettingsUpdateView } from '../src/client/CurrentVersionRow.tsx'
import { DesktopUpdateBadge } from '../src/client/DesktopUpdateIndicator.tsx'
import { ClientSyncNotice, type ClientSyncNoticeProps } from '../src/client/ClientSyncNotice.tsx'
import { HostReleasePrompt, type HostReleasePromptProps } from '../src/client/HostReleasePrompt.tsx'
import type { DesktopUpdateView } from '../src/types.ts'

afterEach(() => { cleanup(); vi.unstubAllEnvs() })

// The seat's key domain is settings ∪ common; the stub answers from the
// package dictionary and falls back to the key like the real chain.
const t: TriggerContentProps['t'] = key => (en as Record<string, string>)[key] ?? key

// Global standard kit stubs: none of these components consume the hooks.
const unusedHook = (() => { throw new Error('unused by settings-general components') }) as never
type AttentionSnapshot = Parameters<Parameters<TriggerContentProps['useSessionStatus']>[0]>[0]
const noAttention: AttentionSnapshot = new Map()
const useSessionStatus: TriggerContentProps['useSessionStatus'] = selector => selector(noAttention)
const kit = {
  useSessions: unusedHook, useSessionStatus,
  usePanelInfo, useSessionRetainInfo: () => undefined, useResource, useWorkspaces: unusedHook,
  ...allowAllAccess,
}

describe('Desktop collapsed update badge', () => {
  it('shows update and retry status and yields to connection feedback', () => {
    let state: DesktopUpdateView = { failed: false, opening: false }
    let connection: 'connected' | 'connecting' | 'disconnected' = 'connected'
    const props = { ...kit, t,
      useDesktopUpdate: (select => select(state)) as Parameters<typeof DesktopUpdateBadge>[0]['useDesktopUpdate'],
      useConnectionState: (select => select(connection)) as Parameters<typeof DesktopUpdateBadge>[0]['useConnectionState'],
    }
    const view = render(<DesktopUpdateBadge {...props} />)
    expect(screen.queryByRole('img')).toBeNull()
    state = { ...state, presentation: { phase: 'available', version: '1.0.1' } }
    view.rerender(<DesktopUpdateBadge {...props} />)
    expect(screen.getByRole('img', { name: 'Update' })).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    state = { ...state, failed: true }
    view.rerender(<DesktopUpdateBadge {...props} />)
    expect(screen.getByRole('img', { name: en['desktop.update.retry'] })).toBeTruthy()
    state = { failed: true, opening: false }
    view.rerender(<DesktopUpdateBadge {...props} />)
    expect(screen.getByRole('img', { name: en['desktop.update.retry'] })).toBeTruthy()
    state = { failed: false, opening: false, presentation: { phase: 'error', failure: 'install' } }
    view.rerender(<DesktopUpdateBadge {...props} />)
    expect(screen.getByRole('img', { name: en['desktop.update.retry'] })).toBeTruthy()
    for (const value of ['connecting', 'disconnected'] as const) {
      connection = value
      view.rerender(<DesktopUpdateBadge {...props} />)
      const key = value === 'connecting' ? 'connection.connecting' : 'connection.offline'
      expect(screen.getByRole('img', { name: en[key] })).toBeTruthy()
      expect(screen.queryByRole('img', { name: en['desktop.update.retry'] })).toBeNull()
    }
  })
})

it('toggles developer tools using the accepted setting and disables duplicate writes', async () => {
  const state = createSnapshotStore(false)
  let finish!: () => void
  const setEnabled = vi.fn((enabled: boolean) => new Promise<void>((resolve) => {
    finish = () => { state.set(enabled); resolve() }
  }))
  render(<DeveloperToolsRow {...kit} t={t} useDeveloperTools={bindSnapshotSelector(state)} setEnabled={setEnabled} />)
  const toggle = screen.getByRole('switch', { name: 'Show coding view' })
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  fireEvent.click(toggle)
  expect(setEnabled).toHaveBeenCalledWith(true)
  expect(toggle.hasAttribute('disabled')).toBe(true)
  finish()
  await waitFor(() => { expect(toggle.getAttribute('aria-checked')).toBe('true') })
  expect(toggle.hasAttribute('disabled')).toBe(false)
})

describe('chrome content', () => {
  it('TriggerContent renders the icon with the label in the wide column', () => {
    const { container } = render(<TriggerContent {...kit} wide t={t} />)
    expect(container.querySelector('svg')).toBeTruthy()
    expect(screen.getByText('Settings')).toBeTruthy()
  })

  it('TriggerContent drops the label in the rail state', () => {
    const { container } = render(<TriggerContent {...kit} wide={false} t={t} />)
    expect(container.querySelector('svg')).toBeTruthy()
    expect(screen.queryByText('Settings')).toBeNull()
  })

  it('HeaderContent and CloseLabel render their translated text', () => {
    render(<HeaderContent {...kit} t={t} />)
    render(<CloseLabel {...kit} t={t} />)
    expect(screen.getByText('Settings')).toBeTruthy()
    expect(screen.getByText('Close')).toBeTruthy()
  })
})

describe('GeneralSection', () => {
  function mount() {
    const renderSlot = vi.fn(
      ((key: string) => <div data-testid={`slot-${key}`} />) as GeneralSectionComponentProps['renderSlot'],
    )
    const props: GeneralSectionComponentProps = { ...kit, renderSlot, close: vi.fn(), t }
    const view = render(<GeneralSection {...props} />)
    return { view, renderSlot }
  }

  it('renders the item slot as the section body', () => {
    const { renderSlot } = mount()
    expect(renderSlot).toHaveBeenCalledWith('settings.general.item', {})
    expect(screen.getByTestId('slot-settings.general.item')).toBeTruthy()
  })

  it('omits week-start in full-page General Settings when Language & Region already owns it', () => {
    const renderedIds: string[] = []
    const renderSlot = vi.fn(((key: string, _owner: unknown, options?: { only?: string }) => {
      if (options?.only !== undefined) renderedIds.push(options.only)
      return <div data-testid={`slot-${options?.only ?? key}`} />
    }) as GeneralSectionComponentProps['renderSlot'])
    const props: GeneralSectionComponentProps = {
      ...kit,
      renderSlot,
      close: vi.fn(),
      t,
      fullPage: true,
      generalItemIds: ['developer-tools', 'current-version', 'settings-file'],
    }
    render(<GeneralSection {...props} />)
    expect(renderedIds).not.toContain('week-start')
    expect(renderedIds).toContain('current-version')
    expect(renderedIds).toContain('settings-file')
    expect(renderedIds).toContain('developer-tools')
    expect(screen.queryByText(en['general.work'])).toBeNull()
  })
})

describe('WeekStartRow and member preferences mapping', () => {
  it('converts between UI week-start values, member-preferences region codes, and ISO weekdays', () => {
    expect(toMemberWeekStart('monday')).toBe('mon')
    expect(toMemberWeekStart('sunday')).toBe('sun')
    expect(fromMemberWeekStart('mon')).toBe('monday')
    expect(fromMemberWeekStart('sun')).toBe('sunday')
    expect(fromMemberWeekStart('sat')).toBeUndefined()
    expect(weekStartToIsoWeekday('monday')).toBe(1)
    expect(weekStartToIsoWeekday('sunday')).toBe(7)
  })

  it('reflects synchronized member region.weekStart and saves updates cleanly', async () => {
    const settingsStore = createSnapshotStore({
      status: 'ready' as const,
      error: null,
      view: {
        writable: true,
        hasDocument: true,
        namespaces: [{
          ns: PRIVACY_NAMESPACE,
          revision: 4,
          value: { weekStartsOn: 'monday' },
          schema: {},
          autoGenerate: false,
          applies: 'live' as const,
          secrets: [],
        }],
      },
    })
    const memberStore = createSnapshotStore<MemberWeekStartState>({ value: 'sunday', writable: true })
    const saveWeekStart = vi.fn(async () => {})
    render(<WeekStartRow
      t={t}
      useWeekStartSettings={bindSnapshotSelector(settingsStore)}
      useMemberWeekStart={bindSnapshotSelector(memberStore)}
      ensureSettings={async () => {}}
      saveWeekStart={saveWeekStart}
    />)
    const monday = screen.getByRole('tab', { name: en['general.weekMonday'] })
    const sunday = screen.getByRole('tab', { name: en['general.weekSunday'] })
    expect(sunday.getAttribute('aria-selected')).toBe('true')
    fireEvent.click(monday)
    await waitFor(() => { expect(saveWeekStart).toHaveBeenCalledExactlyOnceWith('monday', 4) })
  })
})

describe('SettingsDocumentAction', () => {
  it('appears only for a file-backed provider and requests its Host-owned document', async () => {
    const openDocument = vi.fn(() => Promise.resolve({
      ok: true as const, value: { opened: true as const },
    }))
    const controller = derivedDocumentStore({
      settings: {
        describe: vi.fn(() => Promise.resolve({
          ok: true as const,
          value: { writable: true, hasDocument: true, namespaces: [] },
        })),
        openSettingsDocument: openDocument,
      },
    })
    render(<SettingsDocumentAction
      {...kit}
      t={t}
      controller={controller}
      useSnapshot={bindSnapshotSelector(controller.store)}
    />)
    const action = await screen.findByRole('button', { name: 'Open configuration file' })
    fireEvent.click(action)
    await waitFor(() => { expect(openDocument).toHaveBeenCalledWith() })
  })

  it('stays absent without a document and follows a mirror refresh to available', async () => {
    const describe = vi.fn()
      .mockResolvedValueOnce({ ok: true as const, value: { writable: true, hasDocument: false, namespaces: [] } })
      .mockResolvedValueOnce({ ok: true as const, value: { writable: true, hasDocument: true, namespaces: [] } })
    const ctx = { remote: { settings: { describe, openSettingsDocument: vi.fn() } } } as never
    const mirror = new SettingsDescribeMirror(ctx)
    const controller = new SettingsDocumentStore(ctx, mirror)
    const first = render(<SettingsDocumentAction
      {...kit}
      t={t}
      controller={controller}
      useSnapshot={bindSnapshotSelector(controller.store)}
    />)
    await waitFor(() => { expect(controller.store.getSnapshot().status).toBe('unavailable') })
    expect(screen.queryByRole('button', { name: 'Open configuration file' })).toBeNull()
    first.unmount()
    render(<SettingsDocumentAction
      {...kit}
      t={t}
      controller={controller}
      useSnapshot={bindSnapshotSelector(controller.store)}
    />)
    // A remount alone re-reads nothing; availability moves with the mirror's
    // own refresh (a document commit or reconnect in production).
    await waitFor(() => { expect(controller.store.getSnapshot().status).toBe('unavailable') })
    expect(describe).toHaveBeenCalledTimes(1)
    await mirror.load()
    expect(await screen.findByRole('button', { name: 'Open configuration file' })).toBeTruthy()
    expect(describe).toHaveBeenCalledTimes(2)
  })

  it('keeps the action available and reports a native-open failure', async () => {
    const controller = derivedDocumentStore({
      settings: {
        describe: vi.fn(() => Promise.resolve({
          ok: true as const,
          value: { writable: true, hasDocument: true, namespaces: [] },
        })),
        openSettingsDocument: vi.fn(() => Promise.resolve({
          ok: false as const,
          error: new RemoteError('gateway/internal', 'xdg-open missing', {}),
        })),
      },
    })
    render(<SettingsDocumentAction
      {...kit}
      t={t}
      controller={controller}
      useSnapshot={bindSnapshotSelector(controller.store)}
    />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open configuration file' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Could not open configuration file')
    expect(screen.getByRole('button', { name: 'Open configuration file' })).toBeTruthy()
  })
})

it('reports a failed developer-tool write and allows retry', async () => {
  const state = createSnapshotStore(false)
  const setEnabled = vi.fn().mockRejectedValueOnce(new Error('offline')).mockImplementation(async (enabled: boolean) => { state.set(enabled) })
  render(<DeveloperToolsRow {...kit} t={t} useDeveloperTools={bindSnapshotSelector(state)} setEnabled={setEnabled} />)
  const toggle = screen.getByRole('switch', { name: 'Show coding view' })
  fireEvent.click(toggle)
  expect((await screen.findByRole('alert')).textContent).toBe('Could not save. Please try again.')
  expect(toggle.hasAttribute('disabled')).toBe(false)
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  fireEvent.click(toggle)
  await waitFor(() => { expect(toggle.getAttribute('aria-checked')).toBe('true') })
  expect(screen.queryByRole('alert')).toBeNull()
})

describe('current version', () => {
  it.each([
    ['Current version: 1.2.3-rc.4', en],
    ['当前版本：1.2.3-rc.4', zh],
  ])('renders the localized release label %s', (expected, dictionary) => {
    vi.stubEnv('ORSUS_CLIENT_VERSION', '1.2.3-rc.4')
    const translate: TriggerContentProps['t'] = (key, params) => {
      let text = (dictionary as Record<string, string>)[key] ?? key
      for (const [name, value] of Object.entries(params ?? {})) text = text.replace(`{${name}}`, String(value))
      return text
    }
    render(<CurrentVersionRow {...kit} t={translate} />)
    expect(screen.getByText(expected)).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('never returns null when ORSUS_CLIENT_VERSION is unset and falls back to Host update status with inline notes and progress', () => {
    vi.stubEnv('ORSUS_CLIENT_VERSION', undefined)
    const checkUpdate = vi.fn()
    const updateAndRestart = vi.fn()
    const hostStore = createSnapshotStore<SettingsUpdateView>({
      currentVersion: '0.1.0-beta.1',
      canOneClickUpdate: true,
      failed: false,
      busy: false,
      presentation: {
        phase: 'available',
        version: '0.2.0',
        publishedAt: '2026-12-08T00:00:00Z',
        releaseUrl: 'https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0',
        notes: ['Lossless migration', 'Smooth one-click restart'],
      },
    })
    const view = render(
      <CurrentVersionRow
        {...kit}
        t={t}
        fullPage
        useHostUpdate={bindSnapshotSelector(hostStore)}
        checkUpdate={checkUpdate}
        updateAndRestart={updateAndRestart}
      />,
    )
    expect(view.container.querySelector('[data-update-status-card]')).toBeTruthy()
    expect(screen.getByText('0.1.0-beta.1')).toBeTruthy()
    expect(screen.getByText('Lossless migration')).toBeTruthy()
    expect(screen.getByText('Smooth one-click restart')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(checkUpdate).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Install and Restart' }))
    expect(updateAndRestart).toHaveBeenCalledOnce()

    hostStore.set({
      currentVersion: '0.1.0-beta.1',
      canOneClickUpdate: true,
      failed: false,
      busy: true,
      presentation: {
        phase: 'downloading',
        version: '0.2.0',
        percent: 64,
        bytesPerSecond: 3_145_728,
      },
    })
    view.rerender(
      <CurrentVersionRow
        {...kit}
        t={t}
        fullPage
        useHostUpdate={bindSnapshotSelector(hostStore)}
        checkUpdate={checkUpdate}
        updateAndRestart={updateAndRestart}
      />,
    )
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('64')
    expect(screen.getByText('64%')).toBeTruthy()
    expect(screen.getByText('3.0 MB/s')).toBeTruthy()

    act(() => {
      hostStore.set({
        currentVersion: '0.1.0-beta.1',
        canOneClickUpdate: true,
        failed: false,
        busy: false,
        presentation: { phase: 'error', failure: 'install', version: '0.2.0' },
      })
    })
    expect(view.container.textContent).toContain(en['desktop.update.installFailed'])

    const translateUpdate = (key: string) => key === 'update.card.upToDate'
      ? 'You are up to date'
      : key === 'update.error.generic'
        ? 'Could not complete update action; try again later'
        : key
    act(() => {
      hostStore.set({
        currentVersion: '0.1.0-beta.1',
        canOneClickUpdate: false,
        failed: false,
        checked: false,
        busy: false,
        presentation: { phase: 'idle' },
      })
    })
    view.rerender(
      <CurrentVersionRow
        {...kit}
        t={t}
        fullPage
        useHostUpdate={bindSnapshotSelector(hostStore)}
        translateUpdate={translateUpdate}
      />,
    )
    expect(view.container.textContent).not.toContain('You are up to date')
    expect(screen.queryByRole('button', { name: 'Check for updates' })).toBeNull()

    act(() => {
      hostStore.set({ ...hostStore.getSnapshot(), checked: true })
    })
    expect(view.container.textContent).toContain('You are up to date')

    act(() => {
      hostStore.set({
        currentVersion: '0.1.0-beta.1',
        canOneClickUpdate: false,
        failed: true,
        checked: false,
        busy: false,
      })
    })
    expect(view.container.textContent).toContain('Could not complete update action; try again later')
    expect(view.container.textContent).not.toContain('corrupted file removed')
  })
})

describe('Plugin synchronization notice', () => {
  type State = Parameters<Parameters<ClientSyncNoticeProps['useClientEntries']>[0]>[0]
  function notice(first: State) {
    const retryClient = vi.fn()
    const element = (state: State) => (
      <ClientSyncNotice {...kit} t={key => (en as Record<string, string>)[key] ?? key}
        useClientEntries={select => select(state)} retryClient={retryClient} />
    )
    const view = render(element(first))
    return { retryClient, show: (state: State) => { view.rerender(element(state)) } }
  }

  it('stays hidden without a failure and for a plugin that only waits for a service', () => {
    const { show } = notice({ syncing: false, failures: [] })
    expect(screen.queryByRole('alert')).toBeNull()
    show({ syncing: false, failures: [{ id: 'later', message: 'waiting for activation', waiting: true }] })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('names the failed plugin, keeps the card during a retry, and leaves once it loads', () => {
    const failures = [{ id: '@fixture/broken', message: 'Error: download failed' }]
    const { retryClient, show } = notice({ syncing: false, failures })
    expect(screen.getByRole('alert').textContent).toBe(en['clientSync.failed'])
    expect(screen.getByRole('listitem').textContent).toBe('@fixture/broken: Error: download failed')
    fireEvent.click(screen.getByRole('button', { name: 'Retry this page' }))
    expect(retryClient).toHaveBeenCalledOnce()
    show({ syncing: true, failures: [] })
    expect(screen.getByRole('listitem').textContent).toContain('download failed')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Retry this page' }).disabled).toBe(true)
    show({ syncing: false, failures: [] })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('closes until another synchronization fails', () => {
    const { show } = notice({ syncing: false, failures: [{ id: 'a', message: 'first' }] })
    // Only one close button exists on the notice card (no nested ErrorBar close button).
    expect(screen.getAllByRole('button').map(b => b.getAttribute('aria-label') ?? b.textContent))
      .toEqual(['Close notice', 'Retry this page'])
    fireEvent.click(screen.getByRole('button', { name: 'Close notice' }))
    expect(screen.queryByRole('alert')).toBeNull()
    show({ syncing: false, failures: [{ id: 'a', message: 'second' }] })
    expect(screen.getByRole('listitem').textContent).toBe('a: second')
  })
})

describe('Host release change confirmation', () => {
  type Release = { version: string; commit?: string }
  type Change = { page: Release | undefined; previous: Release | undefined; host: Release | undefined } | undefined
  function prompt(change: Change, dictionary: Record<string, string> = en) {
    const dismissRelease = vi.fn()
    const reloadPage = vi.fn()
    const props: HostReleasePromptProps = {
      ...kit,
      t: key => dictionary[key] ?? key,
      useReleaseChange: select => select(change),
      dismissRelease,
      reloadPage,
    }
    return { dismissRelease, reloadPage, view: render(<HostReleasePrompt {...props} />) }
  }

  it('stays hidden while no release change is announced', () => {
    prompt(undefined)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows the service and page transitions and either reloads or keeps the page', () => {
    const { dismissRelease, reloadPage } = prompt({
      page: { version: '0.2.1' }, previous: { version: '0.2.2' }, host: { version: '0.2.3', commit: 'abc1234' },
    })
    const dialog = screen.getByRole('dialog', { name: 'Service version changed' })
    // Changed versions show only the versions.
    expect(dialog.textContent).toContain('Service0.2.20.2.3Page0.2.10.2.3')
    expect(dialog.textContent).toContain(en['hostRelease.description'])
    // The dialog opens without a user gesture; initial focus keeps the page.
    expect(document.activeElement?.textContent).toBe('Not now')
    fireEvent.click(screen.getByRole('button', { name: 'Reload to load the new version' }))
    expect(reloadPage).toHaveBeenCalledOnce()
    expect(dismissRelease).not.toHaveBeenCalled()
    const keep = screen.getAllByRole('button', { name: 'Not now' })
    // The footer action and the dialog's close control both keep the page.
    expect(keep).toHaveLength(2)
    for (const button of keep) fireEvent.click(button)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(dismissRelease).toHaveBeenCalledTimes(3)
  })

  it('shows commits for a transition within one version and labels what the Host did not publish', () => {
    prompt({
      page: { version: '0.2.0' },
      previous: { version: '0.2.1', commit: 'aaaaaaa' },
      host: { version: '0.2.1', commit: 'bbbbbbb' },
    })
    expect(screen.getByRole('dialog').textContent).toContain('Serviceaaaaaaabbbbbbb' + 'Page0.2.00.2.1')
    cleanup()
    prompt({ page: { version: '0.2.1' }, previous: { version: '0.2.1' }, host: { version: '0.2.1', commit: 'bbbbbbb' } }, zh)
    expect(screen.getByRole('dialog', { name: '服务版本变化' }).textContent)
      .toContain('服务未解析bbbbbbb页面未解析bbbbbbb')
    cleanup()
    prompt({ page: undefined, previous: undefined, host: { version: '0.2.1' } })
    expect(screen.getByRole('dialog').textContent).toContain('ServiceUnknown0.2.1PageUnknown0.2.1')
    cleanup()
    prompt({ page: { version: '0.2.1' }, previous: { version: '0.2.1' }, host: undefined })
    expect(screen.getByRole('dialog').textContent).toContain('Service0.2.1UnknownPage0.2.1Unknown')
  })
})
