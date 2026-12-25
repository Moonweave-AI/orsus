---
description: "在一个实验性组合包中启用团队协作、工具与 Web 成员和任务看板。"
kind: "package-bundle"
---

# @moonweaveai/orsus-experimental-agent-team-profile

[English](README.md) | 中文

## 概述

`orsus-experimental-agent-team-profile` 为未包含随附工作区层的 profile 通过一个组合包启用 [Agent Teams](../agent-team/README.zh.md) 的团队协作、工具和 Web 界面。开启后可委派 teammate，并查看成员、共享任务看板和成员会话。普通 subagent 委派及名称重叠的全局 child control 会被禁用；Workflow 仍可创建 fresh 子代理。随附的 Web 与 Desktop 组合已通过 [`org-system-profile`](../org-system-profile/README.zh.md) 默认挂载 Agent Teams；可在 `headless` 或自定义 `orsus-base` profile 上安装本组合包。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 安装到 profile

将本包添加到已初始化的 profile，然后运行一个要求 Lead 委派工作的任务：

```sh
orsus plugin --profile headless add @moonweaveai/orsus-experimental-agent-team-profile
orsus --profile headless "Use Agent Teams to split this task between two teammates, wait, and summarize."
```

profile 必须已经包含 `@moonweaveai/orsus-base`，本层会使用其中的 Subagent 服务与提供方配置行。执行 `orsus plugin --profile <name> remove @moonweaveai/orsus-experimental-agent-team-profile` 移除本包时，bundle 也会从 profile 的有序层列表中移除。

Web 与 Desktop 已通过 `@moonweaveai/orsus-experimental-org-system-profile` 包含这些配置行，加载带有该工作区层的 profile 时会自动从组合包列表中移除重复的 `@moonweaveai/orsus-experimental-agent-team-profile` 条目，同时保持 `dependencies` 不变。对于未包含工作区层的自定义 Web profile，可显式添加本包：

```sh
orsus plugin --profile custom-web add @moonweaveai/orsus-experimental-agent-team-profile
```

用户 patch 中针对 `ui-agent-team`、`agent-team` 或 `tool-agent-team` 的配置在两种组合下均有效。

### 获得的功能

本层会添加 Agent Teams domain，以及 Team-scoped 创建、roster、消息、interrupt、等待与任务板工具。直接委派使用支持 fresh 和 fork 上下文的 `spawn_teammate`。`subagent`、`subagent_fork` 工具和名称重叠的全局 child control 均被禁用。Workflow 保留 base profile 的 `spawn` 提供方，底层 Subagent 服务和两个提供方仍供 teammate 与 workflow 使用。

在 Web 和 Desktop 会话中，[Team UI](../client-ui-agent-team/README.zh.md) 显示成员列表与共享任务看板，并可打开成员会话。同一个组合包开关控制工具与浏览器 UI。插件页通过组合包的 `package.json.icon` 声明读取其[图标](icon.svg)，组合包禁用时也会显示。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本包的运行时内容是 [`cordis.patch.yml`](cordis.patch.yml)。在 `orsus-base` 之后应用时，patch 会禁用 `tool-subagent-control`、`tool-subagent-list-agents`、`tool-subagent` 和 `tool-subagent-fork`，并以显式 provider 和限制插入 Team 服务、工具和 UI 行。UI 插件的 Host 入口不执行逻辑；只有 Web 客户端加载器会挂载其浏览器入口，因此 headless 无需启动 Web 服务。

| 文件 | 职责 |
|---|---|
| [`cordis.patch.yml`](cordis.patch.yml) | 叠加在 `orsus-base` 之上的有序 patch |
| [`src/index.ts`](src/index.ts) | 空模块入口；patch 是运行时内容 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [实验性包](../README.zh.md)——孵化状态与发布规则。
- [Agent Teams service](../agent-team/README.zh.md)——持久 roster 与任务板，以及直接消息行为。
- [Agent Teams 工具](../tool-agent-team/README.zh.md)——Team-scoped 模型工具表层。
- [Agent Teams 浏览器 UI](../client-ui-agent-team/README.zh.md)——成员列表、任务看板与成员会话导航。
- [Base bundle](../../bundle/base/README.zh.md)——本 patch 扩展的 profile 层。

-----

<a id="model-experience"></a>
## 模型体验

### Team 策略与工具

#### 模型会看到什么

Team 策略与 schema 由 [`@moonweaveai/orsus-experimental-tool-agent-team`](../tool-agent-team/README.zh.md) 所有。本 bundle 只改变 composition：Team-scoped `list_agents`、`send_message` 与 `interrupt_agent` 会替代已禁用的全局 continuable-child control。`spawn_teammate` 是直接委派工具。Workflow 的 `agent()` 调用创建 fresh 一次性子代理；其提示词必须包含任务所需的上下文。

#### Token 影响

本 bundle 会加入 `@moonweaveai/orsus-experimental-tool-agent-team` 描述的 Team 策略与工具 schema；它自身不增加提示词文本。

#### KV Cache 影响

只要 bundle patch 与配置的工具 schema 不变，共享 system prompt 和工具 schema 就保持前缀稳定。Team 身份通过 runtime-context 快照追加；[Team 工具](../tool-agent-team/README.zh.md#model-experience)定义快照复用方式。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **已由工作区层覆盖**——Web 与 Desktop 通过 `org-system-profile` 挂载 Agent Teams，并从启用工作区层的 profile 组合包列表中移除本包；`headless`、`sdk` 与 `acp` profile 仅在显式添加时启用它。
- **Workflow 子代理工具**——[Team 工具可见性限制](../tool-agent-team/README.zh.md#known-limitations-and-deferred-work)也适用于 workflow 子代理。
- **共享 checkout**——所有 teammate 都观察同一个工作目录；本 bundle 不提供 worktree 隔离或文件系统锁。
- **预设内的子代理控件**——Web 预设仍可在预设作用域挂载 continuable Subagent 控件；顶层组合包不会替换这些注册。
- **需要 base profile**——本 patch 依赖 `orsus-base` 提供的配置行 id 与 Subagent 提供方；它不是独立 profile。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
