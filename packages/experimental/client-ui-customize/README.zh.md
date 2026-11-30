---
description: "基于工作区存储的 Web 自定义和设置页：插件、发现、连接、技能、智能体自主程度、允许和凭据引用。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-customize

[English](README.md) | 中文

## 概述

本包是 Web 客户端插件。它注册自定义面板和设置面板，移植自设计实验室。自定义页列出插件、可安装插件和连接的目录、连接和技能，每项都有详情面板。设置页设置智能体自主程度、列出并撤销允许，并管理凭据引用。两页都读取工作区存储，并运行 `workspace-people` 各实体的操作。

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

在挂载了工作区域和 `workspace-people` Host 插件的 Web 配置中启用本包；组织配置已经启用。面板的 id 是 `customize-workspace` 和 `settings-workspace`，并等待已登录的空间成员。

| 页面 | 读取 | 运行 |
|---|---|---|
| 自定义 | `plugin`（插件和连接）、`skill`、`person` | `setPluginEnabled`、`installPlugin`、`removePlugin`、`reauthConnector`、`createSkill`、`updateSkill`、`assignSkill`、`deleteSkill`、`restoreSkill` |
| 设置 | `credential`、`allowance`、`person`、`plugin` | `createCredential`、`rotateCredential`、`deleteCredential`、`setAutonomy`、`revokeAllowance` |

拒绝会在通知里说明原因，可撤销的修改提供“撤销”，需要审批的修改会提示已发到收件箱。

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
| [`src/client/Settings.tsx`](src/client/Settings.tsx) | 设置页 |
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

- **自动化、请求和插件页** — 实验室里的定时任务、自动化规则、智能体请求和带设置项的完整插件页尚未移植；仍由旧的插件页提供。
- **旧页面保留** — `ui-plugin-manager`、`ui-plugin-market`、`ui-permission-presets` 和 `ui-settings-*` 的 `customize` 面板和设置对话框保留，直到导航和 Web 包改为指向这些面板。
- **设置分区** — 外观、语言、通知、快捷键、模型和工作区默认自主程度尚未移植；默认值还没有可读取的实体。
- **凭据密钥** — 在这里添加凭据引用，密钥在提供方设置里填写。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
