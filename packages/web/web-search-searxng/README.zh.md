---
description: "ctx.web 的 SearXNG 搜索提供方：一次 JSON 搜索请求变成可引用的来源。"
kind: "package-reference"
---

# @moonweaveai/cantilune-web-search-searxng

[English](README.md) | 中文

## 概述

`dsh-web-search-searxng` 让本套件通过 SearXNG 实例搜索 web，并得到可引用的来源。这是出厂搜索后端。当部署运行 SearXNG，且已在 `search.formats` 中启用 `json` 时选用它。该提供方不发送 API 密钥。面向模型的 `web_search` 工具在 `dsh-tool-web` 中。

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

在已经加载 web 服务的组合中挂载本提供方，并固定 `searchProvider: searxng`。`baseURL` 留空时使用 `http://127.0.0.1:8080`。

### 何时选用

当搜索应调用 SearXNG 实例、而不是厂商搜索 API 时选用此后端。`baseURL` 无法解析时提供方不可用。实例不可达或不提供 `format=json` 时，搜索失败。

### 最小配置

```yaml
- name: '@moonweaveai/cantilune-web'
  config:
    searchProvider: searxng
- name: '@moonweaveai/cantilune-web-search-searxng'
```

| 字段 | 默认 | 含义 |
|---|---|---|
| `baseURL` | `http://127.0.0.1:8080` | 实例根地址。程序追加 `/search`。留空恢复默认 |

生成的[配置目录](../../../docs/config-catalog.zh.md#moonweaveaidsh-web-search-searxng)是每个接受字段及其 JSDoc 的完整来源。

### 一次搜索返回什么

每个带 URL 的结果映射为一个 `WebSearchSource`：`url`、`title`、SearXNG 的 `content` 作为 `snippet`，`publishedDate` 作为 `publishedAt`。实例返回的直接答案成为 `content`。web 服务强制执行 `maxResults`。实例报告上游引擎故障时，提供方会标记结果不完整。

### 失败与恢复

提供方失败表现为 `WebError` `WEB_PROVIDER_ERROR`。中止的请求表现为 `WEB_ABORTED`。HTTP 重定向在联系 `Location` 目标之前被拒绝。HTTP 403 告诉模型该实例必须在 `search.formats` 中启用 `json`，并指出在插件页的网页搜索里修改 `baseURL`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

`search()` 以 `redirect: 'error'` 发送 `GET {baseURL}/search?q=&format=json`。每次搜索时读取基础地址，因此保存的设置变更作用于下一次调用。显式指定引擎时，提供方先通过 `GET /config` 验证引擎名称，再发送查询，并拒绝来自其他引擎的结果。

</details>

-----

<a id="further-exploration"></a>
## 进一步了解

- [Web 子系统](../../../docs/subsystems/web.zh.md) — 搜索请求与结果词汇。
- [Web 包映射](../README.zh.md) — web 家族及各自职责。
- [dsh-web](../web/README.zh.md) — 本提供方注册进入的 web 服务。
- [dsh-tool-web](../tool-web/README.zh.md) — 面向模型的 `web_search` 工具。

-----

<a id="model-experience"></a>
## 模型体验

间接地，通过 `dsh-tool-web`。它渲染本提供方的来源和任何直接答案，或在消费方自己的错误包装下渲染 `SearXNG search aborted` 与端点失败。

#### KV 缓存效果

没有直接失效；指名的消费方拥有任何请求前缀变化。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **实例必须启用 JSON** — 在 `search.formats` 包含 `json` 之前，`format=json` 返回 HTTP 403。
- **SearXNG 不拥有网页索引** — 结果覆盖范围取决于该实例配置的引擎。
- **没有 URL 的结果会被丢弃** — 该缝无法引用它。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
