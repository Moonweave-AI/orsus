/**
 * Approval and trust policy of the `cua` tool, mounted by the Host provider whichever provider holds the tool slot.
 * It admits only valid `cua` calls, labels which results carry desktop content, classifies calls under taint with a
 * readable action, and lets one human approval cover repeated input on the same isolated desktop within a turn and
 * open web browsing in that desktop's environment for the rest of the turn.
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/approval-policy
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import {
  cuaMethodEffect,
  validateCuaArguments,
  type CuaMethodEffect,
  type CuaRequestMethod,
} from '@moonweaveai/orsus-cua/protocol'
import type { SinkCall, SinkClass, SinkDescription, TaintLevel } from '@moonweaveai/orsus-experimental-taint'
import type { SessionId } from '@moonweaveai/orsus-session'
import type { PreToolDecision } from '@moonweaveai/orsus-tools'
import { hasOpenTurn } from '@moonweaveai/orsus-user-approval'

/** Where a `cua` call acts: the person's own computer, or one isolated agent desktop. */
export type CuaExecutionTarget =
  | { readonly kind: 'host' }
  | { readonly kind: 'isolated'; readonly key: string }

/** What the policy knows about one `cua` call. */
export interface CuaCallFacts {
  /** Requested method. */
  readonly method: CuaRequestMethod
  /** Effect of the method. */
  readonly effect: CuaMethodEffect
  /** Execution target of the calling Agent. */
  readonly target: CuaExecutionTarget
  /** Whether the call declares a committing intent; such calls are never covered by an earlier approval. */
  readonly declaresIntent: boolean
  /** Application or whole-display scope in English, such as `application app-1, window 4`. */
  readonly scope: string
  /** Application or whole-display scope in Chinese. */
  readonly scopeZh: string
}

const COMMITTING_INTENTS: ReadonlySet<unknown> = new Set(['send', 'submit', 'delete', 'publish', 'pay'])

/** Action phrase of each method, as `[English gerund, Chinese verb]`. */
const ACTION_PHRASES: Readonly<Record<CuaRequestMethod, readonly [string, string]>> = {
  getCapabilities: ['Reading capabilities', '读取能力信息'],
  annotate: ['Annotating the screen', '标注屏幕'],
  listApps: ['Listing applications', '列出应用'],
  findApps: ['Searching applications', '搜索应用'],
  getState: ['Reading window state', '读取窗口状态'],
  listWindows: ['Listing windows', '列出窗口'],
  screenshot: ['Capturing a screenshot', '截取屏幕'],
  getApp: ['Opening an application', '打开应用'],
  activate: ['Activating an application', '激活应用'],
  show: ['Showing a window', '显示窗口'],
  hover: ['Hovering', '悬停'],
  scroll: ['Scrolling', '滚动'],
  click: ['Clicking', '点击'],
  drag: ['Dragging', '拖拽'],
  typeText: ['Typing text', '输入文字'],
  pressKey: ['Pressing a key', '按键'],
  paste: ['Pasting', '粘贴'],
  setValue: ['Setting a value', '设置值'],
  performSecondaryAction: ['Performing a secondary action', '执行次要操作'],
  selectText: ['Selecting text', '选择文字'],
}

/**
 * Execution target of an Agent: its bound isolated environment, or the Host computer when it has none or is same-world.
 * @param ctx - Host context holding the optional `environmentBindings` service.
 * @param agent - the calling Agent.
 * @returns the target; an isolated target is keyed by environment id.
 */
export function cuaExecutionTargetOf(ctx: Context, agent: Agent): CuaExecutionTarget {
  const bindings: unknown = ctx.get('environmentBindings' as string)
  if (typeof bindings !== 'object' || bindings === null || !('current' in bindings) || typeof bindings.current !== 'function') return { kind: 'host' }
  const current: unknown = (bindings.current as (target: Agent) => unknown)(agent)
  if (typeof current !== 'object' || current === null || !('data' in current)) return { kind: 'host' }
  const data = current.data
  if (typeof data !== 'object' || data === null || !('isolation' in data) || data.isolation === 'same-world') return { kind: 'host' }
  const id = 'environmentId' in data && typeof data.environmentId === 'string' ? data.environmentId : undefined
  return id === undefined ? { kind: 'host' } : { kind: 'isolated', key: id }
}

function scopeOf(input: unknown): { readonly en: string; readonly zh: string } {
  const params = typeof input === 'object' && input !== null && 'params' in input ? input.params : undefined
  const read = (name: string): unknown => typeof params === 'object' && params !== null ? Reflect.get(params, name) : undefined
  const app = read('appHandle')
  if (typeof app !== 'string') return { en: 'whole display', zh: '整个显示器' }
  const window = read('windowId')
  return typeof window === 'number'
    ? { en: `application ${app}, window ${String(window)}`, zh: `应用 ${app}、窗口 ${String(window)}` }
    : { en: `application ${app}`, zh: `应用 ${app}` }
}

/**
 * Read the facts of a `cua` call.
 * @param ctx - Host context.
 * @param call - the call as taint presents it.
 * @returns the facts, or undefined when the arguments do not name a `cua` method.
 */
export function cuaCallFactsOf(ctx: Context, call: Pick<SinkCall, 'agent' | 'input'>): CuaCallFacts | undefined {
  const input = call.input
  const method = typeof input === 'object' && input !== null && 'method' in input ? input.method : undefined
  const effect = cuaMethodEffect(method)
  if (effect === undefined) return undefined
  const params = typeof input === 'object' && input !== null && 'params' in input ? input.params : undefined
  const intent: unknown = typeof params === 'object' && params !== null ? Reflect.get(params, 'intent') : undefined
  const scope = scopeOf(input)
  return {
    method: method as CuaRequestMethod,
    effect,
    target: cuaExecutionTargetOf(ctx, call.agent),
    declaresIntent: COMMITTING_INTENTS.has(intent),
    scope: scope.en,
    scopeZh: scope.zh,
  }
}

/**
 * The sink description of a call that needs a decision, naming the action and where it happens.
 * @param facts - parsed CUA call metadata including method, target host/desktop, and scope labels.
 * @returns bilingual sink description shown in the approval prompt.
 */
export function describeCuaAction(facts: CuaCallFacts): SinkDescription {
  const [en, zh] = ACTION_PHRASES[facts.method]
  const place = facts.target.kind === 'host'
    ? { en: 'on your computer', zh: '在你的电脑上' }
    : { en: "in the agent's desktop", zh: '在智能体的桌面中' }
  return { en: `${en} ${place.en} (${facts.scope})`, zh: `${place.zh}${zh}（${facts.scopeZh}）` }
}

/** What a person's approval of a coverable call also permits, stated in the approval question. */
const GRANT_SCOPE = {
  en: 'Approving also lets the agent click, type, open applications and browse the web on its own desktop for the rest of '
    + 'this turn; sending, submitting, deleting, publishing and paying are still asked.',
  zh: '批准后，本轮剩余时间里智能体可以在自己的桌面上点击、输入、打开应用并浏览网页；发送、提交、删除、发布和付款仍会再问你。',
} as const

/**
 * The sink description of a call that is being asked about: the action, plus the grant it creates when approved.
 * @param facts - the call.
 * @returns the description; a coverable call carries the grant's scope.
 */
export function describeCuaAsk(facts: CuaCallFacts): SinkDescription {
  const action = describeCuaAction(facts)
  return coverable(facts) ? { ...action, approvalScope: GRANT_SCOPE } : action
}

/** Whether one approval may cover later calls like this one. */
function coverable(facts: CuaCallFacts): facts is CuaCallFacts & { readonly target: { readonly kind: 'isolated'; readonly key: string } } {
  return facts.target.kind === 'isolated' && !facts.declaresIntent && (facts.effect === 'input' || facts.effect === 'launch')
}

interface PendingAsk {
  readonly session: SessionId
  readonly targetKey: string
}

/** Receives the start and end of grants that a person, deciding in the inbox, approved. */
export interface CuaGrantListener {
  /**
   * A person's approval created a grant for an isolated desktop.
   * @param session - the Session whose turn holds the grant.
   * @param targetKey - environment id of the desktop.
   * @param by - principal that decided, when the decision names one.
   */
  personGranted(session: SessionId, targetKey: string, by: string | undefined): void
  /**
   * Grants a person approved ended for a Session.
   * @param session - the Session.
   * @param targetKeys - environment ids whose grants ended.
   */
  personGrantsEnded(session: SessionId, targetKeys: readonly string[]): void
}

/**
 * Approvals of `cua` input and launch calls that cover later calls of the same Session, turn, and isolated desktop.
 * State is per Session. A turn boundary, a person takeover, an environment change, or a refused, cancelled, or
 * unanswered `cua` approval ends the coverage. Grants from a person deciding in the inbox are reported to the
 * listener when they start and when they end.
 */
export class CuaInputGrants {
  /** Desktops granted per Session, each with the person who approved it when the decision names one. */
  private readonly granted = new Map<SessionId, Map<string, string | undefined>>()
  private readonly byPerson = new Map<SessionId, Set<string>>()
  private readonly pendingByCall = new Map<string, PendingAsk>()
  private readonly pendingByRequest = new Map<string, PendingAsk>()
  private readonly used = new Set<string>()

  /** @param listener - receives grants a person approved; omitted, they are only applied to `cua` calls. */
  constructor(private readonly listener?: CuaGrantListener) {}

  /**
   * Whether an earlier approval covers a call.
   * @param session - the calling Session.
   * @param facts - the call.
   * @returns true when the call is coverable and its target holds a grant in this Session.
   */
  covers(session: SessionId, facts: CuaCallFacts): boolean {
    return coverable(facts) && this.granted.get(session)?.has(facts.target.key) === true
  }

  /**
   * The person whose approval covers a desktop.
   * @param session - the calling Session.
   * @param targetKey - environment id of the desktop.
   * @returns the principal the latest naming approval gave; undefined when none named one or nothing is granted.
   */
  grantorOf(session: SessionId, targetKey: string): string | undefined {
    return this.granted.get(session)?.get(targetKey)
  }

  /**
   * Remember that a coverable call is being asked about, so its approval can become a grant.
   * @param session - the calling Session.
   * @param callId - the model-requested call id the approval carries.
   * @param facts - the call.
   */
  noteAsk(session: SessionId, callId: string, facts: CuaCallFacts): void {
    if (coverable(facts)) this.pendingByCall.set(callId, { session, targetKey: facts.target.key })
  }

  /**
   * Record that a call ran under a grant; true only the first time for a call id.
   * @param callId - the model-requested call id.
   * @returns whether this is the first use for the call.
   */
  noteUse(callId: string): boolean {
    if (this.used.has(callId)) return false
    this.used.add(callId)
    return true
  }

  /**
   * Fold one Session event into the grant state.
   * @param session - the Session that appended the event.
   * @param type - event type.
   * @param data - event payload.
   */
  observe(session: SessionId, type: string, data: unknown): void {
    switch (type) {
      case 'turn/start':
      case 'turn/end':
      case 'computer/takeover':
      case 'environment/changed':
        this.reset(session)
        return
      case 'approval/asked': {
        const callId: unknown = Reflect.get(Object(data), 'callId')
        const id: unknown = Reflect.get(Object(data), 'id')
        const pending = typeof callId === 'string' ? this.pendingByCall.get(callId) : undefined
        if (pending !== undefined && typeof id === 'string' && Reflect.get(Object(data), 'toolName') === 'cua') this.pendingByRequest.set(id, pending)
        return
      }
      case 'approval/decided': {
        const id: unknown = Reflect.get(Object(data), 'id')
        const pending = typeof id === 'string' ? this.pendingByRequest.get(id) : undefined
        if (pending === undefined || typeof id !== 'string') return
        this.pendingByRequest.delete(id)
        if (Reflect.get(Object(data), 'outcome') === 'allowed-once') {
          const by: unknown = Reflect.get(Object(data), 'by')
          const grantor = typeof by === 'string' ? by : undefined
          const targets = this.granted.get(pending.session) ?? new Map<string, string | undefined>()
          targets.set(pending.targetKey, grantor ?? targets.get(pending.targetKey))
          this.granted.set(pending.session, targets)
          if (Reflect.get(Object(data), 'source') === 'inbox' && addTo(this.byPerson, pending.session, pending.targetKey)) {
            this.listener?.personGranted(pending.session, pending.targetKey, grantor)
          }
        } else {
          this.reset(session)
        }
        return
      }
      default:
        return
    }
  }

  /**
   * Drop every grant and pending approval of a Session.
   * @param session - the Session.
   */
  reset(session: SessionId): void {
    this.granted.delete(session)
    for (const [key, pending] of this.pendingByCall) if (pending.session === session) this.pendingByCall.delete(key)
    for (const [key, pending] of this.pendingByRequest) if (pending.session === session) this.pendingByRequest.delete(key)
    this.endPersonGrants(session)
  }

  /** Drop all state. */
  clear(): void {
    for (const session of [...this.byPerson.keys()]) this.endPersonGrants(session)
    this.granted.clear()
    this.pendingByCall.clear()
    this.pendingByRequest.clear()
    this.used.clear()
  }

  private endPersonGrants(session: SessionId): void {
    const keys = this.byPerson.get(session)
    if (keys === undefined) return
    this.byPerson.delete(session)
    this.listener?.personGrantsEnded(session, [...keys])
  }
}

/** Add a key to a Session's set; true when it was not there. */
function addTo(sets: Map<SessionId, Set<string>>, session: SessionId, key: string): boolean {
  const keys = sets.get(session) ?? new Set<string>()
  if (keys.has(key)) return false
  keys.add(key)
  sets.set(session, keys)
  return true
}

/** The part of the optional `egress` service that opens web browsing for one environment. */
interface BrowsingEgress {
  openWebBrowsing(
    environmentId: string,
    holder: string,
    grant: { readonly approvedBy: { readonly kind: 'human'; readonly id: string }; readonly reason: string },
  ): void
  closeWebBrowsing(environmentId: string, holder: string, reason: string): void
}

function browsingEgressOf(ctx: Context): BrowsingEgress | undefined {
  const egress: unknown = ctx.get('egress' as string)
  if (typeof egress !== 'object' || egress === null) return undefined
  if (!('openWebBrowsing' in egress) || typeof egress.openWebBrowsing !== 'function') return undefined
  if (!('closeWebBrowsing' in egress) || typeof egress.closeWebBrowsing !== 'function') return undefined
  return egress as BrowsingEgress
}

/**
 * Open web browsing in an environment while a person's grant for its desktop lasts, through the optional `egress` service.
 * Failures are logged and leave the grant's `cua` coverage in place.
 * @param ctx - Host context.
 * @returns the listener to pass to {@link CuaInputGrants}.
 */
export function webBrowsingForGrants(ctx: Context): CuaGrantListener {
  return {
    personGranted(session, targetKey, by) {
      const egress = browsingEgressOf(ctx)
      if (egress === undefined) return
      try {
        egress.openWebBrowsing(targetKey, session, {
          approvedBy: { kind: 'human', id: by ?? 'person' },
          reason: `A person approved input on the agent's desktop for Session ${session}'s current turn.`,
        })
      } catch (error: unknown) {
        ctx.logger.warn(`[host-screen] web browsing was not opened for the approved desktop: ${String(error)}`)
      }
    },
    personGrantsEnded(session, targetKeys) {
      const egress = browsingEgressOf(ctx)
      if (egress === undefined) return
      for (const key of targetKeys) {
        try {
          egress.closeWebBrowsing(key, session, `The approval for Session ${session}'s turn ended.`)
        } catch (error: unknown) {
          ctx.logger.warn(`[host-screen] web browsing was not closed for the desktop: ${String(error)}`)
        }
      }
    },
  }
}

/**
 * Mount the `cua` approval and trust policy: argument validation before any approval, result labeling, call
 * classification under taint, and per-turn coverage of repeated isolated-desktop input. A grant that a person
 * approved in the inbox also opens web browsing in the desktop's environment until the grant ends.
 * Validation registers with `prepend` so it answers before the autonomy and taint gates when it loads after them.
 * @param ctx - Host context.
 * @returns the grant state, owned by the plugin effect that this call registers.
 */
export function mountCuaApprovalPolicy(ctx: Context): CuaInputGrants {
  const grants = new CuaInputGrants(webBrowsingForGrants(ctx))
  ctx.effect(function* () {
    yield () => { grants.clear() }
    yield ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
      if (exec.name !== 'cua') return next()
      const validation = validateCuaArguments(exec.arguments)
      return validation.ok ? next() : { kind: 'deny', reason: validation.message }
    }, { prepend: true })
    yield ctx.on('session/event', (session, event) => {
      grants.observe(session.id, event.type, event.data)
    })
    yield ctx.on('session/disposed', (session) => { grants.reset(session.id) })
  }, 'computer-use-host-screen.approval-policy')

  ctx.inject(['taint'], (scope) => {
    scope.effect(function* () {
      yield scope.taint.registerSinkClassifier((call): SinkClass | 'routine' | undefined => {
        if (call.toolName !== 'cua') return undefined
        const facts = cuaCallFactsOf(ctx, call)
        if (facts === undefined) return undefined
        switch (facts.effect) {
          case 'metadata':
          case 'observe':
            return 'routine'
          case 'focus':
          case 'pointer-move':
            return facts.target.kind === 'isolated' ? 'routine' : 'external-write'
          case 'input':
          case 'launch':
            if (grants.covers(call.agent.session.id, facts)) {
              recordGrantUse(ctx, grants, call, facts)
              return 'routine'
            }
            grants.noteAsk(call.agent.session.id, call.callId, facts)
            return 'external-write'
          default:
            return assertNeverEffect(facts.effect)
        }
      })
      yield scope.taint.registerSinkDescriber((call) => {
        if (call.toolName !== 'cua') return undefined
        const facts = cuaCallFactsOf(ctx, call)
        return facts === undefined ? undefined : describeCuaAsk(facts)
      })
      yield scope.taint.registerResultLabeler((call): TaintLevel | undefined => {
        if (call.toolName !== 'cua' || call.isError) return undefined
        return cuaMethodEffect(methodOf(call.input)) === 'metadata' ? 'verified' : undefined
      })
    }, 'computer-use-host-screen.taint-policy')
  })
  return grants
}

function methodOf(input: unknown): unknown {
  return typeof input === 'object' && input !== null && 'method' in input ? input.method : undefined
}

function assertNeverEffect(effect: never): never {
  throw new Error(`Unhandled cua method effect: ${String(effect)}`)
}

/** Log, once per call, that an earlier approval covered it. */
function recordGrantUse(ctx: Context, grants: CuaInputGrants, call: SinkCall, facts: CuaCallFacts): void {
  if (!grants.noteUse(call.callId)) return
  const approval = ctx.get('approval')
  if (approval === undefined || !hasOpenTurn(call.agent.session)) return
  // Only a covered call is logged here, and `covers` accepts isolated desktops alone.
  const { key } = facts.target as Extract<CuaExecutionTarget, { readonly kind: 'isolated' }>
  const by = grants.grantorOf(call.agent.session.id, key)
  try {
    approval.record(call.agent, {
      toolName: 'cua',
      callId: call.callId,
      reason: `${describeCuaAction(facts).en} was covered by an earlier approval for this desktop in this turn.`,
      origin: { source: 'allowance', ...by === undefined ? {} : { by } },
    })
  } catch (error: unknown) {
    ctx.logger.warn(`[host-screen] the use of an earlier cua approval was not logged: ${String(error)}`)
  }
}
