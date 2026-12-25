---
description: "常驻工作的独立看门狗：单独的监视进程检测 Host 宕机、卡住的轮次、重复工具调用和失控花费，并且只通过受限控制接口行动。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-watchdog

[English](README.md) | 中文

## 概述

看门狗在 Host 进程之外监视常驻工作。监视进程轮询 Host 的存活状态、运行中的轮次和花费；它取消卡住或循环的轮次，暂停超支的常驻智能体，在外部发送过多后限制自主级别，并将干预记录为 `watchdog_incident`。它收到 Session 标识、时间和工具摘要，从不接触消息内容或凭据。Host 侧的 `ctx.watchdog` 提供只读查询和受限控制操作；`installBusLoopDetector` 冻结陷入循环的 `ctx.agentBus` 线程；CPU 或磁盘失控、崩溃循环或出站洪泛的环境通过一项记入人类收件箱审计流的操作被挂起。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 挂载 Host 侧

在启用了 Connection、Gateway 和 SessionQuery 的 Host profile 中挂载插件。将 32 个随机字节编码为小写十六进制，放入 `ORSUS_WATCHDOG_TOKEN`。在 `ORSUS_WATCHDOG_TOKEN_EXPIRES_AT` 中设置未来 24 天内的 Unix 毫秒到期时间。卸载 Host 的看门狗插件会立即撤销当前凭据。轮换时，用新令牌启动 Host 插件和监视器，并在 Host 上设置新到期时间。

```yaml
- name: '@moonweaveai/orsus-experimental-watchdog'
  config:
    externalSendTools: [send_email]
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `operators` | `[]` | 接收 Host 全局警报的明确获授权人类候选主体。 |
| `alertRetrySeconds` | `60` | 重试待处理警报的间隔秒数，必须是正整数。 |
| `holdReasonMaxChars` | `500` | 1 到 2000 的整数：被挂起环境的保持标记所存原因的最大字符数。原因先由审计流存储，其中的凭据值和 Host 路径已被遮蔽。 |
| `externalSendTools` | `[]` | 计为外部发送的工具名称。 |
| `tokenEnv` | `ORSUS_WATCHDOG_TOKEN` | 存放凭据的大写 `ORSUS_WATCHDOG_` 环境变量。Harness 子进程会从继承的环境中移除它。 |
| `tokenExpiresAtEnv` | `ORSUS_WATCHDOG_TOKEN_EXPIRES_AT` | 存放凭据到期时间的 Host 环境变量。 |
| `auditEgressAllows` | `true` | 是否把被允许的出站请求写入人类收件箱审计流，使其记录每一次出站决定；设为 `false` 则只保留拒绝和策略变更，它们始终写入。 |

### Host 侧总线环检测器

`installBusLoopDetector(ctx, options)` 从包根导出。Host 插件的 `apply` 不会调用它：已提供 `ctx.agentBus` 的组合需要在自己的插件中安装，例如 `installBusLoopDetector(ctx, { report: failure => ctx.logger.error(failure) })`。它返回 `{ dispose, idle }`，并随调用它的 fiber 一起释放。

每收到一个回复信封，检测器读取该信封的因果链（`causedBy`），范围限于 `windowMinutes`（默认 15）内最近的 `maxChainEnvelopes`（默认 32）个信封。正文至少有 `minContentLength` 个字符（默认 12），且与窗口内另一个这样的信封相似度达到 `similarityThreshold`（默认 0.85）的每个信封都会计数，与发送者和顺序无关。计数达到 `loopRepeatThreshold`（默认 4）时，检测器以 human 主体 `watchdog` 调用 `ctx.agentBus.freeze`，原因为 `bus-loop-repeat`。发送者交替且措辞各异的循环，以及链中间插入一个不相似的信封，都不会重置计数。人类解冻线程后，只有比检测器自己那次冻结更新的信封才会计数。

| 选项 | 默认值 | 含义 |
|---|---|---|
| `report` | 必填 | 接收检测器无法恢复的每个失败：`{ stage, threadId, error, outcome }`。请接到日志或运维通道。若它抛出异常，错误会写入 stderr，检测器继续运行。 |
| `loopRepeatThreshold` | `4` | 触发规则的相似信封数。最小为 2。 |
| `windowMinutes` | `15` | 信封 `createdAt` 的窗口。 |
| `similarityThreshold` | `0.85` | 含边界的相似度，范围 `(0, 1]`。 |
| `minContentLength` | `12` | 去除首尾空白后的正文长度低于此值的信封不参与比较。 |
| `maxChainEnvelopes` | `32` | 两两比较的最近因果链信封数。 |
| `failureBackoffSeconds` | `60` | 检查失败的线程在信封时钟上经过多少秒后才再次检查。 |
| `maxTrackedThreads` | `1024` | 记住退避和最近冻结时间的线程数；最旧的会被丢弃。 |
| `contentSimilarity` | token 余弦 | 自定义相似度。结果为 NaN 或超出 `[0, 1]` 时，该次检查失败并被报告。 |
| `freezeActor` | human `watchdog` | 传给 `agentBus.freeze` 的主体。 |

失败可见，而非静默。总线拒绝的冻结（例如 `freeze-forbidden`）会被报告，线程保持打开；退避期过去之前，检测器不会对该线程重复执行冻结、线程或读取调用。退避和解冻后的截止时间比较的是信封的 `createdAt`，因此假定总线时钟不会倒退。冻结之后 `watchdog.freezeThread` 或 `watchdog.notify` 的拒绝会连同冻结结果一并报告，并注明告警状态未知；告警不会重试。存在 `ctx.watchdog` 时，检测器通过 `ctx.watchdog.notify` 告警。只有总线冻结成功时，告警标题才写 `frozen`；总线报告线程已冻结或已关闭时使用其他标题。

总线有自己的保护：完全相同的有向边重复和线程 token 预算耗尽都会在本检测器看到之前冻结线程。本检测器在整条因果链上增加内容相似度信号，不替代这两者。

### 运行监视器

监视器是由 [watchdog profile](../watchdog-profile/README.zh.md) 通过 `orsus` 启动的独立进程。它挂载 `@moonweaveai/orsus-experimental-watchdog/monitor`，不注入任何 Host 服务。

| 字段 | 默认值 | 规则 |
|---|---|---|
| `hostHeartbeatTimeoutSeconds` | `60` | 超过该时长没有 Host 心跳：每次宕机记录一次 `host-heartbeat-missing` 事件。 |
| `stuckTurnMinutes` | `30` | 超过该时长没有事件的轮次被取消（`turn-stuck`）。 |
| `loopRepeatThreshold` | `4` | 一个轮次内同一工具以相同参数摘要出现该次数即取消该轮次（`loop-repeat-threshold`）。 |
| `breakerWindowMinutes` | `15` | 窗口内记录的成本超过 `dailyCostLimitUsd * window / 1440` 的常驻智能体被暂停准入（`spending-rate-breaker`）。 |
| `externalSendRateLimit` | `5` | 最近一分钟内的外部发送超过该值时，把常驻智能体降到级别 1；不知道常驻智能体时取消该轮次（`external-send-rate`）。 |
| `checkIntervalSeconds` | `5` | 两次巡检之间的时间。 |
| `restartOnHeartbeatTimeout` | `false` | 宕机后向监视进程发送 `SIGTERM`，交由其监督者重启。 |
| `hostUrl` | `http://127.0.0.1:3080` | Host Gateway 的回环源地址。 |
| `requestTimeoutSeconds` | `10` | 单个 Host 请求的期限。 |
| `tokenEnv` | `ORSUS_WATCHDOG_TOKEN` | 保存与 Host 相同凭据的大写 `ORSUS_WATCHDOG_` 环境变量。 |
| `environmentChecks` | `true` | 按下列四条规则监视环境；需要带有 `ctx.environments` 的 Host。 |
| `suspendEnvironments` | `true` | 触发环境规则时挂起该环境；为 `false` 或 Host 无法挂起时，只发出告警。 |
| `environmentWindowMinutes` | `10` | 恢复次数与出站请求计数的窗口，1–1440。 |
| `environmentCpuCores` | `2` | 平均核数超过该值即视为 CPU 失控（`environment-cpu-runaway`）。 |
| `environmentCpuSustainedSeconds` | `120` | CPU 速率须持续高于上限多少秒才触发规则。 |
| `environmentDiskLimitMiB` | `20480` | 磁盘（MiB）超过该值时环境触发 `environment-disk-runaway`。无法测量的磁盘从不触发。 |
| `environmentCrashLoopRestarts` | `5` | 窗口内意外的实例退出次数（至少 2）达到该值时触发 `environment-crash-loop`。 |
| `environmentEgressRequestLimit` | `1000` | 窗口内出站请求数达到该值时触发 `environment-egress-flood`。 |
| `environmentEgressDeniedLimit` | `100` | 窗口内被拒绝的出站请求数达到该值时触发同一规则；超过请求上限时监视器拒绝启动。 |
| `environmentSuspendCooldownMinutes` | `15` | 提出挂起请求后，监视器在多少分钟内不再处理该环境，1–1440。 |

### Host 服务

`ctx.watchdog` 提供受限的 `watchdog.*` Remote 方法。现有 `freezeThread`、`lowerAutonomy` 和 `notify` 保留仅记录的确认响应。`queryCapabilities()` 声明新增的所有者确认操作；监视器只在 Host 声明支持时使用。旧 Host 保留仅记录的行为。 Host 服务还会监听 `autonomy/untrusted-send-drafted`：不可信输入之后被自治层存为草稿的每次外部发送，都会存为一条 `goal-hijack-detected` 事件（动作 `notify`）。证据只包含工具名、动作类别和 Session，不含参数。Session 首次请求工具时，若其 resident（或最近的已绑定祖先的 resident）为 `archived`，还会存为一条 `archived-identity-acted` 事件（动作 `notify`）；每个 Session 与 resident 只产生一条事件，证据只包含工具名和 Session，不含参数。没有 resident 注册表或绑定服务时不记录此类事件。

| 方法 | 作用 |
|---|---|
| `heartbeat()` | 存活状态和 Host 时钟。 |
| `queryActiveTurns()` | 运行中的轮次，含最后事件的确切序号和时间、工具名称及其参数的 SHA-256 摘要，以及外部发送计数。 |
| `queryDutyLedger({ residentId, windowMinutes, limit })` | 读取一名常驻智能体过去 1–1440 分钟的准入结果和已测费用（含职责与私信准入），最多 100 条。费用未知或 Duty 服务不可用时使用 `null`。结果标明是否截断。 |
| `queryBudgetRates({ windowMinutes })` | 比较每名常驻智能体的已测费用小计与每日预算。它读取 [Duty 记录的轮次用量](../duty/README.zh.md#usage-recording)（含私信轮次），并将没有报告费用的轮次计为未测。所有轮次均未测时，小计为 `null`。 |
| `cancelTurn({ sessionId, turnId, lastEventSeq })` | 根据观测中的确切 Session、轮次和事件序号取消，并保留智能体收件箱。出现后续事件或轮次被替换时返回 `accepted: false`。第一个事件的序号使用 `0`。 |
| `freezeThread({ threadId })` | 存储请求并发出 `watchdog/thread-frozen`。返回 `{ recorded: true, enforced: false }`；强制冻结请使用 `enforceFreezeThread`。 |
| `pauseAdmissions({ target })` | 以 `watchdog` 参与者身份调用 `ctx.duties.pause`。`target` 是一个常驻智能体 id；拒绝 `'all'` 和 circle 目标。 |
| `lowerAutonomy({ residentId })` | 存储级别 1 上限请求并发出 `watchdog/autonomy-lowered`。返回 `{ recorded: true, enforced: false }`；强制执行上限请使用 `enforceLowerAutonomy`。 |
| `notify({ item })` | 在 `watchdog_incident` 域中存储事件并发出 `watchdog/alert`。返回 `{ recorded: true, enforced: false, incidentId }`；投递失败时保持待重试。 |
| `queryCapabilities()` | 声明支持的所有者确认操作，不改变心跳响应。 |
| `enforceFreezeThread({ threadId, residentId })` | Resident 验证确切的 Session 绑定，持久保存冻结，并保留待处理输入取消轮次。 |
| `enforceLowerAutonomy({ residentId, sessionId })` | Autonomy 验证已观测绑定并持久保存 L1 上限，在动作准入时复核。 |
| `deliverNotification({ item })` | 按 id 只存储一次事件，并确认其 Human Inbox 投递。投递失败时保持待处理。 |
| `queryEnvironments({ windowMinutes })` | 运行中环境的样本：累计 CPU 秒数、磁盘 MiB 或 `null`、观察到的实例退出次数，以及窗口内的出站请求数与拒绝数。没有 `ctx.environments` 时为空。 |
| `suspendEnvironment({ environmentId, rule, reason })` | 在审计流存储请求之后挂起一个运行中的环境，并保持挂起直到人类释放。环境未知或未运行时返回 `{ recorded: false, enforced: false }`。见[环境检查](#environment-checks)。 |

所有者确认操作只在所有者确认后返回 `enforced: true`。所有者不可用或绑定失效时返回 `{ recorded: false, enforced: false }`；意外的所有者故障会拒绝调用。只有通过验证的当前人格页面人类编辑者，才能通过相应所有者服务解除 Resident 冻结或 Autonomy 上限。

常驻智能体警报使用其当前章程升级对象中目前获授权的人类。Host 全局警报使用明确配置并经过授权检查的 `operators`。收件人授权为空或不可用时，投递保持待处理。Host 每隔 `alertRetrySeconds`（默认 60）秒重试待处理警报；Human Inbox 按事件 id 去重。关闭事件存储前会等待直接通知和定时重试结束。

<a id="environment-checks"></a>
### 环境检查

监视器每轮调用 `queryEnvironments`，并对每个样本应用四条规则：`environment-cpu-runaway`、`environment-disk-runaway`、`environment-crash-loop` 和 `environment-egress-flood`。阈值即上文经过校验的监视器字段。当样本发现运行中的环境其实例并未运行时，Host 统计一次实例退出（每次中断只算一次；两次采样之间的退出看不到），并根据 `egress/audit` 统计出站请求，按一分钟分桶最多保留 1440 分钟，并从 `ctx.environments.stats` 读取 CPU 与磁盘。

触发规则后调用 `suspendEnvironment`，这是唯一会改变环境的操作。Host 在运行中的环境里查找该环境，先在人类收件箱审计流中存储一条 `environment-control` 记录（执行者 `watchdog`、规则和原因），然后才调用 `ctx.environments.suspend(id, { force: true, hold })`。保持标记使该环境之后的每次租约都以 `ENVIRONMENT_INVALID_STATE` 失败，因此所有者的下一次工具调用无法恢复它；人类通过 `ctx.environments.releaseHold` 释放，之后的下一次租约才会恢复它。原因写入 `detail.reason`（必要时脱敏并截断），不会使调用失败。该记录无法存储时，调用以 `WATCHDOG_AUDIT_FAILED` 失败，环境保持运行。随后存储结果（`suspended`，或带所有者错误码的 `failed`）；缺失结果记录时会写日志。没有 `ctx.environments` 或 `ctx.humanInbox.auditStream` 时，调用以 `WATCHDOG_ENVIRONMENT_CONTROL_UNAVAILABLE` 失败，`queryCapabilities` 也不声明该操作。监视器记录动作为 `suspend-environment` 的事件，挂起未发生时记录为 `notify`，并在 `environmentSuspendCooldownMinutes` 内不再处理该环境。

Host 插件还会把每个 `environment/lifecycle` 事件，以及每次出站拒绝、策略变更、污点变更和隧道撤销追加到审计流；`auditEgressAllows` 为 `true` 时也包含被允许的出站请求。记录以脱敏形式存储：其中的凭据值和 Host 路径变为占位符。生命周期记录含环境与所有者 id、事件类型及其事实（原因、快照 id、保持标记的提出方）。出站记录含组件、动作、目标主机或服务、决定、姿态、污点标志、错误码、已知时的 agent id 与 HTTP 方法，以及策略给出的原因文本。`environment-control` 记录含规则和监视器给出的原因。因此对形似凭据的主机名的被拒请求，会连同决定一起存储，目标为 `[redacted-credential]`。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节</summary>

Host 根据 Session 事件跟踪运行中轮次的标识、末尾事件序号和时间，以及工具参数摘要。SessionQuery 复核活动 Session 的确切游标，无需复制事件或计算投影。查找常驻智能体后，Host 再次复核游标和轮次，只返回看门狗字段。插件启动时已在运行的轮次，要到下一次 `turn/start` 才会被观察到。

SDK 通过回环地址调用 `POST /api/watchdog/<method>`。Connection 以常量时间比较专用 bearer 令牌，并将确切的看门狗一元调用路由保留给 Host 私有 Peer。Gateway 在分派前复核端点授权和凭据是否有效，控制器也要求调用来自同一个私有 Peer。以浏览器所有者身份认证的请求无法进入该控制器，看门狗凭据也无法访问 Host 的其他端点。请求体上限为 64 KiB。

`evaluateBusCausalLoop` 是针对一条线程实录的纯函数。`installBusLoopDetector` 通过 `ctx.effect` 注册监听器。监视器每个间隔执行一次巡检。它先探测心跳；Host 宕机期间跳过其余查询，并通过 `onIncident` 日志行为每次宕机记录一个事件，因为 Host 无法存储它。监视器会报告控制请求错误。如果下一次巡检仍触发规则，监视器会重试失败或被拒绝的干预。监视器只记录已获接受的干预，在轮次或常驻智能体脱离违规状态前会抑制重复干预。已测费用小计超过预算时可以触发熔断。预算为零时，任何已测的正数费用都会触发熔断。监视器只有在一次完整观测确认费用在预算内后，才会再次尝试暂停该常驻智能体。规则是 `rules.ts` 中的纯函数。`evaluateGoalHijack` 和 `evaluateRogueAgent` 实现 ADV-01 和 ADV-10 检查的前半部分；目前没有监视巡检调用它们。

事件存放在 `watchdog_incident` 存储域（版本 1）中，包含表 `watchdog_incidents`、`frozen_threads` 和 `autonomy_caps`。

</details>

<a id="further-exploration"></a>
## 延伸阅读

- [Watchdog profile](../watchdog-profile/README.zh.md) 启动监视器。
- [Agent bus](../agent-bus/README.zh.md) 保存线程并冻结它们。
- [Duty](../duty/README.zh.md) 提供 `pause` 和成本账本。
- [Resident](../resident/README.zh.md) 提供章程和预算。
- [Connection](../../client/connection/README.zh.md) 负责受限一元 Peer 的准入。

<a id="model-experience"></a>
## 模型体验

无，因为看门狗不向模型请求添加提示、工具或消息。

#### KV Cache 影响

本包不增加请求 token，因此既不延长也不破坏可复用的前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些是当前包的约束，不是任务积压列表：

- **旧确认响应保留仅记录语义。** `freezeThread` 和 `lowerAutonomy` 记录请求但不执行限制。`notify` 尝试收件箱投递，同时保留仅记录的响应。请使用已声明支持的所有者确认操作获取执行或投递确认。
- **总线环检测是词面相似且只看单条因果链。** 默认相似度是 token 与字符三元组计数的余弦，不是内容 embedding；设计要求 embedding，但此代码树中没有不经过付费模型路由的 embedding。词汇重合很少的改写会被漏掉；可提供 `contentSimilarity` 来改变这一点。每个尖端信封只比较一条 `causedBy` 链：分散在兄弟分支上，或在同一线程中以新的根信封重新开始的循环不会被计数。总线没有更窄的读取，因此检测器在每个回复信封上读取整条线程实录。
- **只有 `agentBus.freeze` 会强制执行总线冻结。** 检测器调用的 `watchdog.freezeThread` 和 `notify` 只记录（`enforced: false`）。若总线拒绝冻结，线程继续运行，只有 `report` 会显示。检测器的可调项传给安装函数，不从 `cordis.yml` 读取；插件 Config 封装尚未提供。记住的线程超过 `maxTrackedThreads` 后，最旧的冻结时间会被丢弃，此后解冻的该线程会把窗口内旧的循环信封再次计入。
- **旧 Host 仅记录外发上限请求。** 未声明支持强制执行时，监视器将动作记录为 `notify`。后续巡检会重试未确认的上限，每个轮次的每条规则只通知一次；发现查询失败时保留上次已知能力。
- **监视规则仍然不会冻结线程。** 没有监视巡检调用 `freezeThread` 或请求全局停止。Host 侧的 `installBusLoopDetector` 在安装后通过 `ctx.agentBus` 冻结；Host 插件的 `apply` 不会安装它。`evaluateGoalHijack` 和 `evaluateRogueAgent` 是没有任何监视巡检调用的规则函数，`global-stop` 只是动作名。ADV-01 与 ADV-10 测试是规则单元测试，不是端到端遏制。
- **宕机警报等待恢复。** 监视器在内存中保留带稳定事件 id 的未投递警报，并在恢复后重试。停止监视器会丢失这些未发送警报；Host 会持久重试已存储的事件。
- **精确序号取消可能被拒绝。** 观测之后只要有事件到达，`cancelTurn` 就会拒绝，因此非常繁忙的循环轮次可能持续被拒绝，直到某次巡检观测到安静时刻。监视器每次巡检都会重试。
- **取消原因不会归属。** Agent 取消原因没有供看门狗使用的自由文本字段，因此 `reason` 只出现在事件中，不出现在 Session 的 `turn/end` 记录中。
- **暂停只覆盖一名常驻智能体。** `pauseAdmissions` 接受一个常驻智能体 id。v1 不提供暂停所有常驻智能体或某个 circle。
- **单个失败的 Session 被跳过。** `queryActiveTurns` 记录读取失败的 Session 并返回其他 Session；该 Session 在下一次成功读取前不被观测。
- **重启是一个信号。** `restartOnHeartbeatTimeout` 发送 `SIGTERM`；需要监督者重启进程。
- **常驻智能体归属。** 子轮次沿 `parentSession` 查找最近的未归档常驻绑定。`residentSessionId` 标识用于强制执行上限的祖先 Session。没有常驻绑定的 Session 链会被取消轮次。
- **环境控制只有挂起。** 看门狗从不停止、销毁或恢复环境。它的挂起会一直保持，直到人类调用 `releaseHold`；之后冷却时间会推迟下一次挂起。崩溃循环规则统计样本观察到的退出，因为环境服务没有退出事件：在两次采样之间退出并重启的实例不会被发现。每个被允许的出站请求各写一条记录，繁忙的环境会使审计流快速增长；`auditEgressAllows: false` 和收件箱的 `auditRetentionDays` 可以限制它。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 —— 点击展开</summary>

无。

</details>
