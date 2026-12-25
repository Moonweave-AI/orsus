/**
 * Browser service bridge for agent-window tabs and cards: adapts workspace store views, connected apps, Session composer
 * drafts, Session permission presets, Session model directories, and resident profile persistence.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/agent-window/services
 */
import type { Context } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { CUSTOMIZE_PANEL_ID } from '@moonweaveai/orsus-client-ui-slots'
import type { ConnectionId, SelectionTarget } from '@moonweaveai/orsus-experimental-integrations/types'
import type { KindName, WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { CustomizeController, outcomeOf, type AutomationItem, type CustomizeModel, type Outcome } from '../controller.ts'
import type { ConnectedApps } from '../directory/connect-apps.ts'
import type { AppsModel } from '../directory/source.ts'
import type { CustomizeT } from '../locales.ts'
import type { SkillEntity } from '../types.ts'
import type { AgentWindowT } from './locales.ts'
import {
  resolveWindowAgent,
  type WindowAgentInfo,
  type WindowMessageLike,
  type WindowPersonLike,
  type WindowWorkSessionLike,
} from './model.ts'

/** Unified 3-mode permission choice shown under "Changes". */
export type WindowApprovalMode = 'ask' | 'auto' | 'full'

/** One selectable model route in a Session's model picker. */
export interface WindowModelChoice {
  readonly id: string
  readonly provider: string
  readonly model: string
  readonly label: string
  readonly defaultEffort?: string | undefined
}

/** Snapshot of a Session's model picker state. */
export interface WindowModelSnapshot {
  readonly status: 'idle' | 'loading' | 'ready' | 'selecting' | 'error'
  readonly currentId: string | null
  readonly currentRoute?: string | undefined
  readonly options: readonly WindowModelChoice[]
  readonly error: string | null
}

/** Shared dependencies accepted by `registerAgentWindow`. */
export interface AgentWindowDeps {
  /** Shared Customize controller over `ctx.workspaceStore`; created on demand when omitted. */
  readonly controller?: CustomizeController | undefined
  /** Shared connected-apps directory source and commands; optional when `remote.integrations` is unmounted. */
  readonly integrations?: ConnectedApps | undefined
  /** Navigate to the standalone Automations panel (`#/automations...`). */
  readonly openAutomationsPanel?: (() => void) | undefined
  /** Navigate to a tab of the Plugins/Customize panel (`'apps' | 'skills' | 'plugins'`). */
  readonly openCustomizeTab?: ((tab: 'apps' | 'skills' | 'plugins') => void) | undefined
}

interface IntegrationsSelectionRemoteLike {
  selection?(
    target: SelectionTarget,
    signal?: AbortSignal,
  ): Promise<{ readonly ok: boolean; readonly value?: readonly string[] | null }>
  select?(
    request: { readonly target: SelectionTarget; readonly connections: readonly ConnectionId[] | null },
    signal?: AbortSignal,
  ): Promise<{ readonly ok: boolean }>
}

interface RemoteSkillsLike {
  list?(
    request: { readonly sessionId: string },
    signal?: AbortSignal,
  ): Promise<{
    readonly ok: boolean
    readonly value?: { readonly skills?: readonly { readonly name: string; readonly description?: string }[] }
  }>
}

interface SessionBindingLike {
  readonly ctx?: Context | undefined
  readonly session?: {
    command?(line: string): Promise<{ readonly ok: boolean; readonly value?: { readonly matched?: boolean } }>
    readonly projections?: {
      faceOf?(key: string): {
        getSnapshot(): unknown
        subscribe(listener: () => void): () => void
      } | undefined
    } | undefined
  } | undefined
}

interface SessionsServiceLike {
  binding?(sessionId: string): SessionBindingLike | undefined
}

interface ConversationServiceLike {
  readonly agentNames?: {
    nameOf?(sessionId: string): string | undefined
    subscribe?(listener: () => void): () => void
  } | undefined
  readonly input?: {
    for?(actx: Context): { setDraft(text: string): void; focus?(): void }
    requestDraftInitialization?(
      binding: SessionBindingLike,
      options: { readonly prompt?: string; readonly clearPreviousDraft?: boolean },
    ): string
    shell?(sessionId: string): { setDraft?(text: string): void; focus?(): void }
  } | undefined
}

interface ModelDirectoryFace {
  readonly store: {
    getSnapshot(): {
      readonly current: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string } | null
      readonly groups: readonly {
        readonly id: string
        readonly name?: string
        readonly models: readonly {
          readonly id: string
          readonly name?: string
          readonly reasoning?: { readonly defaultEffort?: string }
        }[]
      }[]
      readonly status: 'idle' | 'loading' | 'ready' | 'selecting' | 'error'
      readonly error: string | null
    }
    subscribe(listener: () => void): () => void
  }
  load?(): Promise<unknown>
  select(selection: {
    readonly provider: string
    readonly model: string
    readonly reasoningEffort?: string
  }): Promise<{ readonly ok: boolean } | undefined>
}

interface ModelDirectoriesLike {
  directoryFor(sessionId: string): ModelDirectoryFace
}

interface PluginNavigationLike {
  openTab?(tabId: string): void
}

type OpenAgentProfileLike = (agentId: string, section?: string) => void

/** Arrow-property external store reader safe to pass directly to `useSyncExternalStore`. */
export interface SnapshotReader<T> {
  readonly getSnapshot: () => T
  readonly subscribe: (listener: () => void) => () => void
}

/** Operational bridge passed into the Automations tab, Customize tab, and `automation_create` chat card. */
export interface AgentWindowBridge {
  readonly customizeSource: SnapshotReader<CustomizeModel>
  readonly appsSource: SnapshotReader<AppsModel>
  readonly commands: CustomizeController
  readonly customizeT: CustomizeT
  readonly t: AgentWindowT
  readonly ensureAuxKindsLoaded: () => void
  readonly reloadAll: () => void
  readonly resolveAgent: (sessionId: string) => WindowAgentInfo
  readonly subscribeAgent: (listener: () => void) => () => void
  readonly setComposerDraft: (sessionId: string, text: string) => boolean
  readonly openAutomationsPanel: () => void
  readonly openCustomizeTab: (tab: 'apps' | 'skills' | 'plugins') => void
  readonly openAgentSettings: (agentId: string | undefined) => void
  readonly setRuleActive: (rule: AutomationItem, on: boolean, approveExternal?: boolean) => Promise<Outcome>
  readonly toggleSkill: (skill: SkillEntity, agentId: string | undefined, on: boolean) => Promise<Outcome>
  readonly loadAppSelection: (
    sessionId: string,
    agentId: string | undefined,
    signal: AbortSignal,
  ) => Promise<{ readonly ok: true; readonly ids: readonly string[] | undefined } | { readonly ok: false }>
  readonly saveAppSelection: (
    target: SelectionTarget,
    ids: readonly string[] | null,
    signal?: AbortSignal,
  ) => Promise<boolean>
  readonly loadSessionSkills: (
    sessionId: string,
    signal: AbortSignal,
  ) => Promise<{ readonly ok: true; readonly names: readonly string[] | undefined } | { readonly ok: false }>
  readonly readApprovalMode: (sessionId: string, fallback?: WindowApprovalMode | null) => WindowApprovalMode
  readonly subscribeApprovalMode: (sessionId: string, listener: () => void) => () => void
  readonly setApprovalMode: (sessionId: string, mode: WindowApprovalMode) => Promise<boolean>
  readonly readModelSnapshot: (sessionId: string, fallbackRoute?: string) => WindowModelSnapshot
  readonly subscribeModelSnapshot: (sessionId: string, listener: () => void) => () => void
  readonly loadSessionModels: (sessionId: string) => Promise<void>
  readonly selectSessionModel: (sessionId: string, choiceId: string) => Promise<boolean>
  readonly saveForEverySession: (input: {
    readonly agentId: string
    readonly appIds: readonly string[] | undefined
    readonly approvalMode: WindowApprovalMode
    readonly modelRoute: string | undefined
  }) => Promise<boolean>
}

const AUTOMATIONS_PANEL = 'automations' as MainPanelId
const ORG_PANEL = 'org-chart' as MainPanelId
const ABSENT_APPS: AppsModel = { status: 'absent' }

function presetToApprovalMode(preset: unknown): WindowApprovalMode | undefined {
  if (preset === 'read-only') return 'ask'
  if (preset === 'workspace-write' || preset === 'auto-review' || preset === 'auto') return 'auto'
  if (preset === 'danger-full-access') return 'full'
  return undefined
}

function approvalModeToPreset(mode: WindowApprovalMode): string {
  switch (mode) {
    case 'ask': return 'read-only'
    case 'auto': return 'workspace-write'
    case 'full': return 'danger-full-access'
  }
}

interface LayoutLike {
  selectPanel?(panelId: MainPanelId | null): void
}

function readIntegrationsRemote(ctx: Context): IntegrationsSelectionRemoteLike | undefined {
  const direct = kit.optionalService(ctx, 'remote.integrations')
  if (typeof direct === 'object' && direct !== null) return direct
  const remote = kit.optionalService(ctx, 'remote')
  if (typeof remote === 'object' && remote !== null && 'integrations' in remote) {
    const nested = (remote as { readonly integrations?: unknown }).integrations
    if (typeof nested === 'object' && nested !== null) return nested
  }
  return undefined
}

function readSkillsRemote(ctx: Context): RemoteSkillsLike | undefined {
  const direct = kit.optionalService(ctx, 'remote.skills')
  if (typeof direct === 'object' && direct !== null) return direct
  const remote = kit.optionalService(ctx, 'remote')
  if (typeof remote === 'object' && remote !== null && 'skills' in remote) {
    const nested = (remote as { readonly skills?: unknown }).skills
    if (typeof nested === 'object' && nested !== null) return nested
  }
  return undefined
}

function readModelDirectory(ctx: Context, sessionId: string): ModelDirectoryFace | undefined {
  const service = kit.optionalService(ctx, 'modelDirectories')
  if (typeof service !== 'object' || service === null || !('directoryFor' in service)) return undefined
  try {
    return (service as ModelDirectoriesLike).directoryFor(sessionId)
  } catch (_error) {
    // Unmaterialized or non-continuable subagent Sessions have no model directory.
    return undefined
  }
}

function readRawKindItems(store: WorkspaceStore, kind: string): readonly unknown[] {
  try {
    const view = store.view(kind as KindName)
    return Array.isArray(view.items) ? view.items : []
  } catch (_error) {
    // Optional communication kinds (`session`, `message`) may not be registered in minimal test harnesses.
    return []
  }
}

function isObjectWithStringId(item: unknown): item is { readonly id: string } {
  return typeof item === 'object' && item !== null && 'id' in item && typeof item.id === 'string'
}

function readPeopleItems(store: WorkspaceStore): readonly WindowPersonLike[] {
  return readRawKindItems(store, 'person').filter(
    (item): item is WindowPersonLike =>
      isObjectWithStringId(item) && 'name' in item && typeof item.name === 'string',
  )
}

function readWorkSessionItems(store: WorkspaceStore): readonly WindowWorkSessionLike[] {
  return readRawKindItems(store, 'session').filter(isObjectWithStringId)
}

function readMessageItems(store: WorkspaceStore): readonly WindowMessageLike[] {
  return readRawKindItems(store, 'message').filter(isObjectWithStringId)
}

function readOptionalLayout(ctx: Context): LayoutLike | undefined {
  const raw = kit.optionalService(ctx, 'layout')
  return typeof raw === 'object' && raw !== null ? raw : undefined
}

function readOptionalPluginNav(ctx: Context): PluginNavigationLike | undefined {
  const raw = kit.optionalService(ctx, 'pluginNavigation')
  return typeof raw === 'object' && raw !== null ? raw : undefined
}

/**
 * Build the runtime {@link AgentWindowBridge} over `ctx` and optional {@link AgentWindowDeps}.
 * @param input - browser context, shared or owned controller, and translators.
 * @returns the bridge consumed by agent-window components.
 */
export function createAgentWindowBridge(input: {
  readonly ctx: Context
  readonly store: WorkspaceStore
  readonly controller: CustomizeController
  readonly deps?: AgentWindowDeps | undefined
  readonly t: AgentWindowT
  readonly customizeT: CustomizeT
}): AgentWindowBridge {
  const { ctx, store, controller, deps, t, customizeT } = input
  const fallbackApps = createSnapshotStore<AppsModel>(ABSENT_APPS)
  const rawApps = deps?.integrations?.source ?? fallbackApps
  const customizeSource: SnapshotReader<CustomizeModel> = {
    getSnapshot: () => controller.source.getSnapshot(),
    subscribe: listener => controller.source.subscribe(listener),
  }
  const appsSource: SnapshotReader<AppsModel> = {
    getSnapshot: () => rawApps.getSnapshot(),
    subscribe: listener => rawApps.subscribe(listener),
  }
  const agentCache = new Map<string, WindowAgentInfo>()
  const modelCache = new Map<string, {
    readonly sig: string
    readonly value: WindowModelSnapshot
  }>()
  let auxLoaded = false

  const ensureAuxKindsLoaded = (): void => {
    if (auxLoaded) return
    auxLoaded = true
    for (const kind of ['session', 'message'] as const) {
      try {
        void store.load(kind)
      } catch (_error) {
        // Optional workspace-comms kinds are skipped when absent.
      }
    }
  }

  const openAutomationsPanel = (): void => {
    if (deps?.openAutomationsPanel !== undefined) {
      deps.openAutomationsPanel()
      return
    }
    const nav = readOptionalPluginNav(ctx)
    if (typeof nav?.openTab === 'function') {
      nav.openTab('automations')
      return
    }
    readOptionalLayout(ctx)?.selectPanel?.(AUTOMATIONS_PANEL)
  }

  const openCustomizeTab = (tab: 'apps' | 'skills' | 'plugins'): void => {
    if (deps?.openCustomizeTab !== undefined) {
      deps.openCustomizeTab(tab)
      return
    }
    window.location.hash = tab === 'skills' ? '#/plugins/skills' : '#/plugins'
    const nav = readOptionalPluginNav(ctx)
    if (typeof nav?.openTab === 'function') {
      nav.openTab(tab === 'skills' ? 'skills' : tab === 'apps' ? 'connectors' : 'plugins')
      return
    }
    readOptionalLayout(ctx)?.selectPanel?.(CUSTOMIZE_PANEL_ID)
  }

  const openAgentSettings = (agentId: string | undefined): void => {
    const opener = kit.optionalService(ctx, 'uiPeopleOpenAgentProfile') as OpenAgentProfileLike | undefined
    if (agentId !== undefined && agentId.trim() !== '' && typeof opener === 'function') {
      opener(agentId, 'overview')
      return
    }
    const layout = readOptionalLayout(ctx)
    if (agentId !== undefined && typeof layout?.selectPanel === 'function') {
      layout.selectPanel(ORG_PANEL)
      return
    }
    openCustomizeTab('skills')
  }

  return {
    customizeSource,
    appsSource,
    commands: controller,
    customizeT,
    t,
    ensureAuxKindsLoaded,
    reloadAll: () => {
      controller.reload()
      void deps?.integrations?.commands.reload()
    },
    resolveAgent: (sessionId) => {
      const rawConv = kit.optionalService(ctx, 'conversation')
      const conversation = typeof rawConv === 'object' && rawConv !== null ? (rawConv as ConversationServiceLike) : undefined
      const resolved = resolveWindowAgent({
        sessionId,
        people: readPeopleItems(store),
        workSessions: readWorkSessionItems(store),
        messages: readMessageItems(store),
        observedName: conversation?.agentNames?.nameOf?.(sessionId),
        fallbackName: t('agentFallback'),
      })
      const cached = agentCache.get(sessionId)
      if (
        cached !== undefined
        && cached.agentId === resolved.agentId
        && cached.agentName === resolved.agentName
        && cached.isResident === resolved.isResident
        && cached.workSessionId === resolved.workSessionId
        && cached.person?.id === resolved.person?.id
        && cached.person?.model === resolved.person?.model
        && cached.person?.prompt === resolved.person?.prompt
        && cached.person?.autonomy === resolved.person?.autonomy
      ) {
        return cached
      }
      agentCache.set(sessionId, resolved)
      return resolved
    },
    subscribeAgent: (listener) => {
      const stopStore = store.subscribe(listener)
      const rawConv = kit.optionalService(ctx, 'conversation')
      const conversation = typeof rawConv === 'object' && rawConv !== null ? (rawConv as ConversationServiceLike) : undefined
      const stopNames = conversation?.agentNames?.subscribe?.(listener)
      return () => {
        stopStore()
        stopNames?.()
      }
    },
    setComposerDraft: (sessionId, text) => {
      const rawConv = kit.optionalService(ctx, 'conversation')
      const conversation = typeof rawConv === 'object' && rawConv !== null ? (rawConv as ConversationServiceLike) : undefined
      const rawSess = kit.optionalService(ctx, 'sessions')
      const sessions = typeof rawSess === 'object' && rawSess !== null ? (rawSess as SessionsServiceLike) : undefined
      const binding = sessions?.binding?.(sessionId)
      if (binding?.ctx !== undefined && typeof conversation?.input?.for === 'function') {
        const inputFace = conversation.input.for(binding.ctx)
        inputFace.setDraft(text)
        inputFace.focus?.()
        return true
      }
      if (binding !== undefined && typeof conversation?.input?.requestDraftInitialization === 'function') {
        const res = conversation.input.requestDraftInitialization(binding, { prompt: text, clearPreviousDraft: true })
        return res === 'applied'
      }
      const shell = conversation?.input?.shell?.(sessionId)
      if (typeof shell?.setDraft === 'function') {
        shell.setDraft(text)
        shell.focus?.()
        return true
      }
      return false
    },
    openAutomationsPanel,
    openCustomizeTab,
    openAgentSettings,
    setRuleActive: async (rule, on, approveExternal) => {
      if (on && approveExternal === true) {
        if (rule.kind === 'automation') {
          return outcomeOf(await store.act('setAutomationOn', { id: rule.id, on: true, approveExternal: true }))
        }
        const approved = await store.act('updateSchedule', { id: rule.id, patch: { approveExternal: true } })
        if (!approved.ok) return outcomeOf(approved)
        return outcomeOf(await store.act('setSchedulePaused', { id: rule.id, paused: false }))
      }
      return controller.setAutomationActive(rule.kind, rule.id, on)
    },
    toggleSkill: async (skill, agentId, on) => {
      if (agentId !== undefined && skill.scope !== 'plugin') {
        return outcomeOf(await store.act('assignSkill', { id: skill.id, agent: agentId, assign: on }))
      }
      return controller.setSkillOn(skill.id, on)
    },
    loadAppSelection: async (sessionId, agentId, signal) => {
      const remote = readIntegrationsRemote(ctx)
      if (typeof remote?.selection !== 'function') return { ok: true, ids: undefined }
      try {
        const sessionAns = await remote.selection({ kind: 'session', id: sessionId }, signal)
        if (!sessionAns.ok) return { ok: false }
        if (Array.isArray(sessionAns.value)) return { ok: true, ids: sessionAns.value }
        if (agentId !== undefined) {
          const agentAns = await remote.selection({ kind: 'agent', id: agentId }, signal)
          if (!agentAns.ok) return { ok: false }
          if (Array.isArray(agentAns.value)) return { ok: true, ids: agentAns.value }
        }
        return { ok: true, ids: undefined }
      } catch (_error) {
        return { ok: false }
      }
    },
    saveAppSelection: async (target, ids, signal) => {
      const remote = readIntegrationsRemote(ctx)
      if (typeof remote?.select !== 'function') return false
      try {
        const ans = await remote.select({
          target,
          connections: ids === null ? null : (ids as readonly ConnectionId[]),
        }, signal)
        return ans.ok
      } catch (_error) {
        return false
      }
    },
    loadSessionSkills: async (sessionId, signal) => {
      const remote = readSkillsRemote(ctx)
      if (typeof remote?.list !== 'function') return { ok: true, names: undefined }
      try {
        const ans = await remote.list({ sessionId }, signal)
        const skills = ans.value?.skills
        if (!ans.ok || skills === undefined || !Array.isArray(skills)) return { ok: false }
        return {
          ok: true,
          names: (skills as readonly { readonly name: string }[]).map(item => item.name),
        }
      } catch (_error) {
        return { ok: false }
      }
    },
    readApprovalMode: (sessionId, fallback) => {
      const rawSess = kit.optionalService(ctx, 'sessions')
      const sessions = typeof rawSess === 'object' && rawSess !== null ? (rawSess as SessionsServiceLike) : undefined
      const raw = sessions?.binding?.(sessionId)?.session?.projections?.faceOf?.('permissions')?.getSnapshot()
      if (typeof raw === 'object' && raw !== null && 'currentValue' in raw) {
        const mapped = presetToApprovalMode((raw as { readonly currentValue?: unknown }).currentValue)
        if (mapped !== undefined) return mapped
      }
      return fallback ?? 'auto'
    },
    subscribeApprovalMode: (sessionId, listener) => {
      const rawSess = kit.optionalService(ctx, 'sessions')
      const sessions = typeof rawSess === 'object' && rawSess !== null ? (rawSess as SessionsServiceLike) : undefined
      const face = sessions?.binding?.(sessionId)?.session?.projections?.faceOf?.('permissions')
      return face?.subscribe(listener) ?? (() => undefined)
    },
    setApprovalMode: async (sessionId, mode) => {
      const rawSess = kit.optionalService(ctx, 'sessions')
      const sessions = typeof rawSess === 'object' && rawSess !== null ? (rawSess as SessionsServiceLike) : undefined
      const live = sessions?.binding?.(sessionId)?.session
      if (typeof live?.command !== 'function') return false
      try {
        const res = await live.command(`/permission ${approvalModeToPreset(mode)}`)
        return res.ok && res.value?.matched !== false
      } catch (_error) {
        return false
      }
    },
    readModelSnapshot: (sessionId, fallbackRoute) => {
      const dir = readModelDirectory(ctx, sessionId)
      if (dir === undefined) {
        const sig = `none:${fallbackRoute ?? ''}`
        const cached = modelCache.get(sessionId)
        if (cached !== undefined && cached.sig === sig) {
          return cached.value
        }
        const fallbackOption: readonly WindowModelChoice[] = fallbackRoute !== undefined && fallbackRoute !== ''
          ? [{ id: fallbackRoute, provider: '', model: fallbackRoute, label: fallbackRoute }]
          : []
        const value: WindowModelSnapshot = {
          status: 'ready',
          currentId: fallbackRoute ?? null,
          ...(fallbackRoute === undefined ? {} : { currentRoute: fallbackRoute }),
          options: fallbackOption,
          error: null,
        }
        modelCache.set(sessionId, { sig, value })
        return value
      }
      const snap = dir.store.getSnapshot()
      const currentRoute = snap.current !== null
        ? `${snap.current.provider}/${snap.current.model}`
        : fallbackRoute
      const groupsSig = snap.groups
        .map(g => `${g.id}:${g.models.map(m => m.id).join(',')}`)
        .join('|')
      const sig = `${snap.status}:${snap.error ?? ''}:${currentRoute ?? ''}:${fallbackRoute ?? ''}:${groupsSig}`
      const cached = modelCache.get(sessionId)
      if (cached !== undefined && cached.sig === sig) {
        return cached.value
      }
      const options: WindowModelChoice[] = []
      for (const group of snap.groups) {
        const groupLabel = group.name ?? group.id
        for (const model of group.models) {
          const id = `${group.id}/${model.id}`
          options.push({
            id,
            provider: group.id,
            model: model.id,
            label: `${groupLabel} · ${model.name ?? model.id}`,
            ...(model.reasoning?.defaultEffort === undefined ? {} : { defaultEffort: model.reasoning.defaultEffort }),
          })
        }
      }
      if (currentRoute !== undefined && currentRoute !== '' && !options.some(opt => opt.id === currentRoute)) {
        options.unshift({ id: currentRoute, provider: '', model: currentRoute, label: currentRoute })
      }
      const value: WindowModelSnapshot = {
        status: snap.status,
        currentId: currentRoute ?? null,
        ...(currentRoute === undefined ? {} : { currentRoute }),
        options,
        error: snap.error,
      }
      modelCache.set(sessionId, { sig, value })
      return value
    },
    subscribeModelSnapshot: (sessionId, listener) => {
      const dir = readModelDirectory(ctx, sessionId)
      return dir?.store.subscribe(listener) ?? (() => undefined)
    },
    loadSessionModels: async (sessionId) => {
      const dir = readModelDirectory(ctx, sessionId)
      if (typeof dir?.load === 'function') {
        await dir.load().catch(() => undefined)
      }
    },
    selectSessionModel: async (sessionId, choiceId) => {
      const dir = readModelDirectory(ctx, sessionId)
      if (dir === undefined) return false
      const snap = dir.store.getSnapshot()
      for (const group of snap.groups) {
        for (const model of group.models) {
          if (`${group.id}/${model.id}` === choiceId) {
            const effort = model.reasoning?.defaultEffort
            const res = await dir.select({
              provider: group.id,
              model: model.id,
              ...(effort === undefined ? {} : { reasoningEffort: effort }),
            }).catch(() => undefined)
            return res?.ok === true
          }
        }
      }
      return false
    },
    saveForEverySession: async ({ agentId, appIds, approvalMode, modelRoute }) => {
      const remote = readIntegrationsRemote(ctx)
      if (typeof remote?.select === 'function' && appIds !== undefined) {
        const appSaved = await remote.select({
          target: { kind: 'agent', id: agentId },
          connections: appIds as readonly ConnectionId[],
        }).catch(() => ({ ok: false }))
        if (!appSaved.ok) return false
      }
      const profileRes = await store.act('saveAgentProfile', {
        id: agentId,
        autonomy: approvalMode,
        ...(modelRoute === undefined || modelRoute.trim() === '' ? {} : { model: modelRoute.trim() }),
      })
      return profileRes.ok
    },
  }
}
