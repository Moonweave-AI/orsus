# User model

English | [中文](user-model.zh.md)

The user model (`ctx.userModel`, provided by [`@moonweaveai/cantilune-experimental-user-model`](../../packages/experimental/user-model/README.md)) keeps the owner's preferences, routines, and interruption boundaries in [memory](memory.md) under the `user-model` scope. This page records the items, their trust rules, the boundary query, and the injected context.

<a id="items"></a>

## Items

Each item is one memory fact for one resident. `entity` is `user-model/<kind>`, `predicate` is the item key, and the statement is a JSON record that every read validates.

| Kind | Content | Written with trust |
|---|---|---|
| `preference` | A value the owner stated, such as a language or tone | `verified` |
| `routine` | A description in a fixed category, inferred from `calendar` or `activity` | `untrusted`, `verified` after confirmation |
| `boundary` | Topics never to interrupt about, or hours never to interrupt in | `verified` |

A later item with the same key replaces the earlier one under memory's rule that a fact closes an older fact only when it is at least as trusted. Items appear in the existing memory views and can be corrected there.

<a id="trust-and-confirmation"></a>

## Trust and confirmation

Stated items need a `human` actor outside any agent turn, like confirmations. Inferred routines stay `untrusted`, never replace a confirmed routine, and are refused when their category or text falls in a sensitive subject. Confirmation stores a `verified` copy that supersedes the inferred fact and records the confirming principal. It is refused for an `agent` or `tool` actor and for any call made inside an agent turn. The service emits `user-model/confirmed` after the copy is durable.

<a id="boundary-query"></a>

## Boundary query

`checkBoundaries(resident, { topic?, text?, at? })` returns the boundaries an interruption would cross. A topics boundary matches a topic equal to its own or a `/`-separated child, ignoring case. An hours boundary holds windows in a stated IANA time zone; a window whose start is later than its end crosses midnight and belongs to the day it starts. `text` adds free text in which a topics boundary also matches a topic named as a whole word or phrase. The plugin also registers a context source with the intervention service, which reports each crossed boundary at a fixed cost of 1 for notifications to the owner, so one crossed boundary always holds a message back for the digest, and answers from a mirror of each resident's boundaries that the service keeps current. An unparseable stored item raises `USER_MODEL_CORRUPT` instead of reading as absent.

<a id="injected-context"></a>

## Injected context

`inject(agent, { resident, stage })` queues one `user/message` with `agent.inject()`. Its source is `{ kind: 'user_model', stage, items }`, so the Session log holds exactly the text the model receives. Only verified items appear, owner-written values are JSON strings, and an unchanged text is not queued again for the same agent.

<a id="errors"></a>

## Errors

`UserModelError` (subclass of `HarnessError`) has the codes `USER_MODEL_INVALID_REQUEST`, `USER_MODEL_HUMAN_ONLY`, `USER_MODEL_SENSITIVE`, `USER_MODEL_NOT_FOUND`, and `USER_MODEL_CORRUPT`. Every code leaves stored items unchanged.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxusermodel--usermodelservice"></a>

### `ctx.userModel` — `UserModelService`

The `ctx.userModel` service.

```ts cordis-catalog
/**
 * Store a preference the owner stated, replacing the earlier item with the same key.
 * @param request - resident, key, value, human actor, and the Session event.
 * @returns the stored item, `verified`.
 * @throws {UserModelError} `USER_MODEL_HUMAN_ONLY` for a non-human actor or a call inside an agent turn;
 * `USER_MODEL_INVALID_REQUEST` for a malformed key, an empty or over-long value, or an invalid date.
 */
setPreference(request: PreferenceRequest): Promise<PreferenceItem>

/**
 * Store a boundary the owner stated, replacing the earlier item with the same key.
 * @param request - resident, key, rule, human actor, and the Session event.
 * @returns the stored item, `verified`.
 * @throws {UserModelError} `USER_MODEL_HUMAN_ONLY` for a non-human actor or a call inside an agent turn;
 * `USER_MODEL_INVALID_REQUEST` for a malformed key, topic, window, or time zone.
 */
setBoundary(request: BoundaryRequest): Promise<BoundaryItem>

/**
 * Record an inferred routine. It is stored `untrusted` and stays so until {@link confirm}; it never replaces a confirmed
 * routine of the same key.
 * @param request - resident, key, category, origin, description, and the Session event.
 * @returns the stored item, `untrusted`.
 * @throws {UserModelError} `USER_MODEL_SENSITIVE` for a category or term that is never inferred;
 * `USER_MODEL_INVALID_REQUEST` for a malformed key or text.
 */
inferRoutine(request: RoutineRequest): Promise<RoutineItem>

/**
 * Raise an unconfirmed item to `verified` as a logged human action.
 * @param request - resident, item, human actor, optional confirmation event.
 * @returns the verified item; an already verified item is returned unchanged.
 * @throws {UserModelError} `USER_MODEL_HUMAN_ONLY` for a non-human actor or a call inside an agent turn;
 * `USER_MODEL_NOT_FOUND` for a missing item; `USER_MODEL_INVALID_REQUEST` for an item with a scheduled end.
 */
confirm(request: ConfirmRequest): Promise<UserModelItem>

/**
 * Withdraw an item. A human may retract any item; an agent only an unconfirmed item of its own resident.
 * @param request - resident, item, actor, and reason.
 * @returns after the item no longer holds.
 * @throws {UserModelError} `USER_MODEL_HUMAN_ONLY` when the actor may not retract the item; `USER_MODEL_NOT_FOUND` for a missing item.
 */
retract(request: RetractRequest): Promise<void>

/**
 * List the current items of a resident, including unconfirmed routines, ordered by kind then key.
 * @param resident - whose model.
 * @param query - optional kind filter.
 * @returns the items.
 * @throws {UserModelError} `USER_MODEL_CORRUPT` when a stored item does not parse.
 */
list(resident: ResidentId, query?: UserModelQuery): Promise<readonly UserModelItem[]>

/**
 * Test whether an interruption crosses a boundary. The intervention source the plugin registers answers the policy from
 * a mirror of the same boundaries, not through this method.
 * @param resident - whose boundaries.
 * @param query - topic and/or instant of the interruption.
 * @returns every crossed boundary; empty when none is crossed.
 * @throws {UserModelError} `USER_MODEL_INVALID_REQUEST` for an invalid date or a blank topic; `USER_MODEL_CORRUPT` when a
 * stored boundary does not parse, because an unreadable boundary must not read as absent.
 */
checkBoundaries(resident: ResidentId, query: BoundaryQuery): Promise<readonly BoundaryMatch[]>

/**
 * Queue the verified items as logged context with `agent.inject()`. Unconfirmed routines never enter a prompt.
 * @param agent - the agent that receives the message.
 * @param request - resident and task stage.
 * @returns what was queued, or why nothing was.
 * @throws {UserModelError} `USER_MODEL_CORRUPT` when a stored item does not parse; `USER_MODEL_INVALID_REQUEST` for an invalid stage.
 */
inject(agent: InjectTarget, request: InjectRequest): Promise<InjectReceipt>
```

Types: [BoundaryItem](user-model.md#items) · [BoundaryMatch](user-model.md#boundary-query) · [BoundaryQuery](user-model.md#boundary-query) · [BoundaryRequest](user-model.md#items) · [ConfirmRequest](user-model.md#trust-and-confirmation) · [InjectReceipt](user-model.md#injected-context) · [InjectRequest](user-model.md#injected-context) · [InjectTarget](user-model.md#injected-context) · [PreferenceItem](user-model.md#items) · [PreferenceRequest](user-model.md#items) · [ResidentId](resident.md) · [RetractRequest](user-model.md#trust-and-confirmation) · [RoutineItem](user-model.md#items) · [RoutineRequest](user-model.md#items) · [UserModelItem](user-model.md#items) · [UserModelQuery](user-model.md#items)

Source: [`packages/experimental/user-model/src/types.ts`](../../packages/experimental/user-model/src/types.ts)

<a id="user-model-events"></a>

### `user-model/*` events

<a id="user-modelconfirmed--emit"></a>

#### `user-model/confirmed` — emit

A human confirmed an inferred item, which is now `verified`.

```ts cordis-catalog
/**
 * A human confirmed an inferred item, which is now `verified`.
 * @param resident - resident whose model changed.
 * @param item - the verified item.
 * @param principal - the human who confirmed it.
 * @mode emit
 */
'user-model/confirmed'(resident: ResidentId, item: UserModelItem, principal: string): void
```

Types: [ResidentId](resident.md) · [UserModelItem](user-model.md#items)

Source: [`packages/experimental/user-model/src/index.ts`](../../packages/experimental/user-model/src/index.ts)
<!-- END GENERATED cordis-surface -->
