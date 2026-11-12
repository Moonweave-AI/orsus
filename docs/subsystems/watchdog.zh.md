# Watchdog（看门狗）

[English](watchdog.md) | 中文

watchdog 子系统让独立的监控进程停止卡住、循环或超支的 resident 工作。`ctx.watchdog` 运行在 Host 内，向一个受限 Peer 提供九个 `watchdog.*` Remote 方法；[包契约](../../packages/experimental/watchdog/README.zh.md)记录配置、规则与限制。监控进程只读取 Session 标识、事件时间和工具参数摘要，不会追加 Session 事件。

## 控制接口

监控进程在回环地址上使用专用、可撤销的 bearer 凭据认证。Connection 将其作为仅限这九个方法的私有 Peer 接纳，Gateway 在每次调用前复核该授权。浏览器所有者无法进入控制器，该凭据也无法访问其他端点。`cancelTurn` 携带观察到的 `sessionId`、`turnId` 和 `lastEventSeq`；之后出现新事件或轮次被替换时返回 `accepted: false`。

## 事件记录

`notify` 将 `WatchdogIncident` 存入 `watchdog_incident` 域并发出 `watchdog/alert`。`freezeThread` 与 `lowerAutonomy` 保存各自记录并发出 `watchdog/thread-frozen` 与 `watchdog/autonomy-lowered`；目前没有包消费这些事件，因此这三个方法返回 `{ recorded: true, enforced: false }`，不改变其他状态。`pauseAdmissions` 接受一个常驻智能体 id，并以 `watchdog` 执行者身份调用 `ctx.duties.pause`；它与 `cancelTurn` 是仅有的会改变 Host 状态的方法。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [ResidentId](resident.zh.md)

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

Types: [ResidentId](resident.zh.md)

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
