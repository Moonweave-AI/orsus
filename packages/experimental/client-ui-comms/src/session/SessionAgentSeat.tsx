/** Reactive agent selection store and Conversation Hero / Header / Assistant Identity seats for org workspace agents. */

import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconPlusOutlineRegular, lab } from '@moonweaveai/cantilune-client-ui-primitives'
import type { PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import type {} from '@moonweaveai/cantilune-api-session-controller/client'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type { KindView, StoreResult, WorkspaceStore } from '@moonweaveai/cantilune-experimental-client-workspace-store/client'
import type { PersonEntity, SessionEntity } from '../kinds.ts'
import type { SessionTranslate } from './translate.ts'
import css from './SessionPanel.module.css'

const DEFAULT_KEY = '__default__'

/** Stable identifier for the built-in general session assistant persona (`Atlas`). */
export const BUILTIN_SESSION_AGENT_ID = '__builtin_atlas__'

/** Active agent metadata extracted from a workspace `person` entity or the built-in general assistant. */
export interface WorkspaceAgentOption {
  readonly id: string
  readonly name: string
  readonly avatar?: string | undefined
  readonly role?: string | undefined
  readonly model?: string | undefined
  /** True when representing the built-in general session assistant rather than a persisted Resident agent. */
  readonly builtin?: boolean | undefined
}

/** Built-in default assistant persona shown when a Space has no Resident Agents yet or for general sessions. */
export const BUILTIN_SESSION_AGENT: WorkspaceAgentOption = {
  id: BUILTIN_SESSION_AGENT_ID,
  name: 'Atlas',
  builtin: true,
}

/** Reactive client-side override store tracking `sessionId -> agentId` before and alongside Host sync. */
export interface SessionAgentSelectionStore {
  /** Subscribe to local agent selection updates. */
  readonly subscribe: (listener: () => void) => () => void
  /** Read the immutable map of local `sessionId -> agentId` overrides. */
  readonly getSnapshot: () => ReadonlyMap<string, string>
  /** Select an agent for a Session (or the default blank seat) and persist via `bindSessionAgent`. */
  readonly select: (sessionId: string | undefined, agentId: string, title?: string) => Promise<StoreResult | undefined> | void
  /** Lock an already-staged agent onto a specific Session without changing the global default seat. */
  readonly stage: (sessionId: string, agentId: string) => Promise<StoreResult | undefined> | void
  /** Resolve the effective agent id for a Session given local overrides, persisted sessions, and active agents. */
  readonly resolveAgentId: (
    sessionId: string | undefined,
    workSessions: readonly SessionEntity[],
    people: readonly PersonEntity[],
  ) => string | undefined
}

/**
 * Filter active org agents from the workspace `person` kind and read optional role/model metadata.
 * @param people - workspace person entities.
 * @returns active agent options in display order.
 */
export function activeAgentsOf(people: readonly PersonEntity[]): readonly WorkspaceAgentOption[] {
  const out: WorkspaceAgentOption[] = []
  for (const person of people) {
    if (person.kind !== 'agent' || person.status === 'retired') continue
    const raw = person as PersonEntity & {
      readonly avatar?: unknown
      readonly role?: unknown
      readonly title?: unknown
      readonly model?: unknown
      readonly retired?: unknown
    }
    if (raw.retired === true) continue
    const avatar = typeof raw.avatar === 'string' && raw.avatar.trim() !== '' ? raw.avatar.trim() : undefined
    const role = typeof raw.role === 'string' && raw.role.trim() !== ''
      ? raw.role.trim()
      : typeof raw.title === 'string' && raw.title.trim() !== ''
        ? raw.title.trim()
        : undefined
    const model = typeof raw.model === 'string' && raw.model.trim() !== '' ? raw.model.trim() : undefined
    out.push({
      id: person.id,
      name: person.name,
      ...(avatar === undefined ? {} : { avatar }),
      ...(role === undefined ? {} : { role }),
      ...(model === undefined ? {} : { model }),
    })
  }
  return out
}

/** Options controlling fallback behavior in {@link resolveSessionAgent}. */
export interface ResolveSessionAgentOptions {
  /** Whether to fall back to the default or first active agent when the Session has no explicit binding. Defaults to `true`. */
  readonly fallbackToFirst?: boolean | undefined
  /**
   * Whether to fall back to the built-in general assistant (`Atlas`) when no org agents exist or none is bound.
   * Defaults to `false` when `fallbackToFirst === false`, otherwise `true`.
   */
  readonly includeBuiltinFallback?: boolean | undefined
}

/**
 * Resolve the effective agent option for a Session.
 * @param selection - reactive selection store snapshot.
 * @param sessionId - active product Session id, if any.
 * @param workSessions - persisted `session` entities from the workspace store.
 * @param people - workspace `person` entities.
 * @param options - optional fallback behavior override.
 * @returns the resolved active agent, built-in `Atlas`, or undefined when unbound with `fallbackToFirst: false`.
 */
export function resolveSessionAgent(
  selection: ReadonlyMap<string, string>,
  sessionId: string | undefined,
  workSessions: readonly SessionEntity[],
  people: readonly PersonEntity[],
  options?: ResolveSessionAgentOptions,
): WorkspaceAgentOption | undefined {
  const agents = activeAgentsOf(people)
  const byId = new Map(agents.map(agent => [agent.id, agent]))
  const local = sessionId === undefined ? undefined : selection.get(sessionId)
  if (local === BUILTIN_SESSION_AGENT_ID) {
    return BUILTIN_SESSION_AGENT
  }
  if (local !== undefined && byId.has(local)) return byId.get(local)
  if (sessionId !== undefined) {
    const persisted = workSessions.find(row => row.sessionId === sessionId || row.id === sessionId)?.agent
    if (persisted !== undefined && byId.has(persisted)) return byId.get(persisted)
  }
  if (options?.fallbackToFirst === false) {
    return options.includeBuiltinFallback === true ? BUILTIN_SESSION_AGENT : undefined
  }
  const fallbackDefault = selection.get(DEFAULT_KEY)
  if (fallbackDefault === BUILTIN_SESSION_AGENT_ID) {
    return BUILTIN_SESSION_AGENT
  }
  if (fallbackDefault !== undefined && byId.has(fallbackDefault)) return byId.get(fallbackDefault)
  if (agents.length > 0) return agents[0]
  return options?.includeBuiltinFallback === false ? undefined : BUILTIN_SESSION_AGENT
}

/**
 * Create a plugin-scoped reactive store for Session agent selections, backed by `workspaceStore.act('bindSessionAgent', ...)`.
 * @param store - workspace store instance used to persist selections on the Host.
 * @returns the reactive selection store.
 */
export function createSessionAgentSelectionStore(store: WorkspaceStore): SessionAgentSelectionStore {
  let overrides = new Map<string, string>()
  const listeners = new Set<() => void>()
  const emit = (): void => {
    for (const listener of listeners) listener()
  }
  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getSnapshot() {
      return overrides
    },
    async select(sessionId, agentId, title) {
      const previous = new Map(overrides)
      const next = new Map(overrides)
      if (sessionId !== undefined) next.set(sessionId, agentId)
      next.set(DEFAULT_KEY, agentId)
      overrides = next
      emit()
      if (sessionId !== undefined && agentId !== BUILTIN_SESSION_AGENT_ID) {
        const result = await store.act('bindSessionAgent', {
          sessionId,
          agent: agentId,
          ...(title === undefined ? {} : { title }),
        })
        if (!result.ok) {
          overrides = previous
          emit()
        }
        return result
      }
      return undefined
    },
    async stage(sessionId, agentId) {
      const previous = new Map(overrides)
      const next = new Map(overrides)
      next.set(sessionId, agentId)
      overrides = next
      emit()
      if (agentId !== BUILTIN_SESSION_AGENT_ID) {
        const result = await store.act('bindSessionAgent', {
          sessionId,
          agent: agentId,
        })
        if (!result.ok) {
          overrides = previous
          emit()
        }
        return result
      }
      return undefined
    },
    resolveAgentId(sessionId, workSessions, people) {
      return resolveSessionAgent(overrides, sessionId, workSessions, people)?.id
    },
  }
}

/** Configured Resident model specification: either a `provider/model` string or a structured selection pair. */
export type ResidentModelSpec =
  | string
  | {
    readonly provider: string
    readonly model: string
    readonly reasoningEffort?: string | undefined
  }

/** Minimal provider-group catalog entry matching `ui-model-selection`'s `ModelProviderGroup`. */
export interface ModelCatalogGroupFace {
  readonly id: string
  readonly name?: string | undefined
  readonly models: readonly {
    readonly id: string
    readonly name?: string | undefined
    readonly reasoning?: {
      readonly defaultEffort?: string | undefined
      readonly efforts?: readonly { readonly id: string; readonly name?: string | undefined }[] | undefined
    } | undefined
  }[]
}

/** Complete provider, model, and optional reasoning effort submitted to `ModelDirectory.select`. */
export interface SessionModelSelection {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string | undefined
}

/** Reason triggering a {@link SessionModelSync} call. */
export type SessionModelSyncReason = 'init' | 'resident-changed' | 'agent-switch'

/** Options controlling when {@link SessionModelSync} applies a Resident's configured model. */
export interface SessionModelSyncOptions {
  /** Why this sync was triggered; defaults to `'agent-switch'` when `explicitSwitch` is true, otherwise `'init'`. */
  readonly reason?: SessionModelSyncReason | undefined
  /** True when the user explicitly switched the bound Resident to a different agent. */
  readonly explicitSwitch?: boolean | undefined
}

/** Callback syncing a Session's `ModelDirectory` to a Resident's configured model. */
export type SessionModelSync = (
  sessionId: string,
  modelSpec: ResidentModelSpec | undefined,
  options?: SessionModelSyncOptions,
) => Promise<boolean> | boolean | void

function selectionWithCatalogReasoning(
  group: ModelCatalogGroupFace,
  entry: ModelCatalogGroupFace['models'][number],
  requestedEffort: string | undefined,
): SessionModelSelection {
  const effort = requestedEffort ?? entry.reasoning?.defaultEffort
  return {
    provider: group.id,
    model: entry.id,
    ...(effort === undefined ? {} : { reasoningEffort: effort }),
  }
}

function matchProviderModelInGroups(
  groups: readonly ModelCatalogGroupFace[],
  provider: string,
  model: string,
  effort: string | undefined,
  exactModelFallback?: string,
): SessionModelSelection | undefined {
  for (const group of groups) {
    if (group.id !== provider) continue
    const match = group.models.find(entry => entry.id === model)
    if (match !== undefined) return selectionWithCatalogReasoning(group, match, effort)
  }
  if (exactModelFallback !== undefined) {
    for (const group of groups) {
      const match = group.models.find(entry => entry.id === exactModelFallback)
      if (match !== undefined) return selectionWithCatalogReasoning(group, match, effort)
    }
  }
  const lowerProvider = provider.toLowerCase()
  const lowerModel = model.toLowerCase()
  for (const group of groups) {
    if (group.id.toLowerCase() !== lowerProvider) continue
    const match = group.models.find(entry => entry.id.toLowerCase() === lowerModel)
    if (match !== undefined) return selectionWithCatalogReasoning(group, match, effort)
  }
  return groups.length === 0
    ? { provider, model, ...(effort === undefined ? {} : { reasoningEffort: effort }) }
    : undefined
}

/**
 * Parse a Resident's configured model specification and match it against the loaded catalog groups
 * so provider, model id, and default reasoning effort align with an exact routable catalog entry.
 * @param spec - Resident model specification (`provider/model` string or structured provider/model pair).
 * @param groups - provider groups currently advertised by the Session's `ModelDirectory`.
 * @returns the matched catalog selection, or undefined when the spec is empty or absent from a loaded catalog.
 */
export function resolveResidentModelSelection(
  spec: ResidentModelSpec | undefined,
  groups: readonly ModelCatalogGroupFace[],
): SessionModelSelection | undefined {
  if (spec === undefined) return undefined
  if (typeof spec !== 'string') {
    const provider = spec.provider.trim()
    const model = spec.model.trim()
    const effort = spec.reasoningEffort?.trim() || undefined
    if (provider === '' || model === '') return undefined
    return matchProviderModelInGroups(groups, provider, model, effort)
  }
  const trimmed = spec.trim()
  if (trimmed === '') return undefined
  const slash = trimmed.indexOf('/')
  if (slash > 0 && slash < trimmed.length - 1) {
    const provider = trimmed.slice(0, slash).trim()
    const model = trimmed.slice(slash + 1).trim()
    if (provider === '' || model === '') return undefined
    return matchProviderModelInGroups(groups, provider, model, undefined, trimmed)
  }
  for (const group of groups) {
    const match = group.models.find(entry => entry.id === trimmed)
    if (match !== undefined) return selectionWithCatalogReasoning(group, match, undefined)
  }
  const lower = trimmed.toLowerCase()
  for (const group of groups) {
    const match = group.models.find(entry =>
      entry.id.toLowerCase() === lower || entry.name?.trim().toLowerCase() === lower)
    if (match !== undefined) return selectionWithCatalogReasoning(group, match, undefined)
  }
  return undefined
}

/** Shared injected dependencies of the Session agent seats. */
export interface SessionAgentSeatInjected {
  readonly useWorkSessions: <T>(select: (view: KindView<SessionEntity>) => T) => T
  readonly usePeople: <T>(select: (items: readonly PersonEntity[]) => T) => T
  readonly selection: SessionAgentSelectionStore
  readonly onOpenPeople?: (() => void) | undefined
  readonly onSyncSessionModel?: SessionModelSync | undefined
  /** Resolve a subagent or teammate child Session's own display identity before falling back to top-level agent selection. */
  readonly resolveSubagentIdentity?: ((sessionId: string, people: readonly PersonEntity[]) => WorkspaceAgentOption | undefined) | undefined
  readonly t: SessionTranslate
}

function useSelectedAgent(
  selection: SessionAgentSelectionStore,
  sessionId: string | undefined,
  workSessions: readonly SessionEntity[],
  people: readonly PersonEntity[],
  options?: ResolveSessionAgentOptions,
): { readonly agents: readonly WorkspaceAgentOption[]; readonly current: WorkspaceAgentOption | undefined } {
  const overrides = useSyncExternalStore(selection.subscribe, selection.getSnapshot, selection.getSnapshot)
  const agents = activeAgentsOf(people)
  useEffect(() => {
    lab.syncAgentLooks(agents)
  }, [agents])
  const current = resolveSessionAgent(overrides, sessionId, workSessions, people, options)
  return { agents, current }
}

function buildMenuOptions(agents: readonly WorkspaceAgentOption[], t: SessionTranslate): readonly WorkspaceAgentOption[] {
  if (agents.length === 0) {
    return [{ ...BUILTIN_SESSION_AGENT, role: t('generalAssistant') }]
  }
  return agents
}

function useDismissPopover(
  anchorRef: RefObject<HTMLElement>,
  menuRef: RefObject<HTMLElement>,
  open: boolean,
  setOpen: (next: boolean) => void,
): void {
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (anchorRef.current?.contains(target) === true || menuRef.current?.contains(target) === true) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [anchorRef, menuRef, open, setOpen])
}

function AgentPickerMenu({
  anchorRef,
  menuRef,
  options,
  currentId,
  onPick,
  onCreate,
  t,
}: {
  readonly anchorRef: RefObject<HTMLElement>
  readonly menuRef: RefObject<HTMLDivElement>
  readonly options: readonly WorkspaceAgentOption[]
  readonly currentId: string
  readonly onPick: (agentId: string) => void
  readonly onCreate?: (() => void) | undefined
  readonly t: SessionTranslate
}): ReactNode {
  const rect = anchorRef.current?.getBoundingClientRect()
  const top = rect === undefined ? 0 : Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - 260))
  const left = rect === undefined ? 0 : Math.max(8, Math.min(rect.left, Math.max(8, window.innerWidth - 264)))
  const style: CSSProperties = { top, left }
  const content = (
    <div ref={menuRef} className={css.agentPop} style={style} role="menu" aria-label={t('chooseAgent')}>
      <div className={css.menuLabel}>{t('workspaceAgents')}</div>
      {options.map((agent) => {
        const selected = agent.id === currentId
        const meta = [agent.role, agent.model].filter((part): part is string => part !== undefined).join(' · ')
        return (
          <button
            key={agent.id}
            type="button"
            role="menuitemradio"
            aria-checked={selected}
            className={css.agentOption}
            data-selected={selected || undefined}
            onClick={() => { onPick(agent.id) }}
          >
            <lab.AgentAvatar live={false} agentId={agent.id} name={agent.name} size={20} />
            <span className={css.agentOptionText}>
              <span className={css.agentOptionName}>{agent.name}</span>
              {meta !== '' && <span className={css.agentOptionMeta}>{meta}</span>}
            </span>
            {selected && <IconCheckOutlineRegular size={14} className={css.agentOptionCheck} />}
          </button>
        )
      })}
      {onCreate !== undefined && (
        <>
          <div className={css.sep} />
          <button
            type="button"
            role="menuitem"
            className={css.agentCreateAction}
            onClick={onCreate}
          >
            <IconPlusOutlineRegular size={13} />
            <span>{t('createWorkspaceAgent')}</span>
          </button>
        </>
      )}
    </div>
  )
  return typeof document === 'undefined' ? content : createPortal(content, document.body)
}

type ActionToastOutcome = {
  readonly ok: boolean
  readonly reason?: { readonly params?: Record<string, unknown> }
}

/**
 * Run a workspace or agent-selection action and surface any failure via the error toast.
 * @param promise - Action outcome or promise resolving to an action outcome.
 * @param push - Toast dispatcher.
 * @param fallbackTitle - Localized fallback error message when the result carries no message.
 */
export function runWithActionErrorToast(
  promise: Promise<ActionToastOutcome | undefined> | ActionToastOutcome | void,
  push: (toast: { v: 'error'; title: string }) => void,
  fallbackTitle: string,
): void {
  void Promise.resolve(promise).then((result) => {
    if (result !== undefined && !result.ok) {
      const rawMessage = typeof result.reason?.params?.['message'] === 'string'
        ? result.reason.params['message']
        : ''
      const rawDetail = typeof result.reason?.params?.['detail'] === 'string'
        ? result.reason.params['detail']
        : ''
      const msg = rawMessage.trim() !== '' ? rawMessage : (rawDetail.trim() !== '' ? rawDetail : fallbackTitle)
      push({ v: 'error', title: msg })
    }
  }).catch(() => {
    push({ v: 'error', title: fallbackTitle })
  })
}

function createAgentPicker(params: {
  readonly sessionId: SessionId | undefined
  readonly currentAgentId: string
  readonly options: ReturnType<typeof buildMenuOptions>
  readonly selection: SessionAgentSelectionStore
  readonly onSyncSessionModel: SessionModelSync | undefined
  readonly lastObservedModelRef: {
    current: { readonly sessionId: string; readonly agentId: string; readonly model: string | undefined } | null
  }
  readonly lastAutoSyncedRef: { current: string | null }
  readonly setOpen: (open: boolean) => void
  readonly push: (toast: { v: 'error'; title: string }) => void
  readonly fallbackTitle: string
}): (agentId: string) => void {
  return (agentId: string): void => {
    params.setOpen(false)
    const picked = params.options.find(option => option.id === agentId)
    const switched = agentId !== params.currentAgentId
    if (
      params.sessionId !== undefined
      && params.onSyncSessionModel !== undefined
      && picked !== undefined
      && picked.builtin !== true
      && picked.model !== undefined
      && switched
    ) {
      params.lastObservedModelRef.current = { sessionId: params.sessionId, agentId: picked.id, model: picked.model }
      params.lastAutoSyncedRef.current = `${params.sessionId}:${picked.id}:${picked.model}`
      void Promise.resolve(params.onSyncSessionModel(params.sessionId, picked.model, { reason: 'agent-switch' })).catch(() => undefined)
    }
    runWithActionErrorToast(params.selection.select(params.sessionId, agentId), params.push, params.fallbackTitle)
  }
}

function activityBadgeText(activity: lab.Activity, t: SessionTranslate): string | null {
  switch (activity) {
    case 'thinking': return t('activityThinking')
    case 'reading': return t('activityReading')
    case 'tool': return t('activityTool')
    case 'writing': return t('activityWriting')
    case 'approval': return t('activityApproval')
    case 'blocked': return t('failed')
    default: return null
  }
}

function formatTurnClock(time: number | undefined): string | null {
  if (time === undefined || !Number.isFinite(time) || time <= 0) return null
  const date = new Date(time)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** Props of {@link WorkspaceAgentChip}. */
export type WorkspaceAgentChipProps = Pick<PropsRuntime<'conversation.hero.agentPreset'>, 'sessionId'> & SessionAgentSeatInjected

/**
 * Hero workspace-row chip for selecting which org agent (or built-in `Atlas`) runs the blank Session.
 * @param props - active Session id, workspace-store hooks, selection store, optional people navigation, and translator.
 * @returns the interactive agent selector chip.
 */
export function WorkspaceAgentChip(props: WorkspaceAgentChipProps): ReactNode {
  const { sessionId, useWorkSessions, usePeople, selection, onOpenPeople, onSyncSessionModel, t } = props
  const push = lab.useLabToast()
  const workSessions = useWorkSessions(view => view.items)
  const people = usePeople(items => items)
  const { agents, current } = useSelectedAgent(selection, sessionId, workSessions, people)
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  useDismissPopover(root, menuRef, open, setOpen)
  const active = current ?? BUILTIN_SESSION_AGENT
  const lastAutoSyncedRef = useRef<string | null>(null)
  const lastObservedModelRef = useRef<{
    readonly sessionId: string
    readonly agentId: string
    readonly model: string | undefined
  } | null>(null)
  useEffect(() => {
    if (sessionId === undefined || onSyncSessionModel === undefined || active.builtin === true) {
      lastObservedModelRef.current = null
      return
    }
    const prev = lastObservedModelRef.current
    const modelChangedForSameAgent = prev !== null
      && prev.sessionId === sessionId
      && prev.agentId === active.id
      && prev.model !== active.model
    lastObservedModelRef.current = { sessionId, agentId: active.id, model: active.model }
    if (active.model === undefined) return
    const key = `${sessionId}:${active.id}:${active.model}`
    if (modelChangedForSameAgent) {
      lastAutoSyncedRef.current = key
      void Promise.resolve(onSyncSessionModel(sessionId, active.model, { reason: 'resident-changed' })).catch(() => undefined)
      return
    }
    if (lastAutoSyncedRef.current === key) return
    lastAutoSyncedRef.current = key
    void Promise.resolve(onSyncSessionModel(sessionId, active.model, { reason: 'init' })).catch(() => undefined)
  }, [active.builtin, active.id, active.model, onSyncSessionModel, sessionId])
  const options = buildMenuOptions(agents, t)
  const pickAgent = createAgentPicker({
    sessionId,
    currentAgentId: active.id,
    options,
    selection,
    onSyncSessionModel,
    lastObservedModelRef,
    lastAutoSyncedRef,
    setOpen,
    push,
    fallbackTitle: t('actionFailed'),
  })
  return (
    <div className={css.agentChipWrap} ref={root}>
      <button
        type="button"
        className={css.agentChip}
        aria-label={t('chooseAgent')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => { setOpen(prev => !prev) }}
      >
        <lab.AgentAvatar live={false} agentId={active.id} name={active.name} size={20} presence={false} />
        <span className={css.agentChipName}>{active.name}</span>
        {active.role !== undefined && <span className={css.agentChipRole}>· {active.role}</span>}
        <IconChevronDownOutlineRegular size={12} className={css.agentChipChev} />
      </button>
      {open && (
        <AgentPickerMenu
          anchorRef={root}
          menuRef={menuRef}
          options={options}
          currentId={active.id}
          onPick={pickAgent}
          onCreate={onOpenPeople === undefined ? undefined : () => { setOpen(false); onOpenPeople() }}
          t={t}
        />
      )}
    </div>
  )
}

/** Props of {@link SessionHeroBrandMark}. */
export interface SessionHeroBrandMarkProps extends SessionAgentSeatInjected {
  readonly size: number
  readonly className?: string | undefined
  readonly sessionId?: SessionId | undefined
}

/**
 * Blank-session Hero brand mark showing the selected agent's live animated 52px avatar with interactive hover nod.
 * @param props - requested edge size, optional class and Session id, and agent-seat sources.
 * @returns the live animated agent avatar stage.
 */
export function SessionHeroBrandMark(props: SessionHeroBrandMarkProps): ReactNode {
  const { size, sessionId, useWorkSessions, usePeople, selection } = props
  const workSessions = useWorkSessions(view => view.items)
  const people = usePeople(items => items)
  const { current } = useSelectedAgent(selection, sessionId, workSessions, people)
  const active = current ?? BUILTIN_SESSION_AGENT
  const edge = Math.max(size, 52)
  const greet = (): void => { lab.emitAgentEvent(active.id, 'mention') }
  return (
    <span
      className={css.heroAvatarStage}
      data-hero-agent={active.id}
      onMouseEnter={greet}
      onClick={greet}
    >
      <lab.AgentAvatar live agentId={active.id} name={active.name} size={edge} presence />
    </span>
  )
}

/** Props of {@link SessionHeroHeading}. */
export type SessionHeroHeadingProps = Pick<PropsRuntime<'conversation.hero.heading'>, 'sessionId' | 'workspace'> & SessionAgentSeatInjected

/**
 * Blank-session Hero heading and subtitle dynamically naming the selected agent and workspace folder.
 * @param props - active Session id, workspace display label, agent-seat sources, and translator.
 * @returns the heading and description elements.
 */
export function SessionHeroHeading(props: SessionHeroHeadingProps): ReactNode {
  const { sessionId, workspace, useWorkSessions, usePeople, selection, t } = props
  const workSessions = useWorkSessions(view => view.items)
  const people = usePeople(items => items)
  const { current } = useSelectedAgent(selection, sessionId, workSessions, people)
  const active = current ?? BUILTIN_SESSION_AGENT
  return (
    <>
      <h1>{t('heroHeadline', { agent: active.name })}</h1>
      <p>{t('heroDescription', { agent: active.name, workspace })}</p>
    </>
  )
}

/** Props of {@link SessionHeaderAgent}. */
export type SessionHeaderAgentProps = Pick<PropsRuntime<'conversation.session.header.agent'>, 'sessionId' | 'isBlank'> & SessionAgentSeatInjected

/**
 * Session header metadata agent indicator; interactive on blank Sessions to switch agents or create one inline.
 * @param props - active Session id, blank flag, agent-seat sources, and translator.
 * @returns the agent avatar and name badge, or null for unbound historical non-blank Sessions.
 */
export function SessionHeaderAgent(props: SessionHeaderAgentProps): ReactNode {
  const { sessionId, isBlank, useWorkSessions, usePeople, selection, onOpenPeople, onSyncSessionModel, resolveSubagentIdentity, t } = props
  const push = lab.useLabToast()
  const workSessions = useWorkSessions(view => view.items)
  const people = usePeople(items => items)
  const subagentIdentity = !isBlank && sessionId !== undefined ? resolveSubagentIdentity?.(sessionId, people) : undefined
  const { agents, current: selected } = useSelectedAgent(selection, sessionId, workSessions, people, { fallbackToFirst: isBlank })
  const current = subagentIdentity ?? selected
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  useDismissPopover(root, menuRef, open, setOpen)
  const lastAutoSyncedRef = useRef<string | null>(null)
  const lastObservedModelRef = useRef<{
    readonly sessionId: string
    readonly agentId: string
    readonly model: string | undefined
  } | null>(null)
  useEffect(() => {
    if (sessionId === undefined || onSyncSessionModel === undefined || current === undefined || current.builtin === true) {
      lastObservedModelRef.current = null
      return
    }
    const prev = lastObservedModelRef.current
    const modelChangedForSameAgent = prev !== null
      && prev.sessionId === sessionId
      && prev.agentId === current.id
      && prev.model !== current.model
    lastObservedModelRef.current = { sessionId, agentId: current.id, model: current.model }
    if (current.model === undefined) return
    const key = `${sessionId}:${current.id}:${current.model}`
    if (modelChangedForSameAgent) {
      lastAutoSyncedRef.current = key
      void Promise.resolve(onSyncSessionModel(sessionId, current.model, { reason: 'resident-changed' })).catch(() => undefined)
      return
    }
    if (!isBlank) return
    if (lastAutoSyncedRef.current === key) return
    lastAutoSyncedRef.current = key
    void Promise.resolve(onSyncSessionModel(sessionId, current.model, { reason: 'init' })).catch(() => undefined)
  }, [current, isBlank, onSyncSessionModel, sessionId])
  if (current === undefined) return null
  if (!isBlank) {
    return (
      <span className={css.headerAgentStatic} data-header-agent={current.id}>
        <lab.AgentAvatar live={false} agentId={current.id} name={current.name} size={18} presence={false} />
        <span>{current.name}</span>
      </span>
    )
  }
  const options = buildMenuOptions(agents, t)
  const pickAgent = createAgentPicker({
    sessionId,
    currentAgentId: current.id,
    options,
    selection,
    onSyncSessionModel,
    lastObservedModelRef,
    lastAutoSyncedRef,
    setOpen,
    push,
    fallbackTitle: t('actionFailed'),
  })
  return (
    <div className={css.agentChipWrap} ref={root}>
      <button
        type="button"
        className={css.headerAgentBtn}
        aria-label={t('chooseAgent')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => { setOpen(prev => !prev) }}
      >
        <lab.AgentAvatar live={false} agentId={current.id} name={current.name} size={18} presence={false} />
        <span>{current.name}</span>
        <IconChevronDownOutlineRegular size={11} className={css.agentChipChev} />
      </button>
      {open && (
        <AgentPickerMenu
          anchorRef={root}
          menuRef={menuRef}
          options={options}
          currentId={current.id}
          onPick={pickAgent}
          onCreate={onOpenPeople === undefined ? undefined : () => { setOpen(false); onOpenPeople() }}
          t={t}
        />
      )}
    </div>
  )
}

/** Props of {@link SessionAssistantIdentity}. */
export type SessionAssistantIdentityProps = Pick<
  PropsRuntime<'conversation.chat.assistant.identity'>,
  'sessionId' | 'seq' | 'previousSeq' | 'turnPreviousSeq' | 'turn' | 'time' | 'isCurrentActiveTurn' | 'model'
> & {
  readonly useProjection?: PropsRuntime<'conversation.chat.assistant.identity'>['useProjection'] | undefined
} & SessionAgentSeatInjected

/**
 * 2-column assistant turn header showing the 32px open-bot-avatar, agent name, turn clock (HH:mm),
 * optional model badge, and kinetic live status pill exclusively for the currently executing turn.
 * Historical and completed turns render a strictly static avatar with zero store subscriptions.
 * @param props - Session id, turn/sequence markers, timestamp, active-turn flag, agent-seat sources, and translator.
 * @returns the turn identity row at the start of every assistant turn, or null on consecutive steps within the same turn.
 */
export function SessionAssistantIdentity(props: SessionAssistantIdentityProps): ReactNode {
  const {
    sessionId, previousSeq, turnPreviousSeq, turn, time, isCurrentActiveTurn, model,
    useProjection, useWorkSessions, usePeople, selection, resolveSubagentIdentity, t,
  } = props
  const workSessions = useWorkSessions(view => view.items)
  const people = usePeople(items => items)
  const liveModelSelection = useProjection?.('modelSelection')
  const subagentIdentity = resolveSubagentIdentity?.(sessionId, people)
  const { current } = useSelectedAgent(selection, sessionId, workSessions, people, {
    fallbackToFirst: false,
    includeBuiltinFallback: true,
  })
  const active = subagentIdentity ?? current ?? BUILTIN_SESSION_AGENT
  const sameTurnPrevious = turn !== undefined ? turnPreviousSeq : previousSeq
  const isActive = isCurrentActiveTurn ?? (turn === undefined)
  const snap = lab.useAgentActivity(isActive ? active.id : '')
  if (sameTurnPrevious !== undefined) return null
  const effectiveActivity: lab.Activity = isActive ? snap.activity : 'idle'
  const statusLabel = isActive ? activityBadgeText(effectiveActivity, t) : null
  const clockLabel = formatTurnClock(time)
  const sessionSelectedModel = (liveModelSelection?.next ?? liveModelSelection?.lastUsed)?.model
  const displayModel = model ?? sessionSelectedModel ?? active.model
  return (
    <div
      className={css.assistantIdentity}
      data-session-assistant-identity={active.id}
      data-active-turn={isActive ? 'true' : 'false'}
    >
      <span className={css.assistantIdentityAvatar} data-act={effectiveActivity}>
        <lab.AgentAvatar
          live={isActive}
          activity={effectiveActivity}
          agentId={active.id}
          name={active.name}
          size={32}
          presence
        />
      </span>
      <span className={css.assistantIdentityMeta}>
        <span className={css.assistantIdentityName}>{active.name}</span>
        {clockLabel !== null && <span className={css.assistantIdentityTime}>{clockLabel}</span>}
        {displayModel !== undefined && <span className={css.assistantIdentityModel}>{displayModel}</span>}
        {statusLabel !== null && (
          <span className={css.assistantIdentityState} data-act={effectiveActivity}>
            <span className={css.kineticDots} aria-hidden="true"><i /><i /><i /></span>
            <span>{statusLabel}</span>
          </span>
        )}
      </span>
    </div>
  )
}
