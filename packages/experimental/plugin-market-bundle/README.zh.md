---
description: "从插件管理页启用实验性的自定义插件市场，并提供第二阶段领域包与环境镜像市场目录。"
kind: "package-bundle"
---

# @moonweaveai/orsus-experimental-plugin-market-bundle

[English](README.md) | 中文

## 概述

此组合包（bundle）挂载自定义插件市场——即 Host 的 [`pluginMarket`](../../boot/plugin-market/README.zh.md) 服务与 Web 端[自定义页面](../client-ui-customize/README.zh.md)——并导出固定摘要的第二阶段市场目录，涵盖全部 9 个领域包和 7 个环境镜像。每条记录包含发布者、版本、SHA-256 摘要、动作类权限与领域包评测结果；领域包安装通过 `capability_request` 经人工审批仅写入目标智能体的预设。随附的 Web 与 Desktop 组合已通过 [`org-system-profile`](../org-system-profile/README.zh.md) 默认挂载 `pluginMarket` 与自定义页面。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

在随附的 Web 与 Desktop 组合中，**自定义 → 发现市场**通过 `@moonweaveai/orsus-experimental-org-system-profile` 默认可用，加载启用工作区层的 profile 时会自动从其组合包列表中移除重复的 `@moonweaveai/orsus-experimental-plugin-market-bundle` 条目。在未包含工作区层的自定义 Web profile 上，可安装此组合包以添加支持**发现**标签页与 Creator 预设 `plugin_market` 工具的 `plugin-market` 服务行。

代码调用方可以读取 `STAGE2_MARKET_CATALOG`，将 `createStage2MarketCapabilitySource()` 注册到 `ctx.capabilities`，并通过 `installStage2PackThroughCapabilityRequest(...)` 委托领域包安装，从而确保每次安装都经过人工审批，且覆盖配置仅作用于发起请求的单个智能体预设。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者信息 — 点击展开</summary>

静态 `cordis.patch.yml` 插入 `plugin-market` 服务行；与 `plugin-manager` 一样，服务行在没有 profile 时被禁用。Creator 预设保留其 `tool-plugin-market` 行；该插件只在 `pluginMarket` 已挂载时注册 `plugin_market`，因此没有此组合包时，该行既不等待，也不显示该工具。插件页只在存在 `plugins.tab` 条目时显示标签页，因此无需了解此组合包。

`market/stage2-catalog.json` 通过 `readFileSync` 同步加载，并校验非占位 `sha256` 摘要固定值、唯一标识、动作类权限边界以及领域包评测基线。`installStage2PackThroughCapabilityRequest` 在调用 `scope: 'agent'` 的 `capability_request` 之前会校验领域包目录项、固定摘要和目标智能体标识。

</details>

-----

<a id="model-experience"></a>
## 模型体验

间接地，通过 `pluginMarket` 服务（向 Creator 预设提供只读 `plugin_market` 工具，见 [`orsus-plugin-market`](../../boot/plugin-market/README.zh.md#model-experience)）以及挂载到 `ctx.capabilities` 的 `createStage2MarketCapabilitySource()` 影响模型，使智能体通过 `capability_find` 发现全部 9 个领域包和 7 个环境镜像，并通过 `capability_request` 请求单智能体安装。

#### KV Cache 影响

启用或禁用此组合包会在 Creator 会话中增加或移除一个工具 schema，从而改变后续请求的缓存请求前缀。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 目前尚未提供远程托管的官方插件市场；发现标签页在随包第二阶段目录之外只列出用户添加的索引源。
- 仅固定配方摘要的环境镜像（`env-gpu`、`env-docparse-docling`、`env-docparse-mineru`、`env-docparse-olmocr`）在构建后的 OCI 清单写入 `environment-images/images/images.json` 之前使用确定性配方 SHA-256 摘要。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者信息 — 点击展开</summary>

无。

</details>
