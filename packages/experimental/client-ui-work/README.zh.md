---
description: "基于工作空间存储的 Web 项目与日历页面：任务列表与项目卡片、周与月日历，支持创建、删除与撤销。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-client-ui-work

[English](README.md) | 中文

## 概述

项目页按状态列出任务并显示项目卡片。日历页以周或月网格显示时间块、到期任务与里程碑。两个页面都从工作空间存储读取 `project`、`task`、`milestone` 与 `block` 类型，并通过它运行工作动作，每次更改后给出可撤销的提示。页面是由属性驱动的组件；每个页面有一个读取存储的容器。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

在 Web 配置中于工作空间存储之后挂载本包。组织配置已挂载它。它没有配置字段。

```yaml
- name: '@moonweaveai/cantilune-experimental-client-ui-work'
```

它添加主面板 `work-projects` 与 `work-calendar` 及侧边栏入口。在迁移替换之前，Planner 日历与空间项目页面保留各自的面板。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

| 文件 | 作用 |
|---|---|
| [`src/client/projects/Projects.tsx`](src/client/projects/Projects.tsx), [`src/client/calendar/Calendar.tsx`](src/client/calendar/Calendar.tsx) | 属性驱动的页面，含加载、空、错误与数据状态 |
| [`src/client/containers.tsx`](src/client/containers.tsx) | 读取存储、运行动作并生成撤销提示 |
| [`src/client/model.ts`](src/client/model.ts) | 日期运算、分组与时间块重复规则 |
| [`src/client/locales.ts`](src/client/locales.ts) | 英文与中文词典 |

日期为 UTC 纪元日，因此同一时间块对所有查看者显示在同一天。

</details>

<a id="further-exploration"></a>
## 进一步探索

- [Workspace work](../workspace-work/README.zh.md) — 这些页面调用的 Host 类型与动作。
- [Client workspace store](../client-workspace-store/README.zh.md) — 容器读取的缓存。

<a id="model-experience"></a>
## 模型体验

无，因为这些页面不注册面向模型的输入。

#### KV 缓存影响

独立；本包不向模型请求贡献内容。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **部分移植。** 看板、时间线、导入导出、已保存视图、任务详情与标签编辑尚未移植。对话框为内联表单。
- **并行面板。** Planner 日历与空间项目页面尚未被替换。
- **负责人。** 负责人头像等待人员类型。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

无。

</details>
