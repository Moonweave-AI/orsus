# 学术服务

[English](scholar.md) | 中文

学术子系统（`ctx.scholar`，由 [`@moonweaveai/dsh-experimental-scholar`](../../packages/experimental/scholar/README.zh.md) 提供）是十个学术元数据来源的礼貌池客户端，带按来源的速率限制和持久响应缓存。它为每个来源返回同一种规范化记录，并为 as-of 战役应用发表日期截止。同样的操作也由 `lib/mcp-server.js` 通过 MCP stdio 提供，供不含 Host 服务的环境使用。该服务背后的决策记录在[研究引擎 Agent Note](../../.agents/notes/proposed/feature/2026-12-03-research-engines-evidence-and-domain-packs.zh.md)中。

<a id="sources-and-operations"></a>
## 来源与操作

| 来源 id | 搜索 | 查询标识符 | 其他 |
|---|---|---|---|
| `openalex` | `GET /works` | 作品 id（如 `W2741809807`）或 DOI | |
| `semantic-scholar` | Graph API `paper/search` | 40 字符论文 id，或 `DOI:`、`ARXIV:`、`PMID:`、`PMCID:`、`CorpusId:`、`MAG:`、`ACL:` 后接 id | |
| `crossref` | `GET /works` | DOI | |
| `arxiv` | `export.arxiv.org` 上的 Atom API | arXiv id，可带版本 | `arxivSource` 从 `arxiv.org` 下载 `e-print` 源码归档 |
| `europe-pmc` | REST `search`，`resultType=core` | `SRC:ID`（如 `MED:28410191`）或纯 PMID | |
| `pubmed` | E-utilities `esearch` 后接 `esummary` | 数字 PMID | 摘要记录不含 abstract |
| `openreview` | API 2 `notes/search` | note id | 没有标题的 note 被跳过 |
| `dblp` | 出版物搜索 API | 无 | |
| `huggingface` | 论文搜索 | arXiv id | `dailyPapers` 列出某一天的精选论文 |
| `unpaywall` | 无；搜索经由 `openalex` | 无 | `openAccess` 按 DOI 查询 |

每个适配器用固定的主机名构造 URL，并用只列出所读字段的 schema 解析响应。不匹配的响应以 `SCHOLAR_RESPONSE_INVALID` 失败，而不是产生残缺记录。

## 规范化记录

`ScholarPaper` 包含 `source`、来源原生的 `id`、`title`、`authors`，以及可选的 `publishedAt`（`YYYY`、`YYYY-MM` 或 `YYYY-MM-DD`）、`venue`、`doi`（去前缀并小写）、`arxivId`、`pmid`、`abstract`、`url`、`openAccessUrl` 和 `citationCount`。来源没有给出的字段保持缺省，服务从不编造。

## 礼貌池与速率限制

每个请求都带有 `User-Agent: cantilune-scholar/1 (mailto:<contact>)`，OpenAlex、Crossref、Europe PMC、NCBI 和 Unpaywall 的请求还把联系方式放入它们礼貌池要求的 `mailto` 或 `email` 参数。`contact` 是没有默认值的必填 `Config` 字段；它不是邮箱地址时服务在加载时失败。服务不发送任何 API 密钥，因此每个来源都使用匿名池。

每个来源有一道闸门，按到达顺序让请求间隔至少 `minIntervalMs`。默认值遵循各来源公布的指引：`arxiv` 3000 毫秒，`semantic-scholar` 与 `dblp` 1000 毫秒，`pubmed` 340 毫秒，`openreview` 与 `huggingface` 200 毫秒，其余 100 毫秒。429 或 503 应答最多重试 `maxRetries` 次。等待时长在有 `Retry-After` 头（秒数或 HTTP 日期）时取该值，否则取每次重试翻倍的 `baseBackoffMs`。等待超过 `maxBackoffMs` 或重试预算用尽时，以 `SCHOLAR_RATE_LIMITED` 和 `retryAfterMs` 失败。退避会拖住该来源的所有调用者，包括已在排队等待名额的调用者。不同来源互不延迟。等待使用注入的时钟，并在调用者的 `AbortSignal` 触发时提前结束。

## 缓存

`scholar_cache` 存储域（版本 1）只有一张表 `entries`，键为 `<来源>|<操作>|<请求字段的 sha256>`。一行保存来源、操作（`search`、`lookup`、`open-access` 或 `daily`）、`storedAt`、`expiresAt` 和规范化载荷。载荷是 `publishedBefore` 过滤之前的来源调用结果，所以一次缓存的搜索可服务任意截止日期。一行在 `cacheTtlMs` 内有效（`0` 表示关闭缓存）；过期行在下次读取时删除，超过 `cacheMaxEntries` 时淘汰最旧的行。归档下载从不缓存。没有发出请求时结果报告 `cached: true`。缓存命中不发请求，也不计入来源的间隔。

## 发表日期截止

`publishedBefore`（`YYYY-MM-DD`）移除晚于截止日的记录和没有日期的记录，`excluded` 统计被移除的数量。年份或月份按其最后一天计算，因此标注 `2017` 的记录只有在截止日不早于 `2017-12-31` 时才通过。被截止日排除的查询以 `SCHOLAR_NOT_FOUND` 失败。

## 网络访问

请求通过唯一的 `ScholarTransport` 端口离开进程。默认传输使用运行时的 `fetch`，遵循启动器的代理策略。`ctx.web` 的抓取只返回解码后的文本，不带响应头，也不能返回二进制归档，因此无法承载礼貌池所需的请求头和 `Retry-After` 处理。传输只接受来源固定主机上的 `https:` URL，最多跟随 `maxRedirects` 次重定向且只在这些主机内，应用 `requestTimeoutMs`，响应体超过 `maxResponseBytes`（归档为 `maxArchiveBytes`）时以 `SCHOLAR_TOO_LARGE` 失败。

<a id="mcp-server"></a>
## MCP 服务器

`lib/mcp-server.js` 是自包含的打包文件，通过 stdio 提供四个只读工具：`scholar_search`、`scholar_lookup`、`scholar_open_access` 和 `scholar_daily_papers`。它从环境变量 `DSH_SCHOLAR_MCP_CONFIG` 读取一个 JSON 对象作为配置，并由同一个 `Config` schema 校验；进程没有存储域，缓存保存在内存中。它没有 bin，由 MCP 客户端条目启动，例如 `command: node`、以打包文件路径为参数并设置 `placement: environment`，这样 [`mcp-environment`](../../packages/experimental/mcp-environment/README.zh.md) 就能在绑定到 Agent 的环境内运行它。服务失败以 `<code>: <message>` 形式的工具错误到达模型，不含 URL 和联系邮箱。

## 错误码

失败抛出 `ScholarError`（`HarnessError` 的子类），码为 `SCHOLAR_INPUT_INVALID`、`SCHOLAR_SOURCE_DISABLED`、`SCHOLAR_OPERATION_UNSUPPORTED`、`SCHOLAR_NOT_FOUND`、`SCHOLAR_RATE_LIMITED`、`SCHOLAR_HTTP_ERROR`、`SCHOLAR_RESPONSE_INVALID`、`SCHOLAR_TOO_LARGE`、`SCHOLAR_TRANSPORT_FAILED`、`SCHOLAR_ABORTED` 或 `SCHOLAR_CLOSED`。消息只写来源和状态，不含 URL、查询文本、联系邮箱和 Host 路径。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxscholar--scholarservice"></a>

### `ctx.scholar` — `ScholarService`

The `ctx.scholar` service.

```ts cordis-catalog
/**
 * Search one source.
 * @param request - source, query, limit, and optional publication cutoff.
 * @param signal - aborts waits and the request.
 * @returns normalized records.
 * @throws {@link ScholarError} on invalid input, a disabled or unsupporting source, or a failed request.
 */
search(request: ScholarSearchRequest, signal?: AbortSignal): Promise<ScholarSearchResult>

/**
 * Fetch one record by its source-native identifier.
 * @param request - source, identifier, and optional publication cutoff.
 * @param signal - aborts waits and the request.
 * @returns the normalized record.
 * @throws {@link ScholarError} with `SCHOLAR_NOT_FOUND` when the source has no such record or the cutoff excludes it.
 */
lookup(request: ScholarLookupRequest, signal?: AbortSignal): Promise<ScholarLookupResult>

/**
 * Look up free full-text locations of a DOI through Unpaywall.
 * @param request - the DOI.
 * @param signal - aborts waits and the request.
 * @returns the open-access status.
 * @throws {@link ScholarError} when `unpaywall` is disabled or the request fails.
 */
openAccess(request: ScholarOpenAccessRequest, signal?: AbortSignal): Promise<ScholarOpenAccessResult>

/**
 * List the Hugging Face daily papers of one day.
 * @param request - optional day and limit.
 * @param signal - aborts waits and the request.
 * @returns normalized records.
 * @throws {@link ScholarError} when `huggingface` is disabled or the request fails.
 */
dailyPapers(request: ScholarDailyRequest, signal?: AbortSignal): Promise<ScholarSearchResult>

/**
 * Download the source archive of one arXiv paper.
 * @param request - the arXiv identifier.
 * @param signal - aborts waits and the request.
 * @returns the archive bytes with their digest.
 * @throws {@link ScholarError} with `SCHOLAR_TOO_LARGE` when the archive exceeds `maxArchiveBytes`.
 */
arxivSource(request: ScholarArxivSourceRequest, signal?: AbortSignal): Promise<ScholarArchive>
```

Types: [ScholarArchive](scholar.zh.md#sources-and-operations) · [ScholarArxivSourceRequest](scholar.zh.md#sources-and-operations) · [ScholarDailyRequest](scholar.zh.md#sources-and-operations) · [ScholarLookupRequest](scholar.zh.md#sources-and-operations) · [ScholarLookupResult](scholar.zh.md#sources-and-operations) · [ScholarOpenAccessRequest](scholar.zh.md#sources-and-operations) · [ScholarOpenAccessResult](scholar.zh.md#sources-and-operations) · [ScholarSearchRequest](scholar.zh.md#sources-and-operations) · [ScholarSearchResult](scholar.zh.md#sources-and-operations)

Source: [`packages/experimental/scholar/src/types.ts`](../../packages/experimental/scholar/src/types.ts)
<!-- END GENERATED cordis-surface -->
