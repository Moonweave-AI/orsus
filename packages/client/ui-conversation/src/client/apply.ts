/** Registers the target-neutral Conversation assembly, shell, input, and docks. */
import type { ContextBudgetAccess } from './skeleton/ContextMeter.tsx'
import type {} from '@moonweaveai/orsus-client-product-analytics/client'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type { ISessions, SessionBinding } from '@moonweaveai/orsus-api-session-controller/client'
import { IconPaperclipOutlineRegular, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { createSnapshotStore, type BoundActions, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import { resolveSlotLabel } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
// Type-only service and declaration merges used by this assembly.
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-session/client'
import type {} from '@moonweaveai/orsus-client-ui-settings/client'
import type { ShortcutCommandId, ShortcutFixedCommand } from '@moonweaveai/orsus-client-shortcuts/client'
import { UiConversation } from './conversation/assembly.ts'
import { UserText, PlainUserText, SessionReference } from './user-text/UserText.tsx'
import { sessionReferenceRule } from './user-text/session-reference-rule.ts'
import { collapseWhitespaceRule, trimWhitespaceRule } from './user-text/whitespace-rules.ts'
import type { ViewTab } from './contract/views.ts'
import type {
  ComposerBarInjected, ConversationInjected, ConversationSessionHeaderInjected,
  ConversationSessionInjected, ConversationSpaceTitleScope, DraftFileUploads, MainConversationInjected, UserTextInjected,
} from './contract/slots.ts'
import type { InputNotice } from './contract/input.ts'
import type { ReferenceInsert } from './contract/draft-editor.ts'
import { countSavedConversationDrafts, createConversationStore, removeStoredConversation, readConversationViewPreference } from './stores.ts'
import { formatFileMention } from '@moonweaveai/orsus-file-reference/grammar'
import { relativizeToCwd, workspaceTitleOf } from '@moonweaveai/orsus-util-workspace-path'
import { ConversationController, UnsupportedImageMediaTypeError, isImageMediaType } from './service.ts'
import type { IConversation } from './service.ts'
import { SessionAgentNameRegistry } from './input/agent-names.ts'
import { ComposerBlockRegistry } from './input/blocks.ts'
import type { ComposerBlock } from './contract/composer-blocks.ts'
import { InputHub } from './input/hub.ts'
import { ComposerSubmissionPolicy } from './input/submission-policy.ts'
import { queueDockEntry } from './queue/QueueDock.tsx'
import { EnterBehaviorRow } from './settings/EnterBehaviorRow.tsx'
import type { EnterBehaviorRowInjected } from './settings/EnterBehaviorRow.tsx'
import { ConversationRoot } from './skeleton/ConversationRoot.tsx'
import { OpenRepairNotice, type OpenRepairInjected } from './skeleton/OpenRepairNotice.tsx'
import { ConversationContent } from './skeleton/ConversationContent.tsx'
import { ConversationPanel } from './skeleton/ConversationPanel.tsx'
import { ConversationHeader } from './skeleton/ConversationHeader.tsx'
import { ConversationSession, ConversationSessionHeader } from './skeleton/ConversationSession.tsx'
import { InputBar } from './skeleton/InputBar.tsx'
import { ABSENT_WORKSPACE_FOLDER, type WorkspaceFolderView } from './skeleton/workspace-folder.ts'
import { todoDockEntry } from './skeleton/TodoPanel.tsx'
import { installStopShortcut } from './stop-shortcut.ts'
import { TRAJECTORY_VIEW_ID, resolveActiveView } from './view-selection.ts'
import { en, NS, zh, type ConversationKey } from './locales.ts'
import { CONVERSATION_SETTINGS_NAMESPACE, type ConversationSettings } from '../submission-settings.ts'

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Conversation shell, composer, queue, and dock copy. */
    conversation: ConversationKey
  }
}

/** Services required by the Conversation plugin. */
export const inject = [
  'slots', 'sessions', 'fileUpload', 'uiSession', 'uiWorkspace', 'locale', 'configForms',
]

/** Conversation runtime configuration. */
export interface Config {
  /** Maximum generic-file uploads allowed to run concurrently in browser Workers. */
  maxConcurrentFileUploads?: number
}

/** Validated Conversation runtime configuration. */
export const Config: z<Config> = z.object({
  maxConcurrentFileUploads: z.natural().min(1).default(2),
})

// Stable no-session sources keep the renderer's observable-hook cache and
// hook order unchanged across current-Session transitions.
const ABSENT_NOTICES = {
  getSnapshot: (): InputNotice | null => null,
  subscribe: () => () => {},
}
const ABSENT_BLOCK = {
  getSnapshot: (): ComposerBlock | undefined => undefined,
  subscribe: () => () => {},
}
const ABSENT_AGENT_NAME = {
  getSnapshot: (): string | undefined => undefined,
  subscribe: () => () => {},
}
const EMPTY_LEXICON: ReadonlyMap<'/' | '@' | '[[', readonly string[]> = new Map()
const ABSENT_LEXICON = {
  getSnapshot: () => EMPTY_LEXICON,
  subscribe: () => () => {},
}
const ABSENT_MENU_LAUNCHER = {
  getSnapshot: (): string | null => null,
  subscribe: () => () => {},
}
const EMPTY_FILE_UPLOADS: DraftFileUploads = {}
const ABSENT_FILE_UPLOADS = {
  getSnapshot: () => EMPTY_FILE_UPLOADS,
  subscribe: () => () => {},
}

/**
 * Browser-shell bridge reporting the harness-host path of a picked file. The
 * Desktop preload exposes it on the application document; a served Web page
 * has none, so every non-image file uploads there.
 */
interface HostPathBridge {
  /** Absolute harness-host path of one picked file, or empty when the shell has none for it. */
  pathFor(file: File): string
}

/** The shell-installed bridge, when this document runs inside the Desktop application. */
function hostPathBridge(): HostPathBridge | undefined {
  return (globalThis as { __ORSUS_HOST_PATHS__?: HostPathBridge }).__ORSUS_HOST_PATHS__
}

const EMPTY_SPACE_SCOPE: ConversationSpaceTitleScope = {}
const NO_UNFILED_SESSION: { readonly sessionId?: SessionId } = {}
const ABSENT_UNFILED_SESSION = {
  getSnapshot: () => NO_UNFILED_SESSION,
  subscribe: () => () => {},
}
const ABSENT_SPACE_SCOPE = {
  getSnapshot: (): ConversationSpaceTitleScope => EMPTY_SPACE_SCOPE,
  subscribe: () => () => {},
}

/** Folder a person picked, with the device it is on when the picker can reach other devices. */
interface PickedFolder {
  readonly path: string
  readonly location?: WorkspaceFolderView['location']
}

/**
 * Let the person pick a folder: the in-app browser first, because it reaches every device, then the system dialog.
 * @param ctx - Client context the optional pickers are read from.
 * @param initialLocation - device the browser opens on; omitted for this computer.
 * @returns the choice, or `null` when the person closed the picker.
 * @throws when this composition offers no folder picker.
 */
async function pickFolder(ctx: Context, initialLocation?: WorkspaceFolderView['location']): Promise<PickedFolder | null> {
  const browser = (ctx as {
    get?(name: string): {
      readonly pick: (options?: {
        readonly initialLocation?: WorkspaceFolderView['location']
      }) => Promise<string | PickedFolder | null>
    } | undefined
  }).get?.('directoryBrowserPicker')
  if (browser !== undefined) {
    const picked = await browser.pick(
      initialLocation === undefined || initialLocation.kind === 'host' ? undefined : { initialLocation },
    )
    return typeof picked === 'string' ? { path: picked } : picked
  }
  const scope = globalThis as typeof globalThis & {
    readonly __ORSUS_DIRECTORY_PICKER__?: { readonly pick: () => Promise<string | null> }
  }
  if (scope.__ORSUS_DIRECTORY_PICKER__ !== undefined) {
    const path = await scope.__ORSUS_DIRECTORY_PICKER__.pick()
    return path === null ? null : { path }
  }
  const picker = ctx.get('remote.directoryPicker') as Context['remote']['directoryPicker'] | undefined
  const picked = await picker?.pick()
  if (picked?.ok !== true) throw new Error('no folder picker is available')
  return picked.value === null ? null : { path: picked.value }
}

interface WorkspaceNavigation {
  readonly unfiledSession?: ObservableSnapshot<{ readonly sessionId?: SessionId }>
  readonly currentFolder?: ObservableSnapshot<WorkspaceFolderView | undefined>
  locationOf?(sessionId: SessionId): ObservableSnapshot<WorkspaceFolderView | undefined>
  selectLocation?(choice: { readonly location: WorkspaceFolderView['location']; readonly path: string }): Promise<void>
  readonly opensNewSession?: boolean
  openUnfiledSession?(beforeOpen: (sessionId: SessionId) => void): Promise<void>
  readonly spaceScope?: {
    getSnapshot(): ConversationSpaceTitleScope
    subscribe(listener: () => void): () => void
  }
  openSession(sessionId: SessionId): void
  unarchiveSession(sessionId: SessionId): Promise<void>
  openWorkspace(
    workspaceId: Parameters<ConversationInjected['selectWorkspace']>[0],
    beforeOpen: (sessionId: SessionId) => void,
  ): Promise<void>
}

/** Action registration used by the composer without importing its command-UI consumer. */
interface FileCommandRegistry {
  register(contribution: {
    name: string
    label(): string
    icon: typeof IconPaperclipOutlineRegular
    available(session: { sessionId: SessionId }): boolean
    ui: { kind: 'action'; run(session: { sessionId: SessionId }): void }
  }): () => void
}

/** Resolve the session-scoped Conversation action face, failing loud. */
function scopedConversation(sessions: ISessions, id: SessionId): IConversation {
  const scoped = sessions.scope(id)
  if (scoped === undefined) throw new Error(`ui-conversation: session "${id}" resolved no scope`)
  const conversation = scoped.get('conversation')
  if (conversation === undefined) {
    throw new Error('ui-conversation: conversation service unavailable through the session scope')
  }
  return conversation
}

/**
 * Mount the Conversation core and target-neutral presentation.
 * @param ctx - Client root context.
 */
export function apply(ctx: Context, config: Config = Config({})): void {
  const sessions = ctx.sessions
  const slots = ctx.slots
  const sessionUnavailable = {
    getSnapshot: () => slots.entries('conversation.unavailable').length > 0,
    subscribe: (listener: () => void) => slots.subscribe('conversation.unavailable', listener),
  }
  // Schemastery's field default is materialized before Cordis calls apply.
  const maxConcurrentFileUploads = config.maxConcurrentFileUploads as number
  const workspaceNavigation = ctx.get('uiWorkspace') as unknown as WorkspaceNavigation
  const uiConversation = new UiConversation(ctx, sessions)
  uiConversation.userText.register(sessionReferenceRule)
  uiConversation.userText.register(collapseWhitespaceRule)
  uiConversation.userText.register(trimWhitespaceRule)
  slots.registerFactory({
    name: 'conversation.user.text',
    scope: 'session',
    children: {
      'conversation.user.text.node': { kind: 'keyed', scope: 'session', inline: true },
    },
    inject: (): UserTextInjected => ({
      hooks: {
        userTextRevision: {
          getSnapshot: () => uiConversation.userText.getSnapshot(),
          subscribe: listener => uiConversation.userText.subscribe(listener),
        },
      },
      createUserTextEvaluator: () => uiConversation.userText.createEvaluator(),
      reportTransformFailure: (error) => { console.error('[ui-conversation] user-text transformation failed:', error) },
    }),
  }, UserText)
  slots.inject('conversation.user.text.node', function* () {
    yield slots.register({ name: 'conversation.user.text.node', key: 'text', priority: 100 }, PlainUserText)
    yield slots.register({ name: 'conversation.user.text.node', key: 'session', priority: 100 }, SessionReference)
  })

  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-conversation: dictionaries')
  if (typeof window !== 'undefined' && window.location.origin === 'orsus-app://app') {
    const documentWindow = window as Window & { orsusConversationDraftCount?: () => number }
    ctx.effect(() => {
      documentWindow.orsusConversationDraftCount = countSavedConversationDrafts
      return () => {
        if (documentWindow.orsusConversationDraftCount === countSavedConversationDrafts) delete documentWindow.orsusConversationDraftCount
      }
    }, 'ui-conversation: Desktop saved draft count')
  }
  const t = ctx.locale.bind(NS)
  const conversationStore = createConversationStore()
  const submissionPolicy = new ComposerSubmissionPolicy(
    ctx.configForms.get<ConversationSettings>(CONVERSATION_SETTINGS_NAMESPACE),
  )

  ctx.effect(() => () => { submissionPolicy.dispose() })

  ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item',
    id: 'composer-enter',
    order: 20,
    locale: NS,
    inject: (): EnterBehaviorRowInjected => ({
      hooks: { busyEnter: submissionPolicy.busyEnter },
      setBusyEnter: (behavior) => { submissionPolicy.setBusyEnter(behavior) },
    }),
  }, EnterBehaviorRow))

  const viewTabs = (): ViewTab[] => {
    const tabs: ViewTab[] = []
    for (const entry of slots.entries('conversation.view')) {
      /* v8 ignore next -- list registration validates id at load. */
      if (entry.options.id === undefined) continue
      if (!ctx.configForms.developerTools.enabled.getSnapshot() && entry.options.id === TRAJECTORY_VIEW_ID) continue
      tabs.push({
        id: entry.options.id,
        label: resolveSlotLabel(entry.options.label) ?? entry.options.id,
      })
    }
    return tabs
  }
  const activateView = (source: SessionBinding | SessionId, preferred: string | null): void => {
    const active = resolveActiveView(viewTabs(), preferred)
    if (active !== undefined) uiConversation.binding(source).activate(active.id)
  }
  const restoreView = (binding: SessionBinding): void => {
    activateView(binding, readConversationViewPreference(binding.sessionId))
  }
  const conversationViews = createSnapshotStore<readonly ViewTab[]>(viewTabs())
  const bindings = new Set<SessionBinding>()
  const trackedBindings = new WeakSet<SessionBinding>()
  const trackBinding = (binding: SessionBinding): void => {
    if (trackedBindings.has(binding)) return
    trackedBindings.add(binding)
    bindings.add(binding)
    binding.ctx.effect(() => () => { bindings.delete(binding) }, 'ui-conversation: active Provider binding')
  }
  const refreshViews = (): void => {
    const current = conversationViews.getSnapshot()
    const next = viewTabs()
    const unchanged = current.length === next.length
      && current.every((tab, index) => {
        const candidate = next.at(index)
        return candidate !== undefined && tab.id === candidate.id && tab.label === candidate.label
      })
    if (!unchanged) conversationViews.set(next)
    for (const binding of bindings) {
      // Controller withdrawal precedes scoped cleanup; a retired generation owns no active View.
      if (sessions.binding(binding.sessionId) !== binding) {
        bindings.delete(binding)
        continue
      }
      restoreView(binding)
    }
  }
  ctx.effect(() => {
    const disposeViews = slots.subscribe('conversation.view', refreshViews)
    const disposeLocale = ctx.locale.subscribe(refreshViews)
    const disposeDeveloperTools = ctx.configForms.developerTools.enabled.subscribe(refreshViews)
    return () => {
      disposeDeveloperTools()
      disposeLocale()
      disposeViews()
    }
  }, 'ui-conversation: View selection')

  const stop = (sessionId: SessionId): void => {
    if (composerBlocks.storeFor(sessionId).getSnapshot()?.lockStop === true) return
    scopedConversation(sessions, sessionId).cancel().catch((_error: unknown) => {
      // Stop failure is published through Session promptError.
    })
  }
  const stopShortcut = createSnapshotStore<readonly string[]>([])
  ctx.inject(['shortcuts'], (scope) => {
    const fixedInputs: readonly ShortcutFixedCommand[] = [
      { id: 'fixed.send' as ShortcutCommandId, label: () => t('input.send'), keys: ['Enter'],
        bindings: [{ code: 'Enter', modifiers: [] }], group: 'input' },
      { id: 'fixed.newline' as ShortcutCommandId, label: () => t('shortcut.newline'),
        keys: scope.shortcuts.describeBinding({ code: 'Enter', modifiers: ['shift'] }).keys,
        bindings: [{ code: 'Enter', modifiers: ['shift'] }], group: 'input' },
      { id: 'fixed.complementary' as ShortcutCommandId, label: () => t('shortcut.complementary'),
        keys: scope.shortcuts.describeBinding({ code: 'Enter', modifiers: ['primary'] }).keys,
        bindings: [{ code: 'Enter', modifiers: ['control'] }, { code: 'Enter', modifiers: ['meta'] }], group: 'input' },
      { id: 'fixed.slash' as ShortcutCommandId, label: () => t('shortcut.slash'), keys: ['/'],
        bindings: [{ code: 'Slash', modifiers: [] }], group: 'input' },
      { id: 'fixed.mention' as ShortcutCommandId, label: () => t('shortcut.mention'), keys: ['@'],
        bindings: [{ code: 'Digit2', modifiers: ['shift'] }], group: 'input' },
    ]
    for (const command of fixedInputs) {
      scope.effect(() => scope.shortcuts.registerFixed(command), `ui-conversation: ${command.id}`)
    }
    scope.effect(() => installStopShortcut(
      scope.shortcuts, sessions, binding => uiConversation.binding(binding).openTurn, ctx.uiSession, stop,
    ), 'ui-conversation: fixed stop input')
    scope.effect(() => {
      const command: ShortcutFixedCommand = {
        id: 'response.stop' as ShortcutCommandId, label: () => t('input.stop'), keys: ['Esc', 'Esc'], bindings: [{ code: 'Escape', modifiers: [] }], group: 'input',
      }
      const dispose = scope.shortcuts.registerFixed(command)
      stopShortcut.set(command.keys)
      return () => { stopShortcut.set([]); dispose() }
    }, 'ui-conversation: fixed stop reference')
  })

  const inputHub = new InputHub(ctx, t)
  // The Host keeps the deleted set, so a window that was closed during a deletion discards the draft when it opens.
  ctx.inject(['workspaces'], (scope) => {
    scope.effect(() => {
      let handled: ReadonlySet<SessionId> = new Set()
      const discard = (): void => {
        const deleted = new Set(scope.workspaces.list.getSnapshot().deletedSessionIds)
        for (const sessionId of deleted) {
          if (handled.has(sessionId)) continue
          inputHub.discard(sessionId)
          removeStoredConversation(sessionId)
        }
        handled = deleted
      }
      discard()
      return scope.workspaces.list.subscribe(discard)
    }, 'ui-conversation: drafts of deleted Sessions')
  })
  const composerBlocks = new ComposerBlockRegistry()
  const agentNames = new SessionAgentNameRegistry()

  ctx.inject(['commandUi'], (scope) => {
    const commands = scope.get('commandUi') as FileCommandRegistry
    scope.effect(() => commands.register({
      name: 'file',
      label: () => t('input.file'),
      icon: IconPaperclipOutlineRegular,
      available: session => inputHub.canPickFiles(session.sessionId),
      ui: { kind: 'action', run: (session) => { inputHub.pickFiles(session.sessionId) } },
    }), 'ui-conversation: File action')
  })

  slots.provideRoot({
    hooks: {
      currentWorkspaceFolder: workspaceNavigation.currentFolder ?? ABSENT_WORKSPACE_FOLDER,
    },
  })

  // Conversation assembly and input share the Session binding lifecycle. The
  // source roster is installed before any consuming Slot entry.
  ctx.uiSession.provide({
    hooks: ['conversation', 'input', 'workspaceFolder'],
    props: ['inputActions'],
    resolve: (binding) => {
      trackBinding(binding)
      const shell = inputHub.shellFor(binding)
      const conversation = uiConversation.binding(binding)
      restoreView(binding)
      return {
        hooks: {
          conversation: conversation.snapshot,
          input: shell.state,
          workspaceFolder: workspaceNavigation.locationOf?.(binding.sessionId) ?? ABSENT_WORKSPACE_FOLDER,
        },
        props: { inputActions: shell.actions },
      }
    },
  })

  const registerConversationRoot = () => slots.register({
    name: 'main.conversation',
    children: {
      'conversation.header': { kind: 'single', scope: 'session-maybe' },
    },
    inject: (): MainConversationInjected => ({ opensNewSession: workspaceNavigation.opensNewSession === true }),
  }, kit.memberGate(name => kit.optionalService(ctx, name), ConversationRoot))

  const registerConversationContent = (conversation: ConversationController) => slots.registerFactory({
    name: 'conversation.content',
    scope: 'session-maybe',
    locale: NS,
    children: {
      'conversation.session': { kind: 'single', scope: 'session' },
      'conversation.composer': { kind: 'chain', scope: 'session' },
      'conversation.session.archivedNote': { kind: 'list', scope: 'session' },
      'conversation.session.viewerActions': { kind: 'list', scope: 'session' },
      'conversation.session.notice': { kind: 'list', scope: 'session' },
      'conversation.composer.bar': { kind: 'single', scope: 'session-maybe' },
      'conversation.input.dock': { kind: 'list', scope: 'session' },
      'conversation.unavailable': { kind: 'single', scope: 'root' },
      'conversation.hero.brand.mark': { kind: 'single', scope: 'root' },
      'conversation.hero.heading': { kind: 'single', scope: 'session-maybe' },
      'conversation.hero.workspace': { kind: 'single', scope: 'root' },
      'conversation.hero.agentPreset': { kind: 'single', scope: 'session-maybe' },
      'conversation.hero.options': { kind: 'list', scope: 'session' },
    },
    slots: {
      views: { scope: 'session' },
      widthControls: { scope: 'root' },
    },
    inject: (sessionId: SessionId | undefined): ConversationInjected => {
      const emptyHero = sessionId === undefined
        ? undefined
        : conversation.emptyHeroOf(sessions.binding(sessionId))
      // A blank Session replaced from the picker hands its unsent draft and files to the next one.
      const carryDraft = (nextId: SessionId): void => {
        if (sessionId !== undefined && nextId !== sessionId) {
          const from = inputHub.shell(sessionId)
          const draft = from.draftSnapshot
          const attachmentIds = from.snapshot.attachmentIds
          const next = inputHub.shell(nextId)
          if (attachmentIds.length === 0 || next.addAttachments(attachmentIds)) {
            if (sessions.binding(nextId) === undefined) {
              throw new Error(`ui-conversation: session "${nextId}" resolved no binding`)
            }
            conversation.rebindDraftFiles(nextId, attachmentIds)
            if (draft.text !== '') {
              next.setDraft(draft)
              from.setDraft('')
            }
            if (attachmentIds.length > 0) {
              for (const id of attachmentIds) from.removeAttachment(id)
            }
          }
        }
      }
      return {
        openRecent: (id) => { workspaceNavigation.openSession(id) },
        ...(sessionId !== undefined || workspaceNavigation.selectLocation === undefined ? {} : {
          requestFolder: () => {
            pickFolder(ctx).then(async (picked) => {
              if (picked === null) return
              await workspaceNavigation.selectLocation?.({ location: picked.location ?? { kind: 'host' }, path: picked.path })
            }).catch((error: unknown) => {
              // A refused folder is already announced by Workspace navigation; this is the record for diagnosis.
              console.warn('ui-conversation: no conversation was opened in the chosen folder', error)
            })
          },
        }),
        restoreSession: id => workspaceNavigation.unarchiveSession(id),
        ...(emptyHero === undefined ? {} : { emptyHero }),
        hooks: {
          unfiledSession: workspaceNavigation.unfiledSession ?? ABSENT_UNFILED_SESSION,
          composerBlock: sessionId === undefined ? ABSENT_BLOCK : composerBlocks.storeFor(sessionId),
          heroLocale: ctx.locale,
          sessionUnavailable,
        },
        selectWorkspace: (workspaceId, openWorkspace) => (openWorkspace
          ?? ((id, prepare) => workspaceNavigation.openWorkspace(id, prepare)))(workspaceId, carryDraft),
        ...(workspaceNavigation.openUnfiledSession === undefined
          ? {}
          : { selectNoWorkspace: async () => { await workspaceNavigation.openUnfiledSession?.(carryDraft) } }),
      }
    },
  }, ConversationContent)

  // One access object per Session keeps the meter's read effect stable across renders.
  const contextBudgets = new Map<SessionId, ContextBudgetAccess>()
  const contextBudgetOf = (sessionId: SessionId): ContextBudgetAccess => {
    const known = contextBudgets.get(sessionId)
    if (known !== undefined) return known
    const remote = (): Context['remote']['session'] | undefined =>
      ctx.get('remote.session') as Context['remote']['session'] | undefined
    const access: ContextBudgetAccess = {
      read: async () => {
        const result = await remote()?.contextBudget({ sessionId })
        return result?.ok === true ? result.value : undefined
      },
      choose: async (tokens) => {
        const result = await remote()?.setCompactionThreshold({ sessionId, tokens })
        return result?.ok === true
      },
    }
    contextBudgets.set(sessionId, access)
    return access
  }

  // A stored conversation may name a folder, agent, or model that is gone; its repair sits above the transcript.
  const sessionRemote = (): Context['remote']['session'] | undefined =>
    ctx.get('remote.session') as Context['remote']['session'] | undefined
  const openRepair: OpenRepairInjected = {
    readIssue: async (sessionId) => {
      const result = await sessionRemote()?.openIssue({ sessionId })
      return result?.ok === true ? result.value.issue : null
    },
    listChoices: async (sessionId, kind) => {
      const session = sessionRemote()
      if (session === undefined) return []
      if (kind === 'agent') {
        const presets = ctx.get('remote.agentPresets') as Context['remote']['agentPresets'] | undefined
        const roster = await presets?.list()
        if (roster?.ok !== true) throw new Error('the agent list is unavailable')
        return roster.value.presets.filter(preset => preset.broken === undefined).map(preset => ({
          id: preset.id,
          label: preset.name ?? preset.id,
          apply: async () => {
            const result = await session.repair({ sessionId, agentPreset: preset.id })
            if (!result.ok) throw new Error(result.error.message)
            return result.value.issue
          },
        }))
      }
      const catalog = await session.modelCatalog()
      if (!catalog.ok) throw new Error(catalog.error.message)
      return catalog.value.groups.flatMap(group => group.models.map(model => ({
        id: `${group.id}/${model.id}`,
        label: model.name,
        apply: async () => {
          const result = await session.selectModel({ sessionId, provider: group.id, model: model.id })
          if (!result.ok) throw new Error(result.error.message)
          return null
        },
      })))
    },
    chooseFolder: async (sessionId) => {
      const picked = await pickFolder(ctx, workspaceNavigation.locationOf?.(sessionId).getSnapshot()?.location)
      if (picked === null) return undefined
      const { path: folder, location } = picked
      const result = await sessionRemote()?.repair({
        sessionId,
        folder,
        ...(location === undefined ? {} : { location }),
      })
      if (result?.ok !== true) throw new Error('the folder was not saved')
      return result.value.issue
    },
    block: (sessionId, block) => { composerBlocks.set(sessionId, block) },
  }
  ctx.slots.inject('conversation.session.notice', () => ctx.slots.register({
    name: 'conversation.session.notice', id: 'session-open-repair', order: 0, locale: NS, inject: () => openRepair,
  }, OpenRepairNotice))

  const registerConversationSession = () => slots.register({
    name: 'conversation.session',
    children: {
      'conversation.view': { kind: 'list', scope: 'session' },
    },
    store: conversationStore,
    inject: (sessionId: SessionId, actions: BoundActions<typeof conversationStore>): ConversationSessionInjected => {
      const openView = (view: string, focus: string): void => {
        if (!viewTabs().some(tab => tab.id === view)) return
        activateView(sessionId, view)
        actions.openView(view, focus)
      }
      const inspectionTarget = () => uiConversation.views.entries().find(definition =>
        definition.toolCallFocus !== undefined
        && conversationViews.getSnapshot().some(view => view.id === definition.target),
      )
      const inspectCall = (callId: string): void => {
        const target = inspectionTarget()
        if (target?.toolCallFocus !== undefined) openView(target.target, target.toolCallFocus(callId))
      }
      return {
        hooks: {
          conversationViews,
          externalViewRequest: uiConversation.viewRequestSource(sessionId),
          inspectCall: {
            getSnapshot: () => inspectionTarget() === undefined ? undefined : inspectCall,
            subscribe: (listener) => {
              const disposeViews = conversationViews.subscribe(listener)
              const disposeDefinitions = uiConversation.views.subscribe(listener)
              return () => { disposeViews(); disposeDefinitions() }
            },
          },
        },
        acknowledgeExternalViewRequest: (request) => { uiConversation.acknowledgeViewRequest(sessionId, request) },
        bindDraftPersistence: write => inputHub.shell(sessionId).bindDraftPersistence(write),
        activateEmbeddedView: (view) => { activateView(sessionId, view) },
        openView,
      }
    },
  }, ConversationSession)

  const registerHeader = () => slots.register({
    name: 'conversation.header',
    children: {
      'conversation.header.leading': { kind: 'single', scope: 'root' },
      'conversation.session.header': { kind: 'single', scope: 'session' },
    },
    locale: NS,
  }, ConversationHeader)

  const registerSessionHeader = () => slots.register({
    name: 'conversation.session.header',
    locale: NS,
    children: {
      'conversation.session.header.lineage': { kind: 'single', scope: 'session' },
      'conversation.session.header.title': { kind: 'single', scope: 'session' },
      'conversation.session.header.agent': { kind: 'single', scope: 'session-maybe' },
      'conversation.session.header.status': { kind: 'list', scope: 'session' },
      'conversation.session.header.actions': { kind: 'list', scope: 'session' },
      'conversation.session.header.utilities': { kind: 'list', scope: 'session' },
      'conversation.session.header.corner': { kind: 'single', scope: 'session' },
    },
    store: conversationStore,
    inject: (sessionId: SessionId, actions: BoundActions<typeof conversationStore>): ConversationSessionHeaderInjected => ({
      hooks: {
        conversationViews,
        spaceScope: workspaceNavigation.spaceScope ?? ABSENT_SPACE_SCOPE,
      },
      open: (id) => { workspaceNavigation.openSession(id) },
      selectView: (view) => {
        activateView(sessionId, view)
        actions.setView(view)
      },
    }),
  }, ConversationSessionHeader)

  const registerComposerBar = (conversation: ConversationController) => slots.register({
    name: 'conversation.composer.bar',
    locale: NS,
    children: {
      'conversation.input.attachments': { kind: 'single', scope: 'session-maybe' },
      'conversation.input.overlay': { kind: 'list', scope: 'session' },
      'conversation.input.permission': { kind: 'single', scope: 'session' },
      'conversation.input.left': { kind: 'list', scope: 'session' },
      'conversation.input.plan': { kind: 'single', scope: 'session' },
      'conversation.input.right': { kind: 'list', scope: 'session' },
      'conversation.input.model': { kind: 'single', scope: 'session' },
      'conversation.input.activity': { kind: 'single', scope: 'session' },
      'conversation.composer.location': { kind: 'list', scope: 'session' },
      'conversation.composer.project': { kind: 'single', scope: 'session' },
      'conversation.composer.dock': { kind: 'list', scope: 'session' },
    },
    inject: (sessionId: SessionId | undefined): ComposerBarInjected => {
      if (sessionId === undefined) {
        return {
          keyboard: undefined,
          addFiles: undefined,
          removeAttachment: undefined,
          resolveDraftAttachments: undefined,
          retryFileUpload: undefined,
          toggleCommandMenu: undefined,
          stop: undefined,
          hooks: {
            spaceScope: ABSENT_SPACE_SCOPE,
            stopShortcut,
            busyEnter: submissionPolicy.busyEnter,
            agentName: ABSENT_AGENT_NAME,
            fileUploads: ABSENT_FILE_UPLOADS,
            notices: ABSENT_NOTICES,
            lexicon: ABSENT_LEXICON,
            menuLauncher: ABSENT_MENU_LAUNCHER,
          },
        }
      }
      const readProjectGit: NonNullable<ComposerBarInjected['readProjectGit']> = async (workspaceId, signal) => {
        const workspaces = ctx.get('remote.workspace') as Context['remote']['workspace'] | undefined
        const result = await workspaces?.gitStatus({ workspaceId }, signal)
        return result?.ok === true ? result.value : undefined
      }
      const contextBudget = contextBudgetOf(sessionId)
      const shell = inputHub.shell(sessionId)
      const inputTriggers = inputHub.inputTriggers(sessionId)
      const bridge = hostPathBridge()
      return {
        keyboard: shell,
        readProjectGit,
        contextBudget,
        addFiles: (files, directories = new Set()) => {
          if (sessions.binding(sessionId) === undefined) return t('file.sessionUnavailable')
          if (shell.snapshot.phase === 'adjudicating' || shell.snapshot.phase === 'submitting') {
            return t('attachment.dropBlocked')
          }
          const uploads: File[] = []
          const references: ReferenceInsert[] = []
          const cwd = workspaceNavigation.locationOf?.(sessionId).getSnapshot()?.path
            ?? sessions.list.getSnapshot().byId[sessionId]?.cwd
          for (const file of files) {
            const directory = directories.has(file)
            if (bridge === undefined && directory) return t('attachment.directoryDesktopOnly')
            const path = bridge?.pathFor(file) ?? ''
            if (directory && path === '') return t('attachment.pathUnavailable')
            if (path === '' || (!directory && isImageMediaType(file.type))) {
              uploads.push(file)
              continue
            }
            const relative = relativizeToCwd(path, cwd)
            // A completed directory chip needs closed quotes; the directory grammar keeps them open for drill.
            const mention = formatFileMention({ path: directory ? `${relative}/` : relative, kind: 'file' }, false)
            if (mention === undefined) return t('attachment.pathUnsupported')
            const label = workspaceTitleOf(path) || file.name
            references.push({
              source: 'reference', ref: mention, label: directory ? `${label}/` : label,
              appearance: directory ? 'folder' : 'file', clipboardText: mention,
            })
          }
          try {
            const drafts = conversation.createDrafts(sessionId, uploads)
            if (!shell.addFiles(references, drafts.map(draft => draft.id))) {
              conversation.releaseDraftAttachments(drafts)
              return t('attachment.dropBlocked')
            }
            return null
          } catch (error: unknown) {
            if (error instanceof UnsupportedImageMediaTypeError) return t('image.unsupportedType')
            return error instanceof Error ? error.message : String(error)
          }
        },
        removeAttachment: (id) => {
          if (shell.removeAttachment(id)) conversation.releaseDraftAttachment(id)
        },
        resolveDraftAttachments: ids => conversation.resolveDraftAttachments(ids),
        retryFileUpload: (id) => {
          if (sessions.binding(sessionId) !== undefined) conversation.retryFileUpload(sessionId, id)
        },
        toggleCommandMenu: inputTriggers === undefined
          ? undefined
          : (selection) => {
            shell.dismissPopup()
            const snapshot = shell.snapshot
            inputTriggers.toggleSource('command', {
              trigger: '/',
              query: '',
              quoted: false,
              position: snapshot.draft.slice(0, selection.start).trim() === '' ? 'leading' : 'inline',
              span: { ...selection, draftRev: snapshot.draftRev },
            })
          },
        stop: () => { stop(sessionId) },
        hooks: {
          spaceScope: workspaceNavigation.spaceScope ?? ABSENT_SPACE_SCOPE,
          stopShortcut,
          busyEnter: submissionPolicy.busyEnter,
          agentName: agentNames.observe(sessionId),
          fileUploads: conversation.fileUploads,
          notices: shell.notices,
          lexicon: shell.lexicon,
          menuLauncher: inputTriggers?.launcher ?? ABSENT_MENU_LAUNCHER,
        },
      }
    },
  }, InputBar)

  ctx.plugin(ConversationController, {
    input: inputHub,
    blocks: composerBlocks,
    agentNames,
    maxConcurrentFileUploads,
  })
  ctx.inject(['conversation'], (scope) => {
    // Keep a render already in progress on the controller that owns its drafts.
    const conversation = scope.conversation as ConversationController
    scope.slots.inject('main', function* () {
      yield slots.register({
        name: 'main',
        key: 'conversation',
        children: { 'main.conversation': { kind: 'single', scope: 'session-maybe' } },
      }, ConversationPanel)
      yield registerConversationRoot()
      yield registerConversationContent(conversation)
      yield registerConversationSession()
      yield registerHeader()
      yield registerSessionHeader()
      yield registerComposerBar(conversation)
    })
  })
  ctx.plugin(todoDockEntry)
  ctx.plugin(queueDockEntry)
}
