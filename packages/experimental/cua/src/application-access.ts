/** Application consent checked before native observations and input. */
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { endsSessionGrants } from '@moonweaveai/orsus-session'
import { UserQuestionError, type AskUserQuestionAnswer } from '@moonweaveai/orsus-user-questions'
import { z } from 'zod'
import { NativeError, type NativeClient } from './native-client.ts'
import { runsOtherPrograms } from './script-hosts.ts'
import type { CuaAppHandle } from './types.ts'
import type { CuaApplicationGrant, CuaApplicationId } from './application-types.ts'

/** Native identity admission occurs before any application observation or input. */
export const ApplicationAuthorizationResult = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/).transform(value => value as CuaApplicationId),
  name: z.string(), executablePath: z.string().min(1), persistable: z.boolean(),
})
const DelegatedLabel = z.object({ label: z.string().min(1) })
const PromptSource = z.object({
  kind: z.string(), rpcId: z.string().optional(), author: z.string().optional(), trust: z.string().optional(),
  messageId: z.string().optional(), principal: z.object({ kind: z.string(), principalId: z.string().optional() }).optional(),
})
/** Request id prefix of relayed prompts, which no person typed. */
const RELAYED_PROMPT_PREFIX = 'canti-ancestor-recovery:'
/** The person who owns this Host; other people are named by their principal or chat author. */
const OWNER = 'owner'

/**
 * The person who wrote a message. Agent chat messages, machine triggers and Host-made prompts have none.
 * @param source - the message source as logged.
 * @returns who wrote it, or undefined when no person did.
 */
function writerOf(source: z.infer<typeof PromptSource>): string | undefined {
  if (source.kind === 'user') {
    if (source.rpcId === undefined || source.rpcId.startsWith(RELAYED_PROMPT_PREFIX)) return undefined
    const principal = source.principal
    return principal === undefined || principal.kind === OWNER ? OWNER : principal.principalId ?? principal.kind
  }
  if (source.kind !== 'chat' || source.author?.startsWith('human:') !== true) return undefined
  // Chat delivery marks an author `verified` only when that person owns this Host.
  return source.trust === 'verified' ? OWNER : source.author
}

/** Current saved grants and their optional profile writer. */
export interface AccessOptions {
  grants: () => readonly CuaApplicationGrant[]
  save?: ((grants: readonly CuaApplicationGrant[]) => Promise<void>) | undefined
}
interface Selection {
  identity: CuaApplicationGrant
  scope: 'task' | 'turn' | 'persistent'
  lifetime: AbortController
}
interface ClientSelections {
  agent: Agent
  handles: Map<CuaAppHandle, Selection>
}
interface ActiveOperation {
  agent: Agent
  client: NativeClient
  identity: CuaApplicationGrant
  controller: AbortController
  done: PromiseWithResolvers<void>
}

/** Owns application consent and cancels operations when saved access is removed. */
export class ApplicationAccess {
  private readonly clients = new Map<NativeClient, ClientSelections>()
  private readonly turns = new WeakMap<Agent['session'], { allowed?: NativeClient }>()
  /** Refused applications per Agent, with the person whose conversation the refusal belongs to. */
  private readonly rejected = new Map<Agent, Map<CuaApplicationId, string>>()
  /** The latest person who wrote in each Session, and the chat messages already counted. */
  private readonly writers = new WeakMap<Agent['session'], { last: string; chats: Set<string> }>()
  private readonly active = new Set<ActiveOperation>()
  private readonly selections = new WeakMap<Agent, Map<CuaApplicationId, Promise<void>>>()
  private readonly lifetime = new AbortController()
  /** Each delegated session's own description of its task, as it was logged. */
  private readonly delegations = new WeakMap<Agent['session'], string>()
  private mutationTail: Promise<unknown> = Promise.resolve()
  private disposal: Promise<void> | undefined

  /** @param ctx Host context owning this provider. @param options Live saved grants and profile persistence. */
  constructor(private readonly ctx: Context, private readonly options: AccessOptions) {
    ctx.on('session/event', (session, event) => {
      const type: string = event.type
      if (type === 'subagent/descriptor') {
        const described = DelegatedLabel.safeParse(event.data)
        if (described.success) this.delegations.set(session, described.data.label)
      }
      if (endsSessionGrants(event)) this.endTaskAccess(session)
      else if (event.type === 'user/message' && event.surfaceOp === 'append') this.heard(session, event.data.source)
      if (event.type !== 'turn/start' && event.type !== 'turn/end') return
      const turn = this.turns.get(session)
      if (turn?.allowed) {
        const state = this.clients.get(turn.allowed)
        if (state?.agent.session === session) {
          for (const [handle, selection] of state.handles) if (selection.scope === 'turn') {
            state.handles.delete(handle)
            selection.lifetime.abort()
          }
        }
      }
      if (event.type === 'turn/start') this.turns.set(session, {})
      else this.turns.delete(session)
    })
    ctx.on('loader/volatile-update', () => { this.reconcile() })
    ctx.effect(() => () => this.dispose(), 'cua-application-access.dispose')
  }

  private hasActiveScreenSession(agent: Agent): boolean {
    const screenSession = this.ctx.get('screenSession' as string) as {
      readonly findBySession?: (id: string) => { readonly state?: { readonly kind?: string } } | undefined
      readonly list?: () => readonly { readonly spec?: { readonly session?: string }; readonly state?: { readonly kind?: string } }[]
    } | undefined
    if (screenSession === undefined) return false
    const direct = screenSession.findBySession?.(agent.id)
    if (direct !== undefined) return direct.state?.kind !== 'finished'
    return screenSession.list?.().some(
      snapshot => snapshot.spec?.session === agent.id && snapshot.state?.kind !== 'finished',
    ) === true
  }

  /** Access given "for this task" ends when another job starts in the Session. A refusal stays until a person writes. */
  private endTaskAccess(session: Agent['session']): void {
    for (const state of this.clients.values()) {
      if (state.agent.session !== session) continue
      for (const [handle, selection] of state.handles) if (selection.scope === 'task') {
        state.handles.delete(handle)
        selection.lifetime.abort()
      }
    }
  }

  /**
   * A refusal stands until a person writes in the conversation that was asked; then the question returns. The owner
   * brings back any refusal there, another person only one that arose from their own request.
   */
  private heard(session: Agent['session'], raw: unknown): void {
    const parsed = PromptSource.safeParse(raw)
    if (!parsed.success) return
    const writer = writerOf(parsed.data)
    if (writer === undefined) return
    const known = this.writers.get(session) ?? { last: writer, chats: new Set<string>() }
    const chat = parsed.data.kind === 'chat' ? parsed.data.messageId : undefined
    // A retry delivers the same chat message again; nobody wrote anything new.
    if (chat !== undefined && known.chats.has(chat)) return
    if (chat !== undefined) known.chats.add(chat)
    known.last = writer
    this.writers.set(session, known)
    for (const [agent, refused] of this.rejected) {
      if (agent.session !== session && agent.session.header.parentSession !== session.id) continue
      for (const [id, asker] of refused) if (writer === OWNER || writer === asker) refused.delete(id)
    }
  }

  /**
   * Cancel consent waits and join owned operations.
   * @returns Completion after consent waits and active operations settle.
   */
  dispose(): Promise<void> {
    return this.disposal ??= (async () => {
      this.lifetime.abort()
      await Promise.allSettled([this.mutationTail, ...[...this.active].map(operation => operation.done.promise)])
      this.clients.clear()
      this.rejected.clear()
    })()
  }

  /**
   * Obtain consent for a freshly selected native handle. Free text never grants access.
   * @param agent Exact live task requesting access.
   * @param client Helper that issued the handle.
   * @param handle Helper handle for a running instance or an approved pending launch.
   * @param identity Native executable/signing identity.
   * @param signal Calling tool lifetime.
   * @returns Completion after consent; refusals reject before launch, AX, screenshots, or input.
   */
  async select(agent: Agent, client: NativeClient, handle: CuaAppHandle,
    identity: CuaApplicationGrant & { persistable: boolean }, signal: AbortSignal): Promise<void> {
    const turn = this.turns.get(agent.session)
    await this.withOperation(agent, client, identity, signal, signal => this.selectInOrder(agent, identity.id, async () => {
      signal.throwIfAborted()
      const existing = this.clients.get(client)?.handles.get(handle)
      if (!client.disposed && existing && this.permitted(existing)) return
      const persistable = identity.persistable && !runsOtherPrograms(identity.executablePath)
      const saved = persistable && this.options.grants().some(grant => grant.id === identity.id)
      let scope: Selection['scope'] = 'persistent'
      if (!saved && this.rejected.get(agent)?.has(identity.id)) throw this.denied(identity)
      if (client.disposed) throw new NativeError('NATIVE_CLOSED', 'Helper is closed; acquire fresh application handles')
      if (!saved && turn?.allowed === client) scope = 'turn'
      else if (!saved && this.hasActiveScreenSession(agent)) scope = 'task'
      else if (!saved) {
        const questions = this.ctx.get('userQuestions')
        if (!questions) throw new NativeError('APP_APPROVAL_UNAVAILABLE', 'No human answerer is available for application access')
        const options = [{ label: 'Allow for this task' }, { label: 'Deny' }]
        if (turn) options.push({ label: 'Allow all apps this turn' })
        if (persistable && this.options.save) options.push({ label: 'Always allow' })
        // A child's question is routed to the conversation that owns its work, so it names the child.
        const roots = this.ctx.get('agents')?.roots()
        const asker = roots === undefined || roots.includes(agent) ? '' : ` for the delegated agent “${this.delegations.get(agent.session) ?? agent.id}”`
        let result: AskUserQuestionAnswer
        try {
          result = await questions.ask({ agent, signal, questions: [{ id: 'cua-app-access',
            question: `Allow Computer Use to launch if needed, read, capture, and control ${identity.name}${asker}?`,
            intent: { kind: 'app-access', app: identity.name, path: identity.executablePath, allApps: turn !== undefined,
              ...(asker === '' ? {} : { delegate: this.delegations.get(agent.session) ?? agent.id }) },
            detail: `Application: ${identity.executablePath}\nTask access covers this app instance.${turn ? ' All-app access includes launching, reading, capturing and controlling other apps until this reply ends.' : ''} System permissions and sensitive action checks still apply. "Always allow" can be taken back under Settings › Computer use › Apps agents may control. Task access ends with the task. After Deny, write in this conversation to be asked again.`, options }] })
        } catch (error) {
          if (error instanceof UserQuestionError && error.code === 'ASK_CANCELLED') {
            this.invalidate(identity.id, agent)
            throw this.denied(identity)
          }
          if (error instanceof UserQuestionError && error.code === 'DELEGATED_CALLER') {
            throw new NativeError('APP_APPROVAL_UNAVAILABLE', `No open conversation can be asked to approve ${identity.name} for this delegated task. Ask the main task to use this application: the person can allow it there, and "Always allow", where offered, also counts for delegated work.`)
          }
          throw error
        }
        signal.throwIfAborted()
        const answer = result.answers.find(answer => answer.id === 'cua-app-access')
        const chosen = answer && !answer.custom?.trim() && answer.selected.length === 1 ? answer.selected[0] : undefined
        if (chosen === 'Allow for this task') scope = 'task'
        else if (chosen === 'Allow all apps this turn' && turn) scope = 'turn'
        else if (chosen === 'Always allow' && persistable && this.options.save) {
          const { persistable: _persistable, ...selected } = identity
          const grant = { ...selected, grantedAt: Date.now() }
          await this.persist((grants) => {
            signal.throwIfAborted()
            return [...grants.filter(item => item.id !== identity.id), grant]
          })
        } else {
          this.invalidate(identity.id, agent)
          throw this.denied(identity)
        }
      }
      signal.throwIfAborted()
      // The awaited user decision can outlive the helper, so re-read its live getter.
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      if (client.disposed) throw new NativeError('NATIVE_CLOSED', 'Helper is closed; acquire fresh application handles')
      if (scope === 'turn') {
        if (!turn || this.turns.get(agent.session) !== turn) throw this.denied(identity)
        turn.allowed = client
      }
      const state = this.clients.get(client) ?? { agent, handles: new Map<CuaAppHandle, Selection>() }
      const { persistable: _persistable, ...grant } = identity
      for (const [previous, previousState] of this.clients) if (previousState.agent === agent && previous !== client) {
        for (const selected of previousState.handles.values()) selected.lifetime.abort()
        this.clients.delete(previous)
      }
      state.handles.set(handle, { identity: grant, scope, lifetime: new AbortController() })
      this.clients.set(client, state)
      this.rejected.get(agent)?.delete(identity.id)
    }))
  }

  /**
   * Enforce live consent at the operation that dispatches native work.
   * @param client Helper owning the application handle.
   * @param handle Selected application.
   * @param signal Calling tool lifetime.
   * @param dispatch One native operation, with revocation cancellation.
   * @returns The native result, with no implicit retry after consent or cancellation.
   */
  async run<T>(client: NativeClient, handle: CuaAppHandle, signal: AbortSignal,
    dispatch: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const state = this.clients.get(client)
    const selected = state?.handles.get(handle)
    if (!state || !selected) throw new NativeError('APP_ACCESS_REQUIRED', 'Select the application with getApp and obtain user consent before reading or controlling it')
    if (!this.permitted(selected)) {
      if (!selected.lifetime.signal.aborted) this.invalidate(selected.identity.id, state.agent)
      throw new NativeError('APP_ACCESS_REVOKED', 'Application access was revoked; stop using this application')
    }
    if (client.disposed) throw new NativeError('NATIVE_CLOSED', 'Helper is closed; acquire fresh application handles')
    return this.withOperation(state.agent, client, selected.identity, AbortSignal.any([signal, selected.lifetime.signal]), dispatch)
  }

  private async selectInOrder(agent: Agent, id: CuaApplicationId, select: () => Promise<void>): Promise<void> {
    const selections = this.selections.get(agent) ?? new Map<CuaApplicationId, Promise<void>>()
    this.selections.set(agent, selections)
    const operation = (selections.get(id) ?? Promise.resolve()).then(select, select)
    selections.set(id, operation)
    try { await operation } finally { if (selections.get(id) === operation) selections.delete(id) }
  }

  private async withOperation<T>(agent: Agent, client: NativeClient, identity: CuaApplicationGrant, signal: AbortSignal,
    dispatch: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const operation = { agent, client, identity, controller: new AbortController(), done: Promise.withResolvers<void>() }
    this.active.add(operation)
    const lifetime = AbortSignal.any([signal, this.lifetime.signal, operation.controller.signal])
    try {
      lifetime.throwIfAborted()
      const result = await dispatch(lifetime)
      lifetime.throwIfAborted()
      return result
    } finally {
      this.active.delete(operation)
      operation.done.resolve()
    }
  }

  /**
   * Forget the disposed task's transient decisions and selected handles.
   * @param agent Disposed task whose transient decisions are released.
   */
  forget(agent: Agent): void {
    for (const [client, state] of this.clients) if (state.agent === agent) this.clients.delete(client)
    this.turns.delete(agent.session)
    this.rejected.delete(agent)
  }

  private permitted(selection: Selection): boolean {
    return !selection.lifetime.signal.aborted
      && (selection.scope !== 'persistent' || this.options.grants().some(grant => grant.id === selection.identity.id))
  }
  private denied(identity: CuaApplicationGrant): NativeError {
    return new NativeError('APP_ACCESS_DENIED', `The user denied access to ${identity.name}. Do not retry or use another tool to bypass this decision. Tell the user that writing in the conversation and asking for it again brings the question back. Apps that are always allowed are listed under Settings › Computer use › Apps agents may control.`)
  }
  private reject(agent: Agent, identity: CuaApplicationGrant): void {
    const rejected = this.rejected.get(agent) ?? new Map<CuaApplicationId, string>()
    const parent = agent.session.header.parentSession
    const asked = parent === undefined ? undefined : this.ctx.get('agents')?.get(parent)?.session
    const writer = this.writers.get(agent.session)?.last ?? (asked === undefined ? undefined : this.writers.get(asked)?.last)
    rejected.set(identity.id, writer ?? OWNER)
    this.rejected.set(agent, rejected)
  }
  private invalidate(id: CuaApplicationId, agent?: Agent): void {
    const clients = new Set<NativeClient>()
    for (const [client, state] of this.clients) for (const selection of state.handles.values()) if (selection.identity.id === id
      && (agent === undefined || state.agent === agent)) {
      selection.lifetime.abort(new NativeError('APP_ACCESS_REVOKED', 'Application access was revoked; stop using this application'))
      this.reject(state.agent, selection.identity)
      clients.add(client)
    }
    for (const operation of this.active) if (operation.identity.id === id && (agent === undefined || operation.agent === agent)) {
      this.reject(operation.agent, operation.identity)
      operation.controller.abort(this.denied(operation.identity))
      clients.add(operation.client)
    }
    for (const client of clients) client.invalidate()
  }
  private reconcile(): void {
    for (const state of this.clients.values()) for (const selection of state.handles.values()) {
      if (!selection.lifetime.signal.aborted && !this.permitted(selection)) this.invalidate(selection.identity.id)
    }
  }
  private persist(update: (grants: readonly CuaApplicationGrant[]) => readonly CuaApplicationGrant[]): Promise<void> {
    return this.mutate(async () => {
      const save = this.options.save
      if (!save) throw new Error('Application permissions cannot be saved in this composition')
      await save(update(this.options.grants()))
    })
  }
  private mutate(mutate: () => Promise<void>): Promise<void> {
    const perform = async () => { this.lifetime.signal.throwIfAborted(); await mutate() }
    const operation = this.mutationTail.then(perform, perform)
    this.mutationTail = operation
    return operation
  }
}
