/** Opens or creates a Host session for a lab page and hands it a prompt, over the loosely typed client services. */

import { randomUUID } from '@moonweaveai/orsus-util-crypto'

/** Name of a client service {@link openSessionWithPrompt} reads. */
export type SessionOpenServiceName = 'uiWorkspace' | 'workspaces' | 'workspaceRegistry' | 'sessions' | 'remote.session' | 'sessionController' | 'conversation' | 'workspaceStore'

interface WorkspaceItem {
  readonly workspaceId?: string
  readonly id?: string
  readonly path?: string
  readonly cwd?: string
}

interface SessionFace {
  readonly prompt?: (
    content: readonly { readonly type: 'text'; readonly text: string }[],
    mode: 'queue' | 'steer',
  ) => Promise<{ readonly ok?: boolean } | undefined>
  readonly send?: (text: string) => Promise<unknown>
  readonly rename?: (title: string) => Promise<unknown>
  readonly getSnapshot?: () => { readonly running?: boolean; readonly blank?: boolean }
}

interface SessionListEntry {
  readonly id: string
  readonly cwd?: string
  readonly blank?: boolean
  readonly running?: boolean
}

interface RemotePromptPayload {
  readonly requestId: string
  readonly sessionId: string
  readonly mode: 'queue' | 'steer'
  readonly content: readonly { readonly type: 'text'; readonly text: string }[]
}

/** The Conversation while a Session is being found or created for it. */
interface SessionOpening {
  /** Say that the Session could not be opened, with what the Host reported. */
  failed(detail: string | undefined, retry: () => void): void
  /** Say that the active Space does not offer the Session. */
  unavailable(): void
  /** Whether the person has navigated elsewhere meanwhile. */
  readonly superseded: boolean
}

interface SessionOpenServices {
  readonly uiWorkspace: {
    beginSessionOpening?: () => SessionOpening
    readonly spaceScope?: {
      isSessionAdmitted?: (
        id: string,
        list: { readonly byId: Readonly<Record<string, SessionListEntry>> },
        workspaces: readonly WorkspaceItem[],
        includeResident: boolean,
      ) => boolean
      getSnapshot(): {
        readonly activeSpaceId: string | null
        readonly defaultWorkspaceId: string | null
        readonly allowedWorkspaceIds: ReadonlySet<string>
        readonly foreignWorkspaceIds: ReadonlySet<string>
        readonly foreignSessionIds: ReadonlySet<string>
      }
    }
    openSession?: (id: string, anchor?: OpenSessionRequest['anchor']) => void
    openWorkspace?: (workspaceId: string, beforeOpen?: (sessionId: string) => void) => Promise<void>
  } | undefined
  readonly workspaces: {
    readonly list?: { getSnapshot?: () => { readonly items: readonly WorkspaceItem[] } }
    getSnapshot?: () => { readonly items: readonly WorkspaceItem[] }
    initializeDefault?: () => Promise<WorkspaceItem | undefined>
  } | undefined
  readonly workspaceRegistry: { list?: () => readonly WorkspaceItem[] } | undefined
  readonly sessions: {
    create?: (options?: { readonly workspaceId?: string; readonly cwd?: string }) => Promise<string>
    forWork?: (request: {
      readonly kind: 'task' | 'project' | 'goal' | 'message'
      readonly ref: string
      readonly title?: string
      readonly workspaceId?: string
      readonly cwd?: string
      readonly keep?: string
    }) => Promise<{ readonly sessionId: string; readonly created: boolean }>
    selectSession?: (id: string) => void
    refresh?: () => Promise<void>
    binding?: (id: string) => { readonly session?: SessionFace } | undefined
    list?: {
      getSnapshot?: () => {
        readonly phase?: string
        readonly byId: Readonly<Record<string, SessionListEntry>>
      }
    }
  } | undefined
  readonly remoteSession: {
    prompt?: (payload: RemotePromptPayload) => Promise<{ readonly ok?: boolean } | undefined>
    sendMessage?: (payload: { readonly sessionId: string; readonly content: string }) => Promise<{ readonly ok?: boolean } | undefined>
    rename?: (payload: { readonly sessionId: string; readonly title: string }) => Promise<unknown>
  } | undefined
  readonly sessionController: {
    createSession?: (
      options?: { readonly cwd?: string; readonly workspaceId?: string },
    ) => Promise<string | { readonly id?: string; readonly sessionId?: string }>
  } | undefined
  readonly conversation: {
    readonly input?: {
      shell?: (id: string) => {
        readonly draftSnapshot?: { readonly text?: string }
        setDraft?: (text: string) => void
      }
    }
  } | undefined
}

/** Inputs of {@link openSessionWithPrompt}. */
export interface OpenSessionRequest {
  /** Reads a client service by name; an absent or incomplete service skips the step that needs it. */
  readonly get: (name: SessionOpenServiceName) => unknown
  /** Existing product Session to open even when absent from a partial or stale catalog. */
  readonly sessionId?: string | undefined
  /** Optional turn or search text to reveal in linked history. */
  readonly anchor?: { readonly turnSeq?: number; readonly highlightText?: string }
  /**
   * The task, project, goal, or conversation this is work on. The item has one work Session: it is created on first use and
   * continued after that, with `sessionId` as the Session the item already links, if any.
   */
  readonly work?: {
    readonly kind: 'task' | 'project' | 'goal' | 'message'
    readonly ref: string
    /** The item's Space, when it is not the active one. Item ids repeat between Spaces. */
    readonly spaceId?: string | undefined
    /** Whether an unlinked Session found for the item fits this start; a refused one is kept and another is used. */
    readonly accepts?: ((sessionId: string) => boolean) | undefined
    /** Tells the refused Session and the one asked for instead apart, such as the chosen agent. */
    readonly variant?: string | undefined
  } | undefined
  /** Queue the prompt on an existing Session. Omit for history navigation. */
  readonly continueExisting?: boolean
  /** Stop pending navigation and prompt delivery when member access changes. */
  readonly signal?: AbortSignal | undefined
  /** Title given to a newly created session. */
  readonly title: string
  /** Prompt dispatched to a new session; the composer draft is seeded with it when dispatch fails. */
  readonly prompt: string
  /** Binds the session to the page's agent; called only on creation. Omitted without an agent. */
  readonly bindAgent?: ((sessionId: string) => Promise<void>) | undefined
  /** Creates a session through the Host store when no client controller can; resolves to the raw value. Omitted without an agent. */
  readonly createViaStore?: ((cwd: string | undefined) => Promise<unknown>) | undefined
  /** Closes the main panel so the opened session is visible. */
  readonly closePanel: () => void
}

/** Session opened by {@link openSessionWithPrompt}. */
export interface OpenedSession {
  /** Id of the session now shown. */
  readonly id: string
  /** True when the session was created by this call, false when an existing one was reopened. */
  readonly created: boolean
}

function readField(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed !== undefined && trimmed !== '' ? trimmed : undefined
}

function extractId(raw: unknown): string | undefined {
  if (typeof raw === 'string') return readField(raw)
  if (raw !== null && typeof raw === 'object') {
    const rec = raw as { readonly sessionId?: unknown; readonly id?: unknown }
    if (typeof rec.sessionId === 'string' && readField(rec.sessionId) !== undefined) return readField(rec.sessionId)
    if (typeof rec.id === 'string') return readField(rec.id)
  }
  return undefined
}

function serviceFaces(get: OpenSessionRequest['get']): SessionOpenServices {
  return {
    uiWorkspace: get('uiWorkspace') as SessionOpenServices['uiWorkspace'],
    workspaces: get('workspaces') as SessionOpenServices['workspaces'],
    workspaceRegistry: get('workspaceRegistry') as SessionOpenServices['workspaceRegistry'],
    sessions: get('sessions') as SessionOpenServices['sessions'],
    remoteSession: get('remote.session') as SessionOpenServices['remoteSession'],
    sessionController: get('sessionController') as SessionOpenServices['sessionController'],
    conversation: get('conversation') as SessionOpenServices['conversation'],
  }
}

interface ResolvedWorkspace {
  readonly workspaceId?: string
  readonly cwd?: string
}

async function resolveWorkspace(services: SessionOpenServices): Promise<ResolvedWorkspace | undefined> {
  const { workspaces, workspaceRegistry } = services
  const scope = services.uiWorkspace?.spaceScope?.getSnapshot()
  let items: readonly WorkspaceItem[] = workspaces?.list?.getSnapshot?.().items ?? []
  if (items.length === 0) items = workspaces?.getSnapshot?.().items ?? []
  if (items.length === 0) items = workspaceRegistry?.list?.() ?? []
  if (items.length === 0 && typeof workspaces?.initializeDefault === 'function') {
    try {
      const prepared = await workspaces.initializeDefault()
      if (prepared !== undefined) items = [prepared]
    } catch (_error: unknown) {
      // Default workspace initialization may be ineligible or fail offline.
    }
  }
  if (scope?.activeSpaceId != null) {
    const workspaceId = [scope.defaultWorkspaceId, ...scope.allowedWorkspaceIds].find(
      id => id !== null && scope.allowedWorkspaceIds.has(id) && !scope.foreignWorkspaceIds.has(id),
    )
    if (workspaceId == null) return undefined
    const item = items.find(row => (row.workspaceId ?? row.id) === workspaceId)
    const cwd = readField(item?.path ?? item?.cwd)
    return { workspaceId, ...(cwd === undefined ? {} : { cwd }) }
  }
  const picked = items.find(item => readField(item.path ?? item.cwd) !== undefined) ?? items[0]
  if (picked === undefined) return undefined
  const workspaceId = readField(picked.workspaceId ?? picked.id)
  const cwd = readField(picked.path ?? picked.cwd)
  return {
    ...(workspaceId === undefined ? {} : { workspaceId }),
    ...(cwd === undefined ? {} : { cwd }),
  }
}

async function renameSession(services: SessionOpenServices, sessionId: string, title: string): Promise<void> {
  const clean = title.trim()
  if (clean === '') return
  try {
    const bound = services.sessions?.binding?.(sessionId)?.session
    if (typeof bound?.rename === 'function') {
      await bound.rename(clean)
      return
    }
    if (typeof services.remoteSession?.rename === 'function') {
      await services.remoteSession.rename({ sessionId, title: clean })
    }
  } catch (_error: unknown) {
    // Renaming is best-effort and must not block session open or prompt dispatch.
  }
}

async function dispatchPrompt(services: SessionOpenServices, sessionId: string, prompt: string): Promise<boolean> {
  if (prompt === '') return false
  const bound = services.sessions?.binding?.(sessionId)?.session
  const remote = services.remoteSession
  try {
    if (typeof bound?.prompt === 'function') {
      const result = await bound.prompt([{ type: 'text', text: prompt }], 'queue')
      return result === undefined || result.ok !== false
    }
    if (typeof bound?.send === 'function') {
      await bound.send(prompt)
      return true
    }
    if (typeof remote?.prompt === 'function') {
      const result = await remote.prompt({ requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: prompt }] })
      return result === undefined || result.ok !== false
    }
    if (typeof remote?.sendMessage === 'function') {
      const result = await remote.sendMessage({ sessionId, content: prompt })
      return result === undefined || result.ok !== false
    }
  } catch (_error: unknown) {
    // Fall back to seeding the composer draft if immediate prompt submission fails.
  }
  return false
}

function seedDraft(services: SessionOpenServices, sessionId: string, prompt: string): boolean {
  const input = services.conversation?.input
  if (input?.shell === undefined || prompt === '') return false
  try {
    const shell = input.shell(sessionId)
    if ((shell.draftSnapshot?.text ?? '').trim() !== '' || shell.setDraft === undefined) return false
    shell.setDraft(prompt)
    return true
  } catch (_error: unknown) {
    // A missing input shell cannot preserve the prompt.
    return false
  }
}

async function refreshMissing(services: SessionOpenServices, sessionId: string): Promise<void> {
  const { sessions } = services
  const snapshot = sessions?.list?.getSnapshot?.()
  if (snapshot !== undefined && snapshot.byId[sessionId] === undefined && typeof sessions?.refresh === 'function') {
    try {
      await sessions.refresh()
    } catch (_error: unknown) {
      // Refresh may fail offline or in mock environments; use the latest snapshot.
    }
  }
}

async function createSessionId(
  services: SessionOpenServices,
  request: OpenSessionRequest,
  workspace: ResolvedWorkspace | undefined,
): Promise<string | undefined> {
  const { sessionController, sessions, uiWorkspace } = services
  if (typeof sessionController?.createSession === 'function') {
    return extractId(await sessionController.createSession({
      ...(workspace?.cwd === undefined ? {} : { cwd: workspace.cwd }),
      ...(workspace?.workspaceId === undefined ? {} : { workspaceId: workspace.workspaceId }),
    }))
  }
  if (typeof sessions?.create === 'function') {
    // Host SessionCommandController.create accepts workspaceId or cwd, never both.
    const options = workspace?.workspaceId !== undefined
      ? { workspaceId: workspace.workspaceId }
      : workspace?.cwd !== undefined
        ? { cwd: workspace.cwd }
        : undefined
    return extractId(await sessions.create(options))
  }
  if (workspace?.workspaceId !== undefined && uiWorkspace?.openWorkspace !== undefined) {
    let opened: string | undefined
    await uiWorkspace.openWorkspace(workspace.workspaceId, (nextId) => { opened = nextId })
    return opened
  }
  if (request.createViaStore !== undefined) {
    const created = await request.createViaStore(workspace?.cwd)
    const id = extractId(created)
    if (id === undefined || typeof created !== 'string') return id
    // The workspace createSession action returns its entity id. Only its sessionId addresses a transcript.
    const store = request.get('workspaceStore') as {
      read?: (kind: 'session', id: string) => Promise<{ ok: boolean; value?: { sessionId?: string } | null }>
    } | undefined
    if (store?.read === undefined) return id
    const row = await store.read('session', id)
    return row.ok ? readField(row.value?.sessionId) : undefined
  }
  return undefined
}

/** The notice a page action shows while its Session is not on screen yet. */
interface OpeningNotice {
  /** Put the Conversation in front, saying that the Session is being opened. */
  readonly show: () => void
  readonly current: () => SessionOpening | undefined
}

async function openRequested(
  request: OpenSessionRequest,
  services: SessionOpenServices,
  notice: OpeningNotice,
): Promise<OpenedSession | undefined> {
  const { sessions, uiWorkspace } = services
  const select = (sessionId: string): void => {
    // The person opened something else while this Session was on its way.
    if (notice.current()?.superseded === true) return
    sessions?.selectSession?.(sessionId)
    if (request.anchor === undefined) uiWorkspace?.openSession?.(sessionId)
    else uiWorkspace?.openSession?.(sessionId, request.anchor)
    request.closePanel()
  }

  const scope = uiWorkspace?.spaceScope?.getSnapshot()
  const expired = (): boolean => request.signal?.aborted === true
    || scope?.activeSpaceId !== uiWorkspace?.spaceScope?.getSnapshot().activeSpaceId
  const deliver = async (id: string): Promise<boolean> => {
    const prompt = request.prompt.trim()
    if (expired()) return false
    const sent = await dispatchPrompt(services, id, prompt)
    return !expired() && (sent || seedDraft(services, id, prompt))
  }
  if (expired()) return undefined
  const linked = readField(request.sessionId)
  const forWork = request.work === undefined ? undefined : sessions?.forWork?.bind(sessions)
  let existing = linked
  let workCreated: string | undefined
  let workspace: ResolvedWorkspace | undefined
  if (forWork !== undefined && request.work !== undefined) {
    notice.show()
    workspace = await resolveWorkspace(services)
    // A Space without a usable folder can still continue a linked Session, but cannot start one.
    if (expired() || (linked === undefined && scope?.activeSpaceId != null && workspace === undefined)) return undefined
    const { kind, ref, accepts, variant } = request.work
    const spaceId = request.work.spaceId ?? scope?.activeSpaceId
    const itemRef = spaceId == null ? ref : JSON.stringify([spaceId, ref])
    const open = (workRef: string, keep: string | undefined) => forWork({
      kind,
      ref: workRef,
      ...(request.title.trim() === '' ? {} : { title: request.title.trim() }),
      ...(workspace?.workspaceId !== undefined ? { workspaceId: workspace.workspaceId }
        : workspace?.cwd !== undefined ? { cwd: workspace.cwd } : {}),
      ...(keep === undefined ? {} : { keep }),
    })
    let found = await open(itemRef, linked)
    if (!found.created && found.sessionId !== linked && accepts?.(found.sessionId) === false) {
      found = await open(JSON.stringify([itemRef, variant ?? '']), undefined)
    }
    if (expired()) return undefined
    existing = found.created ? undefined : found.sessionId
    workCreated = found.created ? found.sessionId : undefined
  }
  const refused = (): undefined => {
    notice.show()
    notice.current()?.unavailable()
    return undefined
  }
  if (existing !== undefined) {
    if (sessions?.list?.getSnapshot?.().byId[existing] === undefined) notice.show()
    await refreshMissing(services, existing)
    if (uiWorkspace?.spaceScope?.getSnapshot().foreignSessionIds.has(existing) === true) {  refused(); return }
    const catalog = sessions?.list?.getSnapshot?.()
    const items = services.workspaces?.list?.getSnapshot?.().items
    // Without an active Space nothing is kept apart; asking anyway would refuse every agent Session.
    if (catalog !== undefined && items !== undefined && uiWorkspace?.spaceScope?.getSnapshot().activeSpaceId != null
      && uiWorkspace.spaceScope.isSessionAdmitted?.(existing, catalog, items, true) === false) {  refused(); return }
    // Starting an item again queues its prompt on the work Session; one that never got a prompt gets it now.
    const send = request.continueExisting ?? (forWork !== undefined && linked === undefined && request.prompt.trim() !== '')
    const unsent = forWork !== undefined && request.prompt.trim() !== '' && sessions?.list?.getSnapshot?.().byId[existing]?.blank === true
    if (expired() || ((send || unsent) && !await deliver(existing))) return undefined
    select(existing)
    return { id: existing, created: false }
  }

  if (forWork === undefined) {
    notice.show()
    workspace = await resolveWorkspace(services)
    if (expired() || (scope?.activeSpaceId != null && workspace === undefined)) return undefined
  }
  const createdId = workCreated ?? await createSessionId(services, request, workspace)
  if (expired()) return undefined
  if (createdId === undefined) {
    if (request.continueExisting !== true) request.closePanel()
    return undefined
  }
  await request.bindAgent?.(createdId)
  if (expired()) return undefined
  if (request.continueExisting !== true) select(createdId)
  await renameSession(services, createdId, request.title)
  if (expired()) return undefined

  if (request.continueExisting === true) {
    if (!await deliver(createdId)) return undefined
    select(createdId)
  } else {
    const entry = sessions?.list?.getSnapshot?.().byId[createdId]
    const bound = sessions?.binding?.(createdId)?.session?.getSnapshot?.()
    const alreadyActive = entry?.running === true || entry?.blank === false || bound?.running === true || bound?.blank === false
    if (!alreadyActive) await deliver(createdId)
  }
  return { id: createdId, created: true }
}

/**
 * Open a session for a page action: reopen an existing session, or create one, bind its agent, title it and hand it the prompt.
 * Every step that needs a client service the Host did not provide is skipped; the prompt falls back to the composer draft.
 * Unless the request continues a Session in place, the Conversation comes to the front as soon as anything has to be
 * waited for, and then shows the Session, that it could not be opened, or that the Space does not offer it.
 * @param request - services, target session, title, prompt and the page's store callbacks.
 * @returns the shown Session, or undefined when creation, permission or continuation delivery failed.
 */
export async function openSessionWithPrompt(request: OpenSessionRequest): Promise<OpenedSession | undefined> {
  const services = serviceFaces(request.get)
  let opening: SessionOpening | undefined
  const notice: OpeningNotice = {
    show: () => {
      // A continuation keeps its caller in view, which reports its own failure.
      if (request.continueExisting === true || opening !== undefined) return
      opening = services.uiWorkspace?.beginSessionOpening?.()
      if (opening !== undefined) request.closePanel()
    },
    current: () => opening,
  }
  const retry = (): void => {
    void openSessionWithPrompt(request).catch((_shown: unknown) => {
      // The failed attempt has already put its error on the page.
    })
  }
  try {
    const opened = await openRequested(request, services, notice)
    if (opened === undefined) opening?.failed(undefined, retry)
    return opened
  } catch (error: unknown) {
    opening?.failed(error instanceof Error ? error.message : String(error), retry)
    throw error
  }
}
