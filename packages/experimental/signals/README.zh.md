---
description: "信号管道：把信息流、消息、webhook、Space 与 A2A 输入归一成聚类、打分后的故事，并向每个关注职责投递一份简报。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-signals

[English](README.md) | 中文

## 概述

`ctx.signals` 把信息流条目、消息观察、webhook 投递、Space 事件和 A2A 任务归一成信号。在 72 小时的发布时间窗口内，锚点实体重合或本地词元向量相近的信号并入同一个故事。相关度达到阈值的故事，对每个匹配的关注职责只投递一次，内容是一份加框的简报。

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
| `recover()` | 把没有任何故事列出的已存储信号挂接上去。 |
| `close()` | 拒绝之后的调用。调用方随后关闭域。 |

只有非归档常驻成员的范围授权 id 等于账号 id 或会话 id 时，消息才会被存储。`read` 和 `write` 都允许。信息流的信任默认是 `untrusted`；Space 的信任是 `internal`；消息、webhook 和 A2A 的信任是 `untrusted`。

入库或调用 `route` 时传入描述，相关度才会把故事与目标、关键结果或项目作比较。关注职责用种类为 `signal` 的触发订阅，配置为 `{ entities?: string[], objectives?: string[] }`。未知键或非字符串列表会被记入日志，该触发被跳过。

<a id="understand-the-implementation"></a>
## 理解实现

信号位于域 `signal`（表 `records` 与 `dedupe`）。故事位于域 `signal_story`（表 `records`）。两个域分别提交。先写信号行。故事写入失败时，调用抛出 `SignalsAttachFailed`，`recover()` 会挂接已存储的信号。完全相同的 `dedupeKey` 返回已有信号，不会重新打分，也不会再次投递。

一条信号加入最佳故事的条件是：加入后发布时间跨度仍不超过 `storyWindowHours`，并且锚点重叠不低于 `entityOverlapMin`，或质心余弦不低于 `embeddingSimilarityMin`。锚点是第一条信号的实体，之后不再增长。并列时优先更高的重叠，然后更高的余弦，然后更小的故事 id。已经持有 `maxSignalsPerStory` 条信号的故事只增加 `overflow`，不再存储。两条已经存在的故事不会被合并。

`relevance = cosine * credibility * novelty`。余弦是与调用方提供的描述文本的最大值；空列表为 0。可信度是故事来源在 `sourceCredibility` 中的最大权重，否则为 `defaultCredibility`。新颖度是 `1` 减去与另一条故事的最强余弦，该故事的 `lastSeen` 须落在管道时钟的 `noveltyWindowDays` 以内。存储的分数保留每一个分量。

触发载荷是故事中最早那条信号的一个文本块，另加故事的实体列表。压平会去掉标签和控制字符。来源文本中的每个 `<` 随后变成全角小于号，因此来源文本不能提前闭合外框。`routedDuties` 在 `duties.deliver` 之前写入。被拒绝的投递不会重试。相关度低于 `relevanceThreshold` 时不投递。

<a id="further-exploration"></a>
## 延伸阅读

- [职责](../duty/README.zh.md) 接纳 `signal` 触发。
- [常驻成员](../resident/README.zh.md) 持有关注职责，以及允许读取消息观察的范围授权。
- [存储域](../../storage/storage-domain/README.zh.md) 保存 `signal` 与 `signal_story`。

<a id="model-experience"></a>
## 模型体验

### 信号简报

#### 模型看到什么

匹配的关注职责收到一条种类为 `signal` 的触发。载荷是单独一个文本块。外框之外的导语要求模型把正文当数据。不受信任的故事会在导语里写明。来源文本位于 `<untrusted-source>` 之内。本管道没有面向模型的工具。

#### Token 效果

一个故事对每个职责只产生一份简报，内容是最早那条信号压平后的正文和实体列表。同一故事里更晚的信号不会再增加一份简报。原始来源文本不会被抄进触发。

#### KV Cache 效果

一次投递向职责路径追加一条触发。入库不会改写更早的会话历史。重复的去重键不会再次投递。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 本包不从网络采集。调用方传入自己已经持有的记录。
- 相似度使用本地词元哈希，不是模型嵌入。
- 描述文本由调用方提供。本包不读取目标服务。
- 不存储重新计划提案。
- 消息权限把章程范围 id 与账号 id 或会话 id 比对。
- Space 与 A2A 的输入是归一后的记录，不是协议客户端。
- 信号提交与故事提交是分开的。`recover()` 挂接故事写入未完成的信号。
- 给模型的简报是最早那条信号压平后的正文加上实体列表，不是对每个来源的综合。
- 在线聚类不会合并两条已经存在的故事。
- 超过 `maxSignalsPerStory` 后，进一步的匹配只增加 `overflow`，不再存储。
- 已完成或被拒绝的投递不会重试。`routedDuties` 在 `deliver` 之前写入。
- 重复入库不会重新打分。调用 `route()` 才会重新打分。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
