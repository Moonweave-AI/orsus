/**
 * Settings shell and ownerless-copy plugin, browser half: renders the
 * `sidebar.settings` occupant — panel chrome, section navigation, and the
 * onboarding stage — and registers everything on the Settings pages that
 * belongs to no single feature: the trigger/header chrome content,
 * local-document action, General section, `settings` dictionaries, and the
 * Host release change confirmation.
 * Feature-owned rows and sections stay with their features.
 * Export discipline: packages/client/AGENTS.md.
 */
import type { Context as ClientContext } from '@moonweaveai/cordis'
// Type-only: pulls the ctx.remote merge and its fixed Host facts.
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type { ConnectionHandle } from '@moonweaveai/orsus-client-connection/client'
// Type-only: pulls the ctx.modules merge.
import type {} from '@moonweaveai/orsus-client-modules/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { Crumb, MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import { resolveSlotLabel } from '@moonweaveai/orsus-client-ui-slots'
import { closeTopModal, isUpdateBusy, parseHostUpdateStatus } from '@moonweaveai/orsus-client-ui-primitives'
// Type-only: the settings slot declarations plus the ctx.configForms Context
// merge. Cross-plugin collaboration goes through the service, never a value
// import (client bundle purity gate).
import type {} from '@moonweaveai/orsus-client-ui-settings/client'
// Type-only: pulls ctx.locale into this program.
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-session/client'
import type {
  SettingsOnboardingStep, SettingsRootInjected, SettingsSectionRow,
} from './shell-contract.ts'
import type { ShortcutCommandId } from '@moonweaveai/orsus-client-shortcuts/client'
import { createSettingsShellStore } from './shell-store.ts'
import { SettingsPageOutlet, SettingsShell } from './SettingsRoot.tsx'
import { DesktopUpdateBadge } from './DesktopUpdateIndicator.tsx'
import type { DesktopUpdateBridge } from '../types.ts'
import { DesktopUpdateSource } from './desktop-update-source.ts'
import { CloseLabel, HeaderContent, TriggerContent } from './chrome.tsx'
import { PRIVACY_NAMESPACE, PrivacySection, type PrivacySectionInjected } from './PrivacySection.tsx'
import {
  fromMemberWeekStart,
  readWeekStartFromSettings,
  toMemberWeekStart,
  WeekStartRow,
  weekStartToIsoWeekday,
  type MemberWeekStartState,
  type WeekStartDay,
  type WeekStartPreference,
  type WeekStartRowFace,
} from './WeekStartRow.tsx'
import { InboxNotificationsRow } from './InboxNotificationsRow.tsx'
import { GeneralSection } from './GeneralSection.tsx'
import type { SidebarKey } from '@moonweaveai/orsus-client-ui-sidebar/client'
import { CurrentVersionRow, type CurrentVersionUpdatePresentation, type SettingsUpdateView } from './CurrentVersionRow.tsx'
import { DeveloperToolsRow, type DeveloperToolsRowInjected } from './DeveloperToolsRow.tsx'
import { SettingsDocumentAction } from './SettingsDocumentAction.tsx'
import type { SettingsDocumentActionInjected } from './SettingsDocumentAction.tsx'
import { SettingsDocumentStore } from './settings-document-store.ts'
import { ClientSyncNotice, type ClientSyncNoticeInjected } from './ClientSyncNotice.tsx'
import { HostReleasePrompt, type HostReleasePromptInjected } from './HostReleasePrompt.tsx'
import { en, zh, type SettingsKey } from './locales.ts'

export type {
  CloseLabelProps, HeaderContentProps, TriggerContentProps,
} from './chrome.tsx'
export type {
  GeneralSectionComponentProps,
} from './GeneralSection.tsx'
export type { SettingsDocumentActionInjected, SettingsDocumentActionProps } from './SettingsDocumentAction.tsx'
export type { SettingsDocumentState } from './settings-document-store.ts'
export { SettingsDocumentStore } from './settings-document-store.ts'
export { fromMemberWeekStart, toMemberWeekStart, weekStartToIsoWeekday } from './WeekStartRow.tsx'
export type { MemberWeekStart, MemberWeekStartState, WeekStartDay, WeekStartPreference } from './WeekStartRow.tsx'
export type { SettingsKey } from './locales.ts'

/** Lets another page send the person to a settings section. */
export interface SettingsNavigation {
  /**
   * Show a settings section.
   * @param id - `settings.section` entry id, such as `models`.
   */
  openSection(id: string): void
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Settings pages, present while the settings shell is mounted; read it with `ctx.get`. */
    settingsNavigation: SettingsNavigation
    /** Reactive week-start preference synced with Host profile and member preferences. */
    weekStartPreference: WeekStartPreference
  }
}

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Shell chrome + shell-owned General section copy. */
    settings: SettingsKey
  }
}

/** Dictionary namespace owned by this plugin (shell chrome + General copy). */
const NS = 'settings'
const settingsJump = 'settings.jump' as ShortcutCommandId
/** Address names that open a section registered under another id; credential references live on Models. */
const sectionAliases: Readonly<Record<string, string>> = {
  loop: 'agent-loop', search: 'web-search', websearch: 'web-search', log: 'session-log',
  computer: 'computer-use', credentials: 'models',
}

type SettingsPalette = {
  registerProvider(provider: () => readonly {
    id: string
    title: string
    section: 'navigate'
    keywords: readonly string[]
    shortcutId: ShortcutCommandId
    onSelect(): void
  }[]): () => void
}

/**
 * Required services (cordis fiber inject). The target slots are declared by
 * ui-settings' apply, whose activation order relative to this one is NOT
 * constrained; registrations depend on their slots through `slots.inject()`.
 */
export const inject = ['slots', 'locale', 'connection', 'remote', 'remote.settings', 'configForms', 'shortcuts', 'modules', 'layout']

/**
 * Register the `settings` dictionaries, the chrome content, and the General
 * section, each once its slot declaration is on the ledger.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item', id: 'developer-tools', order: 15, locale: NS,
    inject: (): DeveloperToolsRowInjected => ({
      hooks: { developerTools: ctx.configForms.developerTools.enabled },
      setEnabled: enabled => ctx.configForms.developerTools.setEnabled(enabled),
    }),
  }, DeveloperToolsRow))
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-settings-general: dictionaries')
  const connection = ctx.get('connection') as ConnectionHandle
  const carrier = (
    globalThis as typeof globalThis & {
      orsusDesktop?: {
        protocolVersion: number
        updates?: DesktopUpdateBridge & {
          check?(): Promise<CurrentVersionUpdatePresentation>
          updateAndRestart?(): Promise<CurrentVersionUpdatePresentation>
        }
      }
    }
  ).orsusDesktop
  const desktopBridge = carrier?.protocolVersion === 1 ? carrier.updates : undefined
  const desktopUpdate = new DesktopUpdateSource(desktopBridge)
  ctx.effect(() => () => { desktopUpdate.dispose() }, 'ui-settings-general: desktop update carrier')
  const hostUpdateStore = createSnapshotStore<SettingsUpdateView>({
    canOneClickUpdate: desktopBridge !== undefined,
    failed: false,
    checked: false,
    busy: false,
  })
  let sawDesktopChecking = false
  ctx.effect(() => desktopUpdate.store.subscribe(() => {
    const snap = desktopUpdate.store.getSnapshot()
    if (snap.presentation?.phase === 'checking') sawDesktopChecking = true
    const current = hostUpdateStore.getSnapshot()
    const checked = snap.failed
      ? false
      : snap.presentation?.phase === 'idle'
        ? (current.checked === true || sawDesktopChecking)
        : false
    hostUpdateStore.set({
      ...current,
      ...(snap.presentation === undefined ? {} : { presentation: snap.presentation }),
      failed: snap.failed,
      ...(snap.failed && snap.presentation?.failure !== undefined ? { failure: snap.presentation.failure } : {}),
      checked,
      busy: snap.opening || (snap.presentation !== undefined && isUpdateBusy(snap.presentation.phase)),
    })
  }), 'ui-settings-general: desktop update mirror')
  let hostUpdateLive = true
  const isHostUpdateLive = (): boolean => hostUpdateLive
  let hostUpdateController: AbortController | undefined
  const pollHostUpdate = async (endpoint: string, method: 'GET' | 'POST', showBusy: boolean): Promise<void> => {
    if (!isHostUpdateLive() || typeof globalThis.fetch !== 'function') return
    hostUpdateController?.abort()
    const controller = new AbortController()
    hostUpdateController = controller
    if (showBusy) {
      hostUpdateStore.set({ ...hostUpdateStore.getSnapshot(), busy: true, failed: false })
    }
    try {
      const response = await globalThis.fetch(endpoint, { method, signal: controller.signal })
      if (!isHostUpdateLive()) return
      if (!response.ok) {
        if (showBusy) {
          hostUpdateStore.set({
            ...hostUpdateStore.getSnapshot(),
            failed: true,
            failure: 'check',
            checked: false,
            busy: false,
          })
        }
        return
      }
      const parsed = parseHostUpdateStatus(await response.json())
      if (!isHostUpdateLive()) return
      if (parsed === undefined) {
        if (showBusy) {
          hostUpdateStore.set({
            ...hostUpdateStore.getSnapshot(),
            failed: true,
            failure: 'check',
            checked: false,
            busy: false,
          })
        }
        return
      }
      const isErr = parsed.presentation.phase === 'error'
      hostUpdateStore.set({
        ...hostUpdateStore.getSnapshot(),
        ...(desktopBridge === undefined ? { presentation: parsed.presentation } : {}),
        ...(parsed.currentVersion === undefined ? {} : { currentVersion: parsed.currentVersion }),
        failed: isErr,
        ...(parsed.presentation.failure === undefined ? {} : { failure: parsed.presentation.failure }),
        checked: showBusy && parsed.presentation.phase === 'idle',
        busy: false,
      })
    } catch (_error) {
      if (showBusy && isHostUpdateLive()) {
        hostUpdateStore.set({
          ...hostUpdateStore.getSnapshot(),
          failed: true,
          failure: 'check-network',
          checked: false,
          busy: false,
        })
      }
    } finally {
      if (hostUpdateController === controller) hostUpdateController = undefined
      if (isHostUpdateLive() && hostUpdateStore.getSnapshot().busy) {
        hostUpdateStore.set({ ...hostUpdateStore.getSnapshot(), busy: false })
      }
    }
  }
  const hasHostUpdateStatusCapability = (): boolean =>
    (globalThis as { __ORSUS_HOST_UPDATE_STATUS__?: unknown }).__ORSUS_HOST_UPDATE_STATUS__ === true
  if (
    hasHostUpdateStatusCapability()
    && (desktopBridge === undefined || process.env.ORSUS_CLIENT_VERSION === undefined || process.env.ORSUS_CLIENT_VERSION === '')
  ) {
    void pollHostUpdate('/api/updates/status', 'GET', false)
  }
  ctx.effect(() => () => {
    hostUpdateLive = false
    hostUpdateController?.abort()
    hostUpdateController = undefined
  }, 'ui-settings-general: host update status')
  const checkUpdate = (): void => {
    if (!hostUpdateLive || hostUpdateStore.getSnapshot().busy) return
    if (desktopBridge !== undefined) {
      if (desktopBridge.check === undefined) {
        desktopUpdate.open()
        return
      }
      hostUpdateStore.set({ ...hostUpdateStore.getSnapshot(), busy: true, failed: false })
      void desktopBridge.check().then((presentation) => {
        if (!hostUpdateLive) return
        const isErr = presentation.phase === 'error'
        hostUpdateStore.set({
          ...hostUpdateStore.getSnapshot(),
          presentation,
          failed: isErr,
          ...(presentation.failure === undefined ? {} : { failure: presentation.failure }),
          checked: presentation.phase === 'idle',
          busy: false,
        })
      }, () => {
        if (!hostUpdateLive) return
        hostUpdateStore.set({
          ...hostUpdateStore.getSnapshot(),
          failed: true,
          failure: 'check',
          checked: false,
          busy: false,
        })
      })
      return
    }
    if (hasHostUpdateStatusCapability()) void pollHostUpdate('/api/updates/check', 'POST', true)
  }
  const updateAndRestart = (): void => {
    if (!hostUpdateLive || hostUpdateStore.getSnapshot().busy) return
    if (desktopBridge !== undefined) {
      if (desktopBridge.updateAndRestart === undefined) {
        desktopUpdate.open()
        return
      }
      hostUpdateStore.set({ ...hostUpdateStore.getSnapshot(), busy: true, failed: false })
      void desktopBridge.updateAndRestart().then((presentation) => {
        if (!hostUpdateLive) return
        const busy = ['checking', 'downloading', 'verifying', 'installing'].includes(presentation.phase)
        hostUpdateStore.set({ ...hostUpdateStore.getSnapshot(), presentation, failed: false, busy })
      }, () => {
        if (!hostUpdateLive) return
        hostUpdateStore.set({ ...hostUpdateStore.getSnapshot(), failed: true, busy: false })
      })
      return
    }
    const releaseUrl = hostUpdateStore.getSnapshot().presentation?.releaseUrl
    if (releaseUrl !== undefined && typeof window !== 'undefined') {
      try {
        const parsed = new URL(releaseUrl)
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          window.open(releaseUrl, '_blank', 'noopener,noreferrer')
        }
      } catch (_error) {
        // Reject malformed release URLs before opening external navigation.
      }
    }
  }
  const boundSidebarTranslate = ctx.locale.bind('sidebar')
  const translateUpdate = (key: SidebarKey, params?: Record<string, string | number>): string => boundSidebarTranslate(key, params)
  ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item', id: 'current-version', order: 100, locale: NS,
    inject: () => {
      const canCheck = desktopBridge !== undefined || hasHostUpdateStatusCapability()
      return {
        hooks: { currentUpdate: desktopUpdate.store, hostUpdate: hostUpdateStore },
        ...(desktopBridge === undefined ? {} : { openUpdate: () => { desktopUpdate.open() } }),
        ...(canCheck ? { checkUpdate } : {}),
        updateAndRestart,
        translateUpdate,
      }
    },
  }, CurrentVersionRow))
  const badgeInjected = () => ({ hooks: { desktopUpdate: desktopUpdate.store, connectionState: connection.state } })
  ctx.slots.inject('sidebar.toggle.badge', () => ctx.slots.register({
    name: 'sidebar.toggle.badge', locale: NS, inject: badgeInjected,
  }, DesktopUpdateBadge))
  ctx.slots.inject('shell.leading.badge', () => ctx.slots.register({
    name: 'shell.leading.badge', locale: NS, inject: badgeInjected,
  }, DesktopUpdateBadge))

  // Copy freshness is framework-owned: components read the standard `t`
  // seat, and the nav label is a thunk the owner resolves per render — no
  // locale/change re-registration wiring.
  const t = ctx.locale.bind(NS)
  // The shared ConfigForm mirror updates after document commits and reconnects.
  const documentController = ctx.remote.$host.isLoopback
    ? new SettingsDocumentStore(ctx, ctx.configForms.describe())
    : undefined
  const documentInjected = documentController === undefined
    ? undefined
    : (): SettingsDocumentActionInjected => ({
      controller: documentController,
      hooks: { snapshot: documentController.store },
    })
  ctx.effect(() => () => { documentController?.dispose() }, 'ui-settings-general: document action directory')
  // The settings shell: this package occupies the sidebar-owned hole and
  // declares the settings slots. Ledger → nav-row projection as an observable
  // source (uSES contract: getSnapshot returns the cached rows until the
  // ledger version moves). Labels may be locale-following thunks, so the cache
  // key includes the locale revision and subscribers ride both sources.
  let rowsVersion = -1
  let rowsRevision = -1
  let rows: readonly SettingsSectionRow[] = []
  let onboardingVersion = -1
  let onboardingSteps: readonly SettingsOnboardingStep[] = []
  const settingsPanel = 'settings' as MainPanelId
  const pageHost = createSnapshotStore<HTMLDivElement | null>(null)
  const spaceName = createSnapshotStore<string | null>(null)
  ctx.inject(['uiSpaceName'], (scope) => {
    const source = scope.get('uiSpaceName') as HostObservable<string | null>
    const sync = () => { spaceName.set(source.getSnapshot()) }
    const stop = source.subscribe(sync)
    sync()
    return () => { stop(); spaceName.set(null) }
  })
  ctx.inject(['breadcrumbs'], (scope) => {
    const crumbs = createSnapshotStore<readonly Crumb[]>([{ id: 'settings', label: t('title') }])
    const sync = () => { crumbs.set([{ id: 'settings', label: t('title') }]) }
    const offLocale = scope.locale.subscribe(sync)
    const unregister = scope.breadcrumbs.register(settingsPanel, crumbs)
    return () => { offLocale(); unregister() }
  })
  let returnPanel: MainPanelId | null = null
  const closePage = (): void => {
    if (ctx.layout.panelInfo.getSnapshot().activePanelId !== settingsPanel) return
    const exists = ctx.slots.entries('main').some(entry => entry.options.key === returnPanel)
    ctx.layout.selectPanel(exists ? returnPanel : null)
  }
  const attach = (node: HTMLDivElement | null): void => { pageHost.set(node) }
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: settingsPanel, inject: () => ({ attach }),
  }, SettingsPageOutlet))
  const generalItems = createSnapshotStore<readonly string[]>([])
  ctx.slots.inject('settings.general.item', () => {
    const refresh = (): void => {
      generalItems.set(ctx.slots.entries('settings.general.item')
        /* v8 ignore next -- list-slot registration requires id (SlotCore rejects an entry without one) */
        .flatMap(entry => entry.options.id === undefined ? [] : [entry.options.id]))
    }
    refresh()
    return ctx.slots.subscribe('settings.general.item', refresh)
  })
  const shellInjected = (): SettingsRootInjected => ({
    pageHost, generalItems, spaceName,
    closePage,
    openDesktopUpdate: () => { desktopUpdate.open() },
    reconnect: () => { connection.reconnect() },
    hooks: {
      shortcuts: ctx.shortcuts.catalog,
      desktopUpdate: desktopUpdate.store,
      connectionState: connection.state,
      sections: {
        getSnapshot: () => {
          const version = ctx.slots.getVersion('settings.section')
          const revision = ctx.locale.getSnapshot().revision
          if (version !== rowsVersion || revision !== rowsRevision) {
            rowsVersion = version
            rowsRevision = revision
            rows = ctx.slots.entries('settings.section')
              .map(e => ({
                /* v8 ignore next -- list-slot registration requires id (SlotCore rejects an entry without one) */
                id: e.options.id ?? '',
                order: e.options.order ?? 0,
                label: resolveSlotLabel(e.options.label) ?? '',
              }))
              .sort((a, b) => a.order - b.order)
          }
          return rows
        },
        subscribe: (listener) => {
          const offLedger = ctx.slots.subscribe('settings.section', listener)
          const offLocale = ctx.locale.subscribe(listener)
          return () => {
            offLedger()
            offLocale()
          }
        },
      },
      onboardingSteps: {
        getSnapshot: () => {
          const version = ctx.slots.getVersion('settings.onboarding')
          if (version !== onboardingVersion) {
            onboardingVersion = version
            onboardingSteps = ctx.slots.entries('settings.onboarding')
              .map(e => ({
                /* v8 ignore next -- list-slot registration requires id */
                id: e.options.id ?? '',
                order: e.options.order ?? 0,
              }))
              .sort((a, b) => a.order - b.order)
          }
          return onboardingSteps
        },
        subscribe: listener => ctx.slots.subscribe('settings.onboarding', listener),
      },
    },
  })
  let openFromPalette: (() => void) | undefined
  ctx.inject(['commandPalette'], (scope) => {
    const palette = scope.get('commandPalette') as SettingsPalette
    scope.effect(() => palette.registerProvider(() => openFromPalette === undefined ? [] : [{
      id: 'navigate:settings', title: t('title'), section: 'navigate',
      keywords: ['settings', 'preferences'], shortcutId: settingsJump, onSelect: openFromPalette,
    }]), 'ui-settings-general: settings palette entry')
  })
  ctx.slots.inject('sidebar.settings', () => {
    const shellHandle = createSettingsShellStore()
    const shellInstance = shellHandle.create()
    const shellStore: typeof shellHandle = { ...shellHandle, create: () => shellInstance }
    const openPage = (id?: string): void => {
      if (!ctx.slots.entries('main').some(entry => entry.options.key === settingsPanel)) {
        if (id === undefined) shellInstance.actions.open()
        else shellInstance.actions.openSection(id)
        return
      }
      const current = ctx.layout.panelInfo.getSnapshot().activePanelId
      if (current !== settingsPanel) returnPanel = current
      if (id !== undefined || current !== settingsPanel) {
        shellInstance.actions.select(id ?? 'account')
      }
      ctx.layout.selectPanel(settingsPanel)
    }
    openFromPalette = openPage
    const syncSectionFromHash = (): void => {
      const normalized = window.location.hash.split('?')[0]?.trim().toLowerCase() ?? ''
      if (normalized.startsWith('#/settings/')) {
        const section = normalized.slice('#/settings/'.length).split('/')[0]?.trim() ?? ''
        if (section !== '') shellInstance.actions.select(sectionAliases[section] ?? section)
      }
    }
    const disposeSectionHash = (): void => {
      if (typeof window !== 'undefined') window.removeEventListener('hashchange', syncSectionFromHash)
    }
    if (typeof window !== 'undefined') {
      syncSectionFromHash()
      window.addEventListener('hashchange', syncSectionFromHash)
    }
    const withdrawNavigation = ctx.effect(
      () => ctx.provide('settingsNavigation', { openSection: (id: string) => { openPage(id) } }),
      'ui-settings-general: settings navigation')
    const disposeCommand = ctx.shortcuts.register({
      id: 'settings.open' as ShortcutCommandId, label: () => t('shortcut.open'), aliases: ['settings', 'preferences'],
      defaults: {
        'desktop:macos': { code: 'Comma', modifiers: ['primary'] },
        'desktop:windows': { code: 'Comma', modifiers: ['primary'] },
        'desktop:linux': { code: 'Comma', modifiers: ['primary'] },
        'web:macos': { code: 'Comma', modifiers: ['primary', 'alt'] },
        'web:windows': { code: 'Comma', modifiers: ['primary', 'alt'] },
      },
      regions: ['page', 'editable', 'terminal'], modals: ['settings'],
      resolve: ({ modal }) => {
        if (modal !== null && modal !== 'settings') return { status: 'blocked', reason: 'modal' }
        return { status: 'handled', run: () => {
          if (modal === 'settings') closeTopModal(document)
          else if (ctx.layout.panelInfo.getSnapshot().activePanelId === settingsPanel) closePage()
          else openPage()
        } }
      },
    })
    const disposeJumpHelp = ctx.shortcuts.registerFixed({
      id: settingsJump,
      label: () => t('shortcut.open'),
      keys: ['G', ','],
      bindings: [{ code: 'KeyG', modifiers: [] }, { code: 'Comma', modifiers: [] }],
      group: 'application',
    })
    const jumpWindowMs = 1200
    let prefixAt: number | undefined
    const disposeJump = ctx.shortcuts.observeFixedInput((input) => {
      if (input.type === 'reset') { prefixAt = undefined; return }
      const { gesture, context } = input
      if (gesture.repeat) return
      if (gesture.composing || gesture.defaultPrevented || gesture.alt || gesture.shift || gesture.meta || gesture.control
        || context.region !== 'page' || context.modal !== null) { prefixAt = undefined; return }
      const now = performance.now()
      if (gesture.code === 'Comma' && prefixAt !== undefined && now - prefixAt < jumpWindowMs) {
        prefixAt = undefined
        input.consume()
        openPage()
      } else prefixAt = gesture.code === 'KeyG' ? now : undefined
    })

    const disposeSlot = ctx.slots.register({
      name: 'sidebar.settings',
      locale: NS,
      store: shellStore,
      children: {
        'settings.launcher': { kind: 'single', scope: 'root' },
        'settings.trigger': { kind: 'single', scope: 'root' },
        'settings.header': { kind: 'single', scope: 'root' },
        'settings.action': { kind: 'list', scope: 'root' },
        'settings.close': { kind: 'single', scope: 'root' },
        'settings.section': { kind: 'list', scope: 'root' },
        'settings.onboarding': { kind: 'list', scope: 'root' },
      },
      inject: () => ({ ...shellInjected(), openPage }),
    }, SettingsShell)
    return () => {
      if (openFromPalette === openPage) openFromPalette = undefined
      void withdrawNavigation()
      disposeSectionHash(); disposeJump(); disposeJumpHelp(); disposeCommand(); disposeSlot()
    }
  })

  ctx.slots.inject('settings.trigger', () =>
    ctx.slots.register({ name: 'settings.trigger', locale: NS }, TriggerContent))
  ctx.slots.inject('settings.header', () =>
    ctx.slots.register({ name: 'settings.header', locale: NS }, HeaderContent))
  if (documentInjected !== undefined) {
    ctx.slots.inject('settings.action', () => ctx.slots.register({
      name: 'settings.action',
      id: 'open-document',
      order: 0,
      locale: NS,
      inject: documentInjected,
    }, SettingsDocumentAction))
    ctx.slots.inject('settings.general.item', () => ctx.slots.register({
      name: 'settings.general.item', id: 'settings-file', order: 110, locale: NS,
      inject: () => ({ ...documentInjected(), about: true }),
    }, SettingsDocumentAction))
  }
  ctx.slots.inject('settings.close', () =>
    ctx.slots.register({ name: 'settings.close', locale: NS }, CloseLabel))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'general',
    order: 0,
    label: () => t('general.nav'),
    locale: NS,
    children: { 'settings.general.item': { kind: 'list', scope: 'root' } },
  }, GeneralSection))
  const settings = ctx.configForms.describe()
  const weekStartStore = createSnapshotStore<WeekStartDay>(readWeekStartFromSettings(settings.getSnapshot()) ?? 'monday')
  const memberWeekStartStore = createSnapshotStore<MemberWeekStartState>({ writable: false })
  const publishWeekStart = (day: WeekStartDay): void => {
    if (weekStartStore.getSnapshot() !== day) weekStartStore.set(day)
    if (typeof document !== 'undefined') document.documentElement.dataset.weekStart = day
  }
  publishWeekStart(weekStartStore.getSnapshot())
  ctx.effect(() => {
    const syncFromSettings = (): void => {
      if (memberWeekStartStore.getSnapshot().value !== undefined) return
      const fromSettings = readWeekStartFromSettings(settings.getSnapshot())
      if (fromSettings !== undefined) publishWeekStart(fromSettings)
    }
    const stop = settings.subscribe(syncFromSettings)
    syncFromSettings()
    return () => {
      stop()
      if (typeof document !== 'undefined') delete document.documentElement.dataset.weekStart
    }
  }, 'ui-settings-general: week start mirror')
  const weekStartPreference: WeekStartPreference = {
    value: weekStartStore,
    isoWeekday: () => weekStartToIsoWeekday(weekStartStore.getSnapshot()),
    startsOnSunday: () => weekStartStore.getSnapshot() === 'sunday',
  }
  ctx.effect(() => ctx.provide('weekStartPreference', weekStartPreference), 'ui-settings-general: week start preference')
  type MemberPreferencesViewLike = {
    readonly revision: number
    readonly region?: { readonly weekStart?: string }
  }
  type MemberPreferencesRemoteLike = {
    get(): Promise<{ readonly ok: true; readonly value: MemberPreferencesViewLike } | { readonly ok: false }>
    update(
      patch: { readonly region: { readonly weekStart: 'mon' | 'sun' } },
      expectedRevision?: number,
    ): Promise<{ readonly ok: true; readonly value: MemberPreferencesViewLike } | { readonly ok: false }>
  }
  let syncMemberWeekStart: ((day: WeekStartDay) => Promise<boolean>) | undefined
  ctx.inject(['remote.memberPreferences'], (scope) => {
    const remoteNamespace = (scope.remote as Partial<Record<'memberPreferences', MemberPreferencesRemoteLike>>).memberPreferences
    if (remoteNamespace === undefined) return
    let active = true
    let memberRevision: number | undefined
    const applyMemberView = (view: MemberPreferencesViewLike): void => {
      memberRevision = view.revision
      const mapped = fromMemberWeekStart(view.region?.weekStart)
      memberWeekStartStore.set({ value: mapped, writable: true })
      if (mapped !== undefined) publishWeekStart(mapped)
    }
    const loadMember = async (): Promise<void> => {
      try {
        const result = await remoteNamespace.get()
        if (!active || !result.ok) return
        applyMemberView(result.value)
      } catch (_error) {
        // Member preferences are optional on hosts without Space membership; keep profile fallback.
      }
    }
    const writeMember = async (day: WeekStartDay): Promise<boolean> => {
      const patch = { region: { weekStart: toMemberWeekStart(day) } }
      let result = await remoteNamespace.update(patch, memberRevision)
      if (!result.ok) {
        const refreshed = await remoteNamespace.get()
        if (refreshed.ok) {
          memberRevision = refreshed.value.revision
          result = await remoteNamespace.update(patch, memberRevision)
        }
      }
      if (!result.ok) return false
      if (active) applyMemberView(result.value)
      return true
    }
    syncMemberWeekStart = writeMember
    memberWeekStartStore.set({ ...memberWeekStartStore.getSnapshot(), writable: true })
    const unsubscribeChanged = (scope.remote as {
      $on(event: string, listener: () => void): () => void
    }).$on('member-preferences/changed', () => { void loadMember() })
    void loadMember()
    return () => {
      active = false
      unsubscribeChanged()
      if (syncMemberWeekStart === writeMember) syncMemberWeekStart = undefined
      memberWeekStartStore.set({ writable: false })
    }
  })
  const savePreference = async (key: string, value: string | boolean, revision: number): Promise<void> => {
    const result = await ctx.remote.settings.update(PRIVACY_NAMESPACE, { [key]: value }, revision)
    if (!result.ok) throw new Error('profile preference update failed')
    settings.acceptView(result.value)
  }
  const weekStart: WeekStartRowFace = {
    hooks: { weekStartSettings: settings, memberWeekStart: memberWeekStartStore },
    ensureSettings: () => settings.ensure(),
    saveWeekStart: async (day, revision) => {
      const hasProfileTarget = revision !== undefined && settings.getSnapshot().view?.writable === true
      if (hasProfileTarget) await savePreference('weekStartsOn', day, revision)
      if (syncMemberWeekStart !== undefined) {
        const saved = await syncMemberWeekStart(day)
        if (!saved && !hasProfileTarget) throw new Error('member preference update failed')
      } else if (!hasProfileTarget) {
        throw new Error('week start preference is not writable')
      }
      publishWeekStart(day)
    },
  }
  ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item', id: 'week-start', order: -25, locale: NS, inject: () => weekStart,
  }, WeekStartRow))
  // The preference is read by the Inbox page, so the row is offered only where that page is mounted.
  ctx.inject(['uiCommsOpenInboxItem', 'configForms'], (scope) => {
    const form = scope.configForms.get<{ inboxNotificationsEnabled?: boolean }>(PRIVACY_NAMESPACE)
    scope.slots.inject('settings.general.item', () => scope.slots.register({
      name: 'settings.general.item', id: 'inbox-notifications', order: 30, locale: NS,
      inject: () => ({
        hooks: { inboxNotifications: form },
        saveInboxNotifications: (enabled: boolean) => form.set('inboxNotificationsEnabled', enabled),
      }),
    }, InboxNotificationsRow))
  })
  const privacy: PrivacySectionInjected = {
    hooks: { privacySettings: settings },
    ensureSettings: () => settings.ensure(),
    save: savePreference,
  }
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'privacy', order: -1, label: () => t('privacy.nav'), locale: NS,
    inject: () => privacy,
  }, PrivacySection))
  // The page's module system applies no plugin update from another Host release; this dialog offers the reload.
  const releasePromptInjected = (): HostReleasePromptInjected => ({
    dismissRelease: () => { ctx.modules.entries.dismissRelease() },
    reloadPage: () => { globalThis.location.reload() },
    hooks: { releaseChange: ctx.modules.entries.releaseChange },
  })
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'host-release-change', locale: NS, inject: releasePromptInjected,
  }, HostReleasePrompt))
  const syncNoticeInjected = (): ClientSyncNoticeInjected => ({
    retryClient: () => {
      // The notice reads the same failure from the published state.
      ctx.modules.entries.retry().catch((error: unknown) => { console.error('[settings] plugin retry failed', error) })
    },
    hooks: { clientEntries: ctx.modules.entries.state },
  })
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'client-sync-failure', locale: NS, inject: syncNoticeInjected,
  }, ClientSyncNotice))
}
