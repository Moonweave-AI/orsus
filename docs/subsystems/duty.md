# Duty admission

English | [中文](duty.zh.md)

The duty subsystem decides whether an event wakes a resident agent. `ctx.duties` accepts `TriggerEvent`s from registered `TriggerSource`s or direct callers, runs each through a six-stage admission pipeline, and records its decision in `duty_ledger` before returning it. The [resident Agent Note](../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.md) records the design, and the [package contract](../../packages/experimental/duty/README.md) records configuration and limits. The duties come from the [resident](resident.md) charter, and activation opens a resident work thread.

## Events and sources

`TriggerEventId` is a string [brand](core.md#branded-ids). A `TriggerEvent` carries a `kind`, the producing `origin` (`source` and optional `ref`), a `trust` level (`verified`, `internal`, or `untrusted`) that admission reassigns by source kind, a `dedupeKey`, the `occurredAt` instant, and a `payload` of content blocks. Optional `targets` name the residents to evaluate, and `topicHint` feeds the thread topic key. Intake validates `trust`.

A `TriggerSource` has a `kind`, a `describe()` text, and `start(emit)`, which returns the function that stops it. `registerSource` starts the source at once, forwards every emitted event to `deliver` without waiting for the decision, and returns a disposer. The registration is also a Cordis effect, so disposing the plugin stops the source. Registering the same source object twice throws `DutyError` with code `DUTY_SOURCE_EXISTS`.

<a id="trigger-source-adapters"></a>

## Trigger source adapters

Six adapters in `packages/experimental/duty/src/sources` produce events: heartbeat, schedule, webhook, space-event, feed, and page. The Host composes the adapters; none reads duty configuration on its own.

| Adapter | Entry point | Trust | Emits |
|---|---|---|---|
| `webhook` | `createDutyWebhookRule(duties, { id, kind, source, maxEventBytes })` | `untrusted` | One untargeted event per authenticated delivery of the named adapter instance. The event is first normalized to a CloudEvents envelope (see “CloudEvents normalization” below); its `data` over `maxEventBytes` UTF-8 bytes throws `DutyWebhookEventTooLargeError` and never reaches admission. An optional `subject(event)` names what the delivery is about and defaults to the delivery id. |
| `space-event` | `createDutySpaceEventSource(host, { clock, reasons, residentFor })` | `internal` | An untargeted event per configured `space/changed` reason (only values of the exported `SPACE_CHANGE_REASONS`; others fail at construction), and an event targeted at the mentioned resident per `space/comment-mentioned`. |
| `schedule` | `registerDutySchedules(duties, host, { owner, entries, onError, flush })` | `internal` | One event per occurrence of a duty `schedule` trigger (`cron` with `timeZone`, or `everyMinutes`, plus `jitterMinutes`), targeted at the owning resident with `origin.ref` set to the trigger's rule key so routing activates only that duty. The Host `ScheduleDispatchService` stores the timing durably, delivers only the latest missed occurrence per trigger after a restart, fixes jitter per trigger and nominal occurrence, and redelivers an unacknowledged occurrence. `dedupeKey` is `[resident, duty, index, scheduledAt]`. A delivery that throws goes to `onError` and is rethrown, so the provider logs it and keeps the occurrence pending. An invalid trigger config throws `DutyScheduleTriggerError` from `refresh()`. Quiet-hours deferral returns a durable `retryAt` to Host without creating a Duty timer; Host retains the same nominal occurrence across restarts. Only activated, coalesced, and terminal dropped outcomes settle it. The adapter retains each admitted decision until `flush(sessionId, eventId, signal)` succeeds, so a failed flush retries persistence without reapplying dedupe, cooldown, or daily caps. The plugin calls `sessions.flush(session)` immediately after admission; false or rejection leaves the occurrence pending. Dispatch waits for admission, flush, and error reporting are abortable when the registration unloads. Host pins the nominal occurrence durably before delivery, so restart redelivers it even if newer occurrences are due. A crash before cursor persistence can repeat the trigger. Settlement does not wait for the agent loop to log the queued message. |
| `heartbeat` | `createDutyHeartbeatSource({ clock, residents, providers, ledger, minutes, jitterMinutes, random, onError, cadence, gate, compose, topicHint })` | `internal` | One event per resident every `minutes` ± `jitterMinutes` (defaults 30 and 5) when the agenda from the code-side providers is non-empty. The optional `cadence(resident)` sets each resident's own interval (`undefined` ends that resident's chain), `gate(resident, now)` can skip a beat before the agenda is collected and name a retry delay, `compose(resident, agenda, now)` builds the event payload, and `topicHint` is copied to the event. The [heartbeat](heartbeat.md) plugin supplies these hooks. |
| `feed` | `createDutyFeedSource({ config, clock, reader, embed, residents, onError })` with `resolveFeedSourceConfig` | `untrusted` | One event, targeted at the consuming resident, per cluster of feed items about one event. Each subscription is assigned to a resident in configuration; before every poll the source checks that the resident is active and that `reader.owns` confirms the owner holds the subscription, and refuses otherwise with `DUTY_FEED_OWNERSHIP`. New items inside `windowSeconds` are embedded by the injected `embed` function. An item joins an open cluster of the same resident when its cosine similarity to a member is at least `similarity`, its publication time is within `windowSeconds` of that member, and they share at least `minSharedSignals` entities or links; otherwise it opens a cluster. One `feed` event per cluster is admitted `settleSeconds` after the cluster opened and cites every joined source in `data.sources`; an item that joins later is kept without a new event, and the cluster closes after `windowSeconds`. Tunables are validated in `resolveFeedSourceConfig`, which fills defaults (300, 0.8, 21600, 600, 1, 100, 200, 20, 262144) and throws `TypeError` for bad settings. State is in memory. |
| `page` | `createDutyPageWatchSource({ config, clock, fetchPage, residents, onError })` with `resolvePageWatchConfig` | `untrusted` | One event, targeted at the owning resident, per observed change of a watched `http` or `https` page. `fetchPage(resident, url, signal)` must run inside the resident's life environment, never on the Host; every fetch has a configured timeout. The first fetch records a baseline. Later fetches compare normalized text lines (HTML tags, scripts and `ignorePatterns` matches removed) and admit an event whose `data` carries up to `maxChangedLines` added and removed lines. A failed or oversized response goes to `onError` and keeps the last content. |

Every `space/changed` event gets its own `dedupeKey`, so two changes of one page are never collapsed by admission. `space/changed` names no actor, so a resident's own writes can re-trigger a duty that subscribes to the reason they cause; admission cooldown and daily caps are the only limit. Webhook invocations run independently, so a delivery waiting for triage does not block others. Agenda text from heartbeat providers can come from user-written records and is untrusted. An empty heartbeat agenda calls `ledger.recordNoop`, which writes `dropped/triage-noop` without admission or a model call. A provider or ledger failure goes to `onError`, skips that beat, and the next beat is still scheduled; an `onError` throw is swallowed. A stopped and restarted source, or a `sync()` during an in-flight beat, still runs one chain per resident. `sync()` adds heartbeats for residents created after `start`. The [trigger source cookbook](../cookbook/writing-a-trigger-source.md) shows how to add a source.

### CloudEvents normalization

**CloudEvents.** `createCloudEventParser({ maxDataBytes })` normalizes webhook deliveries, channel messages, connector pushes, feed items, and page changes into one CloudEvents 1.0 envelope and the `untrusted` `TriggerEvent` that carries it. Its `webhook`, `channel`, `connector`, `feed`, and `page` methods are the entry points that source adapters call; `parse(raw, binding)` validates a received envelope. The envelope has `source` (`orsus:<kind>/<instance>`), `type`, `subject`, `time` (UTC RFC 3339), `data`, a `trust` label, and two extensions: `dedupkey`, the JSON of `[type, source, id]`, and `clusterkey`, a hash of the canonical `subject` (URL fragments, tracking parameters, and parameter order are removed) that groups events about one thing across sources. The trigger event's `dedupeKey` is the `dedupkey`, and its payload is the serialized envelope. The `trust` label comes from the source kind and a claim in a received envelope can only lower it; claimed `dedupkey` and `clusterkey` are recomputed. A malformed envelope, an extension name that is not lowercase alphanumeric, `data_base64`, a non-JSON `data`, a source other than the bound instance, or `data` over `maxDataBytes` throws `CloudEventError` with a stable `code`; its message names attributes and never producer values.

## Admission pipeline

`DutyDeliveryOptions` accepts `{ deferredRedelivery: 'caller' }`: no Duty timer is registered for a deferral, and the caller owns retry and restart recovery. Without options, Duty retries at quiet-hours end.

`deliver(event)` runs the stages in order and stops at the first drop or deferral. It collects `StageRecord` outcomes (`pass`, `skip`, `drop`, `defer`, or `coalesce`) by stage name (`normalize`, `route`, `rule-filter`, `triage`, `admission`, `execute`) and writes them with the decision.

1. **normalize.** An event without an id, kind, origin source, valid trust level, string `dedupeKey`, valid `occurredAt` date, or array payload is dropped with `invalid-event`.
2. **route.** With non-empty `targets`, only those residents are considered; otherwise every non-archived resident is. A duty is a candidate when one of its trigger specs has `kind` equal to the event kind and every `source`, `ref`, and `topicHint` key in the spec's `config` equals the event's origin source, origin ref, and topic hint. Other `config` keys are ignored. No candidate drops the event with `no-route`. The pipeline evaluates only the first candidate; later candidates get no stage records and no ledger entry. `targetDutyId` requires exactly one explicit resident in `targets` and restricts admission to that duty. A missing or nonmatching duty returns `no-route`; there is no fallback to another duty.
3. **rule-filter.** For the (resident, duty) pair, in order: the same `dedupeKey` admitted within the duty's `cooldownMs` drops with `duplicate`; any admission within `cooldownMs` drops with `cooldown`; an instant inside a charter quiet-hours window defers; `maxActivationsPerDay` and the configured `globalDailyActivationCap` drop with `daily-cap`. A zero limit disables that check. Days are UTC dates.
4. **triage.** Without a handler registered through `setTriageHandler` the stage is `skip`. Otherwise the handler receives one `TriageCandidate`, and the service reads the first returned `TriageDecision`. `act: false`, or a handler that throws, drops with `triage-noop`. A returned `topicKey` replaces the duty's template key. A `heartbeat` event is never sent to the handler: its producer already decided the agenda, so the stage is `skip` with the detail `The producer built the agenda in code`.
5. **admission.** In order: a stored pause for `'all'` or for the resident drops with `paused`; a charter `budget.dailyTokenLimit` already used up drops with `token-cap`; as many open work threads as `maxConcurrentThreads` drops with `concurrency-limit`. Token use comes from the [recorded turn usage](../../packages/experimental/duty/README.md#usage-recording).
6. **execute.** The topic key is the triage key or the duty's `topicKey.template` with `{dutyId}`, `{kind}`, `{topicHint}`, and `{dedupeKey}` substituted. Registered `beforeDelivery` hooks run after the admission check and before `openThread`, one delivery at a time for the same resident and duty. After the hooks return, the service checks pause, token budget, concurrency, quiet hours, dedupe, cooldown, activation caps, and that the resident and duty still exist. A charter revision change by itself does not drop the trigger. A hook may set `trigger.experiment`; the queued message source keeps that identity. A failed recheck drops or defers the event, writes that decision, and does not open a thread. The service runs the same checks once more after `openThread` and memory recall, immediately before `followup`; a trigger that fails them is dropped or deferred, written to the ledger, and not queued. A hook rejection drops the event with `admission-hook`, writes that drop, and does not open a thread. `openThread` opens or resumes the thread. When that Agent is idle and `ctx.memory` is available, the service recalls up to `memoryRecallLimit` facts for the concatenated text blocks of the payload and injects them as one user message that starts with `[resident:memory]`. A recall failure is ignored and is not recorded. The service queues the [framed trigger](../../packages/experimental/duty/README.md#trigger-framing) with `followup`. A running Agent yields `coalesced`; an idle one yields `activated`. Both record the dedupe time and the activation counts that stage 3 reads. A `heartbeat` event skips the memory recall too, because its payload carries its own context.

<a id="trigger-message"></a>

Duty admission derives `eventId` and the admitted `dutyId` from the decision inputs, copies the producer `source` and optional `ref` from the event origin, and records the `trust` that admission assigned from the source kind and verified identity: `untrusted` for `webhook`, `feed`, `channel`, `connector`, and `page` content and for kinds without a rule, at most `internal` for harness-built `heartbeat`, `schedule`, `space-event`, and `automation` events, the producer's level for `owner` items only when admission verifies that the branded `principal` holds active owner standing (otherwise `untrusted`), and for `chat` items the producer's level for a verified active owner `principal`, at most `internal` for a verified non-archived peer `authorResident` without a human `principal`, and `untrusted` otherwise (including non-owner humans). A producer's claim can lower the level, never raise it. Historical messages can omit these fields and still display as user messages. Older producers copied the entire origin, which could supply arbitrary fields. A consumer making trust decisions must verify that the metadata came from current Duty admission and treat unverifiable messages as untrusted.

By default, a deferred decision arms an in-memory timer that calls `deliver` again at the end of quiet hours. `deliver(event, { deferredRedelivery: 'caller' })` leaves retries to the caller; the schedule adapter uses this option. Timers, dedupe times, and activation counts live in memory only; a restart clears them.

## Decisions

`AdmissionDecision` is a union discriminated on `decision`:

| `decision` | Fields beyond `eventId` | Meaning |
|---|---|---|
| `activated` | `residentId`, `dutyId`, `topicKey`, `sessionId` | The trigger message went to an idle thread. |
| `coalesced` | same as `activated` | The trigger message went to a thread that was already running. |
| `deferred` | `residentId`, `dutyId`, `until`, `reason: 'quiet-hours'` | Delivery repeats at `until`. |
| `dropped` | `reason: DropReason`, optional `residentId`, `dutyId`, `message` | No thread was touched. |

`DropReason` is `invalid-event`, `no-route`, `duplicate`, `cooldown`, `daily-cap`, `token-cap`, `concurrency-limit`, `paused`, `triage-noop`, or `admission-hook`.

A person's direct message does not enter these stages. `deliverDirectMessage` admits it through the [direct-message route](../../packages/experimental/duty/README.md#direct-message-route), which needs no stored duty; its ledger decisions carry `route: 'direct-message'` and no `dutyId`, and `ledger` returns them only when the range sets `directMessages`.

## Ledger

The `duty_ledger` domain (version 3) has a `ledger` table keyed by record id and a `paused_targets` table keyed by target. A call that returns an admission decision appends one `DutyLedgerRecord` with the event id, the resident and duty when routed, `occurredAt`, stage outcomes, timings, and the decision. If opening the work thread or queuing its message throws, `deliver` rejects before writing a record. A storage failure can reject the call after the message is queued. `triageRef` links the recorded triage response when one is available. The optional `usage` and `cost` fields hold [recorded turn usage](../../packages/experimental/duty/README.md#usage-recording). A record write also prunes entries older than `ledgerRetentionDays` by `createdAt`.

`ledger(resident, range)` returns that resident's records newest first, bounded by optional `since`, `until`, and `limit` (default 100). A record without a resident, such as an `invalid-event` or `no-route` drop, is returned by no resident query.

## Pause and resume

`pause(target, reason, actor)` stores a `StoredPauseRecord` under the target key, and `resume(target, actor)` deletes it. A `PauseTarget` is `'all'`, a `ResidentId`, `{ kind: 'resident', id }`, or `{ kind: 'circle', id }`. `isPaused(resident)` is true when `'all'` or that resident has a record. Circle records are stored but never consulted. The `actor` is a `MemberRef`, defined by the [resident](resident.md) types; `pause` stores it and `resume` ignores it.

## Failures

`DutyError` carries a `code` and the optional `resident`, `duty`, and `event` it concerns. The codes are `DUTY_INVALID_EVENT`, `DUTY_NOT_FOUND`, `DUTY_RESIDENT_NOT_FOUND`, `DUTY_STORE_INVALID`, and `DUTY_SOURCE_EXISTS`; only `DUTY_SOURCE_EXISTS` is raised by the service today.

## Interruption score and briefs

The interruption check, in the `interruption-*` modules of the [duty package](../../packages/experimental/duty/README.md), sits between a resident and the [human inbox](approval.md). It is exported as a library; the Host constructs it and binds its `post` callback to the inbox. For each recipient of a non-exempt item it computes `value * urgency * confidence - cost`, where the resident declares the three factors in `[0, 1]` and the cost is `offHoursCost` outside the human's working hours plus `sentCost` for each item already sent to that human on their local day. A score at or above the human's threshold posts the item at once; otherwise the item is stored in the `digest_buffer` table of the `duty_interruption` domain.

Only an item from a human, or an `approval`, is an immediate exception, and those need no signal. A resident item labeled `brief` is not an exception: it requires the three factors, including during the digest-only window. A resident created fewer than `digestOnlyDays` ago sends no other item immediately, so a new identity's own items wait for the digest during its first two weeks by default. Each human has a stored threshold that starts at `baseThreshold`. `recordFeedback` stores `useful`, `not-useful`, or `too-frequent`. `recordRating` stores a message-feedback `positive` or `negative` rating as `useful` or `not-useful` on an inbox item; message ids are not inbox item ids. Once `feedbackIntervalDays` have passed since the human's last step, the next submission, `learn` call, or brief run moves the threshold by at most `thresholdStep` toward the balance of verdicts, within `thresholdMin` and `thresholdMax`, and deletes the used verdicts. Overlapping steps apply once. Per-human overrides of time zone, brief time, working hours, and costs come from a settings source; without one, the configured defaults apply.

The brief routine is the built-in brief duty: the Host starts one schedule per human, and at that human's `digestTime` it posts one `brief` through its own callback, not through the check, listing the held items by score. It then clears only that human's listed entries and records the day. It posts before it clears, so a failure between the two repeats the brief and never drops an entry. A failure leaves the buffer intact and the next day's brief carries it. A day with no held items posts nothing and still records the day. A later start cancels the previous timers before arming again. The configuration fields and defaults are in the [package reference](../../packages/experimental/duty/README.md#interruption-score-and-briefs). No message-producing tool supplies the three factors yet.

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `triageModel` | required | Low-cost model route; validated at load. No stage reads it. |
| `heartbeatMinutes` | `30` | Validated; no stage reads it. |
| `heartbeatJitterMinutes` | `5` | Validated; no stage reads it. |
| `globalDailyActivationCap` | `400` | Admissions per UTC day across all duties. |
| `digestOnlyDays` | `14` | Days after creation during which a resident sends no immediate item except an approval. The Host passes it through `interruptionConfigForDuty`; no admission stage reads it. |
| `maxConcurrentThreads` | `2` | Open work threads per resident. |
| `ledgerRetentionDays` | `90` | Ledger retention. |
| `memoryRecallLimit` | `10` | Facts recalled on cold activation. |

## Known Limitations and Deferred Work

- **Scheduled trigger loss.** After Session flush succeeds, settlement can advance before the agent loop appends the queued trigger from its in-memory inbox. A crash in this window can lose the trigger; this accepted at-most-once limitation is the same as for Session reminders. Flush acknowledges current Session state, not durable trigger delivery.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxconnectors--connectorservice"></a>

### `ctx.connectors` — `ConnectorService`

The `ctx.connectors` service.

```ts cordis-catalog
/**
 * Register an account. The service starts it and reports a start failure through the logger.
 * @param account - the account.
 * @returns disposer that unregisters and disposes the account.
 * @throws ConnectorError `CONNECTOR_DUPLICATE_ACCOUNT` when the instance exists, `CONNECTOR_CLOSED` after disposal.
 */
register(account: ConnectorAccount): () => void

/**
 * Look up an account.
 * @param instance - instance name.
 * @returns the account, or `undefined`.
 */
get(instance: string): ConnectorAccount | undefined

/**
 * List registered accounts.
 * @returns their instance names and kinds in registration order.
 */
list(): readonly ConnectorAccountStatus[]

/**
 * Wait for every start attempt of registered accounts to settle. A failed attempt is reported and retried by the account.
 * @returns resolution once no registered account is starting.
 */
settled(): Promise<void>

/**
 * Route one push to its account, as the push listener does.
 * @param instance - route segment of the URL.
 * @param request - the push.
 * @returns the account's answer, 404 for an unknown instance.
 */
handlePush(instance: string, request: PushRequest): Promise<PushResponse>
```

Source: [`packages/experimental/connectors/src/types.ts`](../../packages/experimental/connectors/src/types.ts)

<a id="ctxduties--dutyservice"></a>

### `ctx.duties` — `DutyService`

Public service interface provided at `ctx.duties`.

```ts cordis-catalog
/**
 * Register a trigger source as an effect.
 * @param source - source instance to start and observe.
 * @returns unregister disposer that stops the source.
 */
registerSource(source: TriggerSource): () => void

/**
 * Submit an event to the admission pipeline.
 * @param event - incoming trigger event.
 * @param options - caller-owned deferred retries; omit for Duty-owned timers.
 * @returns final admission decision.
 */
deliver(event: TriggerEvent, options?: DutyDeliveryOptions): Promise<AdmissionDecision>

/**
 * Admit and queue a person's direct message to one resident through the built-in route. It runs the
 * duty pipeline's resident, workforce, pause, freeze, work-thread, concurrency and token checks and
 * writes the ledger. It skips triage, duty cooldowns and `beforeDelivery` hooks, which need a duty.
 * Quiet hours defer without a retry. A per-resident daily limit and the deployment daily activation
 * cap apply. The Session's autonomy limits apply to the turn like any other unverified input.
 * @param message - the message and the exact user message to queue.
 * @returns the decision the sender is told.
 */
deliverDirectMessage(message: DirectMessage): Promise<DirectMessageDecision>

/**
 * Read duty ledger records for a resident within a date range.
 * @param resident - resident whose ledger to query.
 * @param range - optional time bounds and result limit.
 * @returns matching ledger records, ordered newest first.
 */
ledger(resident: ResidentId, range?: DutyLedgerRange): Promise<readonly DutyLedgerRecord[]>

/**
 * Read the turn usage recorded on a resident's ledger rows, direct-message rows included, by the time the
 * usage was reported rather than the time of the triggering event.
 * @param resident - resident whose usage to read.
 * @param since - earliest usage time to return.
 * @returns matching turn usage in no particular order.
 */
usageSince(resident: ResidentId, since: Date): Promise<readonly DutyTurnUsage[]>

/**
 * How many automation runs a resident took today (UTC) and the most it takes in a day. `own` marks the limit of
 * the resident's own automation duty. A provider without a daily limit omits the method or returns nothing.
 * @param resident - resident to read.
 * @returns the count and the limit.
 */
automationUseToday?(resident: ResidentId): { readonly used: number; readonly limit: number; readonly own?: true } | undefined

/**
 * Read the work topics of a resident's admissions that reserved an activation and have not yet queued their trigger.
 * @param resident - resident to read.
 * @returns the topic keys, one per in-flight admission, in no particular order.
 */
pendingTopics(resident: ResidentId): readonly TopicKey[]

/**
 * Pause admissions for a target.
 * @param target - resident, circle, or 'all'.
 * @param reason - human-readable pause reason.
 * @param actor - member who commanded the pause.
 */
pause(target: PauseTarget, reason: string, actor: MemberRef): Promise<void>

/**
 * Resume admissions for a paused target.
 * @param target - resident, circle, or 'all'.
 * @param actor - member who commanded the resume.
 */
resume(target: PauseTarget, actor: MemberRef): Promise<void>

/**
 * Check whether admissions are paused for a resident.
 * @param target - resident to check.
 * @returns true if paused individually or via 'all'.
 */
isPaused(target: ResidentId): boolean

/**
 * Configure an optional triage handler (expanded in P2-B2).
 * @param handler - custom triage evaluation function, or undefined for default pass-through.
 */
setTriageHandler(handler?: TriageHandler): void

/**
 * Register a check that can refuse delivery before routing, and refuse one resident before the rule filter.
 * This is not a per-delivery hook. The first denial wins. No registration leaves delivery unchanged.
 * @param check - the check. An empty denial string is still a denial.
 * @returns a disposer that removes this registration.
 * @throws DutyError with `DUTY_CLOSED` when the service has disposed.
 */
registerLifecycleAdmission(check: DutyLifecycleAdmission): () => void

/**
 * Register a hook that runs after admission checks pass and before the trigger is delivered.
 * Hooks for one resident and duty finish one delivery before the next hook starts.
 * After the hooks return, pause, token budget, concurrency, quiet hours, dedupe, cooldown,
 * activation caps, and the presence of the resident and duty are checked again.
 * A charter revision change by itself does not drop the trigger.
 * The same checks run once more after the thread is open and memory is recalled, immediately before the trigger is queued.
 * A trigger that fails that last check is dropped or deferred and is not queued.
 * A hook may set `trigger.experiment`; the queued message source keeps that identity.
 * A rejection drops the event with `admission-hook` and does not open a thread.
 * A failed recheck drops or defers the event and does not open a thread.
 * @param hook - called with the admitted trigger. Resolve before the trigger may be delivered.
 * @returns a disposer that removes the hook.
 */
beforeDelivery(hook: DutyAdmissionHook): () => void

/**
 * Register the canonical Social Attention Interrupt Gate (`ctx.intervention`) so duty components delegate to one gate.
 * @param gate - canonical gate delegate.
 * @returns idempotent disposer detaching the gate if it is still current.
 */
setInterruptGate(gate: SocialAttentionGateDelegate): () => void

/**
 * Read the currently registered canonical Social Attention Interrupt Gate, if any.
 * @returns canonical gate delegate or `undefined`.
 */
interruptGate(): SocialAttentionGateDelegate | undefined

/**
 * Subscribe to interactive human activity admitted through direct messages or `chat`/`owner` triggers so background
 * proactive tasks can pause cleanly without cross-talk.
 * @param listener - invoked with interactive activity details.
 * @returns idempotent disposer.
 */
onUserActivity(listener: (activity: DutyUserActivity) => void): () => void
```

Types: [MemberRef](resident.md) · [ResidentId](resident.md) · [TopicKey](resident.md)

Source: [`packages/experimental/duty/src/types.ts`](../../packages/experimental/duty/src/types.ts)

<a id="ctximapcaldavtransports--imapcaldavtransports"></a>

### `ctx.imapCaldavTransports` — `ImapCaldavTransports`

The `ctx.imapCaldavTransports` service: opens connections for the account. A provider package implements it.

```ts cordis-catalog
/**
 * Open an IMAP connection.
 * @param endpoint - server and login.
 * @param signal - cancels the connection attempt.
 * @returns the connection.
 */
imap(endpoint: ServerEndpoint, signal: AbortSignal): Promise<ImapTransport>

/**
 * Open an SMTP submission connection.
 * @param endpoint - server and login.
 * @param signal - cancels the connection attempt.
 * @returns the connection.
 */
smtp(endpoint: ServerEndpoint, signal: AbortSignal): Promise<SmtpTransport>

/**
 * Open a CalDAV client for one calendar collection.
 * @param endpoint - collection URL and login.
 * @param signal - cancels the connection attempt.
 * @returns the client.
 */
caldav(endpoint: ServerEndpoint, signal: AbortSignal): Promise<CalDavTransport>
```

Source: [`packages/experimental/connectors/src/imap-caldav.ts`](../../packages/experimental/connectors/src/imap-caldav.ts)
<!-- END GENERATED cordis-surface -->
