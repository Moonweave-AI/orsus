---
description: "在浏览器中新建和配置智能体：模型、系统提示词与插件权限，以及角色绑定、工作会话、归档和恢复；另提供供其他页面打开这些抽屉的 Cordis 服务。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-resident

[English](README.md) | 中文

## 概述

本包渲染单个智能体的档案和分三步新建智能体的对话框。智能体恰好由三项内容配置：模型、系统提示词和插件权限。组织所有者通过 Host 控制器 `residentProfile` 新建、配置、暂停、归档和恢复智能体；其他成员看到只读档案。其他页面通过 `uiResidentAgents` 服务打开这些视图。

## 目录

- [使用本包](#use-this-package)
- [在其他页面复用](#reuse-from-another-page)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在挂载了 [`resident-profile-controller`](../resident-profile-controller/README.zh.md) 的 Host 上将本包启用为 Web Client 插件；Host 导出为空实现，本包没有配置字段。Client 入口先挂载控制器生成的 `residentProfile` Remote 贡献，再等待 `remote.residentProfile` 服务，因此没有该控制器的 Host 上不会注册任何内容。

### 档案

页头包含智能体名称与角色、Host 允许时的暂停或恢复运行、打开工作会话，以及含“在组织架构中查看”（所属页面提供时）和归档的菜单。归档需要确认，并说明会撤销哪些内容。单列布局显示带状态环的头像、状态和模型，其下是两个标签页。模型使用 Host 模型目录中的名称。插件使用插件页面显示的软件包标题；没有标题的模块显示去掉软件包作用域和 `dsh-` 前缀的名称，MCP 服务显示服务名称，没有所属插件的工具显示工具名称。

| 标签页 | 内容 |
|---|---|
| 提示词与插件权限 | 以文本显示已存的模型、提示词和插件权限，以及打开设置对话框的“配置”按钮；对话框有“模型与提示词”和“插件权限”两个标签页。来自 Host 模型目录的模型；系统提示词，为空时可生成本地模板；每个插件一行。选中的插件可设为只读、写入前询问或可写，范围以 Host 提供的为限。Host 已不再提供的已存权限只能降低或移除。目录中不可用的条目显示原因且不可授予。 |
| 角色与工作会话 | 已持有的角色及解除绑定；挂载了组织架构 Remote 时可绑定空缺角色；以及该智能体的线程。智能体可以没有角色，也可以有多个。 |

创建、归档或恢复未完成的智能体会显示该状态。所有者重复归档或恢复操作即可完成它。没有管理权限（`canManage` 为 false）的成员以文本查看配置，没有编辑和生命周期控件。

### 编辑与保存

保存按钮位于配置对话框的页脚；权限预设“谨慎”“均衡”“放手”分别把每个选中的插件限定为只读、询问或可写。保存只发送已更改的部分以及编辑器读取到的版本号；权限映射整体发送。没有已存配置的智能体需要将模型、提示词和权限一起保存。只要页面保持加载，未保存的编辑在切换标签页、关闭抽屉、导航和保存失败后都会保留。发生版本冲突时草稿保留：“保留我的草稿”会重新读取智能体，并把未编辑的部分更新到新版本；“放弃草稿并载入最新版本”会丢弃草稿。

### 新建智能体

表单包含名称、可选的空缺角色和三项配置；预选 Host 默认模型，不预选任何插件。创建按钮不可用时，表单会说明缺少名称还是模型。模型目录中没有模型时，编辑器会说明原因并提供“重新读取模型”；设置外壳已挂载时还提供“打开模型设置”，打开设置页面期间表单内容保留。当结果可能已保存了智能体的一部分时，字段锁定，重试会以相同的请求编号和字段重复请求，从而续做创建。未保存任何内容的拒绝会解锁表单。“重新编辑”会放弃待定请求，并可能留下一个创建未完成的智能体，可在其档案中归档。

控制器的每个错误码都有指明下一步操作的本地化消息。没有回应的调用按结果未知报告，页面会重新读取智能体。

-----

<a id="reuse-from-another-page"></a>
## 在其他页面复用

当框架提供 `sidePeek`、`layout`、`breadcrumbs` 和 `uiSpaceMemberAccess` 时，本包提供 `uiResidentAgents` 服务。使用方注入该服务，并且只从 `./client` 导入 `ResidentAgents` 类型。

| 方法 | 行为 |
|---|---|
| `open(residentId)` | 在侧边预览中显示档案。右侧区域或未保存的抽屉拒绝时返回 false。 |
| `create({ roleId? })` | 在当前页面上打开新建对话框，预选一个空缺角色，并返回 true。第 1 步填写名称和可选的空缺角色（团队随角色确定），第 2 步选择模型并填写系统提示词，第 3 步设置插件权限。尚未完成的创建保留其原有字段。 |
| `subscribe(listener)` | 在通过这些视图新建、配置、暂停、归档、恢复智能体或变更其角色之后调用监听器，包括结果未知的调用。返回销毁函数。 |

使用方用 `ctx.inject(['uiResidentAgents'], …)` 等待该服务，并通过 `ctx.effect` 注册 `subscribe` 返回的销毁函数，这样卸载使用方时会移除其监听器。

本包注册侧边预览类型 `resident`、其 `shell.peek` 主体、位于 `shell.overlay` 的新建对话框，以及预览展开命令所打开的 `resident-agent` 主面板。这些视图在没有 Space 访问权限时显示登录提示，访问权限变化时重新挂载。`resident.profile` 和 `resident.profile.directory` 插槽在自行控制访问的页面内渲染同一档案；两者接收 `residentId`，并可选接收 `goBack`、`openSession`、`showInOrganization` 和 `extraActions`。其他所有者属性会被忽略，`resident.charter.creator` 没有占用者。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

每次插件注册持有一个草稿所有者，保存未保存的编辑和待定的创建，因此视图卸载不会丢失它们。较新的读取按部分对草稿做变基：未编辑的部分采用已存值。视图卸载或 Space 访问结束时取消读取；重新读取失败时保留已显示的值，除非 Host 拒绝访问或已找不到该智能体。角色调用发往 `orgChart` Remote，其类型在 [`port.ts`](src/client/port.ts) 中按结构声明。模型列表来自 Session Remote 的模型目录。

| 文件 | 职责 |
|---|---|
| [`src/client/mount.ts`](src/client/mount.ts) | 词典、插槽占用者和共享服务 |
| [`src/client/surfaces.tsx`](src/client/surfaces.tsx) | 侧边预览、整页、新建对话框宿主、标题路径和服务 |
| [`src/client/seam.ts`](src/client/seam.ts) | `uiResidentAgents` 服务类型 |
| [`src/agent/drafts.ts`](src/agent/drafts.ts) | 未保存的编辑和可续做的创建 |
| [`src/agent/values.ts`](src/agent/values.ts) | 变基、变更字段和权限选项规则 |
| [`src/agent/AgentConfigEditor.tsx`](src/agent/AgentConfigEditor.tsx) | 配置编辑器和只读摘要 |
| [`src/agent/names.ts`](src/agent/names.ts) | 模型与插件的显示名称 |
| [`src/agent/AgentCreateDialog.tsx`](src/agent/AgentCreateDialog.tsx) | 三步新建对话框 |
| [`src/profile/ResidentProfile.tsx`](src/profile/ResidentProfile.tsx) | 档案、生命周期操作和标签页 |
| [`src/profile/RolesAndSessions.tsx`](src/profile/RolesAndSessions.tsx) | 角色绑定和工作会话 |
| [`src/profile/model.ts`](src/profile/model.ts) | 失败消息 |
| [`src/index.ts`](src/index.ts) | 空实现的 Host 入口 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [常驻智能体档案控制器](../resident-profile-controller/README.zh.md)——Host 端点、授权和错误码。
- [常驻智能体](../resident/README.zh.md)——智能体记录与线程。
- [实验性包](../README.zh.md)——孵化状态与发布策略。

-----

<a id="model-experience"></a>
## 模型体验

无，因为该浏览器插件不注册任何面向模型的输入。在此保存的系统提示词经由 Host 控制器到达智能体。

#### KV 缓存影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **页面重新加载** —— 未保存的编辑和待定的创建请求保存在内存中。重新加载后，未完成的创建只能在其档案中归档。
- **角色绑定** —— 绑定会结束该角色现有的分配。表单只提供空缺角色，并在写入前重新读取组织架构，因此这两次调用之间的并发分配仍会被替换。
- **私信** —— 档案没有发消息操作，表单没有“创建并发消息”操作，因为没有打开指定私信频道的接缝。
- **记忆** —— 档案不显示记忆事实。控制器的 `listFacts` 和 `correctFact` 没有浏览器调用方。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景——点击展开</summary>

无。

</details>
