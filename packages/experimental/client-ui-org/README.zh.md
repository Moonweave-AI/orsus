---
description: "在一个组织页面中用力导向图、角色列表和名册管理团队、角色、智能体与空间成员，并提供成员管理。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-org

[English](README.md) | 中文

## 概述

在 `#/org` 的同一个页面查看团队、角色、智能体和空间成员。架构图、力导向图、角色列表和名册共用一行控件：搜索、团队与类型筛选、视图切换和唯一的“新建”菜单（智能体、角色、团队、邀请）。“新建智能体”打开分三步的新建对话框。创建和编辑团队与角色、指派承担者、邀请和管理空间成员、打开或新建智能体，都在本页完成。组织页面要求拥有绑定空间的访问权限。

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

Web Host 需要 [`org`](../org/README.zh.md)、[`resident`](../resident/README.zh.md)、Space 注册表和 [`space-peer-auth`](../space-peer-auth/README.zh.md)。智能体抽屉和**新建智能体**需要 [`client-ui-resident`](../client-ui-resident/README.zh.md)。智能体状态和当日支出来自[常驻智能体档案控制器](../resident-profile-controller/README.zh.md)。缺少任一项时，页面其余部分照常工作，并说明哪些内容不可用。启用本包会在侧边栏的「组织」分组中添加「组织与智能体」（分组由 [`ui-sidebar`](../../client/ui-sidebar/README.zh.md) 负责）。

启用[协作总线](../agent-bus/README.zh.md)后，**安全控制**按团队显示近期交接：组织所有者可以向可用的常驻智能体派发任务目标，并冻结或恢复线程的后续发送。已送达所有者的未处理[看门狗](../watchdog/README.zh.md)告警显示在同一区域。页面同时保留每日花费与预算对比和安全控制；它只显示预算，从不修改。

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-org'
  config:
    spaceId: space-1
```

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `spaceId` | 未绑定 | 可以读取此 Host 组织的空间。本地 profile 可以提供该绑定。两者都缺少时，Host 拒绝组织请求。 |

### 页面内容

| 视图 | 内容 |
|---|---|
| 架构图 | 团队按列排列，列内是其角色和承担者，没有角色的成员在单独一列；页面较窄时同一棵树显示为缩进列表。团队中有已暂停、被拒用或未在岗的智能体时，所属负责人显示升级提示条，并提供查看操作。智能体头像带状态环，方向键在卡片间移动。 |
| 关系图 | 空间、团队、角色、空缺角色、智能体、未指派智能体、成员和未指派成员。拖动背景平移，滚轮或按钮缩放，可复位视图，拖动节点可固定其位置。标签可隐藏，节点支持键盘焦点。图例只列出当前显示的节点类型。 |
| 角色 | 每个角色的团队、承担者、状态和承担者当日支出，以及指派和管理操作。已归档团队列在下方。 |
| 名册 | 空间成员和智能体的组织角色、状态与当日支出。 |

搜索框、团队筛选和类型筛选作用于各视图；某个视图无法显示的类型会被禁用。

还没有任何空间时，页面会说明情况并提供“创建或选择空间”，点击后打开空间首页。查看者没有成员访问权限时，页头提供“登录”。已登录的查看者只有在使用显式成员登录，或空间内另有可登录的成员时，才看到“切换成员”。

团队包含名称、职责和可选的上级团队。角色包含名称、职责、所属团队和可选的承担者。智能体和成员可以没有角色，角色可以空缺。团队的协调人是其协调人角色的承担者，由所有者在团队抽屉中设置，并在首次选择协调人时创建该角色。人类的状态显示空间角色或待处理邀请，因为 Host 没有实时在线状态来源。选择条目会打开一个右侧抽屉；展开命令在主区域显示它。智能体在 `client-ui-resident` 的智能体抽屉中打开。

### 访问权限

绑定空间中任何经过验证、有效的人类成员都可以读取 `orgChart` Remote，只有组织所有者可以修改：所有写入、分配候选列表和协调人变更都会以 `org-chart/forbidden` 拒绝其他成员。仅当查看者有权读取某个承担者时才显示其名称；其他已有承担者的角色会显示承担者不可见。非所有者以只读方式查看结构，会看到提示，以“查看”代替“管理”，抽屉字段被禁用，且没有新建团队和新建角色。成员访问权限变化时，页面撤回已加载的内容。

成员邀请、空间角色变更、角色说明、改名、密码重置和移除使用 [`ui-space`](../../client/ui-space/README.zh.md) 的空间成员服务（`uiSpaceMembers`），它只提供 Space 注册表允许该成员执行的操作。本页面挂载期间，指向 Space 成员视图的链接会打开名册。

智能体抽屉加载后，本插件提供 Client 服务 `uiHireAgent`，供创建智能体的命令使用。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

Host 在 `orgChart` 上挂载组织结构控制器，在 `orgGovernance` 上挂载安全控制器。团队或角色的职责保存在组织注册表的 `purpose` 字段中。

本包分开编译 Host 与 Client。`src/chart/types.ts` 中的传输类型不导入任何值，由两端共享；控制器仅用于 Host。页面声明 `org.governance` 插槽，由安全控制填充。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | Host 入口：挂载控制器 |
| [`src/chart/controller.ts`](src/chart/controller.ts) | 团队、角色和任职及其访问检查 |
| [`src/chart/types.ts`](src/chart/types.ts) | 传输类型和 `org-chart/*` 错误码 |
| [`src/client/index.ts`](src/client/index.ts) | 浏览器入口：挂载 Remote 并注册页面 |
| [`src/page/mount.ts`](src/page/mount.ts) | 面板、抽屉、面包屑、侧边栏入口和成员视图接管 |
| [`src/page/org-data.ts`](src/page/org-data.ts) | 共享读取和受访问权限约束的写入 |
| [`src/page/graph-model.ts`](src/page/graph-model.ts) | 关系图节点和连线 |
| [`src/page/graph-layout.ts`](src/page/graph-layout.ts) | 保留位置和固定节点的 d3-force 布局 |
| [`src/page/OrgPage.tsx`](src/page/OrgPage.tsx) | 页头、控件行、“新建”菜单和视图 |
| [`src/page/drawers/`](src/page/drawers/OrgDrawer.tsx) | 团队、角色、成员和邀请抽屉 |
| [`src/page/locales.ts`](src/page/locales.ts) | 中英文文案 |
| [`src/governance/`](src/governance/controller.ts) | 总线交接和看门狗告警 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [组织注册表](../org/README.zh.md) — 团队（圈子）、角色和任职。
- [常驻智能体档案](../client-ui-resident/README.zh.md) — 智能体抽屉和新建智能体。
- [Space](../../client/ui-space/README.zh.md) — 成员登录和成员服务。
- [Space 对等端认证](../space-peer-auth/README.zh.md) — 经过验证的成员身份。
- [实验性包](../README.zh.md) — 孵化状态和发布策略。

-----

<a id="model-experience"></a>
## 模型体验

无，因为该浏览器插件不注册任何面向模型的输入。

#### KV Cache 影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **仅所有者可编辑** — 非组织所有者的成员可以读取团队和角色但不能修改，管理员没有编辑权限。
- **无实时在线状态** — 人类状态来自空间成员关系；在线状态有待共享的活动投影。
- **组织数据不实时更新** — 页面在打开时、刷新时、自身写入后和智能体抽屉变更后加载。
- **仅记录的支出** — 没有记录预算或支出的智能体不显示支出。
- **没有控件的存储字段** — 团队领域、角色问责项和团队修订历史仍然保存；页面不显示也不恢复它们。
- **没有生命周期控件** — 页面没有招聘需求、试用期、离职或复聘控件。[Workforce](../workforce/README.zh.md) 服务保留其记录和准入检查。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
