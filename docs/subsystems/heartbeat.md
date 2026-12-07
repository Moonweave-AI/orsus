# Resident heartbeat

English | [中文](heartbeat.zh.md)

The heartbeat subsystem (`ctx.heartbeat`, provided by [`@moonweaveai/cantilune-experimental-heartbeat`](../../packages/experimental/heartbeat/README.md)) runs a resident's routine ticks. It builds on the [duty](duty.md) heartbeat source and admission. A tick carries a light context, ends silently when nothing needs a person, waits while the resident is busy, and spends only a daily share of the resident's budget. The [positive heartbeat Agent Note](../../.agents/notes/proposed/feature/2026-12-03-positive-heartbeat-and-daily-life.md) records the decision behind it.

<a id="charter-section"></a>

## Charter section

The `heartbeat` section of a [resident charter](resident.md) turns ticks on. Every field is optional, and the plugin `Config` fills omitted fields.

| Field | Meaning |
|---|---|
| `intervalMinutes`, `jitterMinutes` | Minutes between ticks and the largest random delay added to each; the jitter must stay below the interval. |
| `timeZone` | IANA time zone of the windows and the day boundary. |
| `activeHours` | One `{ start, end }` window in `HH:MM`; ticks run only inside it. A start after the end crosses midnight, and equal times are rejected. |
| `quietHours` | Up to eight windows in which ticks wait for the window to end. |
| `checklist` | Up to 24 entries of at most 280 characters that every tick shows the resident. |
| `idleBudgetShare` | Share in `[0, 1]` of the charter's daily cost and token limits that ticks may spend. |

The section is a protected charter field, so an amendment that changes it needs the owner's approval. A resident runs ticks only when its charter also has a duty with a `heartbeat` trigger and a topic key template of `{topicHint}`; without that duty each beat records `misconfigured` and the service logs one warning per charter revision.

<a id="agenda-classes"></a>

## Agenda classes

A tick is built from items that code-side providers collect in five classes, in this order, and the list is cut to `maxAgendaItems`:

| Class | Holds |
|---|---|
| `check` | Commitments that fall due and inbox items. The package exports `commitmentAgenda(ledger)`, which a Host registers for due commitments; Hosts add the rest. |
| `prepare` | Events that start soon and material to ready for them. |
| `maintain` | Housekeeping the resident owns. |
| `learn` | Material the resident should read. |
| `reflect` | The daily retrospective. The service adds it after `reflectAfter` until a tick that carries it is dispatched that local day. |

An empty agenda records a silent `nothing-to-report` tick with reason `empty-agenda`; no thread opens and no model runs.

<a id="skipping-ticks-while-busy"></a>

## Skipping ticks while busy

A beat is deferred, and recorded as `deferred` with reason `busy:<name>`, while the resident has an open work thread for another topic (`open-work-thread`), a queued duty for another topic (`queued-duty`), or a heartbeat turn that has not ended (`previous-tick-running`). A probe added with `registerBusyProbe` adds its own name, for example an active takeover. The next beat tries again at the usual interval.

<a id="idle-budget"></a>

## Idle budget

The daily allowance of idle ticks is the smaller of the charter's `dailyCostLimitUsd` times `idleBudgetShare` and the plugin's `dailyIdleCapUsd`, and the charter's `dailyTokenLimit` times `idleBudgetShare`. Spend is the usage of duty ledger rows whose event id starts with `heartbeat:` since local midnight. When a spent amount reaches its allowance, or when no cost limit, token limit, or cap bounds the resident, beats are deferred (`idle-budget-exhausted` or `no-idle-budget`) until the next local midnight. The check runs before each tick, so one running turn can pass the allowance.

## Tick outcomes

| Outcome | Meaning |
|---|---|
| `nothing-to-report` | The agenda was empty, or the model answered exactly `nothing-to-report`. |
| `reported` | The model answered anything else; the answer stays in the heartbeat thread. A retrospective is also stored as an `untrusted` memory episode. |
| `deferred` | The tick did not run. The reason is `outside-active-hours`, `quiet-hours`, a busy reason, an idle budget reason, or `resident-quiet-hours` when duty admission deferred it. |
| `dropped` | Admission refused the tick, admission failed, or the turn did not complete; the reason names why. |
| `misconfigured` | The charter has no heartbeat duty. |

A tick stays `dispatched` until its turn ends.

<a id="tick-records-and-storage-domain"></a>

## Tick records and storage domain

The `heartbeat_state` storage domain (version 1) holds two tables.

| Table | Key | Record |
|---|---|---|
| `ticks` | `HeartbeatTickId` (`<resident>:<beat time>`) | `HeartbeatTickRecord`: `residentId`, `at`, `state`, `reason`, the per-class `agenda` counts, the optional `sessionId` of the thread, and `resolvedAt`. Rows older than `retentionDays` are pruned. |
| `residents` | `ResidentId` | `HeartbeatResidentState`: `lastReflectDay`, the local day of the last dispatched reflect item. |

A tick that ran in a thread also appends the ignorable Session event `heartbeat/tick` (`tick`, `at`, `outcome`, `reason`, `agenda`) after its turn ends. `foldHeartbeatTicks` turns a list of these events into a conversation view in which consecutive silent ticks collapse into one `silent-run` entry. Ticks that never reached a thread appear only in the `ticks` table.

## Errors

`HeartbeatError` (subclass of `HarnessError`) has the code `HEARTBEAT_INVALID_SPEC`, raised when a charter section cannot run with the plugin defaults or the plugin `Config` is invalid, for example a jitter that is not below the interval or an unknown time zone. At load the plugin fails; for one resident the service logs one warning and that resident's beat chain ends until its charter changes.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxheartbeat--heartbeatservice"></a>

### `ctx.heartbeat` — `HeartbeatService`

Public service interface provided at `ctx.heartbeat`.

```ts cordis-catalog
/**
 * Register a custom lowercase kebab-case agenda class (for example `'audit'` or `'curate'`) after the built-in
 * priority classes.
 * @param agendaClass - validated non-empty lowercase kebab-case class name not already registered.
 * @returns an idempotent disposer that unregisters the class and its attached providers.
 * @throws HeartbeatError `HEARTBEAT_INVALID_SPEC` when the class name is malformed or already registered.
 */
registerAgendaClass(agendaClass: AgendaClass): () => void

/**
 * List all active agenda classes in priority order (the five built-ins followed by any registered custom classes).
 * @returns ordered agenda class identifiers.
 */
agendaClasses(): readonly AgendaClass[]

/**
 * Add a source of agenda items to one class. The service asks every provider of a class at each tick that is not deferred.
 * @param agendaClass - built-in or registered custom class the provider's items belong to.
 * @param provider - code-side collector; a failure is reported for that tick and skips it.
 * @returns a disposer that removes the provider.
 * @throws HeartbeatError `HEARTBEAT_INVALID_SPEC` when `agendaClass` is malformed or not registered.
 */
registerAgenda(agendaClass: AgendaClass, provider: AgendaProvider): () => void

/**
 * Add a check that defers ticks while it reports the resident busy. The service already checks open work threads and
 * queued duties; register the owner of a takeover or any other exclusive use here.
 * @param probe - the check.
 * @returns a disposer that removes the check.
 */
registerBusyProbe(probe: BusyProbe): () => void

/**
 * Read the heartbeat spec a resident's charter resolves to.
 * @param resident - resident to read.
 * @returns the spec, or `undefined` when the resident does not exist, is archived, or has no `heartbeat` section.
 * @throws HeartbeatError `HEARTBEAT_INVALID_SPEC` when the section cannot run with the plugin defaults.
 */
spec(resident: ResidentId): HeartbeatSpec | undefined

/**
 * Read a resident's stored ticks.
 * @param resident - resident to read.
 * @param range - optional lower bound and limit.
 * @returns ticks newest first.
 */
ticks(resident: ResidentId, range?: HeartbeatTickRange): readonly HeartbeatTickRecord[]

/**
 * Read how much idle spend a resident has left today.
 * @param resident - resident to read.
 * @returns the status, or `undefined` when the resident has no heartbeat.
 * @throws HeartbeatError `HEARTBEAT_INVALID_SPEC` when the section cannot run with the plugin defaults.
 */
idleBudget(resident: ResidentId): Promise<IdleBudgetStatus | undefined>
```

Types: [AgendaClass](heartbeat.md#agenda-classes) · [AgendaProvider](duty.md#trigger-source-adapters) · [BusyProbe](heartbeat.md#skipping-ticks-while-busy) · [HeartbeatSpec](heartbeat.md#charter-section) · [HeartbeatTickRange](heartbeat.md#tick-records-and-storage-domain) · [HeartbeatTickRecord](heartbeat.md#tick-records-and-storage-domain) · [IdleBudgetStatus](heartbeat.md#idle-budget) · [ResidentId](resident.md)

Source: [`packages/experimental/heartbeat/src/types.ts`](../../packages/experimental/heartbeat/src/types.ts)
<!-- END GENERATED cordis-surface -->
