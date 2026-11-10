---
description: "实验性 profile 层，添加常驻 agent、长期记忆、章程与记忆工具，以及常驻 agent 档案控制器。"
kind: "package-bundle"
---

# @moonweaveai/dsh-experimental-org-profile

[English](README.md) | 中文

## 概述

`dsh-experimental-org-profile` 通过一个组合包挂载常驻 agent 全套组件：带章程和工作线程的持久[常驻 agent](../resident/README.zh.md) 身份、[SQLite 长期记忆](../memory-sqlite/README.zh.md)、记忆与章程工具，以及[经 Space 认证的档案控制器](../resident-profile-controller/README.zh.md)。将它应用到 Web profile，即可让 agent 拥有持久身份、记忆召回和面向成员的档案。随附的 profile 都不会启用它；请将其添加到已初始化的 profile。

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

### 安装到 profile

将本包添加到已初始化的 Web profile，然后启动：

```sh
dsh plugin --profile web add @moonweaveai/dsh-experimental-org-profile
dsh --profile web
```

profile 必须已包含 `@moonweaveai/dsh-base` 和 `@moonweaveai/dsh-web-app`，它们提供存储、agent 预设注册表、Space 和 Connection。`dsh plugin --profile web remove @moonweaveai/dsh-experimental-org-profile` 会把本层从 profile 的有序 bundle 列表中移除。

### 获得的功能

| 配置行 | 包 | 作用 |
|---|---|---|
| `resident` | [`resident`](../resident/README.zh.md) | 常驻 agent 注册表、带修订号的章程，以及每个工作线程一个 Agent。限制：`maxResidents`（24）和 `threadIdleCloseMinutes`（120）。 |
| `memory-sqlite` | [`memory-sqlite`](../memory-sqlite/README.zh.md) | 提供带有效时间事实和夜间整合的 `ctx.memory`。设置：`consolidationCron`（`0 3 * * *`）和 `untrustedRecallWeight`（0.3）。 |
| `tool-memory` | [`tool-memory`](../tool-memory/README.zh.md) | 面向模型的常驻记忆工具。 |
| `tool-resident` | [`tool-resident`](../tool-resident/README.zh.md) | 章程读取与提议工具。 |
| `space-peer-auth` | [`space-peer-auth`](../space-peer-auth/README.zh.md) | 把档案调用绑定到人类 Space 登录。 |
| `resident-profile-controller` | [`resident-profile-controller`](../resident-profile-controller/README.zh.md) | 提供档案、事实、修正和章程草稿的 `residentProfile` Remote RPC。 |

可通过针对配置行 id 的用户 patch 覆盖任意值。超出包已校验 `Config` 的值会在该行加载时失败。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

本包的运行时内容是 [`cordis.patch.yml`](cordis.patch.yml)。它在 `dsh-base` 之后应用，插入上述六行，不禁用任何行。`space-peer-auth` 和 `resident-profile-controller` 等待 Space 与 Connection；缺少它们的 profile（如 `headless`）会在启动时报告这两行处于等待状态，并在没有面向成员的档案的情况下运行。常驻线程通过 profile 的 agent 预设注册表创建 Agent，因此章程的 `presetId` 必须是已注册的预设。

| 文件 | 作用 |
|---|---|
| [`cordis.patch.yml`](cordis.patch.yml) | 作用于 `dsh-base` 的有序 patch |
| [`src/index.ts`](src/index.ts) | 空模块入口；patch 即运行时内容 |
| [`tests/loader-smoke.e2e.ts`](tests/loader-smoke.e2e.ts) | 用该 patch 启动 `dsh --profile headless`，无需模型密钥即可为已预置的常驻 agent 创建 Agent |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [实验性包](../README.zh.md)——孵化状态与发布策略。
- [常驻 agent](../resident/README.zh.md)——注册表、章程和工作线程。
- [记忆](../memory/README.zh.md)——记忆服务定义。
- [常驻 agent 档案控制器](../resident-profile-controller/README.zh.md)——面向成员的档案 RPC。
- [Base bundle](../../bundle/base/README.zh.md)——本 patch 扩展的 profile 层。

-----

<a id="model-experience"></a>
## 模型体验

### 常驻 agent 组合

#### 模型会看到什么

本 bundle 只改变组合。记忆工具见 [`tool-memory`](../tool-memory/README.zh.md#model-experience)，章程工具见 [`tool-resident`](../tool-resident/README.zh.md#model-experience)，常驻身份与召回的记忆见 [`resident`](../resident/README.zh.md#model-experience)。本 bundle 自身不增加提示文本。

#### Token 影响

bundle 会带来所挂载各包的工具 schema 和上下文块，自身不增加 token。

#### KV Cache 影响

在 patch 与已配置限制不变时，共享系统提示和工具 schema 保持前缀稳定。常驻身份与召回的记忆以挂载各包定义的运行时上下文块形式到达。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **仅显式启用**——本包尚未纳入安装随附的组合包，随附 CLI、Web、SDK、ACP 与 Python profile 也都不会启用它。
- **档案页需要 Web profile**——Space 和 Connection 来自 Web 应用 bundle；`headless` 运行常驻组件但没有控制器。
- **需要预设**——打开常驻线程需要 agent 预设注册表和章程指定的预设，`headless` 不提供它们。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
