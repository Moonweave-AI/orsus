/**
 * Changes of connected apps. Orsus asks a watched server through `ctx.scheduleDispatch`, or accepts a signed
 * delivery. Every change is stored under `<connection>/<event>` before a listener runs, so a repeated answer or
 * delivery is dropped, also after a restart, and an accepted change is offered until every listener took it.
 *
 * Everything in a change is content of the outside product and is passed on as untrusted after scrubbing connection
 * secrets.
 * @module
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/orsus-brand'
import type { ResidentId, TriggerEvent } from '@moonweaveai/orsus-experimental-duty'
import type {} from '@moonweaveai/orsus-experimental-resident'
import type {} from '@moonweaveai/orsus-experimental-space-peer-auth'
import type {} from '@moonweaveai/orsus-host-webserver'
import type { RecurringDispatchRegistration, RecurringDispatchRule } from '@moonweaveai/orsus-schedule'
import type {} from '@moonweaveai/orsus-space'
import type { Clock, TimerHandle } from '@moonweaveai/orsus-util-time'
import { hostDirectory, inActivePrincipalScope, mayUse, principalOf, type Directory } from './access.ts'
import { IntegrationError } from './errors.ts'
import type { ConnectionRow, DeliveryRow, EventHub, EventsHost, VaultRecord } from './internal.ts'
import { eventInScope } from './scope.ts'
import { recordSecrets, scrubAppEvent, scrubText } from './scrub.ts'
import type { AppDefinition, AppEvent, ConnectionId, IntegrationEvent, IntegrationProblem } from './types.ts'

/** Path below which a server sends its deliveries; the connection id follows. */
export const DELIVERY_PATH = '/api/integrations/events'

/** Longest provider event id that is stored. */
const MAX_EVENT_ID_CHARS = 500
const DEFAULT_MAX_EVENTS_PER_DELIVERY = 100
const DAY_MS = 86_400_000
const PRUNE_EVERY_MS = 3_600_000

/** What the event part needs beside {@link EventsHost}. */
export interface EventHubDeps extends EventsHost {
  /** Owner of the schedule registration; `scheduleDispatch`, `duties`, and the logger are read from it. */
  readonly ctx: Context
  /** Time and timers. */
  readonly clock: Clock
  /** @returns seconds between two questions for changes, as the settings say now. */
  readonly pollSeconds: () => number
  /** Longest pause after repeated failures, in seconds. */
  readonly maxBackoffSeconds: number
  /** Largest accepted delivery in bytes. */
  readonly maxDeliveryBytes: number
  /** Most events accepted in one webhook delivery; defaults to 100. A polled answer is not cut. */
  readonly maxEventsPerDelivery?: number
  /** Most offers of one change to a failing listener before it counts as failed. */
  readonly maxAttempts: number
  /** Seconds before the second offer; every further pause doubles up to `maxBackoffSeconds`. */
  readonly retrySeconds: number
  /** Days a delivered change is remembered for de-duplication; older changes are ignored. */
  readonly deliveryDays: number
  /** Most remembered changes per connection within `deliveryDays`. */
  readonly maxDeliveries: number
  /** Milliseconds after start before stored changes are offered, so that listeners are registered. */
  readonly startDelayMs: number
  /** Spaces, Sessions, and residents; derived from `ctx` when omitted. */
  readonly directory?: Directory
}

/** The event part with its settings hook. */
export interface EventHubControl extends EventHub {
  /** Apply a changed interval to the schedule. */
  refresh(): void
}

/**
 * Describe a change for the resident agents that may receive it.
 * @param event - the change.
 * @param targets - explicit recipient residents permitted to use the connection.
 * @returns the duty event; admission treats the `connector` kind as untrusted.
 */
export function dutyEvent(event: IntegrationEvent, targets?: readonly ResidentId[]): TriggerEvent {
  const id = `integration:${event.connection}:${event.id}`
  return {
    id: brandString<TriggerEvent['id']>(id),
    kind: 'connector',
    origin: { source: 'integrations', ref: event.connection },
    trust: 'untrusted',
    dedupeKey: id,
    occurredAt: new Date(event.at),
    payload: [{
      type: 'text',
      text: JSON.stringify({
        app: event.app, connection: event.connection, trigger: event.trigger, subject: event.subject, title: event.title,
        ...event.url === undefined ? {} : { url: event.url },
        ...event.actor === undefined ? {} : { actor: event.actor },
        data: event.data,
      }),
    }],
    ...(targets === undefined ? {} : { targets }),
    topicHint: `${event.app}:${event.subject}`,
  }
}

type AcceptOutcome = 'accepted' | 'duplicate' | 'ignored' | 'full'

/**
 * Build the event part.
 * @param deps - service, limits, and Host facilities.
 * @returns the hub. Call `close` before the store closes.
 */
export function createEventHub(deps: EventHubDeps): EventHubControl {
  const { ctx, clock, store } = deps
  const directory = deps.directory ?? hostDirectory(ctx)
  const maxEventsPerDelivery = deps.maxEventsPerDelivery ?? DEFAULT_MAX_EVENTS_PER_DELIVERY
  const now = (): number => clock.now().getTime()
  const listeners = new Set<(event: IntegrationEvent) => Promise<void>>()
  const holders = new Map<ConnectionId, number>()
  const polls = new Map<ConnectionId, { readonly controller: AbortController; readonly done: Promise<void> }>()
  type Observer = {
    readonly app: AppDefinition
    readonly account: string
    readonly method: string
    stop?: (() => void) | undefined
    changed: boolean
  }
  const observers = new Map<ConnectionId, Observer>()
  const pauses = new Map<ConnectionId, { readonly failures: number; readonly until: number }>()
  const lanes = new Map<ConnectionId, Promise<void>>()
  const retries = new Map<ConnectionId, TimerHandle>()
  const inflight = new Set<Promise<unknown>>()
  /** Listeners that already took a pending change, and the earliest time of its next offer. */
  const offers = new Map<string, { readonly taken: Set<unknown>; notBefore: number }>()
  const duty = Symbol('duty')
  let registration: RecurringDispatchRegistration | undefined
  let ready = false
  let closed = false
  let prunedAt = 0

  const report = (message: string, error?: unknown): void => {
    ctx.logger.error(message, ...error === undefined ? [] : [error])
  }

  const track = (work: Promise<unknown>, message: string): void => {
    const guarded = work.catch((error: unknown) => { report(message, error) })
    inflight.add(guarded)
    void guarded.finally(() => { inflight.delete(guarded) })
  }

  const inActiveScope = (row: ConnectionRow): boolean =>
    inActivePrincipalScope(row, deps.vault.scope?.() ?? null, directory)

  async function secretsFor(row: ConnectionRow, app: AppDefinition | undefined, knownRecord?: VaultRecord): Promise<readonly string[]> {
    let record = knownRecord
    if (record === undefined) {
      try {
        record = await deps.vault.read(row.id)
      } catch (error: unknown) {
        void error
        return []
      }
    }
    return recordSecrets(app, row.method, record)
  }

  const pollable = (id: ConnectionId): { row: ConnectionRow; app: AppDefinition } | undefined => {
    const row = store.connections.get(id)
    const app = row === undefined ? undefined : deps.app(row.app)
    return row === undefined || app?.events?.poll === undefined ? undefined : { row, app }
  }

  const rules = (): readonly RecurringDispatchRule[] => [...holders.keys()]
    .filter(id => pollable(id) !== undefined)
    .map(id => ({
      id: brandString<RecurringDispatchRule['id']>(id),
      timing: { kind: 'every', everySeconds: Math.max(1, Math.trunc(deps.pollSeconds())) },
      jitterMinutes: 0,
    }))

  const refreshObservers = (): void => {
    for (const id of new Set([...observers.keys(), ...holders.keys()])) {
      const previous = observers.get(id)
      const target = !closed && holders.has(id) ? pollable(id) : undefined
      const active = target && target.row.status !== 'signed-out' && inActiveScope(target.row) ? target : undefined
      if (previous) {
        if (active?.app === previous.app && active.row.account === previous.account && active.row.method === previous.method) continue
        observers.delete(id)
        try {
          previous.stop?.()
        } catch (error: unknown) {
          report(`integrations: could not release change hints for ${id}`, error)
        }
      }
      const observe = active?.app.events?.observe
      if (!active || !observe) continue
      const { account, method } = active.row
      const entry: Observer = { app: active.app, account, method, changed: false }
      observers.set(id, entry)
      try {
        entry.stop = observe({ account, method }, () => {
          if (observers.get(id) !== entry || !holders.has(id) || closed) return
          if (polls.has(id)) entry.changed = true
          else poll(id)
        })
      } catch (error: unknown) {
        void error
        ctx.logger.warn(`integrations: local hints for ${id} are unavailable, keeping scheduled reads`)
      }
      poll(id)
    }
  }

  const refresh = (): void => {
    refreshObservers()
    if (registration !== undefined && !closed) track(registration.refresh(), 'integrations: the change schedule could not be updated')
  }

  /** Remove settled delivery tombstones older than `deliveryDays`; younger tombstones stay to prevent replay. */
  async function prune(force = false): Promise<void> {
    if (!force && now() - prunedAt < PRUNE_EVERY_MS) return
    prunedAt = now()
    const horizon = now() - deps.deliveryDays * DAY_MS
    const expired = store.deliveries.all()
      .filter(row => row.status !== 'pending' && row.at < horizon)
      .map(row => row.id)
    if (expired.length > 0) await store.deliveries.drop(expired)
  }

  function activeCountForConnection(connectionId: ConnectionId): number {
    const horizon = now() - deps.deliveryDays * DAY_MS
    return store.deliveries.all()
      .filter(row => row.connection === connectionId && (row.status === 'pending' || row.at >= horizon))
      .length
  }

  /** Store one scrubbed change; known or expired changes are dropped, and per-connection floods never evict fresh tombstones. */
  async function accept(row: ConnectionRow, app: AppDefinition, change: AppEvent, secrets: readonly string[]): Promise<AcceptOutcome> {
    if (change.id === '' || change.id.length > MAX_EVENT_ID_CHARS || change.at < now() - deps.deliveryDays * DAY_MS) {
      return 'ignored'
    }
    if (!eventInScope(app, change, (store.connections.get(row.id) ?? row).scope)) return 'ignored'
    const deliveryId = `${row.id}/${change.id}`
    if (store.deliveries.get(deliveryId) !== undefined) return 'duplicate'
    if (activeCountForConnection(row.id) >= deps.maxDeliveries) {
      await prune(true)
      if (activeCountForConnection(row.id) >= deps.maxDeliveries) return 'full'
    }
    const scrubbed = scrubAppEvent(change, secrets)
    const claimed = await store.deliveries.claim({
      id: deliveryId,
      connection: row.id,
      event: { ...scrubbed, app: app.id, connection: row.id, spaceId: row.spaceId },
      status: 'pending',
      attempts: 0,
      at: now(),
    })
    return claimed ? 'accepted' : 'duplicate'
  }

  function dutyTargetsFor(connRow: ConnectionRow): readonly ResidentId[] {
    const registry = ctx.get('residents')
    if (registry === undefined || typeof registry.list !== 'function') return []
    const out: ResidentId[] = []
    for (const resident of registry.list()) {
      if (resident.state === 'archived') continue
      if (directory.residentSpace(resident.id) !== connRow.spaceId) continue
      const chosen = store.selections.get(`agent/${resident.id}`)?.connections
      if (chosen !== undefined && !chosen.includes(connRow.id)) continue
      if (connRow.access === 'member') {
        const principal = principalOf(directory, { kind: 'agent', id: resident.id, spaceId: connRow.spaceId })
        if (principal === undefined || !mayUse(connRow, principal)) continue
      }
      out.push(resident.id)
    }
    return out
  }

  async function offer(row: DeliveryRow, rawEvent: IntegrationEvent): Promise<void> {
    const connRow = store.connections.get(rawEvent.connection)
    const secrets = connRow === undefined ? [] : await secretsFor(connRow, deps.app(connRow.app))
    const event = scrubAppEvent(rawEvent, secrets)
    const state = offers.get(row.id) ?? { taken: new Set<unknown>(), notBefore: 0 }
    offers.set(row.id, state)
    const targets: [unknown, () => Promise<unknown>][] = [...listeners].map(listener => [listener, () => listener(event)])
    const duties = ctx.get('duties')
    // A change that Orsus made itself would wake an agent for its own work; account comparison ignores case.
    const selfActor = connRow !== undefined && connRow.account !== '' && event.actor !== undefined
      && event.actor.toLowerCase() === connRow.account.toLowerCase()
    const dutyTargets = connRow === undefined || selfActor ? [] : dutyTargetsFor(connRow)
    if (duties !== undefined && dutyTargets.length > 0) {
      targets.push([duty, () => duties.deliver(dutyEvent(event, dutyTargets))])
    }
    const failures: unknown[] = []
    for (const [key, deliver] of targets) {
      if (state.taken.has(key)) continue
      try {
        await deliver()
        state.taken.add(key)
      } catch (error: unknown) {
        failures.push(error)
      }
    }
    // The connection may have been removed while a listener ran.
    if (store.deliveries.get(row.id) === undefined) return
    const { event: _dropped, ...kept } = row
    if (failures.length === 0) {
      offers.delete(row.id)
      await store.deliveries.put({ ...kept, status: 'done' })
      return
    }
    const attempts = row.attempts + 1
    if (attempts >= deps.maxAttempts) {
      offers.delete(row.id)
      report(`integrations: change ${row.id} failed after ${String(attempts)} attempts and is not offered again`, failures[0])
      await store.deliveries.put({ ...row, event, status: 'failed', attempts })
      return
    }
    state.notBefore = now() + Math.min(deps.maxBackoffSeconds, deps.retrySeconds * 2 ** (attempts - 1)) * 1000
    ctx.logger.warn(`integrations: change ${row.id} was not accepted and is offered again`)
    await store.deliveries.put({ ...row, event, attempts })
  }

  const pending = (id: ConnectionId): DeliveryRow[] => store.deliveries.all()
    .filter(row => row.connection === id && row.status === 'pending')
    .toSorted((a, b) => a.at - b.at || (a.event?.at ?? 0) - (b.event?.at ?? 0))

  async function offerPending(id: ConnectionId): Promise<void> {
    for (const row of pending(id)) {
      if (closed) return
      const current = store.deliveries.get(row.id)
      if (current?.event === undefined || current.status !== 'pending') continue
      if ((offers.get(row.id)?.notBefore ?? 0) > now()) continue
      await offer(current, current.event)
    }
    const next = Math.min(...pending(id).map(row => offers.get(row.id)?.notBefore ?? Number.POSITIVE_INFINITY))
    const timer = retries.get(id)
    if (timer !== undefined) clock.clearTimeout(timer)
    retries.delete(id)
    if (!closed && Number.isFinite(next)) {
      retries.set(id, clock.setTimeout(() => { retries.delete(id); drain(id) }, Math.max(0, next - now())))
    }
    await prune()
  }

  /** Offer the stored changes of one connection, one after another. */
  function drain(id: ConnectionId): void {
    if (!ready || closed) return
    const lane = (lanes.get(id) ?? Promise.resolve()).then(() => offerPending(id))
      .catch((error: unknown) => { report(`integrations: changes of ${id} could not be handed on`, error) })
    lanes.set(id, lane)
    inflight.add(lane)
    void lane.finally(() => {
      inflight.delete(lane)
      if (lanes.get(id) === lane) lanes.delete(id)
    })
  }

  const drainAll = (): void => {
    for (const id of new Set(store.deliveries.all().filter(row => row.status === 'pending').map(row => row.connection))) drain(id)
  }

  async function ask(id: ConnectionId, signal: AbortSignal): Promise<void> {
    const target = pollable(id)
    // A signed-out connection or a connection belonging to another Orsus account is skipped without altering its state.
    if (target === undefined || target.row.status === 'signed-out' || !inActiveScope(target.row)) return
    const { row, app } = target
    const saved = store.cursors.get(id)?.cursor
    let answer: { readonly events: readonly AppEvent[]; readonly cursor: string }
    try {
      const source = app.events?.poll
      if (source === undefined) return
      answer = await source(await deps.context(row, signal), saved)
    } catch (error: unknown) {
      if (signal.aborted) return
      const failure = error instanceof IntegrationError ? error : undefined
      if (failure?.code === 'INTEGRATION_NOT_ALLOWED' || !inActiveScope(row)) return
      const problem: IntegrationProblem = failure?.problem ?? 'bad-answer'
      const failures = (pauses.get(id)?.failures ?? 0) + 1
      const backoff = Math.min(deps.maxBackoffSeconds, Math.max(1, deps.pollSeconds()) * 2 ** failures) * 1000
      // A server that names a longer pause is obeyed beyond the cap.
      pauses.set(id, { failures, until: now() + Math.max(backoff, failure?.retryAfterMs ?? 0) })
      const statusText = failure?.status === undefined ? '' : `, status ${String(failure.status)}`
      ctx.logger.warn(`integrations: asking ${id} for changes failed (${problem}${statusText})`)
      await deps.settle(id, problem)
      return
    }
    const current = store.connections.get(id)
    if (signal.aborted || !current || !inActiveScope(current) || !inActiveScope(row)) return
    if (app.events?.observe && (!holders.has(id) || current.account !== row.account || current.method !== row.method)) return
    const secrets = await secretsFor(row, app)
    // The first answer only marks the position. The position moves after all its changes are stored; the app bounds
    // how many one answer holds, and stored ones are dropped when they are asked for again.
    let full = false
    if (saved !== undefined) {
      for (const change of answer.events) {
        full = await accept(row, app, change, secrets) === 'full'
        if (full) break
      }
    }
    if (full) ctx.logger.warn(`integrations: ${id} has no room for more changes; they are asked for again`)
    else await store.cursors.put({ connection: id, cursor: scrubText(answer.cursor, secrets), at: now() })
    pauses.delete(id)
    await deps.settle(id, undefined)
    drain(id)
  }

  /** Ask one connection unless a question is open or a pause runs. */
  function poll(id: ConnectionId): void {
    if (closed || polls.has(id) || (pauses.get(id)?.until ?? 0) > now()) return
    const controller = new AbortController()
    const done = ask(id, controller.signal)
      .catch((error: unknown) => { report(`integrations: changes of ${id} could not be stored`, error) })
    polls.set(id, { controller, done })
    inflight.add(done)
    void done.finally(() => {
      inflight.delete(done)
      if (polls.get(id)?.done !== done) return
      polls.delete(id)
      const current = observers.get(id)
      if (current?.changed && holders.has(id)) {
        current.changed = false
        poll(id)
      }
    })
  }

  ctx.inject(['scheduleDispatch'], (scheduled) => {
    scheduled.effect(() => {
      const owned = scheduled.scheduleDispatch.register({
        owner: brandString<Parameters<typeof scheduled.scheduleDispatch.register>[0]['owner']>('integrations'),
        rules,
        dispatch: (occurrence) => {
          poll(brandString<ConnectionId>(occurrence.ruleId))
          return Promise.resolve()
        },
      })
      registration = owned
      refresh()
      return async () => {
        registration = undefined
        await owned.dispose()
      }
    }, 'integrations: change schedule')
  })

  let starting: TimerHandle | undefined = clock.setTimeout(() => {
    starting = undefined
    ready = true
    drainAll()
  }, deps.startDelayMs)

  return {
    refresh,
    onEvent(listener) {
      listeners.add(listener)
      drainAll()
      return () => { listeners.delete(listener) }
    },
    watch(id) {
      const count = holders.get(id) ?? 0
      holders.set(id, count + 1)
      if (count === 0) {
        refresh()
        poll(id)
      }
      let held = true
      return () => {
        if (!held) return
        held = false
        const left = (holders.get(id) ?? 1) - 1
        if (left > 0) holders.set(id, left)
        else {
          holders.delete(id)
          refresh()
        }
      }
    },
    watched: id => holders.has(id),
    async deliver(id, delivery) {
      if (closed) return 503
      const row = store.connections.get(id)
      const app = row === undefined ? undefined : deps.app(row.app)
      const webhook = app?.events?.webhook
      if (row === undefined || app === undefined || webhook === undefined || !inActiveScope(row)) return 404
      if (delivery.body.byteLength > deps.maxDeliveryBytes) return 400
      let record: VaultRecord | undefined
      try {
        record = await deps.vault.read(row.id)
      } catch (error: unknown) {
        void error
        report(`integrations: the delivery secret of ${id} could not be read`)
        return 503
      }
      const secret = record?.webhookSecret
      if (secret === undefined || secret === '') return 401
      try {
        if (!webhook.verify(delivery, secret)) return 401
      } catch (error: unknown) {
        void error
        ctx.logger.warn(`integrations: a delivery to ${id} has an unreadable signature`)
        return 401
      }
      let changes: readonly AppEvent[]
      try {
        changes = webhook.read(delivery)
      } catch (error: unknown) {
        void error
        ctx.logger.warn(`integrations: a delivery to ${id} could not be read`)
        return 400
      }
      if (changes.length > maxEventsPerDelivery) return 400
      const secrets = recordSecrets(app, row.method, record)
      let progressed = 0
      let fullCount = 0
      try {
        for (const change of changes) {
          const outcome = await accept(row, app, change, secrets)
          if (outcome === 'full') fullCount += 1
          else progressed += 1
        }
      } catch (error: unknown) {
        void error
        report(`integrations: a delivery to ${id} could not be stored`)
        return 503
      }
      if (fullCount > 0 && progressed === 0) return 503
      drain(row.id)
      return 202
    },
    async forget(id) {
      holders.delete(id)
      pauses.delete(id)
      const timer = retries.get(id)
      if (timer !== undefined) clock.clearTimeout(timer)
      retries.delete(id)
      const open = polls.get(id)
      open?.controller.abort()
      refresh()
      await open?.done
      const known = store.deliveries.all().filter(row => row.connection === id).map(row => row.id)
      for (const key of known) offers.delete(key)
      await store.deliveries.drop(known)
      await store.cursors.drop([id])
    },
    async close() {
      closed = true
      refreshObservers()
      if (starting !== undefined) clock.clearTimeout(starting)
      for (const timer of retries.values()) clock.clearTimeout(timer)
      retries.clear()
      for (const open of polls.values()) open.controller.abort()
      await registration?.dispose()
      registration = undefined
      while (inflight.size > 0) await Promise.allSettled([...inflight])
    },
  }
}

/** Headers of a request with lower-case names, repeated values joined. */
function headersOf(headers: IncomingMessage['headers']): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined) out[name] = Array.isArray(value) ? value.join(', ') : value
  }
  return out
}

/** Read a body up to the limit; `undefined` when it is larger. */
async function readLimited(chunks: AsyncIterable<Uint8Array>, limit: number): Promise<Uint8Array | undefined> {
  const parts: Uint8Array[] = []
  let size = 0
  for await (const chunk of chunks) {
    size += chunk.byteLength
    if (size > limit) return undefined
    parts.push(chunk)
  }
  return Buffer.concat(parts, size)
}

/** The connection id of a delivery address, or `undefined` for another path. */
function connectionOf(pathname: string): string | undefined {
  if (!pathname.startsWith(`${DELIVERY_PATH}/`)) return undefined
  const id = pathname.slice(DELIVERY_PATH.length + 1)
  return /^[A-Za-z0-9._:-]{1,200}$/u.test(id) ? id : undefined
}

/**
 * Answer one delivery for a Fetch-style server.
 * @param hub - event part.
 * @param request - the request.
 * @param maxBytes - largest accepted body.
 * @returns the answer, without a body.
 */
export async function deliveryFetch(hub: Pick<EventHub, 'deliver'>, request: Request, maxBytes: number): Promise<Response> {
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } })
  const id = connectionOf(new URL(request.url).pathname)
  if (id === undefined) return new Response(null, { status: 404 })
  const body = await readLimited(request.body ?? (async function* () {})(), maxBytes)
  if (body === undefined) return new Response(null, { status: 413 })
  return new Response(null, { status: await hub.deliver(id, { headers: Object.fromEntries(request.headers), body }) })
}

/**
 * Mount `POST /api/integrations/events/<connection>` while the Host has a web server. The route is outside the
 * Connection channel's sign-in: a server of an app has no session, and the signature admits its delivery.
 * @param ctx - owner of the route.
 * @param hub - event part.
 * @param maxBytes - largest accepted body.
 */
export function mountDeliveryRoute(ctx: Context, hub: Pick<EventHub, 'deliver'>, maxBytes: number): void {
  ctx.inject(['webServer'], (web) => {
    web.effect(() => web.webServer.register({
      kind: 'prefix',
      path: DELIVERY_PATH,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        const answer = (status: number, headers: Record<string, string> = {}): void => {
          res.writeHead(status, headers)
          res.end()
        }
        if (req.method !== 'POST') { answer(405, { allow: 'POST' }); return }
        const id = connectionOf(new URL(req.url ?? '/', 'http://orsus.invalid').pathname)
        if (id === undefined) { answer(404); return }
        const body = await readLimited(req, maxBytes)
        // The rest of an oversized body is not read.
        if (body === undefined) { answer(413, { connection: 'close' }); return }
        answer(await hub.deliver(id, { headers: headersOf(req.headers), body }))
      },
    }), 'integrations: delivery route')
  })
}
