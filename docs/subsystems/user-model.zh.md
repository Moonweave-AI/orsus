# 用户模型

[English](user-model.md) | 中文

用户模型（`ctx.userModel`，由 [`@moonweaveai/cantilune-experimental-user-model`](../../packages/experimental/user-model/README.zh.md) 提供）把所有者的偏好、作息和打扰边界保存在 [记忆](memory.zh.md) 的 `user-model` 作用域下。本页记录条目、信任规则、边界查询和注入的上下文。

<a id="items"></a>

## 条目

每个条目是某个常驻智能体的一条记忆事实。`entity` 为 `user-model/<kind>`，`predicate` 为条目键，陈述是每次读取都会校验的 JSON 记录。

| 类别 | 内容 | 写入时的信任 |
|---|---|---|
| `preference` | 所有者声明的值，例如语言或语气 | `verified` |
| `routine` | 固定类别中的描述，由 `calendar` 或 `activity` 推断 | `untrusted`，确认后为 `verified` |
| `boundary` | 绝不打扰的话题，或绝不打扰的时段 | `verified` |

之后的同键条目按记忆的规则替换先前条目：事实只有在信任不低于旧事实时才会关闭旧事实。条目出现在现有记忆视图中，可以在那里更正。

<a id="trust-and-confirmation"></a>

## 信任与确认

声明的条目与确认一样，需要智能体回合之外的 `human` 行为者。推断的作息保持 `untrusted`，不会替换已确认的作息，类别或文本落入敏感主题时会被拒绝。确认会保存取代推断事实的 `verified` 副本并记录确认者主体。对 `agent` 或 `tool` 行为者以及智能体回合内的任何调用都会拒绝。副本持久化后，服务发出 `user-model/confirmed`。

<a id="boundary-query"></a>

## 边界查询

`checkBoundaries(resident, { topic?, text?, at? })` 返回一次打扰会越过的边界。话题边界匹配等于自身的话题或以 `/` 分隔的子话题，忽略大小写。时段边界在声明的 IANA 时区中包含窗口；开始晚于结束的窗口跨越午夜，归属于它开始的那一天。`text` 提供自由文本，话题边界在其中以整词或短语提到某个话题时也会匹配。插件还向介入服务注册一个上下文来源，对发给所有者的通知以固定成本 1 报告每个被越过的边界，所以越过一个边界总会让消息留到摘要，并从服务保持最新的每个常驻智能体边界镜像回答。无法解析的已存条目会抛出 `USER_MODEL_CORRUPT`，而不是当作不存在。

<a id="injected-context"></a>

## 注入的上下文

`inject(agent, { resident, stage })` 用 `agent.inject()` 入队一条 `user/message`。其来源为 `{ kind: 'user_model', stage, items }`，所以 Session 日志保存的正是模型收到的文本。只出现已验证条目，所有者写的值是 JSON 字符串，对同一智能体不会重复入队未变化的文本。

<a id="errors"></a>

## 错误

`UserModelError`（`HarnessError` 的子类）的代码为 `USER_MODEL_INVALID_REQUEST`、`USER_MODEL_HUMAN_ONLY`、`USER_MODEL_SENSITIVE`、`USER_MODEL_NOT_FOUND` 和 `USER_MODEL_CORRUPT`。每个代码都不改变已存条目。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [BoundaryItem](user-model.zh.md#items) · [BoundaryMatch](user-model.zh.md#boundary-query) · [BoundaryQuery](user-model.zh.md#boundary-query) · [BoundaryRequest](user-model.zh.md#items) · [ConfirmRequest](user-model.zh.md#trust-and-confirmation) · [InjectReceipt](user-model.zh.md#injected-context) · [InjectRequest](user-model.zh.md#injected-context) · [InjectTarget](user-model.zh.md#injected-context) · [PreferenceItem](user-model.zh.md#items) · [PreferenceRequest](user-model.zh.md#items) · [ResidentId](resident.zh.md) · [RetractRequest](user-model.zh.md#trust-and-confirmation) · [RoutineItem](user-model.zh.md#items) · [RoutineRequest](user-model.zh.md#items) · [UserModelItem](user-model.zh.md#items) · [UserModelQuery](user-model.zh.md#items)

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

Types: [ResidentId](resident.zh.md) · [UserModelItem](user-model.zh.md#items)

Source: [`packages/experimental/user-model/src/index.ts`](../../packages/experimental/user-model/src/index.ts)
<!-- END GENERATED cordis-surface -->
