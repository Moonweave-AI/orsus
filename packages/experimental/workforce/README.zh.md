---
description: "劳动力：基于已存生命周期记录的常驻成员准入与凭据授权、带重启对账的访问撤销，以及对这些记录的读取。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-workforce

[English](README.md) | 中文

## 概述

本包对常驻成员执行三条规则。尚未完成或已经结束的已存生命周期记录会拒绝外部工作。常驻成员只能凭有效授权读取受管凭据。撤销常驻成员访问权限的操作会在重启后重放。`ctx.workforce` 读取已存记录，不写入任何内容。配置后，`ctx.workforceProbation` 在新的临时环境中运行候选者的评估工作，并在结束后销毁该环境。本包不包含招聘、评分卡、试验、模板或离职流程，也不推进已存记录。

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
- name: '@moonweaveai/cantilune-experimental-workforce'
```

插件需要 `storageDomain` 和 `residents`。设置项是默认关闭的 `probation` 和默认为空的 `credentials.residentOpenNames`。带有其他键的 `config` 块仍可加载；插件记录一条列出这些键的警告并忽略它们。

```yaml
- name: '@moonweaveai/cantilune-experimental-environment'
- name: '@moonweaveai/cantilune-experimental-workforce'
  config:
    probation:
      enabled: true
      providers: ['docker']
      image: 'registry.example/env-core@sha256:<64 hex digits>'
```

| `probation` 键 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `false` | 挂载 `ctx.workforceProbation`。`ctx.environments` 未在 Workforce 之前挂载时，加载失败。 |
| `providers` | `ctx.environments` 的提供方 | 按偏好排序的隔离提供方类型。`host`、空列表和重复类型在加载时失败。 |
| `image` | `ctx.environments` 的默认镜像 | 候选者环境的摘要锁定镜像。 |
| `network` | `disabled` | 候选者环境的出站姿态：`disabled`、`strict` 或 `balanced`。 |
| `workspacePath` | `/workspace` | 候选者 `workspace` 卷的挂载位置，必须是绝对 POSIX 路径。 |
| `runTimeoutSeconds` | `3600` | 一次运行的最长秒数，从开始创建环境起计。 |

| `credentials` 键 | 默认值 | 含义 |
|---|---|---|
| `residentOpenNames` | `[]` | 常驻成员无需授权即可读取的凭据名称，例如模型提供方密钥和基础设施引用。其他名称在存在有效授权之前一律拒绝。 |
| `allowConfiguredLlmProviders` | `true` | 允许活跃常驻成员在 Host 端推理期间解析已挂载 `llm` 提供方路由声明的凭据；出站网关检查仍要求显式授权或列于 `residentOpenNames`。 |

### 服务

| 服务 | 用途 |
|---|---|
| `ctx.workforce` | 对已存行提供 `record`、`records` 和 `assembling`。 |
| `ctx.workforceAdmission` | 对 `thread` 和 `assignment` 两种用途提供 `refusal(resident, use)`。 |
| `ctx.workforceCredentialGrants` | 签发、检查并撤销常驻成员凭据授权。 |
| `ctx.residentRevocation` | 撤销常驻成员的访问权限。仅当所依赖的各所有者服务已挂载时存在。 |
| `ctx.workforceProbation` | `run(resident, work, signal?)` 在新的临时环境中运行评估工作。仅在 `probation.enabled` 且存在 `ctx.environments` 时存在。 |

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

**凭据授权。** 台账保存在域 `workforce_credential_grant` 中。常驻成员只能凭该确切名称的有效授权，或该名称列在 `credentials.residentOpenNames` 中，才能读取凭据；从未被任何授权提及的名称一律拒绝，已撤销的授权不授予任何权限。`ResidentCredentialGrants.permits` 为凭据提供方和 [environment-egress](../environment-egress/README.zh.md) 的常驻成员凭据网关应用该规则。没有发起 Agent 的调用者不受限制。常驻成员 Session 的子智能体或分叉按该常驻成员检查。对账期间，常驻成员读取任何凭据都会被拒绝。

**撤销与对账。** `revoke` 依次撤销凭据授权、总线参与、待处理的收件箱审批、章程范围、Space 页面授权和 Space 成员身份。每一步都可重放。启动时，每条已存的 `offboarding` 记录会暂停该常驻成员的职责，并依据已存的人工审批恢复其准入围栏。该过程成功之前，准入拒绝所有常驻成员。任何失败（包括记录缺少人工审批）都会记入日志，使所有常驻成员保持被拒绝，并且不发布 `ctx.residentRevocation`。

**试用期运行。** `run` 只接受已存记录处于 `probation` 的候选者；其他状态在创建环境之前以 `PROBATION_NOT_ACTIVE` 失败。它把设置解析为环境请求，通过[环境包](../environment/README.zh.md)的 `openEphemeral` 创建归运行编号所有的环境并租用，然后以运行编号、环境记录、租约和中止信号调用 `work`。`work` 返回、抛出、超时或被取消时，运行会释放租约并销毁环境（不保留卷），之后 `run` 才结算。信号在 `runTimeoutSeconds` 到期、调用方取消和插件卸载时中止；`work` 必须在其中止时停止。超出时限的运行以 `PROBATION_TIMEOUT` 失败。无法销毁的环境使运行以 `PROBATION_ENVIRONMENT_NOT_DESTROYED` 和环境编号失败，`work` 自身的失败放在 `cause` 中；环境服务会在其提供方下次注册时销毁它。卸载插件会取消活动中的运行，并等待它们的环境销毁完毕。生成器不运行评估任务、不评分，也不修改已存记录。

**已存数据。** 域 `workforce_record` 和 `role_template` 保留原名称和版本，所有表仍保持声明，以便保留已提交的行。本包读取 `records`、`assemblies` 和 `assembly_progress` 表，不改写它们。

**未结请求。** 收件箱挂载后，插件让触发标识以 `workforce:` 开头的未结决策请求过期。已存需求单保持不变。如果过期操作失败，错误会记入日志；没有任何章程解析器接受对这些请求的决定。

<a id="further-exploration"></a>
## 延伸阅读

- [劳动力子系统](../../../docs/subsystems/workforce.zh.md)列出类型和生成的 Cordis API。
- [常驻成员](../resident/README.zh.md)负责配置、归档和准入前置条件。
- [人工收件箱](../human-inbox/README.zh.md)让已停用的请求过期。
- [凭据](../../credentials/credentials/README.zh.md)执行访问授权。
- [环境](../environment/README.zh.md)提供试用期运行所用的临时环境。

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

- 没有任何流程推进已存的 `requisition`、`assembly`、`probation` 或 `offboarding` 记录。只有归档常驻成员才能结束该记录带来的拒绝，而归档会拒绝一切用途。试用期生成器不修改记录。
- 没有已发布的调用方运行试用期生成器：仓库中没有任何东西调度评估任务或作出结论。
- 整个上下文同时卸载时，环境服务可能先于运行销毁其环境而关闭。此时运行以 `PROBATION_ENVIRONMENT_NOT_DESTROYED` 失败，环境在下次启动时销毁。
- 随附代码中没有调用者签发新的凭据授权。已有授权仍然生效，并且可以撤销。
- 归档一个离职到一半的常驻成员时，不会执行其已存的交接或知识草稿。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

提供智能体间交接的组合，在没有其他已挂载所有者执行这些已存记录拒绝规则之前，不得移除本插件。

</details>
