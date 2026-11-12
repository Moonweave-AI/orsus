# 编写触发源

[English](writing-a-trigger-source.md) | 中文

触发源把外部发生的事情转换为交给 [duty 准入](../subsystems/duty.zh.md)的 `TriggerEvent`。`packages/experimental/duty/src/sources` 中的四个适配器是参考实现。

## 选择接入点

| 发生的事情 | 接入点 | 示例 |
|---|---|---|
| 由触发源自己拥有的定时器 | 通过 `ctx.duties.registerSource` 注册的 `TriggerSource` | `createDutyHeartbeatSource` |
| Host 事件 | 在 `start` 中订阅并返回取消订阅函数的 `TriggerSource` | `createDutySpaceEventSource` |
| 持久的周期定时 | 调用 `ctx.duties.deliver` 的 Host 周期分发 owner | `registerDutySchedules` |
| 已认证的提供方投递 | 调用 `ctx.duties.deliver` 的受信 webhook 规则 | `createDutyWebhookRule` |

## 事件规则

- `trust` 取决于谁授权了这些数据：Host 写入的数据为 `internal`，仅当 Host 配置明确指定时才为 `verified`，其余为 `untrusted`。
- 同一发生事件被重复投递时，`dedupeKey` 必须保持稳定，准入才能丢弃重复事件。
- 仅当事件指明了常驻 agent（例如提及）时才添加 `targets`；否则由准入按 duty 的触发器规格路由。
- 用 `topicHint` 生成线程主题键。
- 由代码根据 Host 记录构造 payload；不要把提供方文本放在常驻 agent 会当作指令读取的位置。

## 测试

传入假时钟（`@moonweaveai/dsh-agent-loop-testkit` 的 `createFakeClock`）与注入的 `random`，推进时钟，断言发出的事件与停止函数。断言停止后所有定时器与订阅都被清除。webhook 适配器使用录制的提供方负载。
