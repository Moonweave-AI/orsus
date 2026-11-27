---
description: "劳动力：基于已存生命周期记录的常驻成员准入与凭据授权、带重启对账的访问撤销，以及对这些记录的读取。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-workforce

[English](README.md) | 中文

## 概述

本包对常驻成员执行三条规则。尚未完成或已经结束的已存生命周期记录会拒绝外部工作。常驻成员只能凭有效授权读取受管凭据。撤销常驻成员访问权限的操作会在重启后重放。`ctx.workforce` 读取已存记录，不写入任何内容。本包不包含招聘、试用、评分卡、试验、模板或离职流程。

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

### 何时选用

凡是挂载常驻成员的组合都应挂载本包。当已存记录拒绝某种用途时，由本包拒绝该常驻成员，即使其他包正在向它提供交接或消息也一样。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-workforce'
```

插件需要 `storageDomain` 和 `residents`，没有任何设置项。带有其他键的 `config` 块仍可加载；插件记录一条列出这些键的警告并忽略它们。

### 服务

| 服务 | 用途 |
|---|---|
| `ctx.workforce` | 对已存行提供 `record`、`records` 和 `assembling`。 |
| `ctx.workforceAdmission` | 对 `thread` 和 `assignment` 两种用途提供 `refusal(resident, use)`。 |
| `ctx.workforceCredentialGrants` | 签发、检查并撤销常驻成员凭据授权。 |
| `ctx.residentRevocation` | 撤销常驻成员的访问权限。仅当所依赖的各所有者服务已挂载时存在。 |

-----

<a id="understand-the-implementation"></a>
## 理解实现

**准入。** 插件把 `ctx.workforceAdmission` 注册为常驻成员准入前置条件；职责服务已挂载时，同时注册为职责生命周期准入。`thread` 用途指常驻成员自己的线程和职责。`assignment` 用途指他方交给常驻成员的工作。

| 已存状态 | `thread` | `assignment` |
|---|---|---|
| `active`、`improvement`、`dormant` | 允许 | 允许 |
| `requisition`、`assembly`、`probation` | 允许 | 拒绝 |
| `rejected`、`offboarding`、`archived` | 拒绝 | 拒绝 |

没有记录的常驻成员会被放行；但如果某个未完成的已存组装创建了该成员的人设页面，则拒绝外部工作。本包没有任何代码修改记录，因此拒绝状态会一直拒绝。[常驻成员资料控制器](../resident-profile-controller/README.zh.md)的归档操作会归档常驻成员本身，包括离职记录尚未完成的成员。

**凭据授权。** 台账保存在域 `workforce_credential_grant` 中。台账里有任意行（有效或已撤销）的凭据名称，常驻成员只能凭该确切名称的有效授权读取。台账从未存过的名称，以及没有发起 Agent 的调用者，不受限制。常驻成员 Session 的子智能体或分叉按该常驻成员检查。对账期间，常驻成员读取任何凭据都会被拒绝。

**撤销与对账。** `revoke` 依次撤销凭据授权、总线参与、待处理的收件箱审批、章程范围、Space 页面授权和 Space 成员身份。每一步都可重放。启动时，每条已存的 `offboarding` 记录会暂停该常驻成员的职责，并依据已存的人工审批恢复其准入围栏。该过程成功之前，准入拒绝所有常驻成员。任何失败（包括记录缺少人工审批）都会记入日志，使所有常驻成员保持被拒绝，并且不发布 `ctx.residentRevocation`。

**已存数据。** 域 `workforce_record` 和 `role_template` 保留原名称和版本，所有表仍保持声明，以便保留已提交的行。本包读取 `records`、`assemblies` 和 `assembly_progress` 表，不改写它们。

**未结请求。** 收件箱挂载后，插件让触发标识以 `workforce:` 开头的未结决策请求过期。已存需求单保持不变。如果过期操作失败，错误会记入日志；没有任何章程解析器接受对这些请求的决定。

<a id="further-exploration"></a>
## 延伸阅读

- [劳动力子系统](../../../docs/subsystems/workforce.zh.md)列出类型和生成的 Cordis API。
- [常驻成员](../resident/README.zh.md)负责配置、归档和准入前置条件。
- [人工收件箱](../human-inbox/README.zh.md)让已停用的请求过期。
- [凭据](../../credentials/credentials/README.zh.md)执行访问授权。

<a id="model-experience"></a>
## 模型体验

### 被拒绝的常驻成员凭据读取

#### 模型看到的内容

本包不注册任何工具声明、提示段落或消息。当发起 Agent 代表某个常驻成员行事且授权台账拒绝某个凭据时，`ctx.credentials.resolve` 和 `readRecord` 不读取存储而返回 `undefined`，`modifyRecord` 抛出 `CredentialAccessDenied`。请求该凭据的工具决定模型读到的结果文本。准入拒绝则返回给被拒绝操作的调用者。

#### Token 影响

本包自身不增加任何 token。请求工具在 `ctx.credentials` 调用被拒绝后返回的结果，与其他工具结果一样计数。

#### KV 缓存影响

本包不改变任何请求前缀。拒绝之后的工具结果追加在既有历史之后。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 没有任何流程推进已存的 `requisition`、`assembly`、`probation` 或 `offboarding` 记录。只有归档常驻成员才能结束该记录带来的拒绝，而归档会拒绝一切用途。
- 随附代码中没有调用者签发新的凭据授权。已有授权仍然生效，并且可以撤销。
- 归档一个离职到一半的常驻成员时，不会执行其已存的交接或知识草稿。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

提供智能体间交接的组合，在没有其他已挂载所有者执行这些已存记录拒绝规则之前，不得移除本插件。

</details>
