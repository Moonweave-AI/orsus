---
description: "随附 Web 模板与 Desktop 默认选中的实验性工作区组合包：常驻 agent、组织、人力准入、职责、目标、自动化、预算、Space 聊天与组织 Web 页面。"
kind: "package-bundle"
---

# @moonweaveai/orsus-experimental-org-system-profile

[English](README.md) | 中文

## 概述

`orsus-experimental-org-system-profile` 是 `web` profile 模板与 Desktop 应用默认随附的工作区层。它挂载[组织系统](../org/README.zh.md)：常驻栈，以及组织、人力准入、职责、目标、自动化、Space 聊天与总线工具的 Host 服务。它还挂载 Web 页面：主页、收件箱、计划页、组织、常驻 agent、聊天、知识、自定义、文件、命令面板，以及目标、仪表盘和自动化。默认值保守：没有人工参与不会创建 agent，自动化不能访问任何 HTTP 主机。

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

Desktop 配置启用 Electron 进程间通信时，获准使用本机浏览器的工具与停靠面板共用智能体的独立标签页。容器和远程目标仍使用绑定环境中的浏览器。此模式下缺少桌面标签页提供方时，本机导航会被阻止。

岗位模板采用 `resident` 智能体预设，提供内置技能、技能读取工具、命令行、文件、文件搜索与网页工具，以及会话待办工具。获准的章程选择启用的插件、技能和已配置的 MCP 服务，由[插件权限](../autonomy/README.zh.md)决定哪些调用可以执行。

自动化规则创建会话使用专用提示词起草事件、条件和动作。用户审核提案并选择适用的 Space 后即可启用规则。锁定的 `automation-rule` 预设可起草定时规则和智能体指令，起草时禁止调用工具。

### 安装到 profile

随附的 `web` 模板与 Desktop 应用会自动选中本组合包（`WORKSPACE_BUNDLES`），打开已存且包含 `@moonweaveai/orsus-web-app` 的 profile 时也会自动在该层之后补齐它：

```sh
orsus web
orsus --profile web --dump-default-config
```

如需从模板创建自定义 Web profile，或在运行 `pnpm run build:artifacts` 后在其上链接本地检出副本：

```sh
orsus custom --from-default-profile web
```

profile 在本组合包之前叠加 `@moonweaveai/orsus-base` 和 `@moonweaveai/orsus-web-app`，由它们提供存储、Space、Connection、agent 预设注册表和 Web 客户端。

### 环境设置

组合包补丁不携带用户个人值，因此加载各行时读取下列变量。每个变量都有安全默认值。

| 变量 | 默认值 | 作用 |
|---|---|---|
| `ORSUS_ORG_OWNER_PRINCIPAL` | 本机 Space 所有者 | 接收组织升级事项的人类主体。 |
| `ORSUS_ORG_TRIAGE_MODEL` | `orsus-official/deepseek-flash` | `duty` 为常驻 agent 分诊事件时使用的低成本模型路由。没有常驻 agent 时启动不会调用模型。 |
| `ORSUS_WATCHDOG_TOKEN` | 未设置 | 设置该凭据前，`watchdog` 行保持禁用。同时设置 `ORSUS_WATCHDOG_TOKEN_EXPIRES_AT`；没有有效到期时间时，[watchdog](../watchdog/README.zh.md#use-this-package) 行在加载时失败。 |

### 你会得到什么

| 行 | 包 | 作用 |
|---|---|---|
| `resident`、`autonomy`、`human-inbox`、`memory-pipeline`、`tool-memory`、`tool-resident`、`space-peer-auth`、`resident-profile-controller` | [`resident`](../resident/README.zh.md)、[`autonomy`](../autonomy/README.zh.md)、[`human-inbox`](../human-inbox/README.zh.md)、[`memory-pipeline`](../memory-pipeline/README.zh.md)、[`tool-memory`](../tool-memory/README.zh.md)、[`tool-resident`](../tool-resident/README.zh.md)、[`space-peer-auth`](../space-peer-auth/README.zh.md)、[`resident-profile-controller`](../resident-profile-controller/README.zh.md) | 常驻 agent、自动查找当前 profile 旧数据库的记忆服务、人工审批（启用 `verifyHumanPrompts`）和档案控制器。 |
| `org`、`workforce` | [`org`](../org/README.zh.md)、[`workforce`](../workforce/README.zh.md) | 圈子与角色；基于已存生命周期记录的准入、凭据授权和访问撤销。`workforce` 把 `ORSUS_API_KEY` 列为常驻成员无需授权即可读取；其他凭据都需要授权。 |
| `duty` | [`duty`](../duty/README.zh.md) | 常驻 agent 的事件准入。每 60 分钟一次心跳，所有常驻 agent 每天最多 100 次激活，每个常驻 agent 最多 2 个打开的线程，14 天仅摘要。 |
| `objectives` | [`objectives`](../objectives/README.zh.md) | 共享目标。 |
| `environment`、`environment-binding` | [`environment`](../environment/README.zh.md) | 智能体环境，并为每个智能体默认绑定 `host` 环境，同时记录 `environment/bound` 事件。常驻 agent 通过章程选择 `own` 或 `project` 环境。 |
| `automations` | [`automations`](../automations/README.zh.md) | 不允许任何 HTTP 主机的规则。 |
| `budget`、`agent-bus`、`space-chat` | [`budget`](../budget/README.zh.md)、[`agent-bus`](../agent-bus/README.zh.md)、[`space-chat`](../space-chat/README.zh.md) | 花费账本与熔断并为现有常驻 agent 补建账户（章程未设上限时每天 5 美元）、有界的常驻 agent 消息（6 跳，每对每小时 30 条）以及 Space 频道。 |
| `watchdog` | [`watchdog`](../watchdog/README.zh.md) | 独立监视器的 Host 侧；没有 `ORSUS_WATCHDOG_TOKEN` 时关闭。 |
| `tool-agent-bus` | [`tool-agent-bus`](../tool-agent-bus/README.zh.md) | 面向总线消息的模型工具。 |
| `client-ui-home-inbox` | [`client-ui-home-inbox`](../client-ui-home-inbox/README.zh.md) | 侧栏页面：主页、收件箱和计划页。 |
| `client-ui-space-views`、`client-ui-command-palette` | [`client-ui-space-views`](../client-ui-space-views/README.zh.md)、[`client-ui-command-palette`](../client-ui-command-palette/README.zh.md) | Space 已存视图渲染器和命令面板。 |

通过针对行 id 的用户补丁可覆盖任一值。超出包已验证 `Config` 的值会在该行加载时失败。`resident` 行设置 `requireBudgetAdmission` 和 `requireWorkforceAdmission`，因此任一所有者缺席时常驻 agent 被拒绝。组合出的 `budget` 或 `workforce` 条目未能加载时，应用启动失败。

常驻会话无法读取 Harness 的机密与状态文件，其 Shell 命令仅在沙箱能够执行该限制的环境中运行：macOS，或带 bubblewrap 的 Linux。参见[常驻代理读取隔离](../resident/README.zh.md)。

### Web 页面

在当前树上，侧栏导航新增主页、收件箱、计划页和聊天行，以及由组织架构、常驻成员和编制组成的「组织」分组。组织绑定到 Space 后，目标归入「洞察」分组，自动化和应用中心也会出现。项目与任务、定时任务位于「工作」分组。导航与工作区和会话列表按 7:13 划分侧栏，详见 [`ui-sidebar`](../../client/ui-sidebar/README.zh.md)。

-----

<a id="understand-the-implementation"></a>
## 理解实现

Docker 环境通过管理隧道使用[宿主机出站服务](../environment-egress/README.zh.md)。缺少该服务时，配置会拒绝创建需要出站网络的环境，不会改用无限制的桥接网络。

<details>
<summary>实现内部细节 — 点击展开</summary>

本包的运行时内容是 [`cordis.patch.yml`](cordis.patch.yml)。各行排在它们所注入的服务之后，读者可据此看到依赖顺序；Cordis 在注入的服务存在时启动每一行。服务来自 Web 应用的行（`space-peer-auth`、`resident-profile-controller` 和绑定 Space 的页面）在没有这些服务的 profile（例如 `headless`）上保持待定。客户端包的 Host 控制器和浏览器入口共用一行，每个页面行先挂载生成的 Remote 再注册页面。测试 [`profile.spec.ts`](tests/profile.spec.ts) 检查常驻栈各行与顺序，并在设置与不设置环境变量两种情况下用各包的 schema 验证每行解析后的配置。

| 文件 | 作用 |
|---|---|
| [`cordis.patch.yml`](cordis.patch.yml) | 作用于 `orsus-base` 和 `orsus-web-app` 的有序补丁 |
| [`src/index.ts`](src/index.ts) | 空模块入口；补丁即运行时内容 |
| [`tests/profile.spec.ts`](tests/profile.spec.ts) | 行顺序、常驻栈组合、配置验证、保守限制 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [实验性包](../README.zh.md) — 孵化状态与发布策略。
- [Duty](../duty/README.zh.md) — 事件准入与分诊模型。
- [Watchdog](../watchdog/README.zh.md) — Host 侧的凭据设置。
- [Web 应用组合包](../../bundle/web-app/README.zh.md) — 本补丁所扩展的 profile 层。

<a id="model-experience"></a>
## 模型体验

无，模型提示词和工具均由组合包配置的插件提供。

#### KV 缓存影响

组合包本身不增加请求 token；被挂载的包会增加各自的工具 schema 和上下文块，只要补丁和配置的限制不变，它们就保持前缀稳定。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **非 Web 启动不包含** — `headless`、`sdk`、`sdk-minimal` 与 `acp` 模板不选中本组合包。
- **目标页面需要 Space** — 仅监听回环地址的 Host 持久保存首个可唯一确认所有者的 Space。归档该 Space 会暂停访问。共享 Host 使用 `ORSUS_ORG_SPACE_ID` 明确指定 Space。
- **需要 Web 界面层** — Space 和 Connection 来自 `@moonweaveai/orsus-web-app`。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
