---
description: "实验性组合包：在 Web 或 Desktop profile 上挂载组织系统，包括常驻 agent、组织、人力、职责、目标、任务市场、信号、例行仪式、自动化、预算、Space 聊天，以及目前能激活的 Web 页面。"
kind: "package-bundle"
---

# @moonweaveai/dsh-experimental-org-system-profile

[English](README.md) | 中文

## 概述

`dsh-experimental-org-system-profile` 用一次 `dsh plugin add` 把整个[组织系统](../org/README.zh.md)加入已初始化的 Web 或 Desktop profile。它重复 [`org-profile`](../org-profile/README.zh.md) 的全部行，并加入组织、人力、职责、目标、任务市场、信号、例行仪式、自动化、预算、agent 总线、Space 聊天、A2A，以及人力与总线工具的 Host 服务。它还挂载当前树上能激活的 Web 页面：主页、收件箱、计划页、命令面板和 Space 已存视图渲染器。默认值保守：没有人工批准不会雇用常驻 agent，自动化不能访问任何 HTTP 主机，A2A 不打开监听端口。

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

若 profile 已含 `@moonweaveai/dsh-experimental-org-profile`，请先移除：本组合包重复其各行，行 id 会冲突。然后把本组合包加入已初始化的 Web 或 Desktop profile 并启动：

```sh
dsh plugin --profile web add @moonweaveai/dsh-experimental-org-system-profile
dsh --profile web
```

桌面 profile 使用 `--profile desktop`。在源码检出中，先运行一次 `pnpm run build:artifacts`，再按路径添加本包：

```sh
dsh plugin --profile web add link:/absolute/path/to/cantilune/packages/experimental/org-system-profile
```

profile 必须已含 `@moonweaveai/dsh-base` 和 `@moonweaveai/dsh-web-app`，它们提供存储、Space、Connection、agent 预设注册表和 Web 客户端。`dsh plugin --profile web remove @moonweaveai/dsh-experimental-org-system-profile` 会移除该层。

### 环境设置

组合包补丁不携带用户个人值，因此加载各行时读取下列变量。每个变量都有安全默认值。

| 变量 | 默认值 | 作用 |
|---|---|---|
| `DSH_ORG_OWNER_PRINCIPAL` | `owner` | 接收 `org`、`workforce` 和 `rituals` 升级事项的人类主体。`owner` 是本地 Host 所有者。 |
| `DSH_ORG_TRIAGE_MODEL` | `cantilune-official/deepseek-flash` | `duty` 为常驻 agent 分诊事件时使用的低成本模型路由。没有常驻 agent 时启动不会调用模型。 |
| `DSH_WATCHDOG_TOKEN` | 未设置 | 设置该凭据前，`watchdog` 行保持禁用。同时设置 `DSH_WATCHDOG_TOKEN_EXPIRES_AT`；没有有效到期时间时，[watchdog](../watchdog/README.zh.md#use-this-package) 行在加载时失败。 |

### 你会得到什么

| 行 | 包 | 作用 |
|---|---|---|
| `resident`、`autonomy`、`human-inbox`、`memory-sqlite`、`tool-memory`、`tool-resident`、`space-peer-auth`、`resident-profile-controller` | [`org-profile`](../org-profile/README.zh.md) 的各行，保持不变 | 常驻 agent、记忆、人工审批和档案控制器。 |
| `org`、`workforce` | [`org`](../org/README.zh.md)、[`workforce`](../workforce/README.zh.md) | 圈子与角色；需求单、试用期、记分卡和离职。`workforce.assembly` 未设置，所有者配置前 `assemble` 会失败。限制：每周 2 次雇用，每个圈子 12 名成员。 |
| `duty` | [`duty`](../duty/README.zh.md) | 常驻 agent 的事件准入。每 60 分钟一次心跳，所有常驻 agent 每天最多 100 次激活，每个常驻 agent 最多 2 个打开的线程，14 天仅摘要。 |
| `objectives`、`task-market`、`signals` | [`objectives`](../objectives/README.zh.md)、[`task-market`](../task-market/README.zh.md)、[`signals`](../signals/README.zh.md) | 共享目标、投标与授予，以及带提案的故事聚类。 |
| `rituals`、`automations` | [`rituals`](../rituals/README.zh.md)、[`automations`](../automations/README.zh.md) | 站会与回顾；不允许任何 HTTP 主机的规则。 |
| `budget`、`agent-bus`、`space-chat`、`a2a` | [`budget`](../budget/README.zh.md)、[`agent-bus`](../agent-bus/README.zh.md)、[`space-chat`](../space-chat/README.zh.md)、[`a2a`](../a2a/README.zh.md) | 花费账本与熔断、有界的常驻 agent 消息（6 跳，每对每小时 30 条）、Space 频道，以及没有服务端、调用方或对端的 A2A 客户端。 |
| `watchdog` | [`watchdog`](../watchdog/README.zh.md) | 独立监视器的 Host 侧；没有 `DSH_WATCHDOG_TOKEN` 时关闭。 |
| `tool-workforce`、`tool-agent-bus` | [`tool-workforce`](../tool-workforce/README.zh.md)、[`tool-agent-bus`](../tool-agent-bus/README.zh.md) | 面向人力操作和总线消息的模型工具。 |
| `client-ui-home-inbox` | [`client-ui-home-inbox`](../client-ui-home-inbox/README.zh.md) | 侧栏页面：主页、收件箱和计划页。 |
| `client-ui-space-views`、`client-ui-command-palette` | [`client-ui-space-views`](../client-ui-space-views/README.zh.md)、[`client-ui-command-palette`](../client-ui-command-palette/README.zh.md) | Space 已存视图渲染器和命令面板。 |

通过针对行 id 的用户补丁可覆盖任一值。超出包已验证 `Config` 的值会在该行加载时失败。

### Web 页面

在当前树上，侧栏新增主页、收件箱和计划页。组织、人力、常驻 agent、聊天、知识、目标、仪表盘、信号和自动化页面尚未挂载；见[已知限制与延期工作](#known-limitations-and-deferred-work)。它们的 Host 服务照常运行，模型工具和常驻线程会使用这些服务。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

本包的运行时内容是 [`cordis.patch.yml`](cordis.patch.yml)。各行排在它们所注入的服务之后，读者可据此看到依赖顺序；Cordis 在注入的服务存在时启动每一行。服务来自 Web 应用的行（`space-peer-auth`、`resident-profile-controller` 和绑定 Space 的页面）在没有这些服务的 profile（例如 `headless`）上保持待定。客户端包的 Host 控制器和浏览器入口共用一行，因此若某页面的浏览器入口在等待当前树未挂载的生成 Remote，Web 客户端会报告 `web boot: N entries did not activate` 并停止。因此这些行没有插入。测试 [`profile.spec.ts`](tests/profile.spec.ts) 让 `org-profile` 的各行保持一致，在设置与不设置环境变量两种情况下用各包的 schema 验证每行解析后的配置，并检查顺序。

| 文件 | 作用 |
|---|---|
| [`cordis.patch.yml`](cordis.patch.yml) | 作用于 `dsh-base` 和 `dsh-web-app` 的有序补丁 |
| [`src/index.ts`](src/index.ts) | 空模块入口；补丁即运行时内容 |
| [`tests/profile.spec.ts`](tests/profile.spec.ts) | 行顺序、与 `org-profile` 一致、配置验证、保守限制 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [实验性包](../README.zh.md) — 孵化状态与发布策略。
- [Org profile](../org-profile/README.zh.md) — 本组合包重复的常驻层。
- [Duty](../duty/README.zh.md) — 事件准入与分诊模型。
- [Watchdog](../watchdog/README.zh.md) — Host 侧的凭据设置。
- [Web 应用组合包](../../bundle/web-app/README.zh.md) — 本补丁所扩展的 profile 层。

<a id="model-experience"></a>
## 模型体验

无，因为本组合包只组合插件，自身不提供模型上下文。每个被挂载的包各自描述其提示词和工具文本。

#### KV 缓存影响

组合包本身不增加请求 token；被挂载的包会增加各自的工具 schema 和上下文块，只要补丁和配置的限制不变，它们就保持前缀稳定。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **仅可选启用** — 本包不属于安装自带集合，也没有任何已发布的 profile 启用它。
- **五个页面未挂载** — `client-ui-org`（组织、人力）、`client-ui-resident`（常驻 agent）、`client-ui-space-chat`（聊天）、`client-ui-knowledge`（知识）和 `client-ui-goals-dashboards`（目标、仪表盘、信号、自动化编辑器、应用中心）各自在等待当前树上未挂载的生成 Remote，挂载其中任何一个都会让整个 Web 客户端停止。[`cordis.patch.yml`](cordis.patch.yml) 列出了待添加的行；`client-ui-goals-dashboards` 还需要 `DSH_ORG_SPACE_ID`，即其成员可读取该 Host 的目标和信号的那一个 Space。
- **需要 Web profile** — Space 和 Connection 来自 Web 应用组合包。
- **取代 `org-profile`** — 两个组合包不能同时选用。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
