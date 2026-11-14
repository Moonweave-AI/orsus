---
description: "信号管道：把信息流、消息、webhook、Space 与 A2A 输入归一成聚类、打分后的故事，并向每个关注职责投递一份简报，另有按影响路由的重新规划提案。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-signals

[English](README.md) | 中文

## 概述

`ctx.signals` 把信息流、消息、webhook、Space 事件与 A2A 任务归为故事。聚类要求至少两个共同正文标签，以及在 72 小时时间跨度内相似的本地词元嵌入。每个匹配的关注职责在相关度与接收者授权检查后收到带外框的简报。`ctx.replans` 把故事变成对项目图的已存修改提案：低影响提案等待圈子协调人，其余提案进入负责人的收件箱。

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

### 何时使用

当多条来源描述同一件事、而常驻成员应看到一份简报而不是每条来源一个触发时，选用本包。其他包调用 `ctx.signals`。本包不抓取信息流、不读收件箱、不接收 webhook。调用方传入自己已经拿到的记录。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-signals'
  config:
    storyWindowHours: 72
    relevanceThreshold: 0.25
```

插件需要 `storageDomain`、`duties` 和 `residents`。每个可调项都有本包自有的默认值：

| 字段 | 默认值 |
|---|---|
| `storyWindowHours` | 72 |
| `noveltyWindowDays` | 30 |
| `relevanceThreshold` | 0.25 |
| `entityOverlapMin` | 1 |
| `embeddingSimilarityMin` | 0.55 |
| `embeddingDimensions` | 64 |
| `maxBodyChars` | 4000 |
| `maxTitleChars` | 200 |
| `maxSignalChars` | 100000 |
| `maxUrlChars` | 2000 |
| `maxDedupeChars` | 512 |
| `maxEntities` | 32 |
| `maxSignalsPerStory` | 10000 |
| `maxSignalsPerSource` | 20 |
| `maxStories` | 1000 |
| `maxSignals` | 10000 |
| `maxSourceChars` | 200 |
| `defaultCredibility` | 0.4 |
| `sourceCredibility` | `[]` |

`entityOverlapMin` 为 `1` 表示较小的实体集合被较大的集合包含。`sourceCredibility` 按存储的来源字符串精确匹配，例如 `feed:alpha`。未知配置键或重复的来源会在打开任一域之前抛出 `SignalsInvalid`。

### 使用服务

| 成员 | 作用 |
|---|---|
| `ingestFeed` / `ingestMessage` / `ingestWebhook` / `ingestSpace` / `ingestA2a` | 归一一条记录并存储、聚类、为故事打分；若匹配的关注职责尚未收过该故事，则投递一次触发。 |
| `signal` / `signals` / `story` / `stories` | 读取已存储的行。信号按 `publishedAt`、再按 id 排序。故事按 `firstSeen`、再按 id 排序。 |
| `route(id, descriptions)` | 重新为一条故事打分，并向尚未收过它的匹配关注职责投递。 |
| `recover()` | 清理过期行，挂接孤立信号，并使用已存分数重试未完成的路由。 |
| `close()` | 拒绝之后的调用。调用方随后关闭域。 |

消息存储要求有效章程授予其账号或会话的 `read` 或 `write` 权限。每次投递都会重新检查接收者的授权；私有范围不会与公开输入或其他私有范围聚类。会话 id 不作为实体。信息流、消息、webhook 与 A2A 的信任始终为 `untrusted`；Space 为 `internal`。

入库或调用 `route` 时传入描述，相关度才会把故事与目标、关键结果或项目作比较。关注职责用种类为 `signal` 的触发订阅，配置为 `{ entities?: string[], objectives?: string[] }`。未知键或非字符串列表会被记入日志，该触发被跳过。

<a id="re-plan-proposals"></a>
### 重新规划提案

第二个插件 `createReplanPlugin`（名称 `signals-replans`，默认实例 `replanPlugin`）提供 `ctx.replans`。它需要 `storageDomain`、`signals`、`residents`、`org` 和 `humanInbox`，并有一个必填字段 `ownerPrincipal`。它不属于 `signals` 插件，因此不加载它的部署不受影响。常驻成员据故事提出对项目图的修改：

```text
const proposal = await ctx.replans.submit({
  storyId, author: residentId, circleId,
  impact: { keyResults: [], projects: ['project-page-id'], scheduleDeltaDays: 1 },
  changes: [{ op: 'update', target: { kind: 'task', id: 'task-page-id' }, patch: { title: 'Renamed' } }],
  evidence: { signals: [signalId], summary: 'Why the plan should change.' },
})
```

| 成员 | 作用 |
|---|---|
| `submit` | 校验、存储并路由提案。负责人路线向收件箱投递种类为 `proposal` 的条目。 |
| `apply` / `reject` | 圈子协调人决定 `coordinator` 路线的提案。 |
| `settle` | 跟随负责人在收件箱对 `owner` 路线提案的决定。收件箱报告决定时插件会调用它。 |
| `proposal` / `proposals` / `metrics` | 读取已存的行，以及为门禁 G5 记录的采纳率与延迟指标。 |
| `registerApplier` | 项目图写入方在此注册并获得其撤销函数。 |
| `recover()` | 使逾期提案过期，把中断的应用标为失败，并重试尚未投递的负责人条目。插件启动时调用它。 |

只有以下情形都不成立时路线才是 `coordinator`；首个成立的情形存为 `routeReason`：影响列出关键结果（`key-result`），某项修改以里程碑为目标（`milestone`），`|scheduleDeltaDays|` 大于 `lowImpactMaxScheduleDeltaDays`（`schedule`），修改数超过 `lowImpactMaxChanges`（`size`），证据不受信任且 `untrustedRequiresOwner` 为 true（`untrusted`），或圈子除作者外没有协调人（`no-coordinator`）。其余提案都交给负责人。

作者的 `task` 自治级别至少为 1。智能体协调人的 `task` 自治级别至少为 3，且不能决定自己的提案；人类协调人没有级别检查。这两个级别是策略常量。负责人的决定经由收件箱：批准后以批准的人类作为 `approvedBy` 应用提案。

| 字段 | 默认值 |
|---|---|
| `ownerPrincipal` | 必填 |
| `lowImpactMaxScheduleDeltaDays` | 2 |
| `lowImpactMaxChanges` | 5 |
| `untrustedRequiresOwner` | true |
| `maxChanges` | 50 |
| `maxPatchChars` | 8192 |
| `maxSummaryChars` | 2000 |
| `maxEvidenceSignals` | 32 |
| `maxImpactEntries` | 64 |
| `maxIdChars` | 200 |
| `proposalTtlHours` | 168 |
| `maxOpenProposals` | 200 |
| `maxDiffChars` | 20000 |

未知键、空白负责人，或 `lowImpactMaxChanges` 大于 `maxChanges`，会在打开域之前抛出 `ReplanInvalid`。

<a id="understand-the-implementation"></a>
## 理解实现

信号与去重条目存储于域 `signal`，故事存储于 `signal_story`。两者分别提交。故事写入失败会留下由 `recover()` 挂接的孤立信号。重复入库会重试未完成的路由；显式描述会重新评分，省略描述则保留已存分数。

成员条件同时要求时间跨度不超过 `storyWindowHours`、至少两个共同锚点实体、重叠不低于 `entityOverlapMin`，以及余弦不低于 `embeddingSimilarityMin`。只有从压平正文提取的主题标签与提及成为实体；调用方列表不能提供成员资格。首条信号固定锚点。并列时依次优先重叠、余弦和较小的故事 id。超过 `maxSignalsPerStory` 或 `maxSignalsPerSource` 的匹配只增加 `overflow`，不存储。

`relevance = cosine * credibility * novelty`。余弦比较质心与描述文本；空列表为 0。可信度使用简报正文所属的首个来源，因此后续来源不能提高其权重。新颖度为 `1` 减去 `noveltyWindowDays` 内其他故事的最大余弦。

简报为首个已存信号正文和故事实体列表加上外框。压平移除标签与控制字符；`<` 变为全角。事件同时指定常驻成员和 `targetDutyId`。匹配订阅按常驻成员与职责合并。调用 Duty 前，Signals 在 `routedDuties` 中持久预留该组合。精确匹配的 `activated` 或 `coalesced` 决策保留预留；明确拒绝或延期则释放预留。Signals 负责静默时段重试，保留已存分数，并重新检查订阅和权限。启动恢复重试未预留的故事，包括中断的静默时段等待。

拼接前先限制原始 UTF-16 长度，压平前再检查码点限制。调用方实体受数量上限和每项 128 个 UTF-16 单元限制。Webhook 增量序列化受 `maxSignalChars` 个 UTF-16 单元与 64 层嵌套限制。去重键使用互不重合的 `raw:` 与 `sha256:` 命名空间（`maxDedupeChars` 至少为 71）。发布时间夹在 `[max(0, now - storyWindowHours), now]` 内。入库与恢复只保留故事窗口和新颖度窗口中较大者范围内、最多 `maxStories` 条故事，按最早时间淘汰故事及其信号和去重行。信号总数不超过 `maxSignals`，必要时按最早时间淘汰整个故事。清理后最多保留 `maxStories` 条未挂接信号；故事成员保留至其故事被淘汰。

### 提案存储与应用

提案存储于域 `replan_proposal`，只有一张以提案 id 为键的 `records` 表。提案先是 `proposed`，然后是 `applying`，最后是 `applied`、`rejected`、`expired` 或 `failed`。服务在调用应用方之前写入 `applying`，因此调用与结果之间发生崩溃会留下可见的预留；`recover()` 把它变为 `failed`，不会重试。应用方抛出异常同样产生 `failed`。两者都表示结果未知：应查找携带该提案 id 的修订。应用方收到 `proposalId`、修改列表和 `approvedBy`，必须把它们写入每个修订的元数据，并把 `proposalId` 当作幂等键。

服务检查的是修改本身，而不只是声明的影响：即使 `impact` 没有写出，以里程碑为目标的修改也会路由给负责人。`impact.scheduleDeltaDays` 与 `impact.keyResults` 是作者的声明，不会由补丁计算。证据信号必须存在，且设置了 `storyId` 时必须属于该故事；提案的信任取其中最弱的信任。`latencyMs` 从最早证据信号的接收时间算到提案创建。`acceptanceRate` 为 `applied / (applied + rejected + expired)`，不含 `failed`。

负责人条目显示压平后的摘要，以及 `basis.diff` 中按 `maxDiffChars` 截断的修改清单。收件箱投递不是幂等的：结果未知时重试可能产生第二个条目。

<a id="further-exploration"></a>
## 延伸阅读

- [职责](../duty/README.zh.md) 接纳 `signal` 触发。
- [常驻成员](../resident/README.zh.md) 持有关注职责，以及允许读取消息观察的范围授权。
- [存储域](../../storage/storage-domain/README.zh.md) 保存 `signal`、`signal_story` 与 `replan_proposal`。
- [人类收件箱](../human-inbox/README.zh.md) 承载负责人路线的提案。
- [组织](../org/README.zh.md) 指明圈子协调人。

<a id="model-experience"></a>
## 模型体验

### 信号简报

#### 模型看到什么

匹配的关注职责收到一条种类为 `signal` 的触发。载荷是单独一个文本块。外框之外的导语要求模型把正文当数据。不受信任的故事会在导语里写明。来源文本位于 `<untrusted-source>` 之内。本管道没有面向模型的工具。

#### Token 效果

一个故事对每个职责只产生一份简报，内容是首个已存信号压平后的正文和实体列表。同一故事里更晚的信号不会再增加一份简报。原始来源文本不会被抄进触发。

#### KV Cache 效果

一次投递向职责路径追加一条触发。入库不会改写更早的会话历史。已有接纳记录的重复去重键不会再次投递；未完成的路由仍可重试。

### 重新规划提案条目

#### 模型看到什么

提案服务没有面向模型的工具，也不向模型请求添加任何内容。负责人看到来自提出提案的常驻成员、种类为 `proposal` 的收件箱条目：一行写明路线原因的标题、压平为一行的作者摘要，以及修改清单。来自不受信任来源的常驻成员文本被当作数据展示，从不作为指令。

#### Token 效果

对模型没有影响。每个负责人条目包含一份摘要和一份修改清单，二者都受配置限制。

#### KV Cache 效果

无。提案不向 Session 追加内容。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 本包不从网络采集。调用方传入自己已经持有的记录。
- 相似度使用本地词元哈希，不是模型嵌入。
- 描述文本由调用方提供。本包不读取目标服务。
- 重新规划提案由独立的 `signals-replans` 插件存储；`signals` 插件不加载它，目前也没有 profile 加载它。
- 项目图没有写入接缝。图的提供方必须调用 `registerApplier`；在此之前，`apply` 与已批准的 `settle` 会抛出 `ReplanApplierMissing`，提案保持 `proposed`。
- 影响由作者声明。补丁内的日程偏移与关键结果影响不会被计算。
- 协调人路线的提案不会通知协调人；协调人通过 `proposals()` 找到它。
- 目前没有面向模型的工具来提交提案。
- 结果未知的应用不会自动重试。再次提交前，先在项目图中检查该提案 id。
- 消息权限把章程范围 id 与账号 id 或会话 id 比对。
- Space 与 A2A 的输入是归一后的记录，不是协议客户端。
- 信号提交与故事提交是分开的。`recover()` 挂接故事写入未完成的信号。
- 给模型的简报是首个已存信号压平后的正文加上实体列表，不是对每个来源的综合。
- 在线聚类不会合并两条已经存在的故事。
- 超过 `maxSignalsPerStory` 后，进一步的匹配只增加 `overflow`，不再存储。
- 故事保留期间，预留提供至多一次投递。预留后的崩溃或异常可能丢失简报；结果未知时保留预留并返回路由失败，不自动重试。决定手动恢复前，应检查职责账本和工作 Session。已淘汰故事及其去重记录不再被记住。
- 简报减少率夹具是小规模精选的发布关注流，使用录制的公开摘录和编辑添加的正文标签，不能代表一般信息流的准确率。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
