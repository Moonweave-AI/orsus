---
description: "通过注册在插槽中的各视图类型渲染器显示空间已保存视图；没有插件渲染的类型显示安装提示。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-space-views

[English](README.md) | 中文

## 概述

本包占用空间数据库页面的 `space.database.view` 插槽，用来显示页面无法自行绘制的类型的已保存视图，并声明按键插槽 `space.view`。某个类型的渲染器以该类型作为键注册到其中。没有已注册的渲染器时，视图区域显示一条提示，指出提供该类型的插件，并说明已保存的视图保持不变。本包目前不渲染任何类型：列表、看板、甘特、日历、负载、表单和活动渲染器由后续工作加入。数据库页面仍自行绘制 `LEGACY_VIEW_KINDS` 中的类型。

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

插件通过 `ctx.slots.register({ name: 'space.view', key: '<kind>', locale }, Component)` 渲染一种类型。组件会收到当前视图（含 `kind` 及其带类型的 `config`）、数据库的属性定义、活动行、已存储的单元格值，以及 `onOpen` 回调。组件根据 `config` 自行筛选和分组行。键就是已存储的类型，因此 Host 插件通过空间视图类型注册表注册的类型，也以同样方式渲染。

### 安装提示

已保存视图的类型没有已注册的渲染器时，用提示替代该视图。本包知道提供该类型的包时，提示会指出它，否则说明没有已安装的插件显示该类型。提示从不编辑已保存的视图，空间账本也会拒绝写入类型没有已注册校验器的视图。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

Client 导出通过 Cordis 效果注册语言词典和 `space.database.view` 的一个占用者。该占用者声明子插槽 `space.view`，以视图的类型作为条目键渲染它，并以安装提示作为回退。销毁插件 fiber 会移除这两项注册。

| 文件 | 作用 |
|---|---|
| [`src/client/mount.ts`](src/client/mount.ts) | 语言词典与插槽注册 |
| [`src/client/slots.ts`](src/client/slots.ts) | `space.view` 的约定；所有者属性来自数据库页面 |
| [`src/client/SpaceViewHost.tsx`](src/client/SpaceViewHost.tsx) | 按视图类型分发 |
| [`src/client/ViewInstallNotice.tsx`](src/client/ViewInstallNotice.tsx) | 无渲染器类型的提示 |
| [`src/client/locales.ts`](src/client/locales.ts) | 中英文提示文案 |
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

- **尚无渲染器** — 本包目前没有任何视图类型的渲染器，因此每个已注册的类型都会显示安装提示。
- **没有本包时** — 数据库页面对无法绘制的类型的视图显示通用提示，已保存的视图保持不变。
- **插件提供者名称** — 提示只指出本包提供者表中的包；其他插件注册的类型显示通用提示。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
