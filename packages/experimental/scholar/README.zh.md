---
description: "覆盖十个来源的礼貌池学术元数据客户端：按来源限速、退避、scholar_cache 存储域、ctx.scholar、MCP stdio 服务器，需要批准的 Zotero Web API 连接器 ctx.zotero，以及把被监视论文排序为通知、摘要、数据库行和带定位论断的文献漏斗 ctx.literature。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-scholar

[English](README.md) | 中文

## 概述

通过统一的规范化记录检索十个来源的学术记录，带按来源的请求间隔和 `scholar_cache` 存储域。它既以 `ctx.scholar` 提供，也以可由环境启动的 MCP stdio 服务器提供。当智能体需要无需 API 密钥的可引用元数据、开放获取位置或 arXiv 源码归档时，选用本包。`zotero` 插件读取一个 Zotero 文库，仅在批准后写入。`literature` 插件为驻留者监视来源，并把新论文变成通知、摘要、Space 数据库行和带定位的证据论断。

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

当工作需要来自公开 API 的书目记录、开放获取链接或 arXiv 源文件时选用本包。加载插件前先挂载 `@moonweaveai/cantilune-storage-domain`。必填的 `contact` 邮箱写入每个请求的 `User-Agent`，以便礼貌池联系你；它没有默认值。

### 最小配置

```yaml
- name: '@moonweaveai/cantilune-experimental-scholar'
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
| `requestTimeoutMs`、`maxResponseBytes`、`maxArchiveBytes`、`maxRedirects` | `30000`、5 MiB、50 MiB、`3` | 单次请求上限；超时至多 2147483647 毫秒。 |
| `maxRetries`、`baseBackoffMs`、`maxBackoffMs` | `3`、`1000`、`60000` | `429` 与 `503` 的重试策略。 |
| `cacheTtlMs`、`cacheMaxEntries` | 24 小时、`5000` | 缓存时长（至多 100 年）与容量；TTL 为零则禁用缓存。 |
| `defaultLimit`、`maxLimit` | `10`、`50` | 每次检索的结果数。 |

[配置目录](../../../docs/config-catalog.zh.md#moonweaveaidsh-experimental-scholar)列出所有可接受字段。缺少或格式错误的 `contact`、未知键或来源、以及不一致的上限都会在加载时失败。

### 调用服务

```ts
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-scholar'

declare const ctx: Context

const found = await ctx.scholar.search({ source: 'openalex', query: 'retrieval augmented generation', limit: 5 })
const paper = await ctx.scholar.lookup({ source: 'crossref', id: '10.1000/example' })
const location = await ctx.scholar.openAccess({ doi: '10.1000/example' })
const recent = await ctx.scholar.search({ source: 'arxiv', query: '', categories: ['cs.LG'], submittedAfter: '2026-01-01', sort: 'submitted' })
const cited = await ctx.scholar.citations({ paperId: 'ARXIV:1706.03762', direction: 'citations', limit: 5 })
```

`venuePapers`、`authorPapers` 与 `citations` 分别列出 OpenReview 会场的笔记、Semantic Scholar 作者的论文，以及引用某篇 Semantic Scholar 论文或被其引用的论文。每个结果都带有 `retrievedAt`，即来源作答的时间；缓存结果中则是缓存行写入的时间。

### 在环境中启动 MCP 服务器

```yaml
- name: '@moonweaveai/cantilune-mcp-client'
  config:
    serverName: scholar
    transport: stdio
    command: node
    args: ['/workspace/scholar-mcp-server.mjs']
    env:
      DSH_SCHOLAR_MCP_CONFIG: '{"contact":"researcher@example.org"}'
    placement: environment
```

挂载 `@moonweaveai/cantilune-experimental-mcp-environment`，条目才能在绑定到 Agent 的环境内运行。服务器从 `DSH_SCHOLAR_MCP_CONFIG` 读取配置，它是由同一 `Config` 校验的 JSON 对象。`mcp-client` 条目把 `env` 的值视为机密。该包是 `lib/mcp-server.js`，由 `pnpm run build:artifacts` 构建；重新固定的 `env-core` 镜像附带它之后，它位于 `/opt/cantilune/scholar-mcp-server.mjs`，请把 `args` 指向该路径；对于更旧的镜像，请把该文件以 `scholar-mcp-server.mjs` 为名复制到工作区卷中 `args` 所示的路径。

### 连接 Zotero 文库

加载第二个插件，即可通过 Zotero Web API v3 读取并修改一个 Zotero 文库。它需要 `credentials` 与 `tools`，挂载 `autonomy` 时向其声明自己的工具。API 密钥保存在凭据存储中，引用名由 `apiKeyRef` 指定；插件在每次请求时解析它，并且只把它放在 `Zotero-API-Key` 请求头里。

```yaml
- name: '@moonweaveai/cantilune-experimental-scholar/zotero'
  config:
    libraryType: user
    libraryId: 123456
    apiKeyRef: ZOTERO_API_KEY
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `libraryType`、`libraryId` | `user`，无，必填 | 要使用的用户文库或群组文库。 |
| `apiKeyRef` | 无，必填 | 保存 API 密钥的凭据引用名。 |
| `baseUrl` | `https://api.zotero.org` | API 的源：`https`，回环主机可用 `http`；不含路径与凭据。 |
| `pageSize`、`maxResults` | `50`、`500` | 每次请求的对象数（至多 100）与每次读取的对象数。 |
| `minIntervalMs` | `200` | 两次请求之间的最小间隔。 |
| `requestTimeoutMs`、`maxResponseBytes` | `30000`、5 MiB | 单次请求上限。 |
| `maxRetries`、`baseBackoffMs`、`maxBackoffMs` | `3`、`1000`、`60000` | `429` 与 `503` 的重试策略；也是服务愿意等待的最长 `Backoff`。 |
| `maxWriteChars` | `20000` | 批准视图能完整显示的最长写入内容。 |
| `maxTags`、`maxCreators`、`maxCollections` | `50`、`50`、`20` | 一次写入至多可携带的标签、作者与集合数。 |
| `maxAbstractChars`、`notePreviewChars` | `20000`、`300` | 写入中摘要的最大长度，以及读取行显示的笔记字符数。 |
| `maxPendingApprovals` | `16` | 一个会话同时等待批准的写入上限。 |

读取按 `Total-Results` 分页，直到上限，并在还有更多内容时报告 `truncated` 与 `next` 游标；把 `cursor` 传回即可在同一文库版本上继续，期间文库发生变化则以 `ZOTERO_CONFLICT` 失败。`changes({ since })` 在首个请求上发送 `If-Modified-Since-Version`，所以文库未变化时只需一次请求；否则返回变化的条目与集合（包括回收站中标记为 `deleted` 的）、已删除的键，以及下次要传入的 `version`；被截断的结果带有 `next`，只有未被截断的结果给出可保留的 `version`。`Backoff` 响应头会推迟之后的每个请求，`429` 或 `503` 上的 `Retry-After` 会在重试预算内等待。附件结果只包含元数据。

每次写入都属于 `publish` 类动作。`zotero_write` 请人类批准确切内容，而 `ctx.zotero.write` 会拒绝一次写入——只要闸门没有为该调用记录其内容摘要——并且发生在读取凭据和发送请求之前。闸门还要求新的批准，所以会话的长期许可不会批准写入；每个批准只覆盖一次写入，一个会话最多持有 `maxPendingApprovals` 个。创建请求携带幂等令牌，重试时重复使用；更新携带它读到的条目版本，条目此后变化时以 `ZOTERO_CONFLICT` 失败。

```ts
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-scholar/zotero'

declare const ctx: Context

const changes = await ctx.zotero.changes({ since: 42 })
const next = changes.truncated ? 42 : changes.version // a truncated result continues with `cursor: changes.next`
```

### 监视文献

加载第三个插件 `@moonweaveai/cantilune-experimental-scholar/literature`，为驻留者提供排序后的阅读清单。它需要 `storageDomain`、`scholar`、`evidence`、`intervention`、`userModel`、`workspaceDomain`、`heartbeat`、`web` 和 `residents`；`spaceId` 与 `owner` 没有默认值。驻留者的监视来自 `watches` 列表或 `ctx.literature.addWatch`。

```yaml
- name: '@moonweaveai/cantilune-experimental-scholar/literature'
  config:
    spaceId: research
    owner: owner-1
    notifyThreshold: 0.5
    watches:
      - resident: ada
        kind: arxiv
        categories: [cs.LG]
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `spaceId`、`owner` | 无，必填 | 存放文献数据库的 Space，以及通知所面向的人。 |
| `databaseTitle` | `Literature` | 首次索引时创建的 Space 数据库的标题。 |
| `notifyThreshold`、`digestMinScore` | `0.5`、`0.1` | 使论文进入通知的分数，以及使其留在摘要中的分数；更低的分数记为已见。 |
| `campaignWeight`、`interestWeight`、`interestKeyPrefix` | `1`、`0.6`、`interest.` | 匹配战役与匹配用户模型偏好的权重，以及表明兴趣的偏好键前缀。 |
| `notifyUrgency`、`notifyConfidence` | `0.4`、`0.7` | 向 intervention 服务声明的值。 |
| `pollIntervalMinutes`、`maxPapersPerPoll` | `60`、`50` | 同一监视两次轮询的间隔，以及一次轮询打分的未见论文数。 |
| `maxNotifiesPerPoll`、`maxWatchesPerResident` | `5`、`20` | 每次轮询的通知数，以及每个驻留者的监视数。 |
| `digestMinPapers`、`digestMaxPapers`、`digestIntervalHours` | `3`、`10`、`24` | 必须等待的论文数、一份摘要发放的论文数，以及两份摘要之间的小时数。 |
| `takeawayChars` | `600` | 要点的最大长度。 |
| `indexNotified`、`maxIndexPerPoll` | `true`、`2` | 轮询是否读取已通知论文的全文，以及读取多少篇。 |
| `extractionOrder` | `arxiv-source`、`unpaywall`、`europe-pmc`、`zotero` | 按序尝试的路线；可取任意子集。 |
| `europePmcFullTextUrl` | Europe PMC `fullTextXML` 模板 | 含 `{pmcid}` 的 `https` URL。 |
| `fetchTimeoutMs`、`maxFullTextChars`、`maxArchiveEntries` | `30000`、`4000000`、`500` | 网页抓取超时、每篇论文读取的文本量，以及归档条目数。 |
| `maxFieldChars`、`maxClaimsPerPaper`、`maxEquations`、`claimConfidence` | `400`、`8`、`6`、`0.5` | 数据库字段长度、每篇论文的论断数和公式数，以及随每条论断存储的置信度。 |

监视为 `arxiv`（`categories`、`query`）、`openreview`（`venueId`）、`author`（`authorId`）、`citations`（`paperId`）、`daily-papers` 或 `feed`（`feedSource`、`feedFlow`、`feedResource`），可带 `campaign`。战役及其关键词通过 `ctx.literature.registerCampaigns` 到达漏斗。`createLiteraturePlugin({ feeds, pdf, analyzer, claimOrigin, clock })` 传入 feed-collector 读取器、供 `unpaywall` 和 `zotero` 路线使用的 PDF 读取器、另一个分析器、另一个论断来源和时钟。[子系统页面](../../../docs/subsystems/scholar.zh.md#literature-funnel)说明打分、摘要、提取和论断。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

每个来源有一个适配器，负责构造 URL 并用 zod 把响应解析为 `ScholarPaper`。按来源的闸门以先进先出方式间隔请求；遇到 `429` 或 `503` 后，闸门保持到 `Retry-After` 或指数退避结束。缓存键为 `<source>|<operation>|sha256(fields)`。传输层只允许 `https`，只向来源允许的主机跟随重定向，并限制响应字节数。操作、错误与生成的 API 见[子系统页面](../../../docs/subsystems/scholar.zh.md)。

| 源文件 | 职责 |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.scholar`：操作、缓存使用、截止日期、关闭 |
| [`src/fetcher.ts`](src/fetcher.ts) | 按来源的闸门、重试、`User-Agent` |
| [`src/transport.ts`](src/transport.ts) | 带上限的 fetch 传输层 |
| [`src/zotero.ts`](src/zotero.ts)、[`src/zotero/`](src/zotero/) | Zotero 插件：客户端、分页与同步、写入批准、解析、工具 |
| [`src/cache.ts`](src/cache.ts)、[`src/schema.ts`](src/schema.ts) | 响应缓存与 `scholar_cache` 域 |
| [`src/sources/`](src/sources/) | 每个来源一个适配器 |
| [`src/mcp-server.ts`](src/mcp-server.ts) | MCP stdio 服务器 |
| [`src/literature.ts`](src/literature.ts)、[`src/literature/`](src/literature/) | 文献插件：配置、轮询、打分、提取、数据库行、论断、议程提供者 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [学术子系统](../../../docs/subsystems/scholar.zh.md)：来源、记录字段、限速、缓存、Zotero 连接器、错误，文献漏斗，以及生成的 `ctx.scholar`、`ctx.zotero` 与 `ctx.literature` Cordis API 参考。

<a id="model-experience"></a>
## 模型体验

### 学术服务

#### 模型看到什么

学术插件不注册提示文本，也不注册模型工具。当 MCP 服务器条目启动 `lib/mcp-server.js` 时，模型会看到七个只读工具，名称为 `mcp__<serverName>__scholar_search`、`scholar_lookup`、`scholar_open_access`、`scholar_daily_papers`、`scholar_venue_papers`、`scholar_author_papers` 与 `scholar_citations`。每个描述都说明结果是来自公开来源的不可信内容，`mcp-client` 的污点规则会据此标记。失败以 `<code>: <message>` 返回，不含凭据或 Host 路径。

#### Token 影响

插件本身为零。配置服务器后，每个 MCP 工具会在工具列表中增加其模式一次。

#### KV 缓存影响

插件不追加或修改系统提示，也不修改先前的会话消息。添加 MCP 服务器会改变工具列表，与任何 MCP 服务器相同。

### 文献漏斗

#### 模型看到什么

该插件不注册提示文本，也不注册模型工具。驻留者在心跳 tick 触发消息中以议程项看到摘要，每篇论文一行：`literature-digest: 1. <title> (relevance <score>): <takeaway> [literature-paper:<key>]`；失败的来源显示为 `literature-source-failed` 或 `literature-paper-failed` 项。通知经 intervention 服务带着标题、要点和论文链接到达所有者。标题、摘要和要点来自公开来源，是不受信任的数据。论断经 `ctx.evidence` 进入证据账本，因此 `evidence_*` 工具会连同其页、章节、图或表的定位一起显示它们。

#### Token 影响

每 `digestIntervalHours` 一次的心跳 tick 中，摘要至多增加 `digestMaxPapers` 行、每行至多 400 个字符。失败的来源每个 tick 各增加一短行。没有到期的摘要且没有来源失败时不增加任何内容。

#### KV 缓存影响

该插件不追加或修改系统提示和先前的 Session 消息，也不新增工具，因此工具列表和请求前缀保持不变。议程项只追加到当前轮的 tick 触发消息中。

### Zotero 工具

#### 模型看到什么

Zotero 插件注册 `zotero_read` 与 `zotero_write`。`zotero_read` 接收 `action`（`collections`、`items`、`item`、`children` 或 `changes`），为每个集合或条目返回一行，含键、类型、版本、标题、作者、日期、DOI、标签与附件元数据；每个结果都以一行标签开头，说明内容是不可信的文库内容，被截断的结果以 `continuation` 结尾，连同相同参数传回即可继续。`zotero_write` 接收 `action`（`add_item`、`add_note` 或 `update_item`），只在人类批准所示确切内容之后才运行；结果是一行确认，含条目键与文库版本。拒绝以批准服务的拒绝文本返回给模型；无效参数、过期版本或缺少批准服务以 `<code>: <message>` 返回；这些情形都不改变任何内容。失败信息从不包含 API 密钥或请求 URL。

#### Token 影响

两个工具描述在插件挂载期间每次请求固定占用一定量。一次读取最多增加 `maxResults` 个短行，一次写入调用增加其参数与一条简短结果。

#### KV 缓存影响

工具描述不变时，请求前缀保持不变。结果追加在已有历史之后。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **没有生产用的 PDF 读取器。** `unpaywall` 和 `zotero` 路线需要传给 `createLiteraturePlugin` 的 `PdfExtractor`；没有包提供它，缺少时这些路线以 `LITERATURE_EXTRACTOR_UNAVAILABLE` 失败。只有 `arxiv-source` 和 `europe-pmc` 无需外部读取器即可读取文本。
- **启发式分析。** 默认分析器按措辞挑选句子，因此对结构不寻常的论文，字段可能为空或有误；可用其他 `PaperAnalyzer` 替换。
- **论断引用事件序号 0。** 默认论断来源指明驻留者的线程而不指明事件，因此论断不指向读取该论文的那一轮。
- **既有来源端点保持固定。** 漏斗轮询的学术来源保持固定主机；只有 Europe PMC 全文 URL 是 `Config` 字段。
- **feed 监视需要 feed collector。** 未向 `createLiteraturePlugin` 传入 `feeds` 时，`feed` 监视以 `LITERATURE_SOURCE_FAILED` 失败。
- **无 API 密钥。** 只支持匿名礼貌池访问；需要密钥的来源无法访问。
- **Zotero 不通过 MCP 提供。** API 密钥必须留在 Host 中，所以 `ctx.zotero` 及其工具只存在于挂载该插件的 Host。
- **每个插件条目对应一个文库。** 每个文库加载一次插件。
- **不传输文件，也不删除。** 连接器只读取附件元数据，不能上传、下载或删除。
- **写入涵盖三种动作。** `add_item`、`add_note` 与 `update_item`；文库模式拒绝的条目类型与字段以 `ZOTERO_WRITE_REJECTED` 失败。
- **同步游标由调用方保存。** `changes` 返回下一个 `version`；服务本身不保存。
- **没有双向同步，也不下载文件。** 本地修改不会合并，附件文件不会获取。
- **速率限制按进程计。** 每个 Host 或 MCP 服务器进程各自控制请求间隔，多个进程共用一个来源的礼貌池时互不协调。
- **MCP 不提供归档下载。** `arxivSource` 仅通过 `ctx.scholar` 返回字节。
- **PubMed 记录没有摘要。** 摘要端点不携带摘要。
- **DBLP 没有查询。** 只提供检索。
- **发布日期过滤在客户端进行。** 截止日期在响应到达后丢弃记录，返回数量可能少于 `limit`；只有 `arxiv` 的提交日期窗口由来源执行。
- **代理处理。** 运行时 fetch 遵循启动器的代理策略；强制使用代理的环境需要 `NODE_USE_ENV_PROXY`。
- **Host 之外使用内存缓存。** MCP 服务器的缓存在进程生命期内保存在内存中。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

无。

</details>
