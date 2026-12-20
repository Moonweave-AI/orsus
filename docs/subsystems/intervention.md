# Intervention policy

English | [中文](intervention.zh.md)

The intervention subsystem (`ctx.intervention`, provided by [`@moonweaveai/orsus-experimental-intervention`](../../packages/experimental/intervention/README.md)) decides what happens to a message a resident sends without being asked. The resident declares how valuable, urgent and certain the message is through the `notify` tool. The policy delivers it to the human's inbox now, holds it for the next digest, or drops it. Each human has a daily budget, and the thresholds learn from the human's ratings per resident and per agenda class of the [heartbeat](heartbeat.md). The [positive heartbeat Agent Note](../../.agents/notes/proposed/feature/2026-12-03-positive-heartbeat-and-daily-life.md) records the decision behind it.

<a id="decision"></a>

## Decision

For one message the policy computes `score = value * urgency * confidence - cost`, with `value`, `urgency` and `confidence` in `[0, 1]`. The message is delivered now when `score` is above the threshold of the resident and agenda class and the human has received fewer than `dailyInterruptions` immediate messages on the current local day. Otherwise the policy checks, in order:

| Condition | Outcome | Reason |
|---|---|---|
| `value * urgency * confidence` is below `digestMinSignal` | dropped | `low-signal` |
| the deadline is not after the next digest time | dropped | `deadline-before-digest` |
| otherwise | held for the next digest | `below-threshold` or `budget-exhausted` |

A message that is delivered carries the reason `positive-score`. A score equal to the threshold is not delivered.

<a id="cost"></a>

## Cost

The cost is the sum of five terms, each read when the message is decided:

| Term | Value |
|---|---|
| quiet hours | `quietCost` when the local time is inside a quiet window; the windows come from `quietHours`, or from a context source for one human |
| focus block | `focusCost` when a context source reports a focus block (a calendar block) that covers the instant |
| interruptions spent | `sentCost` times the immediate messages the human already received today |
| boundaries | the sum of the costs of the boundaries that context sources report for the message, for example from the user model |
| acceptance | `rejectCost` times one minus the calibrated acceptance probability of the resident and class |

The acceptance probability is `(accepts + prior * weight) / (accepts + rejections + weight)`. Dismissals and `not-useful` ratings count as rejections, a snooze as half a rejection, and `acceptancePrior` and `acceptancePriorWeight` set the starting belief.

<a id="context-sources"></a>

## Context sources

`registerContext` adds a `HumanContextSource` with any of four optional methods: `quietHours`, `focusBlock`, `presence` and `boundaries`. For the first three the policy uses the answer of the source registered last that has one. Boundaries from every source add up. A source that throws makes the call fail with `INTERVENTION_CONTEXT_FAILED` and nothing is stored, so a broken calendar never silently lowers the cost. The user model service is not built yet; its boundaries reach the policy through this method once it is.

<a id="feedback"></a>

## Feedback and thresholds

A human rates a delivered message `accept`, `dismiss`, `snooze` or `not-useful`. One rating moves the threshold of the resident and class by `thresholdStep` times a weight: `accept` lowers it by one step, `dismiss` and `snooze` raise it by half a step, and `not-useful` raises it by one step. The result stays within `[thresholdMin, thresholdMax]`. A snooze also returns the message to the next digest. A notification takes one rating; a dropped message or one that still waits for a digest cannot be rated because the human has not seen it.

<a id="routing"></a>

## Routing

An immediate message goes to the human's inbox as an `alert` item from the resident, with the evidence listed in the body and the deadline as the expiry. The inbox is the owner's current surface. When the audience is the resident's owner, `channelThreads` is not empty, the urgency reaches `channelMinUrgency` and presence is not `active`, the message is also sent to every configured channel thread. Inside quiet hours the urgency must reach `quietOverrideUrgency`. A channel failure is logged and does not undo the inbox delivery.

<a id="digest"></a>

## Digest

At each local time in `digestTimes` the policy posts one `brief` item per human and resident that lists the held messages, best score first, up to `digestMaxEntries`; the rest wait for the next digest. A held message whose deadline passed is dropped instead. If the inbox refuses a brief, its messages stay held and the next digest retries them. Stored notifications are deleted `retentionDays` after they were decided or digested, except those still waiting.

<a id="storage"></a>

## Storage domain

The `intervention_feedback` storage domain (version 1) holds two tables.

| Table | Key | Record |
|---|---|---|
| `thresholds` | `<resident>:<class>` | `ThresholdRecord`: the threshold, the count of each rating, and `updatedAt`. |
| `notifications` | `NotificationId` | `NotificationRecord`: the message, its signal, score, threshold, outcome, reason, routes, the local day of an immediate delivery, and the rating. |

<a id="tool"></a>

## The notify tool

`notify({ title, body, value, urgency, confidence, evidence?, deadline?, audience })` calls the service for the calling resident. `audience` is `owner`, the first human in the charter's `escalation` list, or the principal id of another member. The autonomy gate classifies a call to the owner as `message-human` and a call to another member as `external-send`. The result lists the outcome, the reason, the score, the threshold, the routes, and the digest time of a held message.

<a id="errors"></a>

## Errors

`InterventionError` (subclass of `HarnessError`) has these codes: `INTERVENTION_INVALID_CONFIG`, `INTERVENTION_INVALID_SIGNAL`, `INTERVENTION_NO_OWNER`, `INTERVENTION_UNKNOWN_NOTIFICATION`, `INTERVENTION_FEEDBACK_RECORDED`, `INTERVENTION_NOT_SHOWN`, `INTERVENTION_CONTEXT_FAILED` and `INTERVENTION_DELIVERY_FAILED`.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxintervention--interventionservice"></a>

### `ctx.intervention` — `InterventionService`

Public service interface provided at `ctx.intervention` — the single canonical Social Attention Interrupt Gate.

```ts cordis-catalog
/**
 * Evaluate the canonical Social Attention Interrupt Gate without mutating storage or posting to the inbox.
 * @param request - candidate message signal, human, resident, and optional text/deadline.
 * @returns deliver, digest, or drop decision with score and threshold.
 */
evaluateGate(request: GateEvaluateRequest): GateEvaluateVerdict

/**
 * Decide a message and deliver it now, queue it for the next digest, or drop it. Calls run one after another, so
 * the daily budget cannot be spent twice.
 * @param request - the message and its signal.
 * @returns the decision and where an immediate message went.
 * @throws InterventionError `INTERVENTION_INVALID_SIGNAL` when the text, a signal field, the evidence, or the deadline is out of range.
 * @throws InterventionError `INTERVENTION_CONTEXT_FAILED` when a registered context source throws.
 * @throws InterventionError `INTERVENTION_DELIVERY_FAILED` when the inbox refuses an immediate message; nothing is stored then.
 */
notify(request: NotifyRequest): Promise<NotifyResult>

/**
 * Record a human's rating of a notification and move the threshold of its resident and class by one bounded step.
 * `snooze` also returns an undelivered-again copy to the next digest.
 * @param notification - id from {@link NotifyResult}.
 * @param verdict - the rating.
 * @returns the updated threshold record.
 * @throws InterventionError `INTERVENTION_UNKNOWN_NOTIFICATION` when the id is not stored.
 * @throws InterventionError `INTERVENTION_FEEDBACK_RECORDED` when the notification already has a rating.
 */
feedback(notification: NotificationId, verdict: FeedbackVerdict): Promise<ThresholdRecord>

/**
 * Post the digest of every human with pending messages now, as at a digest time.
 * @returns the number of messages that left in a digest.
 */
runDigest(): Promise<number>

/**
 * Immediately promote a held digest notification into an alert in the human's inbox.
 * @param id - held notification id.
 * @returns the updated delivered notification record.
 * @throws InterventionError `INTERVENTION_UNKNOWN_NOTIFICATION` when absent.
 */
promoteDigest(id: NotificationId): Promise<NotificationRecord>

/**
 * Dismiss a held digest notification so it will not be included in future digests.
 * @param id - held notification id.
 * @returns the updated dismissed notification record.
 * @throws InterventionError `INTERVENTION_UNKNOWN_NOTIFICATION` when absent.
 */
dismissDigest(id: NotificationId): Promise<NotificationRecord>

/**
 * Add a source of quiet hours, focus blocks, presence, or boundaries.
 * @param source - the source.
 * @returns a disposer that removes it.
 */
registerContext(source: HumanContextSource): () => void

/**
 * Add a resolver that names the class of a resident's notifications, for example the agenda class of the running tick.
 * @param resolver - the resolver.
 * @returns a disposer that removes it.
 */
registerClassResolver(resolver: ClassResolver): () => void

/**
 * Name the class of a resident's next notification.
 * @param resident - sending resident.
 * @returns the class from the latest resolver that has one, otherwise `other`.
 */
classOf(resident: ResidentId): InterventionClass

/**
 * Read a delivery threshold.
 * @param resident - resident to read.
 * @param agendaClass - class to read.
 * @returns the stored record, or the initial one a first rating would change.
 */
threshold(resident: ResidentId, agendaClass: InterventionClass): ThresholdRecord

/**
 * Read stored notifications.
 * @param range - optional filters and limit.
 * @returns records newest first.
 */
notifications(range?: NotificationRange): readonly NotificationRecord[]

/**
 * Read one stored notification.
 * @param id - notification id.
 * @returns the record, or `undefined` when none is stored.
 */
notification(id: NotificationId): NotificationRecord | undefined

/**
 * Push a background observation into the bounded Inner Thoughts priority reservoir.
 * @param input - thought metadata, salience, urgency, decay half-life, and suppression reason.
 * @returns stored thought with live decayed score.
 */
pushThought(input: ThoughtInput): ThoughtRecord

/**
 * List thoughts from the Inner Thoughts reservoir ordered by live decayed priority.
 * @param query - optional filter and limit.
 * @returns matching thoughts.
 */
listThoughts(query?: ThoughtQuery): readonly ThoughtRecord[]

/**
 * Consume top eligible thoughts when the human is ready (respecting presence, active hours, and busy probes unless bypassed).
 * @param options - filter, threshold, and batch size.
 * @returns consumed thoughts ready for synthesis or delivery.
 */
consumeEligibleThoughts(options?: ConsumeThoughtsOptions & { readonly ignorePresence?: boolean | undefined }): readonly ThoughtRecord[]

/**
 * Prune expired or decayed thoughts from the reservoir.
 * @param nowMs - optional instant; defaults to current clock time.
 * @returns count of pruned thoughts.
 */
pruneExpiredThoughts(nowMs?: number): number

/**
 * Dismiss a reservoir thought.
 * @param id - thought id.
 * @returns `true` if dismissed.
 */
dismissThought(id: ThoughtId): boolean

/**
 * Promote a reservoir thought into a live notification for `human`.
 * @param id - thought id.
 * @param human - recipient principal id.
 * @returns notification delivery result.
 */
promoteThought(id: ThoughtId, human: PrincipalId): Promise<NotifyResult>

/**
 * Push real OS/browser idle, visibility, focus, or typing telemetry.
 * @param telemetry - presence sample.
 * @returns resolved presence snapshot.
 */
reportPresence(telemetry: PresenceTelemetry): PresenceSnapshot

/**
 * Read the resolved live presence snapshot for `human`.
 * @param human - principal id.
 * @returns presence snapshot.
 */
getPresence(human: PrincipalId): PresenceSnapshot

/**
 * Test whether `human` is currently idle and not typing.
 * @param human - principal id.
 * @param minIdleSeconds - optional override for idle duration threshold.
 * @returns `true` when idle.
 */
isUserIdle(human: PrincipalId, minIdleSeconds?: number): boolean

/**
 * Test whether `at` lies within active hours for `human`.
 * @param human - principal id.
 * @param at - optional epoch milliseconds; defaults to now.
 * @param policy - optional explicit active-hours override.
 * @returns `true` when inside active hours or unrestricted.
 */
isWithinActiveHours(human: PrincipalId, at?: number, policy?: ActiveHoursPolicy): boolean

/**
 * Test whether `human`'s environment is busy (environment takeover, active interactive chat turn, or active typing).
 * @param human - principal id.
 * @param options - optional session id to exclude from the interactive-turn probe.
 * @returns busy state and probe reasons.
 */
isEnvironmentBusy( human: PrincipalId, options?: { readonly excludeSessionId?: SessionId | undefined }, ): { readonly busy: boolean; readonly reasons: readonly string[] }

/**
 * Register a pull-based {@link PresenceProvider}.
 * @param provider - provider implementation.
 * @returns idempotent disposer.
 */
registerPresenceProvider(provider: PresenceProvider): () => void

/**
 * Register an {@link EnvironmentBusyProbe}.
 * @param probe - probe implementation.
 * @returns idempotent disposer.
 */
registerBusyProbe(probe: EnvironmentBusyProbe): () => void

/**
 * Configure or clear a per-human {@link ActiveHoursPolicy}.
 * @param human - principal id.
 * @param policy - validated policy, or `undefined` to revert to defaults.
 */
setActiveHours(human: PrincipalId, policy: ActiveHoursPolicy | undefined): void

/**
 * Read the effective {@link ActiveHoursPolicy} for `human`.
 * @param human - principal id.
 * @returns active-hours policy, or `undefined` when unrestricted.
 */
getActiveHours(human: PrincipalId): ActiveHoursPolicy | undefined

/**
 * Evaluate whether a proactive interruption is permitted right now for `human`.
 * @param human - principal id.
 * @param options - optional urgency, instant, and calling session id excluded from the interactive-turn probe.
 * @returns combined readiness verdict.
 */
canInterruptNow( human: PrincipalId, options?: { readonly urgency?: number | undefined readonly at?: number | undefined readonly excludeSessionId?: SessionId | undefined }, ): InterruptReadiness

/**
 * Subscribe to changes across notifications, digests, thought reservoir, and presence.
 * @param listener - callback invoked on change.
 * @returns idempotent disposer.
 */
onChange(listener: () => void): () => void
```

Types: [ClassResolver](intervention.md#feedback) · [FeedbackVerdict](intervention.md#feedback) · [HumanContextSource](intervention.md#context-sources) · [InterventionClass](intervention.md#feedback) · [NotificationId](intervention.md#storage) · [NotificationRange](intervention.md#storage) · [NotificationRecord](intervention.md#storage) · [NotifyRequest](intervention.md#decision) · [NotifyResult](intervention.md#decision) · [PrincipalId](resident.md) · [ResidentId](resident.md) · [SessionId](core.md) · [ThresholdRecord](intervention.md#storage)

Source: [`packages/experimental/intervention/src/types.ts`](../../packages/experimental/intervention/src/types.ts)
<!-- END GENERATED cordis-surface -->
