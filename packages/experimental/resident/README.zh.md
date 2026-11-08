---
description: "面向组合持久 agent（智能体）身份的维护者，说明常驻 agent 注册表：创建、读取、按比较并交换修订来修改章程，以及归档常驻 agent。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-resident

[English](README.md) | 中文

## 概述

让 agent 拥有超出会话寿命的持久身份：`ctx.residents` 创建常驻 agent，把它的章程存为带编号的修订，并且只通过对修订号的比较并交换来修改章程，因此两个写入方不会互相覆盖。当多个包需要同一个常驻 agent 注册表时使用它。已存数据指向缺失记录时加载会失败。本包不启动任何 Agent，也不向模型请求添加内容。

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

当常驻 agent、它们的章程与生命周期状态必须在重启后保留，并被多个包共享时使用。若只需要单次激活内的短期队友，请改用 Agent Team；团队成员不是常驻 agent。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-resident'
  config:
    maxResidents: 24
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxResidents` | `24` | 未归档常驻 agent 的数量上限；再创建一个会以 `ResidentLimitReached` 失败。已归档的不计入。 |
| `threadIdleCloseMinutes` | `120` | 经过校验，供工作线程空闲关闭使用；本包暂不执行空闲关闭。 |

两个字段都必须是不小于 1 的整数；使用其他值的插件行在加载时失败。生成的[配置目录](../../../docs/config-catalog.zh.md#moonweaveaidsh-experimental-resident)是所有受支持字段的完整真源。

### 使用服务

`ctx.residents` 是本包导出的 `ResidentService` 类型。

| 调用 | 结果 |
|---|---|
| `provision({ name, charter, state? }, approval)` | 以章程修订 1 创建常驻 agent，并在其上记录 `approval`。除非请求 `probation`，状态为 `active`。 |
| `get(id)` / `list()` | 读取常驻 agent 及其当前章程；`list` 包含已归档的，按创建时间再按 id 排序。 |
| `amendCharter(id, patch, expectedRevision, approval?)` | 替换补丁中的章程字段。仅当 `expectedRevision` 是当前修订时才成功，成功后追加修订 `expectedRevision + 1`。 |
| `archive(id, approval)` | 把常驻 agent 标记为 `archived`，并把 `approval` 连同 `archivedAt` 记为 `archivedBy`；其章程与各修订仍可读取。 |
| `onChange(listener)` | 每次变更持久化后报告 `provisioned`、`charter-amended` 与 `archived`，并返回移除订阅的函数。 |
| `openThread(id, topic)` | 以 `ResidentThreadsUnavailable` 失败。 |

失败是带稳定 `code` 的 `ResidentError` 子类：`not-found`、`archived`、`revision-conflict`、`limit-reached`、`input-invalid`、`threads-unavailable` 与 `store-invalid`。`CharterRevisionConflict` 携带 `expected` 与 `current`；请重新读取该常驻 agent，并针对 `current` 重新提交。每次被拒绝的调用都不会改变存储。违反存储记录 schema 的输入（例如空名称）会在写入任何内容之前以 `ResidentInputInvalid` 拒绝，它列出每一个 `{ path, message }` 问题。

`@moonweaveai/dsh-experimental-resident/types` 为客户端包导出浏览器安全的类型（`ResidentId`、`Charter`、`DutySpec`、`AutonomyLevel`、`ActionClass`、`MemberRef`、`ResidentView`）。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`resident` 存储领域包含两张表：以常驻 agent id 为键的 `residents`，以及以 `<residentId>:<revision>` 为键、只追加的 `charter_revisions`。它们共用一个领域单元，因为章程修改要在一个事务中写入修订记录并让常驻 agent 记录指向它，而领域事务无法跨领域。这些记录是领域数据而不是 Session 事件，因此 Session 持久化类型目录不收录它们，也无需持久化确认。

每次写入都会在暂存前按存储 schema 校验完整记录，因此注册表写入的数据总能再次加载。加载时会检查：每个常驻 agent 的修订 1 到当前修订都存在，每个修订都属于已存的常驻 agent，每个键都与记录内的 id 一致。任何不一致都会让插件加载以 `ResidentStoreInvalid` 失败，并列出全部问题。不会修复或删除任何内容，领域会被释放。

章程中指向其他对象的字段（`presetId`、技能、范围、升级对象、人设页面）按写入原样存储。注册表不检查它们能否解析，也不检查审批。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`Config`、打开领域、加载检查、提供服务 |
| [`src/service.ts`](src/service.ts) | `ResidentService` 与变更词汇 |
| [`src/registry.ts`](src/registry.ts) | 提供方：事务、比较并交换、监听器 |
| [`src/schema.ts`](src/schema.ts) | 记录 schema 与 `resident` 领域声明 |
| [`src/integrity.ts`](src/integrity.ts) | 加载时的引用检查 |
| [`src/errors.ts`](src/errors.ts) | 类型化失败 |
| [`src/types.ts`](src/types.ts) | 浏览器安全的 id、章程与视图类型 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [常驻 agent 与职责准入](../../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.zh.md)——本包着手构建的设计。
- [存储领域](../../storage/storage-domain/README.zh.md)——领域数据形式及其事务规则。
- [实验性包](../README.zh.md)——本包所属的分组。

-----

<a id="model-experience"></a>
## 模型体验

### 持久常驻记录

#### 模型看到什么

无。本包不注册工具、不注入提示词，也不追加会话事件；它在 `ctx.residents` 后面存储常驻 agent 记录，供其他包读取。

#### Token 影响

为零：本包的文本不会进入任何模型请求。

#### KV Cache 影响

相互独立：注册表读写绝不触碰请求前缀，因此这里没有任何内容能使提供方缓存复用失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些是当前包约束，不是任务积压。

- **没有工作线程**——`openThread` 总是拒绝，`threadIdleCloseMinutes` 不起作用，因此尚无法通过本包让常驻 agent 运行 Agent。
- **没有章程校验与审批检查**——未知的预设、技能、范围或升级对象会被接受并存储，任何 `ApprovalRef` 都按给定内容记录。
- **仅单进程写入**——变更监听器与比较并交换只在一个 Host 进程内串行；存储领域不提供跨进程写入顺序。
- **除归档外没有其他状态变更**——常驻 agent 保持创建时的状态直到被归档；归档无法撤销。
- **修订没有读取 API**——`get` 只提供当前章程；更早的修订保留在存储中。
- **存储随历史增长**——章程修订只追加、从不清理，且每个事务都在 `residents` 与 `charter_revisions` 两张表的副本上工作，因此写入开销随常驻 agent 与修订数量增长。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
