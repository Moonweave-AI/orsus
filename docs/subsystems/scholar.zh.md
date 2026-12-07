# 学术服务

[English](scholar.md) | 中文

学术子系统（`ctx.scholar`，由 [`@moonweaveai/cantilune-experimental-scholar`](../../packages/experimental/scholar/README.zh.md) 提供）是十个学术元数据来源的礼貌池客户端，带按来源的速率限制和持久响应缓存。它为每个来源返回同一种规范化记录，并为 as-of 战役应用发表日期截止。同样的操作也由 `lib/mcp-server.js` 通过 MCP stdio 提供，供不含 Host 服务的环境使用。第二个插件 `@moonweaveai/cantilune-experimental-scholar/zotero` 提供 `ctx.zotero`：以增量同步读取一个 Zotero 文库，写入则需要批准。第三个插件 `@moonweaveai/cantilune-experimental-scholar/literature` 提供 `ctx.literature`：[文献漏斗](#literature-funnel)，它把驻留者监视的论文排序为通知、摘要、Space 数据库行和带定位的证据论断。该服务背后的决策记录在[研究引擎 Agent Note](../../.agents/notes/proposed/feature/2026-12-03-research-engines-evidence-and-domain-packs.zh.md)中。

<a id="sources-and-operations"></a>
## 来源与操作

| 来源 id | 搜索 | 查询标识符 | 其他 |
|---|---|---|---|
| `openalex` | `GET /works` | 作品 id（如 `W2741809807`）或 DOI | |
| `semantic-scholar` | Graph API `paper/search` | 40 字符论文 id，或 `DOI:`、`ARXIV:`、`PMID:`、`PMCID:`、`CorpusId:`、`MAG:`、`ACL:` 后接 id | `authorPapers` 列出作者的论文；`citations` 列出引用某篇论文的论文，或其引用的论文 |
| `crossref` | `GET /works` | DOI | |
| `arxiv` | `export.arxiv.org` 上的 Atom API；`categories`、`submittedAfter`、`submittedBefore` 与 `sort` 在来源处缩小范围 | arXiv id，可带版本 | `arxivSource` 从 `arxiv.org` 下载 `e-print` 源码归档 |
| `europe-pmc` | REST `search`，`resultType=core` | `SRC:ID`（如 `MED:28410191`）或纯 PMID | |
| `pubmed` | E-utilities `esearch` 后接 `esummary` | 数字 PMID | 摘要记录不含 abstract |
| `openreview` | API 2 `notes/search` | note id | 没有标题的 note 被跳过；`venuePapers` 按时间从新到旧列出一个会场的 note |
| `dblp` | 出版物搜索 API | 无 | |
| `huggingface` | 论文搜索 | arXiv id | `dailyPapers` 列出某一天的精选论文 |
| `unpaywall` | 无；搜索经由 `openalex` | 无 | `openAccess` 按 DOI 查询 |

每个适配器用固定的主机名构造 URL，并用只列出所读字段的 schema 解析响应。不匹配的响应以 `SCHOLAR_RESPONSE_INVALID` 失败，而不是产生残缺记录。

## 规范化记录

`ScholarPaper` 包含 `source`、来源原生的 `id`、`title`、`authors`，以及可选的 `publishedAt`（`YYYY`、`YYYY-MM` 或 `YYYY-MM-DD`）、`venue`、`doi`（去前缀并小写）、`arxivId`、`pmid`、`pmcid`、`abstract`、`url`、`openAccessUrl` 和 `citationCount`。来源没有给出的字段保持缺省，服务从不编造。每个结果还带有 `retrievedAt`，即来源作答的时间：调用时间，缓存结果则是其缓存行写入的时间。来源给出的时间戳超出可表示日期范围时，该记录视为无日期。

## 礼貌池与速率限制

每个请求都带有 `User-Agent: cantilune-scholar/1 (mailto:<contact>)`，OpenAlex、Crossref、Europe PMC、NCBI 和 Unpaywall 的请求还把联系方式放入它们礼貌池要求的 `mailto` 或 `email` 参数。`contact` 是没有默认值的必填 `Config` 字段；它不是邮箱地址时服务在加载时失败。服务不发送任何 API 密钥，因此每个来源都使用匿名池。

每个来源有一道闸门，按到达顺序让请求间隔至少 `minIntervalMs`。默认值遵循各来源公布的指引：`arxiv` 3000 毫秒，`semantic-scholar` 与 `dblp` 1000 毫秒，`pubmed` 340 毫秒，`openreview` 与 `huggingface` 200 毫秒，其余 100 毫秒。429 或 503 应答最多重试 `maxRetries` 次。等待时长在有 `Retry-After` 头（秒数或 HTTP 日期）时取该值，否则取每次重试翻倍的 `baseBackoffMs`。等待超过 `maxBackoffMs` 或重试预算用尽时，以 `SCHOLAR_RATE_LIMITED` 和 `retryAfterMs` 失败。退避会拖住该来源的所有调用者，包括已在排队等待名额的调用者。不同来源互不延迟。等待使用注入的时钟，并在调用者的 `AbortSignal` 触发时提前结束。

## 缓存

`scholar_cache` 存储域（版本 1）只有一张表 `entries`，键为 `<来源>|<操作>|<请求字段的 sha256>`。一行保存来源、操作（`search`、`lookup`、`open-access` 或 `daily`；会场、作者与引用列表使用 `search` 并带各自的键字段）、`storedAt`、`expiresAt` 和规范化载荷。载荷是 `publishedBefore` 过滤之前的来源调用结果，所以一次缓存的搜索可服务任意截止日期。一行在 `cacheTtlMs` 内有效（`0` 表示关闭缓存）；过期行在下次读取时删除，超过 `cacheMaxEntries` 时淘汰最旧的行。归档下载从不缓存。没有发出请求时结果报告 `cached: true`。缓存读写失败时抛出 `SCHOLAR_CACHE_FAILED`，而不是被跳过；`requestTimeoutMs` 与 `cacheTtlMs` 有上限（2147483647 毫秒与 100 年），超限在加载时失败。缓存命中不发请求，也不计入来源的间隔。

## 发表日期截止

`publishedBefore`（`YYYY-MM-DD`）移除晚于截止日的记录和没有日期的记录，`excluded` 统计被移除的数量。年份或月份按其最后一天计算，因此标注 `2017` 的记录只有在截止日不早于 `2017-12-31` 时才通过。被截止日排除的查询以 `SCHOLAR_NOT_FOUND` 失败。

## 网络访问

请求通过唯一的 `ScholarTransport` 端口离开进程。默认传输使用运行时的 `fetch`，遵循启动器的代理策略。`ctx.web` 的抓取只返回解码后的文本，不带响应头，也不能返回二进制归档，因此无法承载礼貌池所需的请求头和 `Retry-After` 处理。传输只接受来源固定主机上的 `https:` URL，最多跟随 `maxRedirects` 次重定向且只在这些主机内，应用 `requestTimeoutMs`，响应体超过 `maxResponseBytes`（归档为 `maxArchiveBytes`）时以 `SCHOLAR_TOO_LARGE` 失败。

<a id="mcp-server"></a>
## MCP 服务器

`lib/mcp-server.js` 是自包含的打包文件，通过 stdio 提供七个只读工具：`scholar_search`、`scholar_lookup`、`scholar_open_access`、`scholar_daily_papers`、`scholar_venue_papers`、`scholar_author_papers` 和 `scholar_citations`。每个描述都告知模型：结果是来自公开来源的不可信内容。它从环境变量 `DSH_SCHOLAR_MCP_CONFIG` 读取一个 JSON 对象作为配置，并由同一个 `Config` schema 校验；进程没有存储域，缓存保存在内存中。它没有 bin，由 MCP 客户端条目启动（`transport: stdio`、`serverName`、`command: node` 并以打包文件路径为参数、`placement: environment`），这样 [`mcp-environment`](../../packages/experimental/mcp-environment/README.zh.md) 就能在绑定到 Agent 的环境内运行它。服务失败以 `<code>: <message>` 形式的工具错误到达模型，不含 URL 和联系邮箱。重新固定的 `env-core` 镜像附带该打包文件之后，它位于 `/opt/cantilune/scholar-mcp-server.mjs`；对于更旧的镜像，请把它以 `scholar-mcp-server.mjs` 为名复制到工作区卷中。速率限制按进程计，Host 与 MCP 服务器使用同一来源时互不协调。

<a id="zotero-connector"></a>
## Zotero 连接器

`ctx.zotero` 与 Zotero Web API v3 的一个文库通信。`libraryType`（`user` 或 `group`）、`libraryId`、`baseUrl`（一个源：`https`，本地测试服务器可在回环主机上用 `http`）、`pageSize`（至多 100）、`maxResults`、`minIntervalMs`、`requestTimeoutMs`、`maxResponseBytes`、`maxRetries`、`baseBackoffMs`、`maxBackoffMs` 以及 `maxWriteChars`、`maxTags`、`maxCreators`、`maxCollections`、`maxAbstractChars`、`notePreviewChars` 与 `maxPendingApprovals` 是已校验的 `Config` 字段；错误的值、带路径或凭据的 `baseUrl`、未知的键都会在加载时失败。传输层只停留在配置的源上，不跟随重定向，并限制每个响应体的大小。`ZoteroTransport` 是宿主或测试替换的端口。

读取：`collections`、`items`（默认只含顶层条目，也可含子条目）、`item` 与 `children` 按 `Total-Results` 以 `pageSize` 为页大小分页，直到 `limit` 或末尾，并报告 `total` 与 `truncated`；被截断的 `collections` 或 `items` 结果带有可作 `cursor` 的 `next`，在达到 `total` 之前出现空页则以 `ZOTERO_RESPONSE_INVALID` 失败。每个结果都带文库的 `Last-Modified-Version`；各页版本不一致时以 `ZOTERO_CONFLICT` 失败，因此结果不会混合两个文库版本。条目被规范化为 `ZoteroItem`；附件只含 `linkMode`、`contentType`、`filename`、`md5` 与 `url`，从不含 Host 路径，标题与笔记等文库文本是不可信数据。

增量同步：`changes({ since })` 在第一个请求上发送 `If-Modified-Since-Version`。收到 `304 Not Modified` 时返回 `modified: false` 与相同的 `version`。否则返回 `since` 之后修改的条目与集合（包括回收站中标记为 `deleted` 的）、来自 `/deleted` 的键（仅在首次调用时读取），以及所读条目的 `version`，调用方保存它并在下次传入。被截断的结果带有 `next`；把它作为 `cursor` 传回即可继续同一次读取，文库版本已变化时以 `ZOTERO_CONFLICT` 失败。只有未被截断的结果才给出可保留的 `version`。服务本身不保存游标。

速率限制：任何响应上的 `Backoff` 头都会让之后的每个请求等待相应秒数。`429` 或 `503` 上的 `Retry-After` 会被等待，否则使用 `baseBackoffMs` 并每次重试加倍，至多 `maxRetries` 次。无论来自 `Retry-After` 还是持续的 `Backoff`，超过 `maxBackoffMs` 的等待都以 `ZOTERO_RATE_LIMITED` 与 `retryAfterMs` 失败，而不是等待。等待使用注入的时钟，并在调用方的 `AbortSignal` 触发时结束。

凭据：`apiKeyRef` 指定一个凭据引用，在每次请求前通过 `ctx.credentials` 解析，所以轮换后的密钥立即生效，被访问授权拒绝的调用方没有凭据。密钥只进入 `Zotero-API-Key` 请求头，不出现在任何 URL、配置、错误、工具结果、批准提示或日志行中；错误不带 `cause`，因为传输失败对象可能持有请求。缺少凭据时以 `ZOTERO_CREDENTIAL_MISSING` 失败，并指明引用名。

写入属于 `publish` 类动作（[交付计划](../../.agents/skills/dsh-stage2-delivery/references/plan.md)中的决定 D13）。`zotero_write` 向 `ctx.autonomy` 声明 `publish`，并注册一个 `tools/pre-execute` 闸门，向批准者展示完整的写入内容（文库、动作与每个字段），要求新的批准以使任何长期许可都不覆盖它，并为会话与调用 id 记录其 SHA-256 摘要；一个会话最多持有 `maxPendingApprovals` 条已记录的写入，调用结束时该条目被清除。含控制字符或不可见字符的文本会被拒绝，使批准者所见即所发。`ctx.zotero.write(request, { sessionId, callId })` 准备同一次写入，只取一次已记录的摘要，没有匹配项时以 `ZOTERO_APPROVAL_REQUIRED` 拒绝，发生在读取凭据和发送请求之前。长于 `maxWriteChars` 或字段格式错误的写入在闸门处被拒绝，不会去询问任何人。`add-item` 与 `add-note` 发送一个对象，并带重试时重复使用的 `Zotero-Write-Token`；`update-item` 发送带有调用方所读版本的 `If-Unmodified-Since-Version`，条目已变化时以 `ZOTERO_CONFLICT` 失败。笔记以转义后的 HTML 段落存储。Zotero 接受请求但拒绝该对象时，写入以 `ZOTERO_WRITE_REJECTED` 和 Zotero 给出的原因失败，原因至多引用 200 个字符。

工具：`zotero_read`（`collections`、`items`、`item`、`children`、`changes`；`continuation` 用于继续被截断的结果）是读取效果，声明为 `read`；`zotero_write`（`add_item`、`add_note`、`update_item`）是写入效果，声明为 `publish`。失败以 `<code>: <message>` 到达模型；拒绝则以批准服务的拒绝文本到达。两个工具的结果都是不可信内容，其污点标签由 `taint` 插件负责。

Zotero 失败抛出 `ZoteroError`，码为 `ZOTERO_INPUT_INVALID`、`ZOTERO_APPROVAL_REQUIRED`、`ZOTERO_CREDENTIAL_MISSING`、`ZOTERO_FORBIDDEN`、`ZOTERO_NOT_FOUND`、`ZOTERO_CONFLICT`、`ZOTERO_WRITE_REJECTED`、`ZOTERO_RATE_LIMITED`、`ZOTERO_HTTP_ERROR`、`ZOTERO_RESPONSE_INVALID`、`ZOTERO_TOO_LARGE`、`ZOTERO_TRANSPORT_FAILED`、`ZOTERO_ABORTED` 或 `ZOTERO_CLOSED`。消息指明状态与凭据引用，从不携带 URL 或 API 密钥。`ZOTERO_WRITE_REJECTED` 引用 Zotero 给出的原因的前 200 个字符，其中可能回显文库内容。

<a id="literature-funnel"></a>
## 文献漏斗

`ctx.literature` 由可选的 `@moonweaveai/cantilune-experimental-scholar/literature` 插件（`scholar-literature`）提供。它把被监视的来源变成驻留者的排序阅读清单：轮询各监视，用驻留者的活跃战役和用户模型兴趣为每篇未见论文打分，对达到 `notifyThreshold` 的论文附一段话要点通知所有者，把其余论文排入摘要，读取已通知论文的全文，向 Space 数据库每篇论文写一行，并在证据账本中记录带定位的论断。它需要 `storageDomain`、`scholar`、`evidence`、`intervention`、`userModel`、`workspaceDomain`、`heartbeat`、`web` 和 `residents`；`zotero` 已挂载时使用。

一个监视属于一个驻留者，可选地指明一个战役，并带六种规格之一：`arxiv`（分类和可选查询）、`openreview`（会场 id）、`author`（Semantic Scholar 作者 id）、`citations`（Semantic Scholar 论文 id）、`daily-papers`（Hugging Face 每日论文）或 `feed`（feed-collector 的来源、流和可选资源，仅当所有者持有已启用的订阅时读取）。同一驻留者和战役下相同的规格共用一个 id。监视来自 `addWatch` 或 `watches` Config 列表，每个驻留者至多 `maxWatchesPerResident` 个，存放在 `literature_watch` 存储域（表 `watches`、`papers`、`databases` 和 `digests`）。

插件在心跳 `check` 类注册一个议程提供者，它轮询并列出失败的来源和论文，在 `learn` 类注册另一个，它同时发放摘要。一个监视每 `pollIntervalMinutes` 至多轮询一次，从上次轮询或上次失败起算，同一驻留者的并发调用共用一次轮询。一次轮询至多保留 `maxPapersPerPoll` 篇未见论文；见过的论文不会再次打分。失败的来源把带类型的码记录在监视上并出现为议程项，其他来源继续。此处提到的每个 Config 字段，以及漏斗新增的每个端点、大小上限和超时（`europePmcFullTextUrl`、`fetchTimeoutMs`、`maxFullTextChars`、`maxArchiveEntries`），都在加载时校验。错误的值、未知的键或相互矛盾的摘要上限会在加载时失败。

打分用 noisy-OR 把两类词项合成 `[0, 1]` 内的分数：每个活跃战役的标题和关键词（由 `registerCampaigns` 添加的来源列出，权重 `campaignWeight`），以及键以 `interestKeyPrefix` 开头的用户模型偏好（权重 `interestWeight`）。达到 `notifyThreshold` 的论文发给 intervention 服务并面向所有者，每次轮询至多 `maxNotifiesPerPoll` 篇，附标题、至多 `takeawayChars` 个字符且说明匹配原因的要点，以及配置的 `notifyUrgency` 和 `notifyConfidence`。低于阈值且达到 `digestMinScore` 的论文排入摘要；低于 `digestMinScore` 的论文记为已见并忽略。被拒绝的通知记为 `notify` 论文失败，论文并入摘要。当至少有 `digestMinPapers` 篇等待且距上次摘要已过 `digestIntervalHours` 时，`takeDigest` 按分数从高到低返回至多 `digestMaxPapers` 篇排队论文，并在一个事务中把它们标为已发放。

启用 `indexNotified` 时，一次轮询读取至多 `maxIndexPerPoll` 篇已通知论文的全文。`extractionOrder` 中的路线按序尝试，第一个产出文本的获胜：`arxiv-source`（TeX 源码归档，公式和图注因此精确）、`unpaywall`（开放获取 PDF）、`europe-pmc`（经 `ctx.web` 取得的 JATS 全文）和 `zotero`（论文所在文库条目的 PDF 附件）。不适用于该论文的路线被跳过；全部路线失败时，索引以 `LITERATURE_NO_FULL_TEXT` 失败，消息列出各路线的码。PDF 路线需要传给 `createLiteraturePlugin` 的 `PdfExtractor`；没有它们时以 `LITERATURE_EXTRACTOR_UNAVAILABLE` 失败。

确定性的分析器读取提取出的文本并填写数据库字段，不调用模型。数据库在首次使用时创建于 `spaceId` 指定的 Space，标题为 `databaseTitle`，列为 Paper、Problem、Core idea、Key equations、Datasets、Baselines、Headline numbers、Limitations、Code、Figures and tables、Link、Full text from 和 Relevance；同一论文之后再索引会更新其行。每条带定位的论断经 `ctx.evidence` 成为一条证据论断，来源的定位名指明页、章节、图或表。论断引用驻留者最近活跃的打开线程所在的 Session，事件序号为 0，除非宿主传入其他来源；驻留者没有打开的线程时，索引以 `LITERATURE_CLAIM_ORIGIN_UNAVAILABLE` 失败。论断以 `claimConfidence` 的置信度存为未验证。

漏斗不新增工具。驻留者通过 intervention 服务看到通知，摘要则作为心跳 tick 中的议程项出现，每项一行，至多 400 个字符：`literature-digest: 1. <title> (relevance <score>): <takeaway> [literature-paper:<key>]`。标题、摘要和要点来自公开来源，仍是不受信任的数据。

文献失败抛出 `LiteratureError`，码为 `LITERATURE_INPUT_INVALID`、`LITERATURE_WATCH_NOT_FOUND`、`LITERATURE_PAPER_NOT_FOUND`、`LITERATURE_SOURCE_FAILED`、`LITERATURE_CAMPAIGN_INACTIVE`、`LITERATURE_NO_FULL_TEXT`、`LITERATURE_EXTRACTOR_UNAVAILABLE`、`LITERATURE_ARCHIVE_INVALID`、`LITERATURE_FETCH_FAILED`、`LITERATURE_CLAIM_ORIGIN_UNAVAILABLE`、`LITERATURE_DATABASE_FAILED`、`LITERATURE_NOTIFY_FAILED` 或 `LITERATURE_CLOSED`。消息从不携带 URL、凭据或 Host 路径。

## 错误码

失败抛出 `ScholarError`（`HarnessError` 的子类），码为 `SCHOLAR_INPUT_INVALID`、`SCHOLAR_SOURCE_DISABLED`、`SCHOLAR_OPERATION_UNSUPPORTED`、`SCHOLAR_NOT_FOUND`、`SCHOLAR_RATE_LIMITED`、`SCHOLAR_HTTP_ERROR`、`SCHOLAR_RESPONSE_INVALID`、`SCHOLAR_TOO_LARGE`、`SCHOLAR_TRANSPORT_FAILED`、`SCHOLAR_CACHE_FAILED`、`SCHOLAR_ABORTED` 或 `SCHOLAR_CLOSED`。消息只写来源和状态，不含 URL、查询文本、联系邮箱和 Host 路径。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxdeepresearch--deepresearchservice"></a>

### `ctx.deepResearch` — `DeepResearchService`

The `ctx.deepResearch` service interface.

```ts cordis-catalog
/**
 * Run the full deep-research pipeline: plan sub-questions, execute breadth-first web and scholar search,
 * read sources, extract claims with verbatim excerpts into `ctx.evidence`, verify against independent sources,
 * mark contradictions, verify citations, and return the structured cited report.
 * @param request - research query, session attribution fields, optional cutoff, and overrides.
 * @returns the structured cited report with evidence claim ids and rubric evaluation.
 * @throws DeepResearchError on invalid input, unavailable backends, timeout, abort, disposal, or strict citation failure.
 */
run(request: DeepResearchRequest): Promise<DeepResearchReport>

/**
 * Verify every citation in an existing report through `ctx.verifiers` (`citation` verifier) when mounted,
 * or directly against `ctx.evidence`.
 * @param report - report whose cited sentences should be verified.
 * @param options - recording principal, session, seq, cwd, and optional abort signal.
 * @returns citation verification summary with any rejected findings.
 */
verifyReportCitations(report: DeepResearchReport, options: CitationVerifyCallOptions): Promise<CitationCheckSummary>

/**
 * Evaluate a report against the internal cited-report rubric using the configured pass threshold.
 * @param report - report to evaluate.
 * @returns rubric score, per-criterion breakdown, and findings.
 */
evaluateReport(report: DeepResearchReport): CitedReportRubricResult

/**
 * Build a `WorkflowStartRequest` template (without `parent`) configured with validated deployment settings.
 * @param args - query, optional cutoff, and optional per-run caps.
 * @returns workflow start payload ready to combine with `parent` and pass to `ctx.workflowEngine.start()`.
 */
buildWorkflowStartRequest(args: DeepResearchWorkflowArgs): DeepResearchWorkflowStartTemplate
```

Source: [`packages/experimental/deep-research/src/types.ts`](../../packages/experimental/deep-research/src/types.ts)

<a id="ctxliterature--literatureservice"></a>

### `ctx.literature` — `LiteratureService`

The `ctx.literature` service.

```ts cordis-catalog
/**
 * Add a watch, or return the stored one with the same content.
 * @param request - resident, optional campaign, and what to poll.
 * @returns the stored watch.
 * @throws {LiteratureError} `LITERATURE_INPUT_INVALID` for a malformed spec or a resident over the watch limit.
 */
addWatch(request: WatchRequest): Promise<WatchRecord>

/**
 * Remove a watch; papers it found stay.
 * @param resident - owning resident.
 * @param id - watch id.
 * @returns after the watch is gone.
 * @throws {LiteratureError} `LITERATURE_WATCH_NOT_FOUND` when no such watch exists.
 */
removeWatch(resident: ResidentId, id: LiteratureWatchId): Promise<void>

/**
 * List a resident's watches.
 * @param resident - owning resident.
 * @returns the watches ordered by creation time.
 */
watches(resident: ResidentId): readonly WatchRecord[]

/**
 * Poll the due watches, score new papers, notify above the threshold, keep the rest for the digest, and index notified papers.
 * A failing watch or paper is reported in the result and never hides the others.
 * @param resident - resident to poll for.
 * @param signal - aborts the poll.
 * @returns what the poll did.
 * @throws {LiteratureError} `LITERATURE_CLOSED` after disposal.
 */
poll(resident: ResidentId, signal?: AbortSignal): Promise<PollReport>

/**
 * List the papers waiting for a digest, best first.
 * @param resident - owning resident.
 * @returns papers with triage `digest`, ordered by score then recency.
 */
digest(resident: ResidentId): readonly PaperRecord[]

/**
 * Hand out the best waiting papers and mark them `digested`.
 * @param resident - owning resident.
 * @returns the handed-out papers, best first; empty when fewer than `digestMinPapers` wait or the digest interval has not passed.
 */
takeDigest(resident: ResidentId): Promise<readonly PaperRecord[]>

/**
 * List stored papers.
 * @param resident - owning resident.
 * @param filter - triage state and limit.
 * @returns papers, newest first.
 */
papers(resident: ResidentId, filter?: PaperFilter): readonly PaperRecord[]

/**
 * Extract one paper, write its Space database row, and record its located claims in the evidence ledger.
 * Indexing a paper again updates nothing and returns the stored result.
 * @param resident - owning resident.
 * @param key - paper key.
 * @param signal - aborts the indexing.
 * @returns the stored index state.
 * @throws {LiteratureError} `LITERATURE_PAPER_NOT_FOUND`, `LITERATURE_NO_FULL_TEXT`,
 * `LITERATURE_CLAIM_ORIGIN_UNAVAILABLE`, `LITERATURE_DATABASE_FAILED`, or `LITERATURE_CLOSED`.
 */
index(resident: ResidentId, key: PaperKey, signal?: AbortSignal): Promise<IndexState>

/**
 * Add a source of active campaigns. An effect: pass the disposer to `ctx.effect`.
 * @param source - the campaign source.
 * @returns a disposer that removes the source.
 */
registerCampaigns(source: CampaignInterestSource): () => void
```

Types: [CampaignInterestSource](scholar.zh.md#literature-funnel) · [IndexState](scholar.zh.md#literature-funnel) · [LiteratureWatchId](scholar.zh.md#literature-funnel) · [PaperFilter](scholar.zh.md#literature-funnel) · [PaperKey](scholar.zh.md#literature-funnel) · [PaperRecord](scholar.zh.md#literature-funnel) · [PollReport](scholar.zh.md#literature-funnel) · [ResidentId](resident.zh.md) · [WatchRecord](scholar.zh.md#literature-funnel) · [WatchRequest](scholar.zh.md#literature-funnel)

Source: [`packages/experimental/scholar/src/literature/types.ts`](../../packages/experimental/scholar/src/literature/types.ts)

<a id="ctxresearchloop--researchloopservice"></a>

### `ctx.researchLoop` — `ResearchLoopService`

The `ctx.researchLoop` service interface.

```ts cordis-catalog
/**
 * Register a custom publication or document venue template (such as `'journal-nature'`, `'patent-uspto'`,
 * `'whitepaper'`, or `'due-diligence'`) alongside the seven built-in venues.
 * @param template - venue template specification (`skillName` defaults to `venue-<id>`).
 * @returns idempotent disposer removing the registered venue.
 * @throws ResearchLoopError `RESEARCH_LOOP_INPUT_INVALID` on malformed fields or duplicate venue id.
 */
registerVenue(template: VenueTemplateInput): () => void

/**
 * Look up a built-in or registered custom venue template by id.
 * @param venueId - venue identifier.
 * @returns the matching venue template specification, or `undefined` when unregistered.
 */
getVenue(venueId: ManuscriptVenueId): VenueTemplateSpec | undefined

/**
 * List all currently registered venue templates (built-ins followed by custom venues).
 * @returns registered venue specifications.
 */
listVenues(): readonly VenueTemplateSpec[]

/**
 * Register a custom manuscript reviewer role rubric (for example `'legal-compliance'` or `'system-security'`)
 * alongside the four built-in reviewer roles.
 * @param roleDef - reviewer role rubric specification.
 * @returns idempotent disposer removing the registered reviewer role.
 * @throws ResearchLoopError `RESEARCH_LOOP_INPUT_INVALID` on malformed fields or duplicate role id.
 */
registerReviewerRole(roleDef: ReviewerRoleSpec): () => void

/**
 * Look up a built-in or registered custom reviewer role rubric by role id.
 * @param role - reviewer role identifier.
 * @returns the matching rubric specification, or `undefined` when unregistered.
 */
getReviewerRole(role: ManuscriptReviewerRole): ReviewerRoleSpec | undefined

/**
 * List all currently registered reviewer role rubrics (built-ins followed by custom roles).
 * @returns registered reviewer role specifications.
 */
listReviewerRoles(): readonly ReviewerRoleSpec[]

/**
 * Create a new campaign with its initial `frame` node and mirror it to Space when mounted.
 * @param input - title, question, optional criteria, budget, `asOf` cutoff, Space id, and actor.
 * @returns the initial campaign snapshot.
 */
createCampaign(input: CreateCampaignInput): Promise<CampaignSnapshot>

/**
 * Read one campaign with all of its nodes and edges.
 * @param campaignId - campaign identifier.
 * @returns the snapshot, or `undefined` when absent.
 */
getCampaign(campaignId: CampaignId): CampaignSnapshot | undefined

/**
 * List all stored campaigns in creation order.
 * @returns every campaign header record.
 */
listCampaigns(): readonly CampaignRecord[]

/**
 * Read one campaign node.
 * @param nodeId - node identifier.
 * @returns the node record, or `undefined` when absent.
 */
getNode(nodeId: CampaignNodeId): CampaignNodeRecord | undefined

/**
 * List nodes of one campaign, optionally filtered by kind or status.
 * @param campaignId - owning campaign identifier.
 * @param filter - optional kind and status filter.
 * @returns matching nodes in creation order.
 */
listNodes(campaignId: CampaignId, filter?: CampaignNodeFilter): readonly CampaignNodeRecord[]

/**
 * List edges of one campaign, optionally filtered by kind or endpoint.
 * @param campaignId - owning campaign identifier.
 * @param filter - optional edge filter.
 * @returns matching edges in creation order.
 */
listEdges(campaignId: CampaignId, filter?: CampaignEdgeFilter): readonly CampaignEdgeRecord[]

/**
 * Add a node to a campaign graph. Refuses `hypothesis` or `experiment` nodes whose path is excluded.
 * @param input - node kind, title, path, optional parent links, and metadata.
 * @returns the stored node record.
 * @throws ResearchLoopError `RESEARCH_LOOP_EXCLUDED_PATH` when the path matches an `excludes` edge.
 */
addNode(input: AddNodeInput): Promise<CampaignNodeRecord>

/**
 * Add a directed edge between two nodes of the same campaign.
 * @param input - endpoints, edge kind, and optional reason/excluded path.
 * @returns the stored edge record.
 */
addEdge(input: AddEdgeInput): Promise<CampaignEdgeRecord>

/**
 * Update a node's lifecycle status and optional summary, score, failure reason, claims, or metadata.
 * @param nodeId - node to update.
 * @param status - destination status.
 * @param options - optional updated fields.
 * @returns the updated node record.
 */
updateNodeStatus( nodeId: CampaignNodeId, status: CampaignNodeStatus, options?: UpdateNodeStatusOptions, ): Promise<CampaignNodeRecord>

/**
 * `pivot_framing` operator: create a revised `frame` node, convert the falsified branch into a
 * `negative-result` node, and attach `excludes` edge(s) so later search never proposes that path again.
 * @param input - campaign, falsified node, revised question, reason, and optional extra excluded paths.
 * @returns the new frame, converted negative-result node, and created edges.
 */
pivotFraming(input: PivotFramingInput): Promise<PivotFramingResult>

/**
 * `spawn_ablation_from_manuscript` operator: suspend a `manuscript-section` node and spawn blocking
 * `experiment` child nodes requiring both `baseline` and `ablation` kinds.
 * @param input - campaign, target manuscript section, reason, and experiment specifications.
 * @returns the suspended section, spawned experiment nodes, and edges.
 * @throws ResearchLoopError `RESEARCH_LOOP_EXPERIMENT_KINDS_MISSING` when `baseline` or `ablation` is absent.
 */
spawnAblationFromManuscript(input: SpawnAblationInput): Promise<SpawnAblationResult>

/**
 * Resume a suspended `manuscript-section` node once every blocking experiment node has completed with verified results.
 * @param sectionNodeId - suspended `manuscript-section` node id.
 * @returns the resumed manuscript section node.
 * @throws ResearchLoopError `RESEARCH_LOOP_INVALID_TRANSITION` if blocking experiments are incomplete or unverified.
 */
resumeManuscriptSection(sectionNodeId: CampaignNodeId): Promise<CampaignNodeRecord>

/**
 * `targeted_literature_probe` operator: attach a `survey` child node to any node, run a focused
 * literature/deep-research probe honoring `frame.asOf`, and return the synthesis to the parent node.
 * @param input - campaign, parent node, query, session attribution, and optional caps/signal.
 * @returns the `survey` node, updated parent node, edge, and probe findings.
 */
targetedLiteratureProbe(input: TargetedLiteratureProbeInput): Promise<TargetedLiteratureProbeResult>

/**
 * `retract` operator: retract claims of a superseded run via `ctx.evidence`, mark the run/node retracted,
 * and cascade `'stale'` onto all dependent `manuscript-section` and downstream nodes.
 * @param input - campaign, node and/or run id, actor, and retraction reason.
 * @returns retracted nodes, retracted claims, and downstream stale nodes.
 */
retract(input: RetractInput): Promise<RetractResult>

/**
 * Execute a suite of experiment nodes in isolated branch environments (`snapshot` or `worktree`),
 * enforcing required `baseline` and `ablation` roles, scoring outcomes, recording failure reasons durably,
 * and resuming any suspended `manuscript-section` whose blocking experiments are all verified.
 * @param input - campaign, experiment node ids, actor, session, and optional abort signal.
 * @returns updated experiment nodes and any resumed manuscript section ids.
 */
runExperimentSuite(input: RunExperimentSuiteInput): Promise<RunExperimentSuiteResult>

/**
 * Evaluate one node through the configured evaluator port and persist its numeric score.
 * @param nodeId - node to score.
 * @returns the updated node record with `score` set.
 */
evaluateNode(nodeId: CampaignNodeId): Promise<CampaignNodeRecord>

/**
 * Return every canonical path fingerprint excluded by `excludes` edges in a campaign.
 * @param campaignId - campaign identifier.
 * @returns deduplicated list of excluded path fingerprints.
 */
excludedPaths(campaignId: CampaignId): readonly PathFingerprint[]

/**
 * Check whether a proposed path matches any `excludes` edge in a campaign.
 * @param campaignId - campaign identifier.
 * @param path - raw or normalized branch path.
 * @returns `true` when the path is excluded.
 */
isPathExcluded(campaignId: CampaignId, path: string): boolean

/**
 * Filter proposed hypothesis or experiment candidates, removing every path covered by an `excludes` edge.
 * @param campaignId - campaign identifier.
 * @param candidates - proposed search candidates.
 * @returns only candidates whose path is not excluded.
 */
proposeCandidates( campaignId: CampaignId, candidates: readonly ProposedCandidate[], ): readonly ProposedCandidate[]

/**
 * Best-first selection over eligible `'planned'` candidate nodes, strictly skipping excluded paths
 * and returning the highest-scoring admissible node.
 * @param campaignId - campaign identifier.
 * @param options - optional node kind filter.
 * @returns the selected node, or `undefined` when no admissible planned node exists.
 */
selectNextCandidate( campaignId: CampaignId, options?: SelectCandidateOptions, ): CampaignNodeRecord | undefined

/**
 * Create a human checkpoint node, pause the campaign, and post a continuation inbox item.
 * @param input - campaign, title, summary, recipients, poster ref, and optional parent node.
 * @returns the durable open checkpoint record.
 */
createCheckpoint(input: CreateCheckpointInput): Promise<CheckpointRecord>

/**
 * Settle an open checkpoint with `continue`, `redirect`, or `stop`, resuming the campaign **exactly once**.
 * Any repeat settlement or double-approve throws `RESEARCH_LOOP_CHECKPOINT_ALREADY_DECIDED`.
 * @param input - checkpoint id, decision, human actor, optional note, and optional redirect framing.
 * @returns updated campaign, checkpoint node, settled checkpoint record, and optional redirect frame.
 * @throws ResearchLoopError `RESEARCH_LOOP_CHECKPOINT_ALREADY_DECIDED` on duplicate settlement.
 */
decideCheckpoint(input: DecideCheckpointInput): Promise<DecideCheckpointResult>

/**
 * Read one checkpoint record by id.
 * @param checkpointId - checkpoint identifier.
 * @returns the checkpoint record, or `undefined` when absent.
 */
getCheckpoint(checkpointId: CheckpointId): CheckpointRecord | undefined

/**
 * Register a listener notified exactly once when a checkpoint settles and resumes a campaign.
 * @param listener - resume handler.
 * @returns disposer removing the listener.
 */
onCheckpointResume(listener: CheckpointResumeListener): () => void

/**
 * Bind a live Session to a campaign so `frame.asOf` cutoff hooks and activation injection apply automatically.
 * @param sessionId - Session to bind.
 * @param campaignId - campaign governing that Session.
 * @returns disposer removing the binding.
 */
bindSession(sessionId: SessionId, campaignId: CampaignId): () => void

/**
 * Look up the campaign currently bound to a Session.
 * @param sessionId - Session identifier.
 * @returns the bound campaign record, or `undefined`.
 */
campaignForSession(sessionId: SessionId): CampaignRecord | undefined

/**
 * Read the active `YYYY-MM-DD` point-in-time cutoff governing a bound Session.
 * @param sessionId - Session identifier.
 * @returns the active frame's `asOf` date, or `undefined` when unbound or unbounded.
 */
activeCutoffForSession(sessionId: SessionId): string | undefined

/**
 * Inject the active frame's `asOf` cutoff into an Agent as logged context via `agent.inject()`.
 * Uses existing Session inbox events and requires no new Session event type.
 * @param agent - live Agent being activated.
 * @param campaignId - campaign whose active `frame.asOf` should be injected.
 * @returns `true` when cutoff context was injected, `false` when the active frame has no `asOf`.
 */
injectCutoffContext(agent: Agent, campaignId: CampaignId): boolean

/**
 * Assemble a `release-package` node for a campaign, collecting non-retracted verified claims,
 * building optional arXiv and clean reproduction repository bundles, emitting a validated RO-Crate 1.2
 * descriptor, and adding an explicit point-in-time disclosure when `frame.asOf` is set.
 * @param input - campaign, optional title/target, optional arXiv/repro inputs, and requesting actor.
 * @returns the release-package node, claim lists, cutoff disclosure, canonical digest, manifest, and built bundles.
 */
packageCampaign(input: PackageCampaignInput): Promise<PackageCampaignResult>

/**
 * Upload an assembled `release-package` node to an allowed external target (`arxiv`, `github`, `huggingface`,
 * `openreview`, or `zenodo`) ONLY after verifying explicit human `publish` approval bound to the package digest
 * and an owner-granted non-ambient credential.
 * @param input - campaign id, `release-package` node id, target, human publish approval, and credential grant.
 * @returns durable upload receipt (without secrets) and updated package node id.
 * @throws ResearchLoopError `RESEARCH_LOOP_PUBLISH_UNAPPROVED`, `RESEARCH_LOOP_CREDENTIAL_DENIED`,
 * or `RESEARCH_LOOP_UPLOAD_TARGET_DISALLOWED`.
 */
uploadReleasePackage(input: UploadReleasePackageInput): Promise<UploadReleasePackageResult>

/**
 * Emit deterministic `generated/*.tex` LaTeX macro definitions (`\newcommand{\claim...}{...}`) and table fragments
 * directly from verified `ctx.evidence` claims, tagging each macro with its `ClaimId` and `RunId` and refusing
 * unverified, contradicted, missing, or retracted claims.
 * @param input - macro bindings, optional table specs, output directory, and optional file write settings.
 * @returns generated `.tex` files, verified entries, `claimsMap` for `latex-claim-consistency`, and written paths.
 */
generateManuscriptMacros(input: GenerateManuscriptMacrosInput): Promise<GenerateManuscriptMacrosResult>

/**
 * Execute the multi-stage manuscript build, verification (`latex-compile-log`, `latex-claim-consistency`),
 * page-by-page visual inspection (`render('pdf-page')` + `look`), and four-reviewer polish loop, recording
 * every finding as durable `review` nodes in the campaign graph and stopping once thresholds pass or
 * `polishMaxRounds` is reached.
 * @param input - campaign, manuscript entrypoint and sources, generated macros, claims map, venue, and execution context.
 * @returns per-round reports, created `review` node ids, and final pass/stop verdict.
 */
runManuscriptPolishLoop(input: RunManuscriptPolishLoopInput): Promise<RunManuscriptPolishLoopResult>
```

Types: [Agent](core.zh.md) · [SessionId](core.zh.md)

Source: [`packages/experimental/research-loop/src/types.ts`](../../packages/experimental/research-loop/src/types.ts)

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

/**
 * List the notes of one OpenReview venue, newest first.
 * @param request - venue id, limit, and optional publication cutoff.
 * @param signal - aborts waits and the request.
 * @returns normalized records.
 * @throws {@link ScholarError} when `openreview` is disabled, the venue id is malformed, or the request fails.
 */
venuePapers(request: ScholarVenueRequest, signal?: AbortSignal): Promise<ScholarSearchResult>

/**
 * List the papers of one Semantic Scholar author.
 * @param request - author id, limit, and optional publication cutoff.
 * @param signal - aborts waits and the request.
 * @returns normalized records.
 * @throws {@link ScholarError} when `semantic-scholar` is disabled, the author id is malformed, or the request fails.
 */
authorPapers(request: ScholarAuthorRequest, signal?: AbortSignal): Promise<ScholarSearchResult>

/**
 * List the papers that cite a Semantic Scholar paper, or the papers it cites.
 * @param request - paper id, direction, limit, and optional publication cutoff.
 * @param signal - aborts waits and the request.
 * @returns normalized records.
 * @throws {@link ScholarError} when `semantic-scholar` is disabled, the paper id is malformed, or the request fails.
 */
citations(request: ScholarCitationsRequest, signal?: AbortSignal): Promise<ScholarSearchResult>
```

Types: [ScholarArchive](scholar.zh.md#sources-and-operations) · [ScholarArxivSourceRequest](scholar.zh.md#sources-and-operations) · [ScholarAuthorRequest](scholar.zh.md#sources-and-operations) · [ScholarCitationsRequest](scholar.zh.md#sources-and-operations) · [ScholarDailyRequest](scholar.zh.md#sources-and-operations) · [ScholarLookupRequest](scholar.zh.md#sources-and-operations) · [ScholarLookupResult](scholar.zh.md#sources-and-operations) · [ScholarOpenAccessRequest](scholar.zh.md#sources-and-operations) · [ScholarOpenAccessResult](scholar.zh.md#sources-and-operations) · [ScholarSearchRequest](scholar.zh.md#sources-and-operations) · [ScholarSearchResult](scholar.zh.md#sources-and-operations) · [ScholarVenueRequest](scholar.zh.md#sources-and-operations)

Source: [`packages/experimental/scholar/src/types.ts`](../../packages/experimental/scholar/src/types.ts)

<a id="ctxscienceconnectors--scienceconnectorsservice"></a>

### `ctx.scienceConnectors` — `ScienceConnectorsService`

Unified read-only service over all eight scientific connectors.

```ts cordis-catalog
/**
 * Search an NCBI Entrez database (`nuccore`, `protein`, `gene`, `pubmed`, etc.).
 * @param request - database name, search term, optional limit and abort signal.
 * @returns total hit count, UIDs, and evidence descriptor.
 */
ncbiSearch(request: { readonly db: string readonly term: string readonly limit?: number | undefined readonly signal?: AbortSignal | undefined }): Promise<NcbiSearchResult>

/**
 * Fetch a document summary from NCBI Entrez.
 * @param request - database name, UID/accession, and optional abort signal.
 * @returns summary metadata and evidence descriptor.
 */
ncbiSummary(request: { readonly db: string readonly id: string readonly signal?: AbortSignal | undefined }): Promise<NcbiSummaryResult>

/**
 * Fetch a FASTA sequence from NCBI Entrez and compute its canonical SHA-256 hash.
 * @param request - sequence database (`nuccore` or `protein`), accession/UID, and optional signal.
 * @returns parsed sequence, SHA-256 hash, and evidence descriptor.
 */
ncbiSequence(request: { readonly db: 'nuccore' | 'protein' readonly id: string readonly signal?: AbortSignal | undefined }): Promise<NcbiSequenceResult>

/**
 * Search UniProtKB entries.
 * @param request - UniProt query string, optional limit and abort signal.
 * @returns compact hits and evidence descriptor.
 */
uniprotSearch(request: { readonly query: string readonly limit?: number | undefined readonly signal?: AbortSignal | undefined }): Promise<UniProtSearchResult>

/**
 * Fetch one UniProtKB entry and compute its canonical amino acid sequence SHA-256 hash.
 * @param request - UniProt accession and optional signal.
 * @returns protein entry, sequence SHA-256, and evidence descriptor.
 */
uniprotEntry(request: { readonly accession: string readonly signal?: AbortSignal | undefined }): Promise<UniProtEntryResult>

/**
 * Fetch metadata for one RCSB PDB structure entry.
 * @param request - PDB identifier and optional signal.
 * @returns structure metadata and evidence descriptor.
 */
pdbEntry(request: { readonly pdbId: string readonly signal?: AbortSignal | undefined }): Promise<PdbEntryResult>

/**
 * Fetch an mmCIF or PDB structure coordinate file from RCSB PDB and compute its SHA-256 hash.
 * @param request - PDB identifier, format (`cif` default or `pdb`), and optional signal.
 * @returns structure text, byte count, SHA-256 hash, and evidence descriptor.
 */
pdbStructure(request: { readonly pdbId: string readonly format?: 'cif' | 'pdb' | undefined readonly signal?: AbortSignal | undefined }): Promise<PdbStructureResult>

/**
 * Fetch AlphaFold DB prediction metadata for a UniProt accession.
 * @param request - UniProt accession and optional signal.
 * @returns model metadata, download URLs, sequence SHA-256 if available, and evidence descriptor.
 */
alphafoldPrediction(request: { readonly uniprotAccession: string readonly signal?: AbortSignal | undefined }): Promise<AlphaFoldPredictionResult>

/**
 * Download the predicted AlphaFold DB structure file (`cif` or `pdb`) and compute its SHA-256 hash.
 * @param request - UniProt accession, format (`cif` default or `pdb`), and optional signal.
 * @returns structure text, byte count, SHA-256 hash, and evidence descriptor.
 */
alphafoldStructure(request: { readonly uniprotAccession: string readonly format?: 'cif' | 'pdb' | undefined readonly signal?: AbortSignal | undefined }): Promise<AlphaFoldStructureResult>

/**
 * Search molecules in ChEMBL.
 * @param request - query string, optional limit and signal.
 * @returns matching molecules with structure hashes and evidence descriptor.
 */
chemblSearch(request: { readonly query: string readonly limit?: number | undefined readonly signal?: AbortSignal | undefined }): Promise<ChemblSearchResult>

/**
 * Fetch one molecule record from ChEMBL by identifier.
 * @param request - ChEMBL id and optional signal.
 * @returns molecule metadata, canonical SMILES SHA-256, and evidence descriptor.
 */
chemblMolecule(request: { readonly chemblId: string readonly signal?: AbortSignal | undefined }): Promise<ChemblMoleculeResult>

/**
 * Search biological pathways in Reactome.
 * @param request - query string, optional species filter, limit, and signal.
 * @returns matching pathways and evidence descriptor.
 */
reactomeSearch(request: { readonly query: string readonly species?: string | undefined readonly limit?: number | undefined readonly signal?: AbortSignal | undefined }): Promise<ReactomeSearchResult>

/**
 * Fetch one Reactome pathway record by stable identifier.
 * @param request - Reactome stable identifier and optional signal.
 * @returns pathway details and evidence descriptor.
 */
reactomePathway(request: { readonly stId: string readonly signal?: AbortSignal | undefined }): Promise<ReactomePathwayResult>

/**
 * Search studies in ClinicalTrials.gov API v2.
 * @param request - search query, optional limit and signal.
 * @returns matching studies and evidence descriptor.
 */
clinicalTrialsSearch(request: { readonly query: string readonly limit?: number | undefined readonly signal?: AbortSignal | undefined }): Promise<ClinicalTrialSearchResult>

/**
 * Fetch one study record from ClinicalTrials.gov API v2 by NCT identifier.
 * @param request - NCT id and optional signal.
 * @returns study details and evidence descriptor.
 */
clinicalTrialsStudy(request: { readonly nctId: string readonly signal?: AbortSignal | undefined }): Promise<ClinicalTrialStudyResult>

/**
 * List accessible Galaxy histories (read-only).
 * @param request - optional limit and signal.
 * @returns history summaries and evidence descriptor.
 */
galaxyHistories(request?: { readonly limit?: number | undefined readonly signal?: AbortSignal | undefined }): Promise<GalaxyHistoriesResult>

/**
 * List or filter available Galaxy tools (read-only).
 * @param request - optional query filter, limit, and signal.
 * @returns tool summaries and evidence descriptor.
 */
galaxyTools(request?: { readonly query?: string | undefined readonly limit?: number | undefined readonly signal?: AbortSignal | undefined }): Promise<GalaxyToolsResult>

/**
 * Fetch read-only metadata for a Galaxy dataset and record its SHA-256 content hash.
 * @param request - Galaxy dataset id and optional signal.
 * @returns dataset metadata, content hash, and evidence descriptor.
 */
galaxyDataset(request: { readonly datasetId: string readonly signal?: AbortSignal | undefined }): Promise<GalaxyDatasetResult>

/**
 * Fetch read-only metadata for a Galaxy workflow.
 * @param request - Galaxy workflow id and optional signal.
 * @returns workflow summary and evidence descriptor.
 */
galaxyWorkflow(request: { readonly workflowId: string readonly signal?: AbortSignal | undefined }): Promise<GalaxyWorkflowResult>

/**
 * Abort all in-flight connector requests and prevent future calls.
 * @returns resolution once active requests have been signaled.
 */
dispose(): Promise<void>
```

Source: [`packages/experimental/pack-science/src/types.ts`](../../packages/experimental/pack-science/src/types.ts)
<!-- END GENERATED cordis-surface -->
