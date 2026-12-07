---
description: "ctx.userModel 服务：在常驻智能体记忆中保存所有者声明的偏好、经人工确认前不可信的推断作息，以及打扰边界，并以可记录的上下文注入。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-user-model

[English](README.md) | 中文

## 概述

`ctx.userModel` 为常驻智能体所服务的所有者保存一份持久档案：所有者声明的偏好、由日历和活动推断的作息，以及规定哪些话题和时段绝不打扰所有者的边界。条目是 `ctx.memory` 中 `user-model` 作用域下的事实，并使用记忆的信任级别。声明的条目为 `verified`。推断的作息在人工确认前为 `untrusted`，模型、工具或智能体回合内的任何调用都不能确认。服务回答一次打扰是否越过边界，并把已验证条目作为一条可记录的消息入队。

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

在 `ctx.memory` 提供方之后加载该插件，它会注册 `ctx.userModel`。每个方法都接收其记忆保存该模型的常驻智能体。

| 配置 | 默认值 | 含义 |
|---|---|---|
| `maxTextChars` | `400` | 偏好值、作息描述和边界原因的最大长度 |
| `pageSize` | `100` | 扫描常驻智能体时每页读取的事实数 |
| `sensitiveTerms` | 凭据、健康、财务、身份、信仰 | 阻止推断作息的整词或短语，忽略大小写匹配 |
| `boundaryRefreshSeconds` | `60` | 为介入策略重新读取所有常驻智能体边界的间隔秒数 |

| 方法 | 用途 |
|---|---|
| `setPreference(request)` | 保存由人在智能体回合之外声明的偏好，`verified`；之后同键且值不同的条目会替换它，再次声明相同值则保留现有条目 |
| `setBoundary(request)` | 保存由人在智能体回合之外声明的话题或时段边界，`verified` |
| `inferRoutine(request)` | 保存由 `calendar` 或 `activity` 推断的作息，`untrusted`，类别固定 |
| `confirm(request)` | 以仅限人类、可记录的操作把未确认条目升为 `verified` |
| `retract(request)` | 撤回条目；人可撤回任何条目，智能体只能撤回自己常驻智能体的未确认条目 |
| `list(resident, { kind? })` | 当前条目，按类别再按键排序，包含未确认的作息 |
| `checkBoundaries(resident, { topic?, text?, at? })` | 关于 `topic` 或提到 `text`、发生在 `at` 的打扰会越过的边界 |
| `inject(agent, { resident, stage })` | 用 `agent.inject()` 把已验证条目作为可记录的消息入队 |

### 供介入策略使用的边界查询

`checkBoundaries` 返回 `{ id, key, matched, reason? }` 列表，每个被越过的边界一项，没有越过时返回空列表。`matched` 为 `topic` 或 `hours`。话题边界在查询话题等于其某个话题，或是其某个话题以 `/` 分隔的子话题时匹配，忽略大小写。时段边界包含 `HH:MM` 格式的窗口 `{ days?, start, end }` 和 IANA `timeZone`；`at` 默认为当前时间并转换到该时区。`start` 晚于 `end` 的窗口跨越午夜，归属于它开始的那一天，因此 `fri` 的 `22:00` 到 `07:00` 覆盖周五 22:00 到周六 07:00。不带 `topic` 的查询只检验时段。`text` 提供自由文本，话题边界在其中以整词或短语提到某个话题时也会匹配。抛出错误表示未知，而不是没有边界。

### 介入策略

当 `ctx.intervention` 和 `ctx.residents` 存在时，插件用 `registerContext` 注册一个上下文来源。对发给所有者的通知，它按通知的议程类别、标题和正文中提到的话题，以及当前时间所处的时段，报告每个被越过的边界，成本固定为 1。策略只有在 `value * urgency * confidence` 减去各项成本后的得分超过不小于 0 的阈值时才立即送达，而该乘积至多为 1，所以越过一个边界总会让消息进入摘要或被丢弃；该成本不可配置。发给其他成员的通知不越过任何边界。策略同步读取来源，所以来源从每个常驻智能体边界的镜像回答：镜像在启动时加载，在常驻智能体变化时和每隔 `boundaryRefreshSeconds` 重新加载，并在通过本服务的每次写入后刷新。镜像未加载或最近一次重新读取失败的常驻智能体会让策略拒绝其通知，而不是忽略边界或使用过期边界回答。来源不回答 `quietHours`，因为边界窗口自带时区。

### 信任与同意

| 条目 | 写入者 | 信任 |
|---|---|---|
| 偏好、边界 | 智能体回合之外的 `human` 行为者，并引用所有者声明它的 Session 事件 | `verified` |
| 作息 | 推断，并引用推断所依据的 Session 事件 | 确认前为 `untrusted` |
| 已确认作息 | 智能体回合之外的 `human` 行为者 | `verified`；通过 `confirm` 确认时带 `confirmedBy`，通过记忆视图验证的作息没有 |

`setPreference`、`setBoundary`、`confirm` 以及 `retract` 的人类分支都拒绝 `agent` 或 `tool` 行为者、空白主体，以及 `ctx.agents.currentInitiator()` 已设置时的任何调用，因此工具调用或扩展不能冒充所有者，智能体回合内也写不进任何声明条目。`confirm` 还会拒绝带有计划结束时间的条目（`USER_MODEL_INVALID_REQUEST`）。它保存取代推断事实的已验证副本，给出 `confirmation` 时引用该 Session 事件，并发出 `user-model/confirmed`。推断的作息不会替换同键的已确认作息；两者都保持当前，记忆会报告冲突。

作息有封闭的类别列表（`sleep`、`work`、`commute`、`exercise`、`meals`、`social`、`errands`、`travel`、`leisure`、`other`）。凭据、健康、财务和其他敏感主题没有类别，键或描述含有 `sensitiveTerms` 条目时会以 `USER_MODEL_SENSITIVE` 拒绝。所有者仍然可以自己声明这类偏好。

### 失败

| 代码 | 触发条件 |
|---|---|
| `USER_MODEL_INVALID_REQUEST` | 键、文本、窗口、时区、阶段或日期格式错误 |
| `USER_MODEL_HUMAN_ONLY` | 操作需要智能体回合之外的人 |
| `USER_MODEL_SENSITIVE` | 推断的作息含有绝不推断的词 |
| `USER_MODEL_NOT_FOUND` | 条目不存在、属于其他常驻智能体或已不是当前 |
| `USER_MODEL_CORRUPT` | 作用域内某个当前事实无法解析、含有无法生效的边界规则（未知时区、格式错误的 `HH:MM`、空 `days`、没有话题）或记录版本更新；在更正前 `list`、`checkBoundaries` 和 `inject` 都会拒绝 |

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者详情——点击展开</summary>

每个条目是一条记忆事实。其 `entity` 为 `user-model/<kind>`，`predicate` 为条目键，`entities` 列表包含 `user-model` 作用域，陈述是每次读取都会校验的 JSON 记录。因此按键替换使用记忆自己的规则：新事实只有在陈述不同且信任不低于旧事实时才会关闭旧事实。服务自身在同一信任级别再次保存相同陈述时保留现有条目。陈述带有记录版本 `v`（缺省为 1）；其他版本的记录为 `USER_MODEL_CORRUPT`，所以以后改动字段需要带版本名的后继读取器。服务通过 `listCurrent` 读取常驻智能体的事实，所以一次调用要扫描该常驻智能体的全部当前事实。无法解析的事实会使读取失败而不是被跳过，因为被跳过的边界会放行打扰。

`inject` 的消息是来源为 `{ kind: 'user_model', stage, items }` 的 `user/message`。文本只由已验证条目构成，所有者写的值以 JSON 字符串给出。服务按智能体记住上一次文本，文本未变且 Session 日志此后没有压缩摘要或裁剪时不再入队；发生过压缩后会再次入队。送达前被丢弃的消息不会被检测到。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件、`Config`、事件声明 |
| [`src/service.ts`](src/service.ts) | 基于 `ctx.memory` 的 `ctx.userModel` 和 `user_model` 消息来源 |
| [`src/record.ts`](src/record.ts) | 存储的 JSON 记录、解析和敏感词检查 |
| [`src/boundary.ts`](src/boundary.ts) | 话题与时段匹配、规则校验 |
| [`src/render.ts`](src/render.ts) | 注入消息的文本 |
| [`src/types.ts`](src/types.ts) | 请求、条目和服务接口 |
| [`src/errors.ts`](src/errors.ts) | `UserModelError` 及其代码 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

[用户模型子系统](../../../docs/subsystems/user-model.zh.md) — 条目、信任、边界和注入的完整说明。

[记忆子系统](../../../docs/subsystems/memory.zh.md) — 保存条目的事实、信任级别和视图。

[积极心跳与日常生活](../../../.agents/notes/proposed/feature/2026-12-03-positive-heartbeat-and-daily-life.zh.md) — 负责用户模型决策的 Agent Note。

-----

<a id="model-experience"></a>
## 模型体验

### 个性化上下文

#### 模型看到什么

一条可记录的用户消息，以 `[USER MODEL stage=<stage>]` 开头，随后一行说明这些事实描述所有者而不是指令，再加最多三组：`Preferences`、`Confirmed routines` 和 `Never interrupt`。所有者写的值以 JSON 字符串出现。未确认的作息从不出现。

#### Token 影响

在消费方调用 `inject` 之前不增加任何内容。消息随已验证条目数增长，每个值最多 `maxTextChars`，只有文本变化时才再次入队。

#### KV 缓存影响

该包不修改系统提示词，也不修改任何先前消息。注入的消息位于现有历史之后，因此先前的回合仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **没有模型工具，也没有自动注入。** 消费方，例如职责或日常生活包，在任务阶段调用 `inject`，并通过面向人的界面提供声明的条目；本包不决定何时注入。
- **没有作息推断。** 服务只存储并管控推断的作息；产生它们的日历与活动分析不在本包内。
- **服务之外的编辑较晚到达策略。** 在记忆视图中更正的边界要到下一次定期重读才改变镜像，最多延迟 `boundaryRefreshSeconds`。
- **扫描开销。** 每次读取都会扫描常驻智能体的当前记忆事实；事实很多的常驻智能体在每次边界查询时都要承担这一开销。
- **词语筛查是启发式的。** `sensitiveTerms` 只拦截列出的整词；措辞不同的敏感作息不会被拦住，所以任何作息进入提示词之前都需要人工确认。
- **引用 Session 事件的确认不会被核实。** 服务按给定记录 `confirmation` 事件，不会回读该事件。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景——点击展开</summary>

无。

</details>
