# Watchdog

English | [中文](watchdog.zh.md)

The watchdog subsystem lets a separate monitor process stop stuck, looping, or over-spending resident work. `ctx.watchdog` runs inside the Host and serves restricted `watchdog.*` Remote methods to one restricted Peer; the [package contract](../../packages/experimental/watchdog/README.md) records configuration, rules, and limits. The monitor reads Session identifiers, event times, and tool-argument digests only, and it never appends Session events.

## Control interface

The monitor authenticates with a dedicated, revocable bearer credential on loopback. Connection admits it as a private Peer limited to the declared methods, and Gateway rechecks that grant before each call. The browser owner cannot enter the controller, and the credential reaches no other endpoint. `cancelTurn` carries the observed `sessionId`, `turnId`, and `lastEventSeq`; a later event or a replaced turn returns `accepted: false`.

## Incidents

`freezeThread` and `lowerAutonomy` record requests and return `{ recorded: true, enforced: false }`. `enforceFreezeThread` and `enforceLowerAutonomy` persist restrictions through Resident and Autonomy and acknowledge enforcement only after owner confirmation. `queryCapabilities` advertises available owner operations. The monitor retains its last successful discovery after a query failure and retries unconfirmed caps on later ticks, notifying once per turn and rule. `notify` records an incident; `deliverNotification` confirms delivery only after Human Inbox stores the alert. `pauseAdmissions` calls Duty as the `watchdog` actor, and `cancelTurn` cancels the exact observed turn. The Host service also records an `archived-identity-acted` incident (action `notify`) the first time a Session requests a tool (through a `tool/call` event or an Autonomy-observed tool execution) while its resident, or the resident of its nearest bound ancestor, is archived; evidence names the tool and Session, never the arguments, and alerts deliver to the archived charter's authorized humans or configured operators.

## Environment checks

When the Host mounts `ctx.environments`, `queryEnvironments` returns one sample per running environment: cumulative CPU seconds, disk in use, observed instance exits, and egress requests and denials inside a window. The Host counts an instance exit when a sample finds a running environment whose instance is not running, and egress requests from `egress/audit`; no sample carries credentials or Host paths. The monitor trips four rules from validated thresholds: `environment-cpu-runaway` (average cores above the limit for a sustained time), `environment-disk-runaway`, `environment-crash-loop` (instance exits inside the window), and `environment-egress-flood` (requests or denials inside the window).

`suspendEnvironment` is the only change the watchdog can make to an environment. The Host suspends a running environment only after the audit stream stores who asked and why, leaves it running when that record cannot be stored, and stores the outcome afterwards. The suspension is a hold: every later lease fails with `ENVIRONMENT_INVALID_STATE` until a human releases it with `ctx.environments.releaseHold`. After a request the monitor leaves the same environment alone for a cooldown. Without `ctx.environments` or the audit stream the operations are not advertised by `queryCapabilities`, and the monitor only raises alerts. Package configuration and the audit records are in the [package contract](../../packages/experimental/watchdog/README.md#environment-checks) and the [human inbox contract](../../packages/experimental/human-inbox/README.md#audit-stream).

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxwatchdog--watchdoghostservice"></a>

### `ctx.watchdog` — `WatchdogHostService`

Host-side service behind the control interface.

```ts cordis-catalog
/**
 * Report which enforcement operations this Host supports.
 * @returns supported operations; a missing operation means the monitor must not rely on it.
 */
queryCapabilities(): Promise<readonly WatchdogEnforcementMethod[]>

/**
 * Freeze a resident thread after owner confirmation.
 * @param params - thread to freeze with the incident and owner confirmation.
 * @returns enforcement acknowledgement; failures remain pending.
 */
enforceFreezeThread(params: EnforceFreezeThreadParams): Promise<EnforcementAck>

/**
 * Lower a resident's autonomy ceiling after owner confirmation.
 * @param params - resident, new level, incident and owner confirmation.
 * @returns enforcement acknowledgement; failures remain pending.
 */
enforceLowerAutonomy(params: EnforceLowerAutonomyParams): Promise<EnforcementAck>

/**
 * Deliver one watchdog notification to the human inbox, idempotent by incident id.
 * @param params - notification with a stable incident id for retries.
 * @returns delivery confirmation; failures remain pending.
 */
deliverNotification(params: NotifyParams): Promise<EnforcementAck & { incidentId: WatchdogIncidentId }>

/**
 * Read metered state of the running environments.
 * @param params - counting window.
 * @returns one sample per running environment; empty when no environment service is mounted.
 */
queryEnvironments(params: EnvironmentSamplesParams): Promise<readonly WatchdogEnvironmentSample[]>

/**
 * Suspend one running environment through the restricted control operation.
 * @param params - environment, rule, and reason.
 * @returns the acknowledgement described on {@link WatchdogControlApi.suspendEnvironment}.
 * @throws WatchdogEnvironmentControlUnavailable when the environment service or the audit stream is missing.
 * @throws WatchdogAuditFailed when the request could not be recorded; the environment is then left running.
 */
suspendEnvironment(params: SuspendEnvironmentParams): Promise<EnforcementAck>

/**
 * Read recorded incidents, oldest first.
 * @returns every recorded incident.
 */
listIncidents(): readonly WatchdogIncident[]

/**
 * Whether a thread is frozen: Resident's freeze for a resident Session, or the watchdog's request record otherwise.
 * @param threadId - thread to look up.
 * @returns true while the freeze stands.
 */
isThreadFrozen(threadId: string): boolean

/**
 * Autonomy level Autonomy currently caps a resident to, if any.
 * @param residentId - resident to look up.
 * @returns the capped level, or undefined when the resident is not capped or Autonomy is not mounted.
 */
loweredAutonomy(residentId: ResidentId): 1 | undefined

/**
 * Retry every incident whose alert is still pending.
 * @returns how many alerts were delivered and how many stay pending.
 */
retryPendingAlerts(): Promise<{ readonly delivered: number; readonly pending: number }>
```

Types: [ResidentId](resident.md)

Source: [`packages/experimental/watchdog/src/types.ts`](../../packages/experimental/watchdog/src/types.ts)

<a id="watchdog-events"></a>

### `watchdog/*` events

<a id="watchdogalert--emit"></a>

#### `watchdog/alert` — emit

The watchdog stored a new incident. Human Inbox delivery is attempted by the watchdog itself, so this event is an observation point and not the delivery path.

```ts cordis-catalog
/**
 * The watchdog stored a new incident. Human Inbox delivery is attempted by the watchdog itself, so this
 * event is an observation point and not the delivery path.
 * @param item - the notification, with its incident id.
 * @mode emit
 */
'watchdog/alert'(item: WatchdogNotificationItem & { incidentId: WatchdogIncidentId }): void
```

Source: [`packages/experimental/watchdog/src/index.ts`](../../packages/experimental/watchdog/src/index.ts)

<a id="watchdogautonomy-lowered--emit"></a>

#### `watchdog/autonomy-lowered` — emit

A level 1 cap request was recorded or Autonomy confirmed it. Use the method acknowledgement for enforcement.

```ts cordis-catalog
/**
 * A level 1 cap request was recorded or Autonomy confirmed it. Use the method acknowledgement for enforcement.
 * @param residentId - capped resident.
 * @param reason - why it was clamped.
 * @mode emit
 */
'watchdog/autonomy-lowered'(residentId: ResidentId, reason: string): void
```

Types: [ResidentId](resident.md)

Source: [`packages/experimental/watchdog/src/index.ts`](../../packages/experimental/watchdog/src/index.ts)

<a id="watchdogthread-frozen--emit"></a>

#### `watchdog/thread-frozen` — emit

A freeze request was recorded or Resident confirmed a freeze. Use the method acknowledgement for enforcement.

```ts cordis-catalog
/**
 * A freeze request was recorded or Resident confirmed a freeze. Use the method acknowledgement for enforcement.
 * @param threadId - frozen Session id or other thread key.
 * @param reason - why it was frozen.
 * @mode emit
 */
'watchdog/thread-frozen'(threadId: string, reason: string): void
```

Source: [`packages/experimental/watchdog/src/index.ts`](../../packages/experimental/watchdog/src/index.ts)
<!-- END GENERATED cordis-surface -->
