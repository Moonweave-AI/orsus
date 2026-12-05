# Watchdog（看门狗）

[English](watchdog.md) | 中文

watchdog 子系统让独立的监控进程停止卡住、循环或超支的 resident 工作。`ctx.watchdog` 运行在 Host 内，向一个受限 Peer 提供受限的 `watchdog.*` Remote 方法；[包契约](../../packages/experimental/watchdog/README.zh.md)记录配置、规则与限制。监控进程只读取 Session 标识、事件时间和工具参数摘要，不会追加 Session 事件。

## 控制接口

监控进程在回环地址上使用专用、可撤销的 bearer 凭据认证。Connection 将其作为仅限已声明方法的私有 Peer 接纳，Gateway 在每次调用前复核该授权。浏览器所有者无法进入控制器，该凭据也无法访问其他端点。`cancelTurn` 携带观察到的 `sessionId`、`turnId` 和 `lastEventSeq`；之后出现新事件或轮次被替换时返回 `accepted: false`。

## 事件记录

`freezeThread` 与 `lowerAutonomy` 记录请求并返回 `{ recorded: true, enforced: false }`。`enforceFreezeThread` 与 `enforceLowerAutonomy` 通过 Resident 与 Autonomy 持久保存限制，只有所有者确认后才确认强制执行。`queryCapabilities` 声明可用的所有者操作。发现查询失败时，监视器保留上次成功发现的能力，并在后续巡检中重试未确认的上限；每个轮次的每条规则只通知一次。`notify` 记录事件；`deliverNotification` 只有在 Human Inbox 存储告警后才确认送达。`pauseAdmissions` 以 `watchdog` 执行者调用 Duty，`cancelTurn` 取消确切的已观测轮次。 Host 服务还会在 Session 首次请求工具（通过 `tool/call` 事件或 Autonomy 观测到的工具执行）、且其 resident（或最近的已绑定祖先的 resident）已归档时，记录一条 `archived-identity-acted` 事件（动作 `notify`）；证据只包含工具名和 Session，不含参数，告警投递到已归档章程中获授权的人类或已配置的操作员。

## 环境检查

当 Host 挂载了 `ctx.environments` 时，`queryEnvironments` 为每个运行中的环境返回一个样本：累计 CPU 秒数、已用磁盘、观察到的实例退出次数，以及窗口内的出站请求数与拒绝数。当样本发现运行中的环境其实例并未运行时，Host 统计一次实例退出，并根据 `egress/audit` 统计出站请求；样本不含凭据或 Host 路径。监控进程依据已校验的阈值触发四条规则：`environment-cpu-runaway`（平均核数在持续时间内高于上限）、`environment-disk-runaway`、`environment-crash-loop`（窗口内的实例退出次数）和 `environment-egress-flood`（窗口内的请求数或拒绝数）。

`suspendEnvironment` 是看门狗对环境唯一能做的变更。只有当审计流存储了谁提出请求及原因之后，Host 才会挂起运行中的环境；该记录无法存储时环境保持运行，操作结束后再存储结果。该挂起是一个保持标记：此后每次租约都以 `ENVIRONMENT_INVALID_STATE` 失败，直到人类通过 `ctx.environments.releaseHold` 释放。请求之后，监控进程在冷却时间内不再处理同一环境。缺少 `ctx.environments` 或审计流时，`queryCapabilities` 不声明这些操作，监控进程只发出告警。包配置与审计记录见[包契约](../../packages/experimental/watchdog/README.zh.md#environment-checks)和[人类收件箱契约](../../packages/experimental/human-inbox/README.zh.md#audit-stream)。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [ResidentId](resident.zh.md)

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

Types: [ResidentId](resident.zh.md)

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
