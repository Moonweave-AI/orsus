---
description: "为模型调用、工具调用与智能体步骤生成 OpenTelemetry GenAI span，并输出环境 CPU、内存、磁盘与出站指标，经共享 OTLP 通道导出；默认关闭。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-otel-genai

[English](README.md) | 中文

## 概述

把 Session 事件日志转成 OpenTelemetry GenAI span（智能体回合、智能体步骤、模型调用、工具调用），并读取环境服务得到 CPU、内存、磁盘与出站决策指标，再经 [`ctx.otel`](../../telemetry/otel/README.zh.md) 的 span 与指标通道导出两者。它默认关闭，不增加任何模型可见文本；除非设置 `captureContent`，提示、回复及工具参数或结果文本绝不会进入 span 或指标，即便开启也会移除凭据与 Host 路径。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时选择

当运维人员希望在 OpenTelemetry collector 中查看模型延迟、token 用量、工具结果与环境资源用量时挂载本插件。先挂载 [`@moonweaveai/orsus-otel`](../../telemetry/otel/README.zh.md) 与 Session 存储；设置 `metricsUrl` 时再挂载环境服务（统计出站次数时还需挂载出站服务）。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-otel-genai'
  config:
    enabled: true
    tracesUrl: https://collector.example.com/v1/traces
    metricsUrl: https://collector.example.com/v1/metrics
    headers:
      authorization: Bearer <collector token>
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `false` | 总开关。为 `false` 时插件不分配上报器、定时器或监听器，也不读取任何 URL。 |
| `tracesUrl` | 无 | 完整的 OTLP traces 端点。仅在设置后导出 span。 |
| `metricsUrl` | 无 | 完整的 OTLP metrics 端点。仅在设置后导出环境指标。 |
| `headers` | `{}` | 两个端点共用的显式请求头；不继承环境中的凭据。 |
| `timeoutMillis` | `10000` | 单次导出请求允许的毫秒数。 |
| `captureContent` | `false` | 清洗后把提示、回复及工具参数或结果文本附加到 span。需要 `tracesUrl`。 |
| `maxContentChars` | `4096` | 每个被捕获文本值保留的字符数。 |
| `shutdownTimeoutMillis` | `5000` | 拆除时等待最终指标采集与两个通道排空的毫秒数；超时则告警并放弃其余导出。 |
| `processor.maxQueueSize`、`processor.maxExportBatchSize`、`processor.scheduledDelayMillis` | `2048`、`512`、`5000` | span 批处理；批大小不得超过队列大小。 |
| `metrics.intervalSeconds` | `60` | 对每个运行中环境两次采集之间的秒数。 |

未知键、未给 URL 就 `enabled`、非 `http(s)` 的 URL、没有 `tracesUrl` 的 `captureContent`，以及超过队列大小的批大小，都在加载时失败，不注册任何内容。

### Span

span 遵循 OpenTelemetry GenAI 语义约定 `1.37.0` 版（`GENAI_SEMCONV_VERSION`），该约定在上游处于 Development 状态。span 时间取自 Session 事件时间，因此重放日志得到相同的 span。

| Span | 名称 | 来源事件 | 主要属性 |
|---|---|---|---|
| 智能体回合 | `invoke_agent <preset>` | `turn/start` 到 `turn/end` | `gen_ai.operation.name`、`gen_ai.conversation.id`、`gen_ai.agent.name`、`orsus.turn.number`、`orsus.turn.end_reason` |
| 智能体步骤 | `orsus.agent.step` | `step/start` 到 `step/end` | `orsus.turn.number`、`orsus.step.number` |
| 模型调用 | `chat <model>` | `step/start` 到 `assistant/message` | `gen_ai.provider.name`、`gen_ai.request.model`、`gen_ai.response.model`、`gen_ai.response.finish_reasons`、`gen_ai.usage.input_tokens`、`gen_ai.usage.output_tokens` |
| 工具调用 | `execute_tool <name>` | `tool/call` 到 `tool/result` | `gen_ai.tool.name`、`gen_ai.tool.call.id`、`gen_ai.tool.type`、`orsus.tool.effect_kind`、`error.type` |

`<name>` 仅当该工具已在 `ctx.tools` 注册时才是工具名；调用其他名称一律导出为 `unknown_tool`，因此模型生成的文本不会成为 span 名称或属性。`gen_ai.usage.input_tokens` 把未缓存、缓存读取与缓存写入的输入 token 合计。以错误结束的 span 状态为 `ERROR`，并带低基数的 `error.type`（工具的失败码、`model_call_failed`、`turn_error` 或 `session_closed`）；自由文本的失败原因绝不导出。

### 指标

所有指标以 delta 时间性导出，因此已停止或已销毁的环境不再上报。

| 指标 | 单位 | 来源 |
|---|---|---|
| `orsus.environment.cpu.time` | `s` | 每个运行中环境的 `ctx.environments.stats()` |
| `orsus.environment.memory.usage` | `By` | 同上 |
| `orsus.environment.disk.usage` | `By` | 同上，提供方可测量时 |
| `orsus.environment.egress.decisions` | `{decision}` | `egress/audit` 事件，按 `orsus.egress.decision`、`orsus.egress.component` 与 `orsus.egress.posture` 区分 |

属性为环境 id、所有者类别与提供方类别。所有者 id、镜像、出站目标与 Host 路径绝不作为属性。

### 内容捕获

设置 `captureContent: true` 后，span 增加 `gen_ai.input.messages`（上一次模型回复以来的用户文本，以及按调用 id 区分的 `tool_call_response` 部分）、`gen_ai.output.messages`（助手文本与工具调用；推理块不导出）、`gen_ai.tool.call.arguments` 与 `gen_ai.tool.call.result`。每个值先经过 `scrubCaptured`：bearer 令牌、API 密钥形态、JWT、私钥块、URL 凭据、含密钥名的赋值以及绝对 Host 路径（含非 ASCII 段与 `file://` URL）都被替换，文本在 `maxContentChars` 处截断且不拆开代理对。图片与文件绝不导出。

<a id="understand-the-implementation"></a>
## 理解实现

`GenAiSpanRecorder`（`src/spans.ts`）把 `session/event` 折叠成每个会话一棵打开的 span 树，并在会话销毁或插件停止时，把仍打开的 span 结束在该会话最近一个事件的时间。`observeEnvironments` 与 `createEgressDecisionCounter`（`src/environment-metrics.ts`）创建指标：可观测指标在插件的时钟定时器采集时运行，计数器则随 `egress/audit` 递增，与环境服务无关。`src/scrub.ts` 保存模式列表。`src/index.ts` 校验 `Config`，通过 `ctx.otel.createTraceReporter` 与 `ctx.otel.createMetricReporter` 建立上报器，持有采集定时器（`createOtelGenAiPlugin({ clock })` 在测试中接收假时钟），并在拆除时排空两个通道。插件只读取已追加的事件，不增加持久化类型，也不增加 Session 事件。

<a id="further-exploration"></a>
## 延伸阅读

- [OTel 子系统](../../../docs/subsystems/otel.zh.md)：通道归属以及 span 与指标通道。
- [`@moonweaveai/orsus-otel`](../../telemetry/otel/README.zh.md)：本插件使用的导出器与上报器。
- [环境包](../environment/README.zh.md)：`ctx.environments.stats()` 与计量间隔。

<a id="model-experience"></a>
## 模型体验

### OpenTelemetry GenAI 导出

#### 模型看到什么

什么都看不到。插件不注册工具、提示文本或 `SessionEventMap` 事件，只读取已追加的事件。

#### Token 影响

无直接 token 影响。

#### KV Cache 影响

本包不追加或修改任何模型可见消息，因此已有的提示前缀仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **出站是决策次数，不是字节数。** 出站服务记录允许与拒绝决策，但不记录传输字节，因此 `orsus.environment.egress.decisions` 是唯一的出站指标。
- **约定版本已固定。** GenAI 约定在上游处于 Development 状态；属性名遵循 `1.37.0`，约定变化时可能需要修订。
- **捕获基于模式匹配。** 开启 `captureContent` 时，没有可识别前缀或字段名的凭据，或不以分隔符或 `file://` 开头的路径，可能进入 span；处理特殊密钥的会话请保持关闭。
- **工具名取全局注册表视图。** 仅为某个智能体作用域注册的工具会导出为 `unknown_tool`。
- **崩溃时未结束的 span 会丢失。** span 只在结束时导出；未经拆除就停止的 Host 会丢弃仍打开的 span。
- **不重放 Session 历史。** 只追踪插件挂载期间追加的事件，不导出恢复的历史。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

span 样例位于 `tests/fixtures/*.expected.json`；仅在修改记录器时一并修改。测试用内存导出器替换真实导出器，并用假时钟驱动采集。

</details>
