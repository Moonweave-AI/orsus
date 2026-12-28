---
description: "基于工作空间存储的 Web 项目与日历页面：任务列表与项目卡片、周与月日历，支持创建、删除与撤销。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-work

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

仅有开始日期或截止日期的任务在时间线上占一天。日历和小日历共用一个日期，各视图用图层颜色标识事件。选中事件即可预览并执行相关操作。窄窗口下，项目页标题栏会为应用控件留出空间。日历为空时仍可操作网格。选择日期可查看当天议程，点击时段或“新建”可安排日程。

当主机返回运行会话 ID 时，任务面板直接打开对应的对话，不会重新分配智能体或重复发送任务。

在 Web 配置中于工作空间存储之后挂载本包。组织配置已挂载它。它没有配置字段。

```yaml
- name: '@moonweaveai/orsus-experimental-client-ui-work'
```

「任务」和「项目」标签页为空时只显示简短标题。可从工具栏新建内容。搜索或筛选隐藏所有结果时，点击「清除筛选」恢复列表。

「项目与任务」的四个标签页各有可分享的网址。任务使用 `#/projects`，项目使用 `#/projects/overview`，目标使用 `#/projects/goals`，日历使用 `#/projects/calendar`。原有的 `#/goals` 和 `#/calendar` 链接仍会在同一工作区打开对应标签页。刷新或通过浏览器历史记录前进、后退时，网址决定显示哪个标签页。任务链接 `#/projects/<任务 id>` 或 `#/projects/task/<任务 id>` 会在侧边详情中打开该任务。任务的“详情选项”菜单提供标签、复制链接、复制任务、取消和删除。任务面板在“动态”下的评论之后列出该任务记录在案的改动。任务智能体会话中仍在等待的审批会一直显示在任务面板中，即使主机重启停止了发起它的运行。没有编辑权限的人无法使用列表底部的「新建任务」行。

日历的人员筛选提供“未分配”以及在职成员和智能体。日历的“待安排”托盘打开时固定在网格旁边；在预览中选择“打开任务”后，任务显示在工作区侧栏。Host 未给窗口绑定任何空间成员时，两个页面都显示“没有访问权限”和登录操作。CSV 或 JSON 导出写入成员和项目的 id 以及标签名称；导入时先按 id 再按名称解析，因此导出的负责人、标签和截止日期在往返后保留。状态为已完成或已取消的行会被导入器拒绝。

新的修改会撤下上一条撤销提示。失焦时保存的输入框即使未先失去焦点就关闭，已输入的文字也会保存；按 Escape 则丢弃。CSV 导出会在类似公式的文本前加 `'`，导入时再去掉。

超过 60 个任务的任务列表和超过 20 张卡片的看板列只绘制窗口附近的行。键盘移动、拖动中的卡片以及屏幕阅读器读出的行位置覆盖整个列表。

看板从 Host 的 `work_task_board` 类型读取计数，并为每个展开的列读取一页；全部筛选与搜索都由它处理，因此看板不加载任务列表。加载失败的列会说明情况，并等待重试。相隔很近的变更合并为一次刷新，只重读卡片有变化的列；人员移动的卡片立即显示在新列中，Host 拒绝时回到原处并说明原因。导出、回收站、标签、里程碑、导入和删除会先读取完整列表并显示正在读取，任务抽屉在显示关联关系前也一样。列可折叠为窄条并按人员与看板记住，达到 20 张及以上卡片的已完成列默认折叠。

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

Space 查看者（`spaceRole` 为 `guest`）的任何修改都会被 Host 拒绝，两个页面对其显示只读横幅并停用编辑；任务行仍可打开任务和复制链接，但不提供启动运行、复制任务、删除、选择和属性选择器。变更流正在重连或已关闭时，页面显示带重试按钮的离线横幅；修改不会排队。

</details>

<a id="further-exploration"></a>
## 进一步探索

- [Workspace work](../workspace-work/README.zh.md) — 这些页面调用的 Host 类型与动作。
- [Client workspace store](../client-workspace-store/README.zh.md) — 容器读取的缓存。

<a id="model-experience"></a>
## 模型体验

页面不注册任何面向模型的输入。Host 部分注册只读的 `work_task_board` 类型，因此它的名称出现在工作区工具系统提示段列出的已注册实体类型中。

#### KV 缓存影响

本包向该列表增加一个类型名称，它在运行中的 Host 的各次请求之间保持不变。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **并行面板。** Planner 日历与空间项目页面尚未被替换。
- **负责人。** 负责人头像等待人员类型。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

无。

</details>
