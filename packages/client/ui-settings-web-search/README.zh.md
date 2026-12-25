---
description: "Web 客户端自定义页上的 SearXNG 网页搜索设置页：实例地址。"
kind: "package-reference"
---

# @moonweaveai/orsus-client-ui-settings-web-search

[English](README.md) | 中文

## 概述

打开侧栏中的**插件**，在官方组中选择**网页搜索**，以设置 SearXNG 实例地址。页面暂存输入，只在保存时写入。当宿主提供 `web-search-searxng` 命名空间时，该页面存在。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步了解](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

自定义页以卡片显示网页搜索的 Host 配置。

官方组中的**网页搜索**卡片打开该页面。**SearXNG 基础地址**显示当前生效值；一旦被覆盖，就带有**已覆盖**标记和**恢复默认**。清空后保存即恢复默认。留空恢复 `http://127.0.0.1:8080`。在点击**保存**之前不会写入。该地址如何被调用见 [web-search-searxng](../../web/web-search-searxng/README.zh.md#use-this-package)。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

宿主半侧是一个空的 `apply`，只为让本包占一条 Loader 行，客户端模块系统据此送出浏览器半侧。浏览器半侧通过 `ctx.configForms.get` 绑定 `web-search-searxng` 命名空间，并为 `baseURL` 保持一个 `SettingsFormModel`。页面通过 `ctx.configForms.whileServed` 把 `WebSearchCard` 注册进自定义页的 `plugins.item` 槽。

</details>

-----

<a id="further-exploration"></a>
## 进一步了解

- [client-ui-customize](../../experimental/client-ui-customize/README.zh.md)——自定义页，本页注册的 `plugins.item` slot 由它渲染。
- [ui-settings](../ui-settings/README.zh.md) — 设置作用域以及本页所依赖的已提供命名空间监视。
- [ui-primitives](../ui-primitives/README.zh.md) — 本页渲染的设置表单模型与字段。
- [web-search-searxng](../../web/web-search-searxng/README.zh.md) — 其命名空间使本页得以提供的搜索提供方。

-----

<a id="model-experience"></a>
## 模型体验

无。本包是浏览器侧设置界面，不注册模型界面。

#### KV 缓存效果

无；本包既不组装也不发送提供方请求。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **本页只编辑实例地址** — 引擎选择、语言和安全搜索留在 SearXNG 实例上。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
