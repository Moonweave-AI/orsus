# 编写触发源

[English](writing-a-trigger-source.md) | 中文

触发源把外部发生的事情转换为交给 [duty 准入](../subsystems/duty.zh.md)的 `TriggerEvent`。`packages/experimental/duty/src/sources` 中的四个适配器（心跳、定时、webhook 与 space-event）是参考实现。

## 选择接入点

| 发生的事情 | 接入点 | 示例 |
|---|---|---|
| 由触发源自己拥有的定时器 | 通过 `ctx.duties.registerSource` 注册的 `TriggerSource` | `createDutyHeartbeatSource` |
| 持久的 cron 或固定频率计时 | 调用 `ctx.duties.deliver` 的 Host `scheduleDispatch` 所有者 | `registerDutySchedules` |
| Host 事件 | 在 `start` 中订阅并返回取消订阅函数的 `TriggerSource` | `createDutySpaceEventSource` |
| 已认证的提供方投递 | 调用 `ctx.duties.deliver` 的受信 webhook 规则 | `createDutyWebhookRule` |

## 配置 duty 定时触发器

1. 按文档挂载 duty 插件及其 Host 前置服务。插件拥有定时注册，并在需要时挂载 Host 调度提供方。
2. 每个 duty 触发器必须在 `cron` 与 `everyMinutes` 中选择一个，并可设置 `jitterMinutes`（默认 0）。Cron 使用 `timeZone`（默认 UTC）。分钟数必须为整数；间隔必须为正，抖动必须非负。
3. 通过 `ctx.residents` 创建、修订或归档常驻智能体；duty 插件通过变化订阅刷新定时配置。无效的启动配置会拒绝加载；无效修订会停止调度并记录错误，直到修正。
4. 使用 duty 包内的定时测试验证重启补发和投递失败。失败投递会保留待处理发生和持久失败元数据，并记录警告；刷新或重启前应先检查准入。 验证静默时段跨重启保留名义发生和持久唤醒时间，且没有 Duty 重试定时器。自定义适配器应向准入传入 `{ deferredRedelivery: 'caller' }`，推迟时返回 `{ retryAt: decision.until.toISOString() }`，对 activated 或 coalesced 结果先等待 Session 刷盘，再确认游标。

## 事件规则

- 将 `kind` 设为真实来源，因为准入根据 `kind` 与经验证的作者身份分配 `trust`，生产者的声明只能降低它：`webhook`、`feed`、`channel`、`connector`、`page` 及未知类型为 `untrusted`；`heartbeat`、`schedule`、`space-event` 和 `automation` 均上限为 `internal`（`capAtInternal`：`verified` 降为 `internal`，`untrusted` 保持 `untrusted`）；在 `principal` 中携带带品牌标识的 `TriggerPrincipalId` 的 `owner` 与 `chat` 项，仅在通过已挂载的 Host 服务（`spaceRegistry`、`resolveLocalSpaceOwner` 或 `org`）或 `DutyServiceOptions.isOwnerPrincipal` 通过活跃所有者验证时，才保留至多其声明的信任级别（含 `verified`），否则默认拒绝并降为 `untrusted`；不含 `principal` 但携带指向活跃且未归档同行常驻 agent 的 `authorResident` 的 `chat` 项上限为 `internal`，其余 `chat` 项均为 `untrusted`。
- 外部事件源（webhook、channel、connector、feed）通过 `@moonweaveai/cantilune-experimental-duty` 的 `createCloudEventParser` 规范化：它构造 CloudEvents 1.0 信封、`untrusted` 触发事件，以及 `[type, source, id]` 形式的 `dedupeKey`。
- 同一发生事件被重复投递时，`dedupeKey` 必须保持稳定，准入才能丢弃重复事件。
- 仅当事件指明了常驻 agent（例如提及）时才添加 `targets`；否则由准入按 duty 的触发器规格路由。
- 用 `topicHint` 生成线程主题键。
- 由代码根据 Host 记录构造 payload；不要把提供方文本放在常驻 agent 会当作指令读取的位置。

## 测试

传入假时钟（`@moonweaveai/cantilune-agent-loop-testkit` 的 `createFakeClock`）与注入的 `random`，推进时钟，断言发出的事件与停止函数。断言停止后所有定时器与订阅都被清除。webhook 适配器使用录制的提供方负载。
