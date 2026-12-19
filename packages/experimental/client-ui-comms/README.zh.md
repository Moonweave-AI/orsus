---
description: "通信类型的网页：消息和会话面板，数据来自工作区存储。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-comms

[English](README.md) | 中文

## 概述

本包把设计实验室的消息和会话页面移植到产品中。每个页面都是接收 props 的组件；容器从工作区存储读取 `group`、`message`、`inbox`、`session`、`checkpoint`、`allowance` 和 `person`，并通过存储的 `act` 执行每次变更。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 Web 配置中于工作区存储和侧栏之后挂载本包。组织配置已挂载它。

```yaml
- name: '@moonweaveai/orsus-experimental-client-ui-comms'
```

它注册 `comms-messages` 主面板及其侧栏入口，把会话面板挂载到会话头部的 `conversation.session.header.utilities` 位置，并基于共享的 `inbox` 存储缓存渲染内联 Session 与频道审批栏。收件箱页面（`comms-inbox`）、角标、通知与 `uiCommsOpenInboxItem` 归属于 [client-ui-home-inbox](../client-ui-home-inbox/README.zh.md)。

<a id="understand-the-implementation"></a>
## 了解实现

容器暴露 `hooks` 区域的可观察对象，由渲染器绑定为选择器钩子，因此组件从不自行订阅。文案位于注册在 `comms-messages` 和 `comms-session` 下的 `zh`、`en` 类型化词典。样式只使用产品令牌。

动作即 [workspace-comms](../workspace-comms/README.zh.md) 注册的名称。已决定的审批不能撤销，只有所有者和管理员能看到批准与拒绝控件。

<a id="further-exploration"></a>
## 延伸阅读

- [Workspace comms](../workspace-comms/README.zh.md) — 页面使用的类型和动作。
- [Client workspace store](../client-workspace-store/README.zh.md) — 实体缓存和 `act`。

<a id="model-experience"></a>
## 模型体验

无，因为页面读取工作区类型，也没有注册模型输入或工具。

#### KV Cache 影响

无关；本包不向模型请求贡献任何内容。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **会话面板。** 只有当某个工作会话的 `sessionId` 保存了当前产品会话 id 时，头部才显示该按钮；没有这条记录的会话不显示按钮，创建记录用 `createSession` 动作。
- **审批卡片。** Session 审批栏、频道审批栏与收件箱审批行根据审批的工具调用参数渲染 client-ui-approval 的操作卡片；没有卡片的审批保留原始参数。收件箱投影不含操作类别或续行记录，因此前台审批与无人值守审批显示同样的卡片。只有在[环境标签页插件](../client-ui-environment-view/README.zh.md)已加载时才出现“在接管中打开”，它会在该审批所属的会话中打开浏览器视图。
- **已替换的页面。** 消息取代了原空间聊天页面；收件箱归属于 [client-ui-home-inbox](../client-ui-home-inbox/README.zh.md)，主页通过 `workspaceDecider` 读取 `inbox` 类型。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
