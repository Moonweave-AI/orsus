---
description: "基于工作区存储的 Web 自定义和设置页：插件、发现、连接、技能、智能体自主程度、允许和凭据引用。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-customize

[English](README.md) | 中文

## 概述

本包是 Web 客户端插件。它注册自定义面板和两个设置分区，移植自设计实验室。自定义页列出插件、带来源筛选的可安装插件和连接目录、连接和技能，每个插件有侧边面板和完整的插件页。智能体分区设置智能体自主程度、列出并撤销允许，凭据分区管理凭据引用。这些分区出现在设置外壳里，与外观、模型等分区并列。两页都读取工作区存储，并运行 `workspace-people` 各实体的操作。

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

在挂载了工作区域和 `workspace-people` Host 插件的 Web 配置中启用本包；组织配置已经启用。自定义面板的 id 是 `customize-workspace`，分区的 id 是 `agents` 和 `credentials`；它们都等待已登录的空间成员。

| 页面 | 读取 | 运行 |
|---|---|---|
| 自定义 | `plugin`（插件和连接）、`skill`、`person` | `setPluginEnabled`、`installPlugin`、`inspectExtensionSource`、`installExtensionFromSource`、`importMcpServersJson`、`removePlugin`、`reauthConnector`、`createSkill`、`updateSkill`、`assignSkill`、`deleteSkill`、`restoreSkill` |
| 设置 | `credential`、`allowance`、`person`、`plugin` | `createCredential`、`rotateCredential`、`deleteCredential`、`setAutonomy`、`revokeAllowance` |

拒绝会在通知里说明原因，可撤销的修改提供“撤销”，需要审批的修改会提示已发到收件箱。对于能力安装，`CAPABILITY_APPROVAL_REQUIRED`、`CAPABILITY_DIGEST_MISMATCH` 和 `CAPABILITY_SCOPE_DENIED` 会映射为本地化恢复提示，展示待审草稿引用、收件箱跳转链接以及重试、重新识别或回滚操作，且不会调用 `setPluginEnabled`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

| 文件 | 作用 |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | 注册面板、侧栏入口和面包屑 |
| [`src/client/controller.ts`](src/client/controller.ts) | 基于存储的自定义页模型和命令 |
| [`src/client/settings-controller.ts`](src/client/settings-controller.ts) | 基于存储的设置页模型和命令 |
| [`src/client/Customize.tsx`](src/client/Customize.tsx) | 自定义页 |
| [`src/client/Settings.tsx`](src/client/Settings.tsx) | 智能体和凭据设置分区 |
| [`src/client/PluginPage.tsx`](src/client/PluginPage.tsx) | 插件详情页 |
| [`src/client/types.ts`](src/client/types.ts) | 合并进 `WorkspaceKinds` 的实体类型 |
| [`src/client/locales.ts`](src/client/locales.ts) | 中英文文案 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [工作区存储](../client-workspace-store/README.zh.md) — 这些页面使用的缓存和操作接口。
- [人员实体](../workspace-people/README.zh.md) — 页面背后的 Host 实体和操作。
- [实验性包](../README.zh.md) — 孵化状态和发布策略。

-----

<a id="model-experience"></a>
## 模型体验

无，因为这个浏览器插件不注册面向模型的输入。

#### KV Cache 影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **自动化与发现页筛选项** — 实验室的自动化页使用独立的定时任务和自动化实体，且已提供 `AddFromInternetDialog`、`ExchangeDialog`（`mcp.json` 导入导出）以及插件市场目录注册；更细的发现页筛选项（能力、权限、精选）仍需额外的 Host 注册表元数据。
- **旧页面保留** — `ui-plugin-manager`、`ui-plugin-market`、`ui-permission-presets` 和 `ui-settings-*` 的 `customize` 面板和设置对话框保留，直到导航和 Web 包改为指向这些面板。
- **工作区默认自主程度** — 默认值还没有可读取的实体，所以智能体分区只显示每个智能体的覆盖值。
- **凭据密钥** — 在这里添加凭据引用，密钥在提供方设置里填写。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
