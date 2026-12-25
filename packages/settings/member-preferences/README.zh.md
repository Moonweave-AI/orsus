---
description: "按成员保存外观、自定义主题、回复语言、免打扰时段和地区偏好的存储，面向设置页与插件作者。"
kind: "package-reference"
---

# @moonweaveai/orsus-member-preferences

[English](README.md) | 中文

## 概述

`orsus-member-preferences` 在 `member_preferences` 存储域中为每个成员键保存一条偏好记录。每次写入都带上调用方读取时的版本号；版本过期时以 `conflict` 失败，页面重新读取而不是覆盖。变更会发出 `member-preferences/changed`。

## 目录

- [使用本包](#use-this-package)
- [源码地图](#source-map)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 `storageDomain` 之后挂载本插件。它提供 `ctx.memberPreferences`，包含 `get`、`update`、`reset`、`saveTheme` 和 `deleteTheme`。每位成员最多保存 50 个自定义主题，名称不可重复。尚未保存任何内容的成员读到内置默认值，或插件通过 `registerStartingAppearance` 提供的外观（`ui-theme` 提供其主机级设置）；首次写入会保存这些值，`reset` 恢复内置外观。Host 所有者 Peer 通过 `orsus-api-settings-controller` 中的 `memberPreferences` Remote 访问；`isQuietNow` 判断免打扰时段，结束早于开始时跨午夜。`home` 字段保存首页分区顺序、隐藏的分区 id 和成员上次离开首页的时间。补丁中的列表会替换已存列表，空列表恢复页面默认值，该字段出现之前保存的记录读作默认值，`reset` 不改变该字段。档案还以 `places` 保存侧边栏的收藏与最近列表（最多 12 个收藏和 8 个最近，每项为面板 id 与标签）；`update` 一次替换一个列表，`places` 出现之前保存的记录读作空列表。

`@moonweaveai/orsus-member-preferences/member-identity` 子路径导出 Host 使用方共用的成员解析辅助函数：`activeAccountReader` 与 `extractActiveUserId` 读取可选的 `orsusAccount` 服务，`observeActiveAccountUserId` 跟踪 `orsus-account/identity-changed` 事件和账户服务的晚挂载，`resolveVerifiedSpaceMemberId` 读取可选的 `verifiedSpaceMember` 查询。

-----

<a id="source-map"></a>
## 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口；提供服务并发出变更事件。 |
| [`src/service.ts`](src/service.ts) | 带版本校验的读写。 |
| [`src/schema.ts`](src/schema.ts) | 存储域与 zod 模式。 |
| [`src/types.ts`](src/types.ts) | 公开的值类型与补丁类型。 |
| [`src/quiet-hours.ts`](src/quiet-hours.ts) | 免打扰时段判断。 |
| [`src/member-identity.ts`](src/member-identity.ts) | 当前账户与已验证成员查询，以 `/member-identity` 导出。 |

-----

<a id="model-experience"></a>
## 模型体验

间接通过 reply-language 上下文，它把已保存的回复语言渲染进系统提示词。

#### KV Cache 影响

本包自身不向请求添加内容；回复语言变化时，由使用方上下文改变系统提示词。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **自定义主题有上限**——每位成员最多 50 个名称唯一的主题，超出后保存失败。
- **整条记录冲突**——过期版本号以 `conflict` 失败，调用方需重新读取；服务不会合并并发编辑。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>

同组包见 [Settings group](../README.zh.md)。
