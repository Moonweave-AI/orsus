---
description: "「组织与智能体」页面的浏览器客户端：基于工作区存储的组织图、关系图、岗位、名册和动态。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-client-ui-people

[English](README.md) | 中文

## 概述

「组织与智能体」页面在一个面板中显示 Space 的成员、智能体、团队和岗位，并执行组织命令。它通过工作区存储读写数据。本包的 Host 部分不注册任何内容。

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

将 Client 入口与工作区存储、slots、locale、layout、面包屑和侧边预览一起挂载。它注册主面板 `org-chart`、用于成员、智能体和空缺岗位的侧边预览、侧边栏入口和面包屑。面板读取工作区存储中的 person、team、role 和 allowance 类型。

面板有五个视图。组织图显示所有者、列出等待收件箱回复的智能体的升级行、团队列，以及包含已邀请成员的「未分配」列。关系图绘制汇报关系。岗位视图列出岗位定义和空缺。名册列出所有成员和智能体。动态列出最近的组织变更。选择成员、智能体或空缺岗位会打开侧边预览，智能体还可以打开其档案和配置。

对话框可创建智能体、岗位或团队，也可邀请成员。邀请对话框只显示一次每个一次性临时密码。归档、恢复和永久删除在执行前会确认。

每个命令都作为工作区操作执行：`assignRole`、`createAgent`、`createRole`、`createTeam`、`inviteMember`、`retireAgent`、`restoreAgent`、`purge`、`setAutonomy`、`setAccess`、`updateAgent` 和 `revokeAllowance`。Host 可能返回 `pending`，表示请求已发送到收件箱等待批准。此时页面将请求显示为待处理，并保持当前状态。

当 Host 返回的该成员 `waiting` 字段非空时，智能体显示「等待你」，否则显示「空闲」。

加载演示数据：运行 `pnpm tsx scripts/seed-people-demo.ts --home <隔离目录>`，启动 Host，再用 `--host <带令牌的 URL>` 运行该脚本。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

`src/client/index.ts` 声明 `PANEL_ID`，并将每个 slot 注册为 effect。`controller.ts` 将工作区存储实体映射为视图模型并发送命令。关系图布局是这些视图模型的纯函数。

| 文件 | 作用 |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | 面板、预览、侧边栏和面包屑注册 |
| [`src/client/controller.ts`](src/client/controller.ts) | 视图模型和工作区操作 |
| [`src/client/Org.tsx`](src/client/Org.tsx) | 组织图、岗位和名册视图 |
| [`src/client/Graph.tsx`](src/client/Graph.tsx) | 关系图视图，配合 [`graph-layout.ts`](src/client/graph-layout.ts) |
| [`src/client/Activity.tsx`](src/client/Activity.tsx) | 动态视图 |
| [`src/client/Dialogs.tsx`](src/client/Dialogs.tsx) | 创建、邀请和生命周期对话框 |
| [`src/client/Peek.tsx`](src/client/Peek.tsx) | 侧边预览 |
| [`src/client/Profile.tsx`](src/client/Profile.tsx) | 智能体档案和配置 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [工作区存储](../client-workspace-store/README.zh.md)提供实体和操作。
- [工作区领域](../workspace-domain/README.zh.md)定义实体类型和命令结果。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本包是浏览器客户端，也没有注册模型输入或工具。

#### KV Cache 影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **等待状态** — `waiting` 字段在加载成员列表时读取。Host 不推送变化，因此在列表重新加载前，智能体可能仍显示「空闲」。
- **团队顺序** — 团队沿用 Host 的列表顺序，而不是创建顺序。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
