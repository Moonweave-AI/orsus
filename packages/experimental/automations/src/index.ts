/**
 * Space automation engine: triggers, conditions, and data, agent, and external actions, with the
 * authorizer's access rechecked at dispatch. Provided as `ctx.automations`.
 * @module @moonweaveai/orsus-experimental-automations
 */

import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context, Volatile } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { brandString } from '@moonweaveai/orsus-brand'
import type { Agent } from '@moonweaveai/orsus-agent'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import type {} from '@moonweaveai/orsus-storage-domain'
import type {} from '@moonweaveai/orsus-experimental-duty'
import type {} from '@moonweaveai/orsus-experimental-human-inbox'
import type {} from '@moonweaveai/orsus-space'
import type {} from '@moonweaveai/orsus-credentials'
import type {} from '@moonweaveai/orsus-experimental-autonomy'
import type {} from '@moonweaveai/orsus-experimental-resident'
import type { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type {} from '@moonweaveai/orsus-tools'
import type {} from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-schedule'
import type {} from '@moonweaveai/orsus-experimental-integrations'
import { createA2aCallExecutor } from './a2a-call.ts'
import { createAutomationAutonomy } from './autonomy-gate.ts'
import { agentWorkProjection } from './follow.ts'
import { automationCaller, residentSpaceOf } from './caller.ts'
import { AutomationInvalid } from './errors.ts'
import { registerAutomationTools } from './tools.ts'
import { createHookSecrets, type HookSecrets } from './hook-secret.ts'
import { createHttpExecutor, resolveConfiguredCredential } from './http-call.ts'
import { createMcpCallExecutor } from './mcp-call.ts'
import { isTimeZone } from './next-fire.ts'
import { openRuleDomain, openRunDomain } from './schema.ts'
import { AutomationsEngine } from './service.ts'
import { fromMention, fromRecordEvent } from './space-events.ts'
import { scheduleReminderItem } from './schedule-reminders.ts'
import { createSpacePort } from './space-port.ts'
import { automationWorkProjection } from './work-projection.ts'
import type { AutomationEvent, AutomationsService, EventData } from './types.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './locales.ts'
export * from './schema.ts'
export * from './conditions.ts'
export * from './legacy.ts'
export * from './validate.ts'
export * from './dispatch.ts'
export * from './a2a-call.ts'
export * from './autonomy-gate.ts'
export * from './http-call.ts'
export * from './mcp-call.ts'
export * from './space-events.ts'
export * from './space-port.ts'
export * from './schedule-reminders.ts'
export * from './app-call.ts'
export * from './tools.ts'
export * from './caller.ts'
export * from './work-projection.ts'
export { nextFireInTimeZone, nextFiresInTimeZone } from './next-fire.ts'
export { AutomationsEngine, runCursor } from './service.ts'
export type { AutomationsEngineOptions, RuleDomain, RunDomain } from './service.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Space automation rules, run history, and event dispatch. */
    automations: AutomationsService
  }
}

/** Cordis plugin name. */
export const name = 'automations'

/** Services the engine needs before it starts. */
export const inject = ['storageDomain', 'duties', 'humanInbox', 'spaceRegistry']

/** Deployment settings. Every field is a tunable with a validated default. */
export interface Config {
  /** Most stored rules. */
  maxRules: number
  /** Most stored rules per scope page. */
  maxRulesPerScope: number
  /** Most actions in one rule. */
  maxActionsPerRule: number
  /** Most condition nodes in one rule, counting groups. */
  maxConditionNodes: number
  /** Most nested condition groups. */
  maxConditionDepth: number
  /** Most characters of one free-text field of a rule. */
  maxTextChars: number
  /** Most characters of serialized `mcp-call` arguments. */
  maxArgsChars: number
  /** Most stored runs. The oldest finished runs are removed first. */
  maxRunsRetained: number
  /** Most ancestors examined when matching a record to a rule's scope. */
  maxScopeDepth: number
  /** Seconds in the window that bounds how often one rule fires for one record or from outside events. */
  loopWindowSeconds: number
  /** Most times one rule starts for one record within the window; further events are recorded as skipped. */
  maxFiresPerRecordInWindow: number
  /**
   * Most times one rule starts from untrusted or outside events within the window before pausing itself.
   * Keep it above one full delivery of a connected app (`maxEventsPerDelivery` of the integrations plugin):
   * otherwise an ordinary refresh pauses the rule.
   */
  maxExternalFiresInWindow: number
  /** Seconds between checks for schedule rules. */
  scheduleTickSeconds: number
  /** Minutes a rule's request waits for an agent that already works on as much as it may; 0 does not wait. */
  agentWaitMinutes: number
  /** Seconds between two attempts to hand over a waiting request. */
  agentRetrySeconds: number
  /**
   * IANA zone stored with a `schedule` rule whose creator names none, such as an agent or an API caller.
   * Empty, the default, is the Host system's zone.
   */
  scheduleTimeZone: string
  /** Minutes between scans for due records. */
  dueScanMinutes: number
  /** Most due records examined for one rule in one scan. */
  maxDueRecordsPerScan: number
  /** Seconds an external executor may run. */
  externalTimeoutSeconds: number
  /** Hours before an approval request for an external action lapses. */
  approvalExpiryHours: number
  /** Minutes in which failed runs of one rule revision with one cause share one open Inbox alert. */
  failureAlertWindowMinutes: number
  /** Hostnames an `http` action may call (`*` allows all http/https hosts when explicitly enabled). Empty denies every host. */
  httpAllowedHosts: Volatile<string[]>
  /** Seconds before an `http` action is aborted. */
  httpTimeoutSeconds: number
  /** Largest `http` request or response body, in bytes. */
  httpMaxBodyBytes: number
  /** Credential reference sent as a bearer token. Empty sends no credential. */
  httpCredentialRef: string
  /**
   * Secrets of incoming webhook and OneBot requests, sent as `X-Orsus-Webhook-Secret` or `Authorization: Bearer`.
   * Each secret belongs to one Space, and a request reaches only the rules of that Space. Members create the secret of
   * their Space on the Automations page; entries here are for deployments that set their own.
   */
  webhookSecrets: {
    /** Id of the Space whose rules a request with the secret may start. */
    space: string
    /** The secret a sender presents. */
    secret: string
  }[]
  /** Removed: a secret without a Space. Loading fails when it is set; use `webhookSecrets`. */
  webhookSecret: string
}

/** Config input as written in cordis.yml. Every field has a default. */
export type ConfigInput = Partial<Omit<Config, 'httpAllowedHosts'> & { httpAllowedHosts: string[] }>

/** The configured zone, or the Host system's when none is configured. */
function resolveScheduleTimeZone(configured: string): string {
  const zone = configured === '' ? Intl.DateTimeFormat().resolvedOptions().timeZone : configured
  if (!isTimeZone(zone)) throw new Error(`automations: scheduleTimeZone '${zone}' is not a known IANA time zone`)
  return zone
}

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  maxRules: z.number().step(1).min(1).max(100_000).default(1000),
  maxRulesPerScope: z.number().step(1).min(1).max(10_000).default(100),
  maxActionsPerRule: z.number().step(1).min(1).max(100).default(10),
  maxConditionNodes: z.number().step(1).min(1).max(1000).default(50),
  maxConditionDepth: z.number().step(1).min(1).max(16).default(4),
  maxTextChars: z.number().step(1).min(1).max(100_000).default(8000),
  maxArgsChars: z.number().step(1).min(1).max(100_000).default(8000),
  maxRunsRetained: z.number().step(1).min(1).max(1_000_000).default(5000),
  maxScopeDepth: z.number().step(1).min(1).max(64).default(16),
  loopWindowSeconds: z.number().step(1).min(1).max(3600).default(60),
  maxFiresPerRecordInWindow: z.number().step(1).min(1).max(1000).default(5),
  maxExternalFiresInWindow: z.number().step(1).min(1).max(10_000).default(200),
  scheduleTickSeconds: z.number().step(1).min(1).max(3600).default(60),
  agentWaitMinutes: z.number().step(1).min(0).max(1440).default(60),
  agentRetrySeconds: z.number().step(1).min(1).max(3600).default(20),
  scheduleTimeZone: z.string().max(100).default(''),
  dueScanMinutes: z.number().step(1).min(1).max(1440).default(15),
  maxDueRecordsPerScan: z.number().step(1).min(1).max(100_000).default(500),
  externalTimeoutSeconds: z.number().step(1).min(1).max(3600).default(30),
  approvalExpiryHours: z.number().step(1).min(1).max(8760).default(72),
  failureAlertWindowMinutes: z.number().step(1).min(1).max(525_600).default(1440),
  httpAllowedHosts: z.array(z.string().pattern(/^(?:\*|[A-Za-z0-9.-]+)$/).min(1).max(253)).max(100).default([]).volatile(),
  httpTimeoutSeconds: z.number().step(1).min(1).max(3600).default(30),
  httpMaxBodyBytes: z.number().step(1).min(1).max(10_000_000).default(1_000_000),
  httpCredentialRef: z.string().pattern(/^$|^[A-Za-z_][A-Za-z0-9_]*$/).default(''),
  webhookSecrets: z.array(z.object({
    space: z.string().min(1).max(200).required(),
    secret: z.string().min(16).max(256).required(),
  })).max(100).default([]),
  webhookSecret: z.string().max(256).default(''),
})

/** Same-process dependencies for creating an automations plugin with a custom clock or id source. */
export interface AutomationsPluginOptions {
  /** Clock source for timestamps, timers, and external call limits. */
  readonly clock: Clock
  /** Mints raw id text. Omit it to use random UUID text. */
  readonly ids?: () => string
}

/** Cordis plugin structure for the automation engine. */
export interface AutomationsPlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build an automations plugin over an explicit clock. The module itself is the plugin over `systemClock`.
 * @param options - clock and optional id source.
 * @returns Cordis plugin object.
 */
export function createAutomationsPlugin(options: AutomationsPluginOptions): AutomationsPlugin {
  return {
    name,
    inject,
    Config,
    apply: async (ctx, config) => {
      await start(ctx, config, options)
    },
  }
}

/**
 * Start the automations plugin with the system clock and random ids.
 * @param ctx - host context.
 * @param config - validated plugin config.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock })
}
/* jscpd:ignore-end */

interface WebRouteLike {
  readonly kind: 'exact' | 'prefix'
  readonly path: string
  readonly handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
}

interface WebServerLike {
  register(route: WebRouteLike): () => void
}

function asWebServer(value: unknown): WebServerLike | undefined {
  if (typeof value !== 'object' || value === null || !('register' in value) || typeof value.register !== 'function') {
    return undefined
  }
  return value as WebServerLike
}

function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(payload)
}

function readWebhookSecret(req: IncomingMessage): string | undefined {
  const explicit = req.headers['x-orsus-webhook-secret']
  if (typeof explicit === 'string' && explicit !== '') return explicit
  const auth = req.headers['authorization']
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim()
  return undefined
}

/**
 * Reply 405 or 401 unless the request is a POST carrying the secret of a Space.
 * @returns the Space, or undefined after a reply.
 */
async function authorizePost(req: IncomingMessage, res: ServerResponse, secrets: HookSecrets): Promise<string | undefined> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
    return undefined
  }
  const space = await secrets.spaceOf(readWebhookSecret(req))
  if (space === undefined) sendJson(res, 401, { ok: false, error: 'unauthorized' })
  return space
}

/** Read the request body within the configured limit, replying 413 or 400 and returning undefined on failure. */
async function readLimitedBody(req: IncomingMessage, res: ServerResponse, config: Config): Promise<string | undefined> {
  try {
    return await readRequestBody(req, config.httpMaxBodyBytes)
  } catch (error: unknown) {
    sendJson(res, error instanceof Error && error.message === 'body-too-large' ? 413 : 400, { ok: false, error: 'invalid-body' })
    return undefined
  }
}

async function readRequestBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
    total += buf.byteLength
    if (total > maxBytes) throw new Error('body-too-large')
    chunks.push(buf)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function scalarEventData(record: Record<string, unknown>, base: Record<string, string | number | boolean | undefined>): EventData {
  const out: Record<string, string | number | boolean | undefined> = { ...base }
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      out[key] = value
    }
  }
  return out
}

/** Render a primitive OneBot field as text; objects, arrays, null, and undefined have no textual form. */
function scalarText(value: unknown): string | undefined {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') return String(value)
  return undefined
}

/** Concatenate the `text` segments of a OneBot message array. */
function segmentsText(segments: readonly unknown[]): string {
  return segments.map((seg) => {
    if (typeof seg === 'object' && seg !== null && 'type' in seg && seg.type === 'text' && 'data' in seg
      && typeof seg.data === 'object' && seg.data !== null && 'text' in seg.data) {
      return scalarText(seg.data.text) ?? ''
    }
    return ''
  }).join('')
}

/**
 * Parse a OneBot v11 HTTP event payload into a `chat.message` automation event.
 * @param payload - parsed JSON object posted to `/api/automations/onebot`.
 * @param fallbackId - event id minted when `message_id` is absent.
 * @param at - receipt timestamp in epoch milliseconds.
 * @returns the normalized `chat.message` event, or undefined for non-message OneBot events (e.g. heartbeats).
 */
export function parseOneBotMessageEvent(
  payload: Record<string, unknown>,
  fallbackId: string,
  at: number,
): AutomationEvent | undefined {
  if (payload['post_type'] !== 'message') return undefined
  const messageType = payload['message_type'] === 'group' ? 'group' : 'private'
  const userId = scalarText(payload['user_id']) ?? ''
  const groupId = scalarText(payload['group_id'])
  const senderObj = typeof payload['sender'] === 'object' && payload['sender'] !== null ? payload['sender'] as Record<string, unknown> : undefined
  const senderName = (typeof senderObj?.['card'] === 'string' && senderObj['card'].trim() !== '' ? senderObj['card'].trim() : undefined)
    ?? (typeof senderObj?.['nickname'] === 'string' && senderObj['nickname'].trim() !== '' ? senderObj['nickname'].trim() : undefined)
    ?? (userId !== '' ? userId : 'qq-user')
  const rawMessage = typeof payload['raw_message'] === 'string'
    ? payload['raw_message']
    : typeof payload['message'] === 'string'
      ? payload['message']
      : Array.isArray(payload['message'])
        ? segmentsText(payload['message'])
        : ''
  const channel = messageType === 'group' && groupId !== undefined ? `qq:group:${groupId}` : `qq:private:${userId || 'unknown'}`
  const rawMessageId = scalarText(payload['message_id'])
  const messageId = rawMessageId === undefined ? fallbackId : `onebot:${rawMessageId}`
  const scopePage = typeof payload['scopePage'] === 'string' && payload['scopePage'].trim() !== '' ? payload['scopePage'].trim() : undefined
  return {
    id: messageId,
    kind: 'chat.message',
    ...(scopePage === undefined ? {} : { scopePage }),
    actor: 'system',
    at,
    trust: 'untrusted',
    data: {
      channel,
      source: 'qq',
      messageType,
      sender: senderName,
      text: rawMessage,
      ...(userId === '' ? {} : { userId }),
      ...(groupId === undefined ? {} : { groupId }),
    },
  }
}

function optionalService(ctx: Context, key: 'autonomy' | 'residents' | 'tools' | 'credentials'): unknown {
  if (key === 'autonomy') return ctx.get('autonomy')
  if (key === 'residents') return ctx.get('residents')
  if (key === 'tools') return ctx.get('tools')
  return ctx.get('credentials')
}

/** Whether a principal is recorded as a person. The engine checks the person's access to the page before each action. */
function isPerson(ctx: Context, principal: string): boolean {
  const kind = ctx.get('spaceRegistry')?.getPrincipal(principal)?.kind
  return kind === 'local-user' || kind === 'account'
}

/** Lowest level at which a resident reads and writes on its own. */
function agentLevelOf(ctx: Context, resident: ResidentId): number | undefined {
  const autonomy = ctx.get('residents')?.list().find(entry => entry.id === resident)?.charter.autonomy
  return autonomy === undefined ? undefined : Math.min(autonomy.read, autonomy['write-domain'])
}

/** Whether a principal is a resident agent. */
function isResident(residents: unknown, principal: string): boolean {
  if (typeof residents !== 'object' || residents === null || !('get' in residents) || typeof residents.get !== 'function') return false
  try {
    return Reflect.apply(residents.get, residents, [principal]) !== undefined
  } catch (_error: unknown) {
    // The registry throws for a principal that is not a resident.
    return false
  }
}

/** The Session title reads and writes used here, without depending on the title package. */
interface SessionTitles {
  get(session: Agent['session']): { readonly title: string } | undefined
  rename(session: Agent['session'], title: string): unknown
}

/** Put the member on a rule's work Session and give the Session the rule's name; a failure does not undo the run. */
async function ownRuleSession(
  ctx: Context, sessionId: string,
  owner: { readonly ruleId: string; readonly spaceId: string; readonly member: string; readonly title: string },
): Promise<void> {
  try {
    await ctx.get('spaceRoot')?.noteSessionStarter(owner.spaceId, sessionId, owner.member)
    const agent = ctx.get('agents')?.get(brandString<Agent['id']>(sessionId))
    const host: { get(key: 'sessionTitle'): SessionTitles | undefined } = ctx
    const titles = host.get('sessionTitle')
    const sessions: {
      get(key: 'sessionController'): { markWork(session: Agent['session'], work: { kind: 'automation'; ref: string }): void } | undefined
    } = ctx
    if (agent !== undefined) sessions.get('sessionController')?.markWork(agent.session, { kind: 'automation', ref: owner.ruleId })
    if (agent !== undefined && titles !== undefined && titles.get(agent.session)?.title !== owner.title) {
      titles.rename(agent.session, owner.title)
    }
  } catch (error: unknown) {
    ctx.logger.warn('automations: the work Session of a rule could not be named: %o', error)
  }
}

const WEBHOOK_PREFIX = '/api/automations/webhooks'
const ONEBOT_PATH = '/api/automations/onebot'

async function start(ctx: Context, config: Config, options: AutomationsPluginOptions): Promise<void> {
  const scheduleTimeZone = resolveScheduleTimeZone(config.scheduleTimeZone)
  if (config.webhookSecret !== '') {
    throw new Error('automations: webhookSecret names no Space; move it to webhookSecrets as { space: <Space id>, secret: <value> }')
  }
  const ruleDomain = await openRuleDomain(ctx.storageDomain)
  let runDomain: Awaited<ReturnType<typeof openRunDomain>> | undefined
  try {
    runDomain = await openRunDomain(ctx.storageDomain)
  } catch (error) {
    await ruleDomain.close()
    throw error
  }
  const runs = runDomain
  const ids = options.ids ?? randomUUID
  const spacePort = createSpacePort(ctx.spaceRegistry)
  const secrets = createHookSecrets({
    configured: config.webhookSecrets,
    credentials: () => ctx.get('credentials'),
    spaces: () => ctx.spaceRegistry.listSpaces().map(space => space.id),
    role: (space, principal) => ctx.spaceRegistry.listMembers(space).find(member => member.principalId === principal)?.role,
  })
  const engine = new AutomationsEngine(ruleDomain, runs, {
    clock: options.clock,
    ids,
    space: spacePort,
    secrets,
    duties: ctx.duties,
    inbox: ctx.humanInbox,
    limits: {
      maxActions: config.maxActionsPerRule,
      maxConditionNodes: config.maxConditionNodes,
      maxConditionDepth: config.maxConditionDepth,
      maxTextChars: config.maxTextChars,
      maxArgsChars: config.maxArgsChars,
    },
    maxRules: config.maxRules,
    maxRulesPerScope: config.maxRulesPerScope,
    maxRunsRetained: config.maxRunsRetained,
    maxScopeDepth: config.maxScopeDepth,
    loopWindowSeconds: config.loopWindowSeconds,
    maxFiresPerRecordInWindow: config.maxFiresPerRecordInWindow,
    maxExternalFiresInWindow: config.maxExternalFiresInWindow,
    scheduleTickSeconds: config.scheduleTickSeconds,
    agentWaitMinutes: config.agentWaitMinutes,
    agentRetrySeconds: config.agentRetrySeconds,
    scheduleTimeZone,
    dueScanMinutes: config.dueScanMinutes,
    maxDueRecordsPerScan: config.maxDueRecordsPerScan,
    externalTimeoutSeconds: config.externalTimeoutSeconds,
    approvalExpiryHours: config.approvalExpiryHours,
    failureAlertWindowMinutes: config.failureAlertWindowMinutes,
    report: (error) => { ctx.logger.error(error) },
    autonomy: createAutomationAutonomy(
      () => optionalService(ctx, 'autonomy'),
      () => optionalService(ctx, 'residents'),
      principal => isPerson(ctx, principal),
    ),
    isAgent: principal => isResident(optionalService(ctx, 'residents'), principal),
    residentSpace: resident => residentSpaceOf(ctx, resident),
    ownSession: (sessionId, owner) => ownRuleSession(ctx, sessionId, owner),
    sessionWorking: sessionId => ctx.get('agents')?.get(brandString<Agent['id']>(sessionId))?.status === 'running',
    agentLevel: resident => agentLevelOf(ctx, resident),
  })
  engine.registerExecutor('a2a-call', createA2aCallExecutor(() => ctx.get('a2aPeers')))
  engine.registerExecutor('mcp-call', createMcpCallExecutor(() => optionalService(ctx, 'tools')))
  engine.registerExecutor('http', createHttpExecutor({
    allowedHosts: () => config.httpAllowedHosts.get(),
    timeoutSeconds: config.httpTimeoutSeconds,
    maxBodyBytes: config.httpMaxBodyBytes,
    credentialRef: config.httpCredentialRef,
    fetch: (input, init) => globalThis.fetch(input, init),
    resolveCredential: ref => resolveConfiguredCredential(optionalService(ctx, 'credentials'), ref),
  }))
  try {
    await engine.recover()
  } catch (error) {
    await engine.close()
    await runs.close()
    await ruleDomain.close()
    throw error
  }
  const forward = (event: Parameters<AutomationsService['ingest']>[0]): void => {
    void engine.ingest(event).catch((error: unknown) => { ctx.logger.error(error) })
  }
  /** Whether a page named by a request belongs to the Space of its secret. */
  const inSpace = (page: string, space: string): boolean => page === space || spacePort.record(page)?.spaceId === space
  const handleWebhook = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const space = await authorizePost(req, res, secrets)
    if (space === undefined) return
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    const rawHook = pathname.startsWith(`${WEBHOOK_PREFIX}/`) ? pathname.slice(WEBHOOK_PREFIX.length + 1) : ''
    const hook = decodeURIComponent(rawHook).replace(/\/+$/u, '').trim()
    if (hook === '' || hook.includes('/')) {
      sendJson(res, 400, { ok: false, error: 'invalid-hook' })
      return
    }
    const rawBody = await readLimitedBody(req, res, config)
    if (rawBody === undefined) return
    let parsed: Record<string, unknown> = {}
    if (rawBody.trim() !== '') {
      try {
        const value: unknown = JSON.parse(rawBody)
        parsed = typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : { text: rawBody }
      } catch (_error) {
        // Accept plain-text webhook bodies by forwarding them as `data.text`.
        parsed = { text: rawBody }
      }
    }
    const named = typeof parsed['scopePage'] === 'string' && parsed['scopePage'].trim() !== '' ? parsed['scopePage'].trim() : undefined
    if (named !== undefined && !inSpace(named, space)) {
      sendJson(res, 403, { ok: false, error: 'scope-outside-space' })
      return
    }
    const event: AutomationEvent = {
      id: ids(),
      kind: 'webhook',
      scopePage: named ?? space,
      actor: 'system',
      at: options.clock.now().getTime(),
      trust: 'untrusted',
      data: scalarEventData(parsed, { hook }),
    }
    const triggered = await engine.ingest(event)
    sendJson(res, 200, { ok: true, hook, runs: triggered.length, runIds: triggered.map(run => run.id) })
  }
  const handleOneBot = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    // A OneBot client either sends its token like any caller or signs the body with it. A signature needs the body first.
    const signature = req.method === 'POST' && readWebhookSecret(req) === undefined ? req.headers['x-signature'] : undefined
    const caller = typeof signature === 'string' ? undefined : await authorizePost(req, res, secrets)
    if (typeof signature !== 'string' && caller === undefined) return
    const rawBody = await readLimitedBody(req, res, config)
    if (rawBody === undefined) return
    const space = typeof signature === 'string' ? await secrets.signedBy(signature, rawBody) : caller
    if (space === undefined) {
      sendJson(res, 401, { ok: false, error: 'unauthorized' })
      return
    }
    let parsed: Record<string, unknown>
    try {
      const value: unknown = JSON.parse(rawBody || '{}')
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        sendJson(res, 400, { ok: false, error: 'invalid-json' })
        return
      }
      parsed = value as Record<string, unknown>
    } catch (_error) {
      // Malformed OneBot JSON is rejected with HTTP 400.
      sendJson(res, 400, { ok: false, error: 'invalid-json' })
      return
    }
    const event = parseOneBotMessageEvent(parsed, ids(), options.clock.now().getTime())
    if (event === undefined) {
      sendJson(res, 200, { ok: true, ignored: true })
      return
    }
    if (event.scopePage !== undefined && !inSpace(event.scopePage, space)) {
      sendJson(res, 403, { ok: false, error: 'scope-outside-space' })
      return
    }
    const triggered = await engine.ingest({ ...event, scopePage: event.scopePage ?? space })
    sendJson(res, 200, { ok: true, runs: triggered.length, runIds: triggered.map(run => run.id) })
  }
  ctx.inject(['tools'], (scope) => {
    registerAutomationTools(scope, engine, agent => automationCaller(scope, agent), spaceId => (scope.get('residents')?.list() ?? [])
      .filter(resident => resident.state === 'active' && residentSpaceOf(scope, resident.id) === spaceId)
      .map(resident => ({ id: resident.id, name: resident.name })))
    scope.on('agent/created', ({ agent }) => {
      if (agent.session.header.agentPreset !== 'automation-rule') return
      const tools = agent.ctx.get('tools')
      if (tools === undefined) throw new AutomationInvalid('Automation drafts require tool isolation.')
      agent.ctx.effect(function* () {
        yield tools.guard(() => 'Automation drafts cannot execute tools.')
        yield tools.restrict({ allow: [] }, { includeLocal: true })
        yield tools.presentAs('native')
      }, 'automations: draft isolation')
    })
  })
  ctx.inject(['sessionProjections'], (scope) => {
    scope.effect(() => scope.sessionProjections.register(automationWorkProjection), 'automations.work-projection')
    scope.effect(() => scope.sessionProjections.register(agentWorkProjection), 'automations.agent-work-projection')
    scope.effect(() => engine.attachAgentLog((sessionId) => {
      const agent = scope.get('agents')?.get(brandString<Agent['id']>(sessionId))
      if (agent === undefined) return undefined
      const works = scope.sessionProjections.stateOf(agent.session, 'automationAgentWork') ?? []
      return { working: agent.status === 'running', works }
    }), 'automations.follow-runs')
  })
  ctx.inject(['integrations'], (appsCtx) => {
    appsCtx.effect(() => engine.attachApps(appsCtx.integrations), 'automations.apps')
  })
  ctx.inject(['webServer' as never], (webCtx) => {
    const server = asWebServer(webCtx.get('webServer' as string))
    if (server === undefined) return
    webCtx.effect(function* () {
      yield server.register({ kind: 'prefix', path: WEBHOOK_PREFIX, handler: handleWebhook })
      yield server.register({ kind: 'exact', path: ONEBOT_PATH, handler: handleOneBot })
    }, 'automations.http-routes')
  })
  ctx.effect(function* () {
    yield async () => {
      await engine.close()
      await runs.close()
      await ruleDomain.close()
    }
    engine.arm()
    yield ctx.on('session/event', (session, event) => {
      const type: string = event.type
      if (event.type === 'user/message' && event.data.source.kind === 'duty-trigger' && event.data.source.eventId !== undefined) {
        engine.delivered(session.id, event.data.source.eventId)
      }
      if (type === 'turn/end' || type === 'approval/asked' || type === 'approval/decided') engine.observe(session.id)
    })
    yield ctx.on('space/record-event', (event) => { forward(fromRecordEvent(event, ids(), options.clock.now().getTime())) })
    yield ctx.on('space/comment-mentioned', (mention) => { forward(fromMention(mention, ids(), options.clock.now().getTime())) })
    yield ctx.on('space/group-message', (posted) => {
      engine.ingestGroupMessage(posted).catch((error: unknown) => { ctx.logger.error(error) })
    })
    yield ctx.on('schedule/reminder-delivered', (delivery) => {
      ctx.humanInbox.post(scheduleReminderItem(delivery)).catch((error: unknown) => { ctx.logger.error(error) })
    })
    yield ctx.provide('automations', engine)
  }, 'automations.service')
}
