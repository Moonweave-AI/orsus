# Watchdog

English | [中文](watchdog.zh.md)

The watchdog subsystem lets a separate monitor process stop stuck, looping, or over-spending resident work. `ctx.watchdog` runs inside the Host and serves nine `watchdog.*` Remote methods to one restricted Peer; the [package contract](../../packages/experimental/watchdog/README.md) records configuration, rules, and limits. The monitor reads Session identifiers, event times, and tool-argument digests only, and it never appends Session events.

## Control interface

The monitor authenticates with a dedicated, revocable bearer credential on loopback. Connection admits it as a private Peer limited to the nine methods, and Gateway rechecks that grant before each call. The browser owner cannot enter the controller, and the credential reaches no other endpoint. `cancelTurn` carries the observed `sessionId`, `turnId`, and `lastEventSeq`; a later event or a replaced turn returns `accepted: false`.

## Incidents

`notify` stores a `WatchdogIncident` in the `watchdog_incident` domain and emits `watchdog/alert`. `freezeThread` and `lowerAutonomy` store their records and emit `watchdog/thread-frozen` and `watchdog/autonomy-lowered`; no package consumes those events yet, so these three methods return `{ recorded: true, enforced: false }` and change nothing else. `pauseAdmissions` accepts one resident id and calls `ctx.duties.pause` as the `watchdog` actor; it and `cancelTurn` are the only methods that change Host state.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxwatchdog--watchdoghostservice"></a>

### `ctx.watchdog` — `WatchdogHostService`

Host-side service behind the control interface.

```ts cordis-catalog
/**
 * Read recorded incidents, oldest first.
 * @returns every recorded incident.
 */
listIncidents(): readonly WatchdogIncident[]

/**
 * Whether a thread is frozen.
 * @param threadId - thread to look up.
 * @returns true while the freeze record exists.
 */
isThreadFrozen(threadId: string): boolean

/**
 * Autonomy level a resident was clamped to, if any.
 * @param residentId - resident to look up.
 * @returns the clamped level, or undefined when no clamp is recorded.
 */
loweredAutonomy(residentId: ResidentId): 1 | undefined
```

Types: [ResidentId](resident.md)

Source: [`packages/experimental/watchdog/src/types.ts`](../../packages/experimental/watchdog/src/types.ts)

<a id="watchdog-events"></a>

### `watchdog/*` events

<a id="watchdogalert--emit"></a>

#### `watchdog/alert` — emit

A watchdog incident needs a person. The inbox plugin turns it into an `alert` item.

```ts cordis-catalog
/**
 * A watchdog incident needs a person. The inbox plugin turns it into an `alert` item.
 * @param item - the notification, with its incident id.
 * @mode emit
 */
'watchdog/alert'(item: WatchdogNotificationItem & { incidentId: WatchdogIncidentId }): void
```

Source: [`packages/experimental/watchdog/src/index.ts`](../../packages/experimental/watchdog/src/index.ts)

<a id="watchdogautonomy-lowered--emit"></a>

#### `watchdog/autonomy-lowered` — emit

The watchdog clamped a resident to autonomy level 1; autonomy enforcement must honor the cap.

```ts cordis-catalog
/**
 * The watchdog clamped a resident to autonomy level 1; autonomy enforcement must honor the cap.
 * @param residentId - clamped resident.
 * @param reason - why it was clamped.
 * @mode emit
 */
'watchdog/autonomy-lowered'(residentId: ResidentId, reason: string): void
```

Types: [ResidentId](resident.md)

Source: [`packages/experimental/watchdog/src/index.ts`](../../packages/experimental/watchdog/src/index.ts)

<a id="watchdogthread-frozen--emit"></a>

#### `watchdog/thread-frozen` — emit

The watchdog froze a thread; owners of that thread must start no further turns on it.

```ts cordis-catalog
/**
 * The watchdog froze a thread; owners of that thread must start no further turns on it.
 * @param threadId - frozen thread or topic key.
 * @param reason - why it was frozen.
 * @mode emit
 */
'watchdog/thread-frozen'(threadId: string, reason: string): void
```

Source: [`packages/experimental/watchdog/src/index.ts`](../../packages/experimental/watchdog/src/index.ts)
<!-- END GENERATED cordis-surface -->
