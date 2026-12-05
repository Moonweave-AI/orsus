---
description: "能力目录：把插件市场条目、白名单内的 MCP 注册表服务器、技能、环境镜像与领域包合成一个排序索引，逐来源报告，共享定时刷新，并提供 capability_find 与 capability_request 工具。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-capability-catalog

[English](README.md) | 中文

## 概述

提供 `ctx.capabilities`：智能体可以安装或启用的能力索引，涵盖插件市场条目、精选白名单内的 MCP 注册表服务器、技能、环境镜像与领域包。每个来源都是一个已注册的提供方；某个来源失败时单独报告，不会清空其他来源。条目按文本相关度、bench 评测结论与发布者信任度排序，索引按计划刷新，也可按需刷新。本包还注册两个模型工具：`capability_find` 搜索索引，`capability_request` 请求人批准把一个条目安装进请求方智能体自己的组合，随后安装并记录 `capability/installed`。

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

### 何时选择

当部署中的智能体或用户需要发现尚未安装的能力时挂载本插件。各来源自行挂载：存在 `ctx.pluginMarket` 时挂载插件市场来源，`ctx.skills` 对应技能来源，`ctx.environmentImages` 对应镜像来源，配置了 `registry` 时挂载注册表来源，`packs` 列出目录时挂载领域包来源。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-capability-catalog'
  config:
    refreshIntervalSeconds: 3600
    registry:
      url: https://registry.modelcontextprotocol.io
      allow:
        - io.github.owner/server
    packs:
      - /abs/path/to/packages/experimental/pack-finance
    trust:
      publishers:
        cantilune: official
        acme: verified
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `refreshIntervalSeconds` | `3600` | 两次定时刷新之间的秒数。定时器归插件所有，卸载时清除。 |
| `sourceTimeoutSeconds` | `30` | 单个来源一次读取的最长秒数；超时后目录中止读取并报告 `CAPABILITY_SOURCE_TIMEOUT`。 |
| `registry.url` | 无 | MCP 注册表的基础 URL，必须是 `https`，不含凭据、查询串与片段。不配置 `registry` 即不含注册表。 |
| `registry.allow` | 配置 `registry` 时必填 | 允许进入目录的服务器名，例如 `io.github.owner/server`。空列表在加载时失败；其他服务器不经校验直接忽略。 |
| `registry.pageSize`、`registry.maxPages`、`registry.maxBytes` | `100`、`50`、`4194304` | 每次请求的服务器数、一次读取最多翻的页数、可接受的最大页面正文字节数。 |
| `packs` | `[]` | 领域包目录的绝对路径（`packages/experimental/pack-<name>`）。 |
| `trust.publishers` | `cantilune` 与 `moonweaveai` 为 `official` | 每个发布者名的信任等级：`official`、`verified`、`listed` 或 `unknown`。等级只适用于条目证据所验证的发布者（已验证的权限签名、注册表或镜像目录）；仅自称发布者的条目为 `unknown`。 |
| `trust.defaultLevel` | `unknown` | 未列出的发布者所取的等级。 |
| `trust.weights` | `1`、`0.75`、`0.4`、`0` | 各等级对得分的贡献，顺序同上；信任度较高的等级权重不得低于较低者。 |
| `ranking` | `0.6`、`0.2`、`0.2` | 得分中 `relevance`、`evaluator`、`trust` 的权重，不得全为零。 |
| `ranking.fields` | `1`、`0.8`、`0.5`、`0.4` | 查询词元命中名称整词（`nameToken`）、名称内部（`nameSubstring`）、描述或费用说明（`description`）、发布者（`publisher`）时的相关度，按此顺序；较弱的命中不得比较强的权重更大，且不得全为零。 |
| `find.maxResults` | `10` | 一次 `capability_find` 最多返回的条目数（1 到 100）。 |
| `install.allowDeploymentScope` | `false` | `capability_request` 能否指定 `deployment` 范围。未开启时该范围以 `CAPABILITY_SCOPE_DENIED` 拒绝。 |
| `install.timeoutSeconds` | `600` | 一次安装最长持续的秒数，超时以 `CAPABILITY_INSTALL_FAILED` 中止。 |

未知键、不是 `https` 或带凭据的注册表 URL、为空或重复的白名单、相对或重复的包目录、向较弱等级递增的信任权重或字段权重，以及全为零的排序权重或字段权重，都会在加载时失败，此时尚未注册任何内容。

### 搜索与读取

```ts
import type { Context } from '@moonweaveai/cordis'
import { CapabilityEntryId } from '@moonweaveai/dsh-experimental-capability-catalog'

declare const ctx: Context

await ctx.capabilities.refresh() // optional: the index refreshes on its own
const [best] = ctx.capabilities.find({ text: 'github issues', kind: 'mcp-server', limit: 5 })
const entry = ctx.capabilities.require(CapabilityEntryId('mcp-server:io.github.owner/server@1.2.0'))
const sources = ctx.capabilities.snapshot().reports // one report per source: status, entries, rejected items, failure
```

`find` 返回 `{ entry, score, relevance, trust }`，最佳在前。`get` 对未知 id 返回 `undefined`，`require` 抛出 `CAPABILITY_NOT_FOUND`。

### 查找与安装

`capability_find(query, kind?)` 与 `capability_request(entry, scope?, reason)` 随插件挂载；`capability_request` 会写入，因此需要审批通道（审批应答方，或常驻智能体的人类收件箱）。插件通过 `ctx.pluginManager` 安装 `plugin` 条目，并通过 `ctx.agentPresets` 把它挂进请求方智能体的预设组合；其他类型在其安装器经 `ctx.capabilityInstalls.registerInstaller()` 注册之前，以 `CAPABILITY_INSTALL_UNSUPPORTED` 拒绝。

```ts
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'

declare const ctx: Context
declare const agent: Agent

const plan = ctx.capabilityInstalls.plan({ entry: 'plugin:diagram-render@1.0.0', scope: 'agent', agent, reason: 'draw the architecture' })
```

<a id="understand-the-implementation"></a>
## 理解实现

**条目。** 条目包含 `id`（`<kind>:<name>@<version>`，带品牌的 `CapabilityEntryId`）、`kind`（`plugin`、`mcp-server`、`skill`、`environment-image`、`pack`）、`name`、`description`、`publisher`、`publisherEvidence`、`version`、`digest`、`permissions`、`network`、`credentials`、`costNotes`，bench 评测过该条目时的 `evaluator`，以及安装来源不同于 `<name>@<version>` 时的 `installTarget`。`description` 是对设计记录的补充，因为设计记录中没有可供相关度匹配的文本。`publisherEvidence` 说明发布者为何可信：`signature`（已验证的权限签名）、`registry`（白名单内的官方注册表）、`catalog`（镜像目录）或 `none`（条目只是自称，技能与领域包即如此）。来源没有固定内容时 `digest` 为 `undefined`，已固定的插件为 `git:<commit>`；使用方必须把 `undefined` 视为未固定。`permissions` 是形如 `effect:write`、`secrets`、`tool:Bash`、`transport:stdio`、`runs-in-environment`、`unverified`、`undeclared` 的标签；`credentials` 只存名称，不存值。

**来源。** 来源是 `{ name, read(signal) }`，通过返回撤销函数的 `registerSource()` 注册；插件自己的来源经 `ctx.effect()` 注册。插件市场来源遍历 `ctx.pluginMarket` 的每个已配置索引，取每个插件的默认版本；只有市场验证了权限签名，声明的权限才算已验证，签名的发布者才算发布者，因此自称 `cantilune` 的未签名插件为 `unknown`。注册表来源通过可注入的传输逐页读取 `/v0/servers?version=latest`，保留白名单内的名称，见到全部名称后即停止；白名单中注册表从未列出的名称会带原因被驳回，标为密钥的远程 `headers` 与包环境变量一样成为凭据名称，内容固定值合并每个包的摘要。技能来源读取 `ctx.skills.snapshot()`，因此本地、插件内置与注册表技能都经技能注册表的提供方到达，第三方技能带有发布者、版本与摘要。镜像来源读取 `ctx.environmentImages.list()`。领域包来源读取每个目录的 `package.json` 与 `eval/manifest.json`，并通过 `ctx.bench` 取该包套件与版本最近一次已结束的 bench 运行，按包自身的阈值判定。

**逐来源失败。** 整体读取失败的来源成为带类型化 `CAPABILITY_SOURCE_*` 代码的 `SourceReport`，并附中英文消息，写明来源名以及其上一次成功的条目继续使用。来源无法使用的单项会被逐项拒绝，原因从不引用出错的值：记录格式错误的注册表服务器、已弃用的服务器、没有可读清单的包目录、没有兼容版本的插件。意外失败的原始错误文本不会复制进报告。

**刷新。** `refresh()` 在 `sourceTimeoutSeconds` 限制下并行读取所有来源；并发调用共享同一次运行，运行期间注册的来源由同一次运行的后续一轮读取。运行结束时整体替换快照，因此期间 `snapshot()` 与 `find()` 继续提供上一次成功的索引。读取失败的来源保留其先前条目并标记为 `stale`。一批注册只触发一次后台刷新。定时刷新调用同一个 `refresh()`。

**排序。** 得分 = `ranking.relevance` × 文本相关度 + `ranking.evaluator` × 评测结论 + `ranking.trust` × 发布者等级的权重，等级除非 `publisherEvidence` 验证了发布者，否则为 `unknown`。查询的每个词元取 `ranking.fields` 为其命中的最佳字段（名称整词、名称内部、描述或费用说明、发布者）所给的权重；相关度是各不同词元的平均值，一个词元都未命中的条目被丢弃。评测部分对通过的运行取通过率，对失败的运行取其与 1 的差值的负数，没有运行则为 0。得分四舍五入到九位小数，并列时按 id 排序，因此每次运行顺序一致。

**安装。** `capability_request` 把条目与范围解析为 `InstallPlan`（条目、智能体、预设、环境、模型给出的理由，以及安装器的变更）。`tools/pre-execute` 监听器在无法安装的请求被询问之前以其类型化失败拒绝；否则带着准确的差异发起询问：类型、名称、版本、带证据的发布者、id、智能体、预设、环境、范围、理由、权限、网络域名、凭据、内容固定值、费用说明与每项变更。信任只显示为已验证的证据。该询问被标记为需要全新审批，因此权限放宽事件、策略变更和对匹配询问的批量批准都不能通过它；只有人对这次确切调用的回答才算数。来源为策略、已存许可或自治等级的决定，以及记录在另一会话中的决定，都被忽略。账本按会话与调用建键，调用返回或回合结束时释放条目。除非记录了这样的决定，安装步骤以 `CAPABILITY_APPROVAL_REQUIRED` 失败关闭。随后安装会再次确认目录仍持有摘要与安装目标和获批一致的该条目（`CAPABILITY_DIGEST_MISMATCH`），在 `install.timeoutSeconds` 内运行安装器，向会话追加 `capability/installed`，并向人类收件箱审计流追加一条 `capability-install` 记录。服务让安装器与其守卫竞速，因此超时、调用方中止和拆除都会停止安装并回滚。拒绝、驳回、取消，以及失败或超时的安装都不改变配置和工具集，并以类型化错误到达模型。没有审批通道时，请求在安装前被拒绝；常驻智能体的请求会挂起进它的收件箱，待人决定后继续。

**插件安装。** 对 `agent` 范围，插件安装器以 `enabled: false`、请求 id、中止信号和条目的 `git:<commit>` 固定值调用 `installBundle`，包进入配置但不加入其他会话，且只有锁文件把它解析到获批提交时才成立；其他内容以 `content-mismatch` 失败，恢复配置文件，并报告为 `CAPABILITY_DIGEST_MISMATCH`。安装后会再次校验该固定值。配置中已有的包只有在 `verifyBundlePin` 确认固定值时才会复用；没有固定值的条目从不复用已有的包。中止会调用 `cancelInstall`，停止包管理器。随后安装器通过 `pluginManager.scopedRows()` 读取其行，并把它们作为该智能体预设组合的 `capabilities` 叠加层挂载。叠加层触发 `tools/change`，因此下一步会列出新工具并再次记录请求头。`deployment` 范围以 `enabled: true` 安装，或启用已验证的现有包。版本与获批版本不同、摘要不符或挂载失败，都会移除本次安装放置的包。

**卸载。** 释放时清除定时器，通过信号中止所有读取与进行中的安装，等待正在运行的刷新，并让它与之后的调用以 `CAPABILITY_CLOSED` 拒绝。

失败代码与报告字段见[能力子系统](../../../docs/subsystems/capabilities.zh.md)。

<a id="further-exploration"></a>
## 延伸阅读

- [能力子系统](../../../docs/subsystems/capabilities.zh.md)：条目字段、来源约定、失败代码、排序。
- [原子能力与自我扩展设计](../../../.agents/notes/proposed/feature/2026-12-03-atomic-capabilities-and-self-extension.zh.md)：目录为何是独立索引，以及安装审批将如何使用它。
- [编写领域包](../../../docs/cookbook/writing-a-domain-pack.zh.md)：领域包来源读取的包布局。
- [环境镜像](../environment-images/README.zh.md)：镜像来源背后的目录。

<a id="model-experience"></a>
## 模型体验

### 能力目录

#### 模型看到什么

两个工具模式 `capability_find` 与 `capability_request`，各带一段简短描述。`capability_find` 的结果对每个条目列出：`id`、`kind`、`name`、`version`、`publisher`、`publisherEvidence`、`trust`、`score`、`description`、`permissions`、`network`、`credentials`、`costNotes`、`digest`，已知时还有 `evaluator`，另有 `total`、`truncated` 以及不可用的来源。`capability_request` 返回 `{ status: "installed", entry, scope, packageName, version, availableFrom }`，或 `code` 为 `CAPABILITY_NOT_FOUND`、`CAPABILITY_SCOPE_DENIED`、`CAPABILITY_INSTALL_UNSUPPORTED`、`CAPABILITY_APPROVAL_REQUIRED`、`CAPABILITY_DIGEST_MISMATCH`、`CAPABILITY_ALREADY_INSTALLED`、`CAPABILITY_INSTALL_FAILED` 之一或审批拒绝的类型化错误。安装后智能体的工具列表从下一步起增加，并多记录一次请求头。

#### Token 影响

两个模式给每个请求头增加固定开销。`capability_find` 的结果按 `find.maxResults` 比例消耗 token；默认值 10 最多约几千 token。

#### KV Cache 影响

启动时注册工具使工具列表变化一次。安装使工具列表在下一步变化，因此该智能体工具列表之后的提示词前缀重建一次；其他智能体与会话不受影响。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **未使用 `capability_index` 存储域。** 快照保存在内存中并在启动时重建，因此重启后在首次刷新结束前索引为空；持久化需要带自己确认记录的存储域。
- **只有 `plugin` 条目可安装。** MCP 服务器、技能、环境镜像与领域包在其安装器注册之前以 `CAPABILITY_INSTALL_UNSUPPORTED` 拒绝。
- **`agent` 范围的安装只持续到进程结束。** 包保留在配置中，`capability/installed` 作为可忽略的审计条目保留在会话日志中，但没有任何机制重放它：预设叠加层只存在于内存，恢复时重新挂载会在没有新审批的情况下运行插件代码。恢复后请再次请求该能力；包已在配置中，因此该请求会审批、校验固定值并挂载，不再安装。
- **Web 客户端对两个工具使用通用工具卡片。** 宿主呈现器与持久化的结果元数据已具备，且审批询问已以文本给出完整差异，专用卡片只会重复它；待审批视图有结构化字段后再增加卡片。
- **`agent` 范围到达预设，而非环境。** 面向环境的挂载要等环境安装器。
- **领域包的评测结论只来自 `ctx.bench`。** 在其包版本上没有已结束运行的包没有 `evaluator`；其他类型从不带 `evaluator`。
- **npm 插件没有摘要。** 插件市场索引按提交固定 git 来源，而 npm 版本没有任何固定，因此这些条目的 `digest` 为 `undefined`；它们不做内容校验即安装，审批会显示来源未固定内容，且从不复用已有的包。不是 `git:<commit>` 的摘要会以 `CAPABILITY_INSTALL_UNSUPPORTED` 被拒绝。
- **注册表列表需完整读取。** 注册表不能按名称过滤，因此一次读取会逐页翻到见全所有白名单名称，或在 `registry.maxPages` 处以 `CAPABILITY_SOURCE_INCOMPLETE` 结束。
- **注册表格式是官方注册表的 `v0` 服务器列表。** 返回其他文档的注册表以 `CAPABILITY_SOURCE_INVALID` 失败。
- **领域包目录由配置给出，不会自动发现。** 不在 `packs` 中的包不会被索引。
- **不直接读取远程技能注册表。** 已配置的技能注册表中的技能，在技能注册表的提供方暴露它们时才会出现。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景——点击展开</summary>

测试使用 `tests/fixtures` 中录制的注册表页面，从不打开套接字；生产环境的 `fetchTransport` 通过替换 `fetch` 覆盖。`tests/install.integration.spec.ts` 通过真实的插件管理器、审批服务与预设注册表安装，并用 `tests/fixtures/fake-pnpm.mjs`（可阻塞的子进程 pnpm 替身）覆盖固定值校验、超时、中止与拆除；无密钥快照用例 `capability-find-request-approve-use` 覆盖模型可见的对话记录。定时器测试使用假时钟，并在卸载后断言 `pendingTimers`。

</details>
