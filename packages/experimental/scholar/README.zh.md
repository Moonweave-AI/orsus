---
description: "覆盖十个来源的礼貌池学术元数据客户端：按来源限速、退避、scholar_cache 存储域、ctx.scholar 与 MCP stdio 服务器。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-scholar

[English](README.md) | 中文

## 概述

通过统一的规范化记录，在 OpenAlex、Semantic Scholar、Crossref、arXiv、Europe PMC、PubMed、OpenReview、DBLP、Hugging Face papers 与 Unpaywall 中检索和查询学术记录。每个来源有独立的请求间隔，遇到 `429` 与 `503` 时遵循 `Retry-After` 重试，响应缓存在 `scholar_cache` 存储域。同样的操作既以 `ctx.scholar` 提供，也以可由环境启动的 MCP stdio 服务器提供。当智能体需要无需 API 密钥的可引用元数据、开放获取位置或 arXiv 源码归档时，选用本包。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时选用

当工作需要来自公开 API 的书目记录、开放获取链接或 arXiv 源文件时选用本包。加载插件前先挂载 `@moonweaveai/dsh-storage-domain`。必填的 `contact` 邮箱写入每个请求的 `User-Agent`，以便礼貌池联系你；它没有默认值。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-scholar'
  config:
    contact: researcher@example.org
    enabledSources: [openalex, crossref, arxiv]
    minIntervalMs:
      arxiv: 3000
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `contact` | 无，必填 | 写入每个请求 `User-Agent` 的邮箱。 |
| `enabledSources` | 全部十个 | 服务可调用的来源。 |
| `minIntervalMs` | 按来源 | 对某来源两次请求之间的最小间隔。 |
| `requestTimeoutMs`、`maxResponseBytes`、`maxArchiveBytes`、`maxRedirects` | `30000`、5 MiB、50 MiB、`3` | 单次请求上限。 |
| `maxRetries`、`baseBackoffMs`、`maxBackoffMs` | `3`、`1000`、`60000` | `429` 与 `503` 的重试策略。 |
| `cacheTtlMs`、`cacheMaxEntries` | 24 小时、`5000` | 缓存时长与容量；TTL 为零则禁用缓存。 |
| `defaultLimit`、`maxLimit` | `10`、`50` | 每次检索的结果数。 |

[配置目录](../../../docs/config-catalog.zh.md#moonweaveaidsh-experimental-scholar)列出所有可接受字段。缺少或格式错误的 `contact`、未知键或来源、以及不一致的上限都会在加载时失败。

### 调用服务

```ts
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-experimental-scholar'

declare const ctx: Context

const found = await ctx.scholar.search({ source: 'openalex', query: 'retrieval augmented generation', limit: 5 })
const paper = await ctx.scholar.lookup({ source: 'crossref', id: '10.1000/example' })
const location = await ctx.scholar.openAccess({ doi: '10.1000/example' })
```

### 在环境中启动 MCP 服务器

```yaml
- name: '@moonweaveai/dsh-mcp-client'
  config:
    servers:
      scholar:
        command: node
        args: ['/opt/dsh/scholar/lib/mcp-server.js']
        env:
          DSH_SCHOLAR_MCP_CONFIG: '{"contact":"researcher@example.org"}'
        placement: environment
```

服务器从 `DSH_SCHOLAR_MCP_CONFIG` 读取配置，它是由同一 `Config` 校验的 JSON 对象。`mcp-client` 条目把 `env` 的值视为机密。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

每个来源有一个适配器，负责构造 URL 并用 zod 把响应解析为 `ScholarPaper`。按来源的闸门以先进先出方式间隔请求；遇到 `429` 或 `503` 后，闸门保持到 `Retry-After` 或指数退避结束。缓存键为 `<source>|<operation>|sha256(fields)`。传输层只允许 `https`，只向来源允许的主机跟随重定向，并限制响应字节数。操作、错误与生成的 API 见[子系统页面](../../../docs/subsystems/scholar.zh.md)。

| 源文件 | 职责 |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.scholar`：操作、缓存使用、截止日期 |
| [`src/fetcher.ts`](src/fetcher.ts) | 按来源的闸门、重试、`User-Agent` |
| [`src/transport.ts`](src/transport.ts) | 带上限的 fetch 传输层 |
| [`src/cache.ts`](src/cache.ts)、[`src/schema.ts`](src/schema.ts) | 响应缓存与 `scholar_cache` 域 |
| [`src/sources/`](src/sources/) | 每个来源一个适配器 |
| [`src/mcp-server.ts`](src/mcp-server.ts) | MCP stdio 服务器 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [学术子系统](../../../docs/subsystems/scholar.zh.md)：来源、记录字段、限速、缓存、错误，以及生成的 `ctx.scholar` Cordis API 参考。

<a id="model-experience"></a>
## 模型体验

### 学术服务

#### 模型看到什么

插件不注册提示文本，也不注册模型工具。当 MCP 服务器条目启动 `lib/mcp-server.js` 时，模型会看到四个只读工具，名称为 `mcp__<serverName>__scholar_search`、`scholar_lookup`、`scholar_open_access` 与 `scholar_daily_papers`。失败以 `<code>: <message>` 返回，不含凭据或 Host 路径。

#### Token 影响

插件本身为零。配置服务器后，每个 MCP 工具会在工具列表中增加其模式一次。

#### KV 缓存影响

插件不追加或修改系统提示，也不修改先前的会话消息。添加 MCP 服务器会改变工具列表，与任何 MCP 服务器相同。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **无 API 密钥。** 只支持匿名礼貌池访问；需要密钥的来源无法访问。
- **MCP 不提供归档下载。** `arxivSource` 仅通过 `ctx.scholar` 返回字节。
- **PubMed 记录没有摘要。** 摘要端点不携带摘要。
- **DBLP 没有查询。** 只提供检索。
- **发布日期过滤在客户端进行。** 截止日期在响应到达后丢弃记录，返回数量可能少于 `limit`。
- **代理处理。** 运行时 fetch 遵循启动器的代理策略；强制使用代理的环境需要 `NODE_USE_ENV_PROXY`。
- **Host 之外使用内存缓存。** MCP 服务器的缓存在进程生命期内保存在内存中。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

无。

</details>
