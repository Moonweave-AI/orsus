---
description: "通过注册在插槽中的各视图类型渲染器显示空间已保存视图；没有插件渲染的类型显示安装提示。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-space-views

[English](README.md) | 中文

## 概述

本包占用空间数据库页面的 `space.database.view` 插槽，并声明按键插槽 `space.view`。某个类型的渲染器以该类型作为键注册到其中。只要某个类型注册了渲染器，数据库页面就把该类型的当前视图交给插槽，包括 `list`、`board`、`calendar` 和 `form`；`LEGACY_VIEW_KINDS` 中没有渲染器的类型仍由页面根据扁平视图字段自行绘制。其他没有渲染器的类型显示一条提示，说明此视图不可用、指向“插件”页面，并说明已保存的视图保持不变。本包目前不渲染任何类型：列表、看板、甘特、日历、负载、表单和活动渲染器由后续工作加入。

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

将本包作为 Web 客户端插件启用；其 Host 导出不做任何事，包也没有配置字段。哪些类型可以保存由空间账本决定，见[已保存视图类型](../../workspace/space/README.zh.md#saved-view-kinds)。

### 注册渲染器

插件通过 `ctx.slots.register({ name: 'space.view', key: '<kind>', locale }, Component)` 渲染一种类型。组件会收到当前视图（含 `kind` 及其带类型的 `config`）、数据库的属性定义、按树顺序排列的活动行及其活动后代、仅属于这些行的已存储单元格值，以及 `onOpen` 回调。组件根据 `config` 自行筛选和分组行，并忽略不匹配任何定义的属性引用，因为移除属性不会修改已存储的 `config`。页面在渲染器上方只绘制视图标签页，因此渲染器自行绘制工具栏。键就是已存储的类型，因此 Host 插件通过空间视图类型注册表注册的类型，也以同样方式渲染。

### 成员选择器

Client 入口导出 `MemberPicker` 和 `MemberAvatar`。选择器接收可选的人类和常驻 agent（`{ ref: SpaceMemberRef, name }` 选项）、当前的 `SpaceMemberRef[]`、`multiple` 与 `onChange`，在同一个可搜索的 `listbox` 中列出两类成员。人类使用圆形头像，agent 使用圆角方形头像；两类成员的选择与输出值走同一条路径。选择器不写入属性，由调用方用 `@moonweaveai/dsh-space/types` 的 `formatMemberValue` 序列化。

### 安装提示

交给插槽的已保存视图没有已注册的渲染器时，用提示替代该视图。提示说明此视图不可用，并请用户在“插件”页面安装或启用能显示它的插件。提示从不编辑已保存的视图，空间账本也会拒绝写入类型没有已注册校验器的视图。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

Client 导出通过 Cordis 效果注册语言词典和 `space.database.view` 的一个占用者。该占用者声明子插槽 `space.view`，以视图的类型作为条目键渲染它，并以安装提示作为回退。销毁插件 fiber 会移除这两项注册。

| 文件 | 作用 |
|---|---|
| [`src/client/mount.ts`](src/client/mount.ts) | 语言词典与插槽注册 |
| [`src/client/slots.ts`](src/client/slots.ts) | `space.view` 的插槽声明；所有者属性来自数据库页面 |
| [`src/client/SpaceViewHost.tsx`](src/client/SpaceViewHost.tsx) | 按视图类型分发 |
| [`src/client/ViewInstallNotice.tsx`](src/client/ViewInstallNotice.tsx) | 无渲染器视图的提示 |
| [`src/client/locales.ts`](src/client/locales.ts) | 中英文提示与选择器文案 |
| [`src/member/MemberPicker.tsx`](src/member/MemberPicker.tsx) | 可搜索的人类与常驻 agent 选择器 |
| [`src/member/MemberAvatar.tsx`](src/member/MemberAvatar.tsx) | 圆形（人类）或圆角方形（agent）头像 |
| [`src/index.ts`](src/index.ts) | 不做任何事的 Host 入口 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [空间账本](../../workspace/space/README.zh.md) — 已保存视图类型、校验和视图类型注册表。
- [空间客户端](../../client/ui-space/README.zh.md) — 已发布的数据库页面，拥有 `space.database.view`。
- [实验性包](../README.zh.md) — 孵化状态与发布策略。

-----

<a id="model-experience"></a>
## 模型体验

无，因为该浏览器插件不注册任何面向模型的输入。

#### KV Cache 影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **尚无渲染器** — 本包目前没有任何视图类型的渲染器，因此 `gantt`、`workload`、`activity` 或插件注册的视图在安装渲染器之前显示安装提示。
- **没有本包时** — 数据库页面对无法绘制的类型的视图显示通用提示，已保存的视图保持不变。
- **不显示提供者名称** — 提示不指出渲染该视图的插件；用户在“插件”页面查找。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
