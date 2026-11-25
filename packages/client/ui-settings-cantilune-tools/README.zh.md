---
description: "在官方插件列表中查看四组 Cantilune 原生能力。"
kind: "package-reference"
---

# @moonweaveai/dsh-client-ui-settings-cantilune-tools

[English](README.md) | 中文

## 概述

打开**插件**，在既有官方插件旁查看 Cantilune 原生空间、内容、任务和执行能力。每张卡片打开一个详情页，显示真实配置的 Host 条目、有效启用状态及生命周期。缺少配置或读取不可用时均明确显示。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

## 使用本包

“内置插件”的工具标签按能力分组显示当前 Host 的工具清单。展开分组可查看实际 Loader 条目。

<a id="use-this-package"></a>

随附 Web 配置提供四张官方卡片：**Cantilune 空间与项目**、**Cantilune 内容**、**Cantilune 任务与审核**及 **Cantilune 代理执行**。选择卡片可查看其能力和当前 Host 条目状态。**刷新状态**重新读取清单，不修改配置。刷新失败会保留之前的条目，并标明当前状态尚未确认。

启用的条目不一定正在运行：详情页分别显示有效启用状态和已报告的生命周期。停用原生分组控制原生工具的可用性；其他已配置工具、文件系统访问及审批规则仍遵循既有 Session 组合与权限。

## 理解实现

<a id="understand-the-implementation"></a>

<details>
<summary>实现细节——点击展开</summary>

Host 条目提供 Client 配套界面，不新增 Host 服务。Client 注册四个 `plugins.item` 页面，通过 `remote.pluginInventory` 共用一次清单读取。模块标识用于选择真实 Loader 条目；配套界面不会合成清单行。配置变更通知和重连会刷新快照。请求代次防止旧读取或已销毁的贡献覆盖当前状态，所有注册和订阅随所属 fiber 一同清理。

</details>

## 进一步探索

<a id="further-exploration"></a>

- [ui-plugin-manager](../ui-plugin-manager/README.zh.md)——官方卡片和既有插件页面。
- [plugin-inventory](../../host/plugin-inventory/README.zh.md)——当前 Host 条目及生命周期事实。
- [cantilune-tools](../../workspace/cantilune-tools/README.zh.md)——原生能力分组及应用操作。

<a id="model-experience"></a>

## 模型体验

无，因为此配套界面仅呈现插件状态，不注册模型工具或提示。

#### KV 缓存影响

无；此配套界面不组装模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **只读状态**——这些页面查看 Host 清单；既有 PluginManager 控件负责配置和生命周期写入。

### 开发备注

<a id="dev-note"></a>

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
