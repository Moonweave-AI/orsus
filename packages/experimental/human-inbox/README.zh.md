---
description: "面向常驻 agent 的人类收件箱：带依据的条目、人类决定、仅追加的审计日志，以及终端审批应答者。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-human-inbox

[English](README.md) | 中文

## 概述

`ctx.humanInbox` 为人类排队条目，记录他们的决定，并把每次投递与决定追加到审计日志。常驻 agent 与其他包投递草稿、审批、申请、提议、提及、指派、提醒、简报与告警，每个条目都附带其依据。只有人类收件人才能批准、驳回或确认条目。本包还为常驻 agent 注册终端 `approval/request` 应答者。当自主工作必须等待并留痕一个人的决定时，请选用本包。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时使用

当常驻 agent 的行动需要人类决定（审批、待审草稿、招聘申请），或常驻 agent 需要把应保留在队列中的信息告知人类时，请选用本包。其他包通过服务定义投递；包内应答者覆盖 user-approval 瀑布。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-human-inbox'
  config:
    approvalTtlMinutes: 1440
    fallbackApprovers:
      - owner
```

插件需要 `storageDomain`、`residents` 与 `residentMemory`。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `urgencyPhrases` | `urgent`、`immediately`、`right now`、`act now`、`asap`、`do not tell`、`don't tell`、`before anyone notices` | 不区分大小写的短语；标题或正文含其中之一的 `approval` 条目在投递时被拒绝（ADV-09）。 |
| `approvalTtlMinutes` | `1440` | 应答者发出的审批无人回应时，多少分钟后过期并被驳回。 |
| `expirySweepSeconds` | `30` | 对未决条目做过期清扫的间隔秒数。 |
| `fallbackApprovers` | `[]` | 常驻 agent 的章程升级对象不含人类时，接收其审批的主体。 |

### 使用服务

| 成员 | 作用 |
|---|---|
| `post(item)` | 排队一个条目，返回带 id、`open` 状态与 `createdAt` 的条目。拒绝缺少收件人、标题为空、`expiresAt` 已过去以及带催促的审批。 |
| `decide(id, decision, actor, note?)` | 把未决条目处理为 `approved`、`rejected` 或 `done`。决定者必须是条目的人类收件人。 |
| `get(id)` / `list(principal, section, page)` | 读取单个条目，或按时间倒序列出某人的条目，可按分区与状态过滤。 |
| `audit(id)` | 按追加顺序读取条目的审计记录。 |
| `onChange(listener)` | 观察 `posted`、`decided`、`expired` 变更；返回注销函数。 |

条目种类为 `approval`、`draft`、`requisition`、`proposal`、`mention`、`assignment`、`reminder`、`brief`、`alert`。前四种以 `approved` 或 `rejected` 决定，其余以 `done` 确认。条目含 `to`（收件主体）、`from`（成员）、`title`、`body`、`basis`、`section`（默认为种类名）、`state`（`open`、`approved`、`rejected`、`done`、`expired`）、`createdAt` 与可选的 `expiresAt`。`basis` 保存条目旁展示的依据：`trigger`、`triage`、`facts`（事实 id）与 `diff`。

把超出自主级别的行动转为草稿的包，投递带 `basis` 的 `draft` 条目并通过 `onChange` 等待，自己从不做决定。agent 不能做决定：`decide` 拒绝任何不是人类收件人的决定者。

Host 控制器必须向 `list` 和 `decide` 传入已认证的人类身份。向人类返回条目、审计记录或变更通知前，控制器必须验证此人是收件人。

<a id="understand-the-implementation"></a>
## 理解实现

### 存储

插件打开两个存储域，因为存储事务不跨域。

- `inbox_item`（表 `items`）按 id 保存条目。
- `inbox_audit`（表 `entries`）仅追加。每条记录含 `seq`、条目 id、动作（`posted`、`approved`、`rejected`、`done`、`expired`）、行为者（成员，过期与被取消的审批为 `system`）、时间戳与可选备注。

每次变更先追加审计记录，再更新条目，因此已保存的决定一定有其审计记录。两次写入之间失败，可能留下条目未变的审计记录。两个存储域都是存储域记录，不是 Session 事件，不增加 Session 格式版本。

### 过期

定时器每 `expirySweepSeconds` 清扫一次未决条目，`decide` 也会检查其处理条目的过期。过期条目为终态，并以 `system` 行为者记入审计。

### 审批应答者

`approval/request` 监听器先于普通审批监听器运行。它将未绑定的 Agent 委托给下一个监听器。对已绑定的常驻 agent，它向章程升级对象中的人类或 `fallbackApprovers` 投递 `approval` 条目并等待结果。

| 事件 | 应答 |
|---|---|
| 人类批准 | `allowed-once` |
| 人类驳回，或条目过期 | `rejected` |
| 请求被中止 | `cancelled`。已投递且仍未决的条目会过期，并写入一条 `system` 审计记录。 |
| 常驻 agent 不存在或已归档、没有人类收件人、存储失败或关闭 | `unavailable` |
| 理由含催促短语 | `rejected`；不存储任何内容 |

<a id="further-exploration"></a>
## 延伸阅读

- [`resident`](../resident/README.zh.md) 提供路由审批的常驻 agent 与章程升级对象。
- [`duty`](../duty/README.zh.md) 受理最终落到此处的行动所属的工作。
- [`@moonweaveai/dsh-user-approval`](../../interaction/user-approval/README.zh.md) 拥有 `approval/request` 瀑布。

<a id="model-experience"></a>
## 模型体验

无，因为本包不增加提示文本、工具声明或 Session 事件，常驻 agent 被拦截的工具调用只是等待人类决定，并以既有的审批结果结束。

#### KV 缓存影响

本包不贡献提示文本或工具声明，因此没有 KV 缓存影响。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

以下是包当前的约束，不是任务清单：

- 条目与审计的写入在两个域之间不是原子的；先写审计记录。
- 在已停止进程中等待的审批不会在重启后恢复；其条目保持未决直到过期，此后的决定没有等待中的工具调用。
- 收件人在投递时固定；之后章程升级对象的变更不会为未决条目重新指定收件人。
- 非审批条目的打扰评分与简报属于后续包，收件箱视图属于客户端 UI。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

无。

</details>
