# 能力

[English](capabilities.md) | 中文

能力目录（`ctx.capabilities`，由 [`@moonweaveai/cantilune-experimental-capability-catalog`](../../packages/experimental/capability-catalog/README.zh.md) 提供）索引智能体可以安装或启用的内容。包 README 记录配置与限制；本页记录条目字段、来源约定、报告与失败代码。

## 条目

| 字段 | 含义 |
|---|---|
| `id` | `CapabilityEntryId`，`<kind>:<name>@<version>`。 |
| `kind` | `plugin`、`mcp-server`、`skill`、`environment-image` 或 `pack`。 |
| `name`、`description`、`publisher`、`version` | 来源所述的标识与文本；来源没有给出时 `description` 为空。 |
| `publisherEvidence` | 发布者为何可信：`signature`（已验证的权限签名）、`registry`（白名单内的官方注册表）、`catalog`（镜像目录）或 `none`（条目只是自称）。信任只来自已验证的证据；`none` 在排序与展示中视为 `unknown`。 |
| `installTarget` | 与 `<name>@<version>` 不同时安装器拉取的 `spec`（及可选的 `registry`），例如已固定的 git 插件的 `git+<repo>.git#<commit>`。 |
| `digest` | `sha256:<hex>`、`git:<commit>`，或含多个包的注册表服务器以逗号连接的 `sha256:<hex>`；来源没有固定内容时为 `undefined`。插件安装器只校验 `git:<commit>`。 |
| `permissions` | 标签：`effect:read`、`effect:write`、`secrets`、`data:<destination>`、`tool:<pattern>`、`transport:<type>`、`runs-in-environment`、`unverified`（已声明但未通过签名验证）、`undeclared`。 |
| `network`、`credentials` | 声明的主机名与凭据名称，从不包含值。 |
| `costNotes` | 来源声明的费用说明；没有则为空。 |
| `evaluator` | 领域包最近一次 bench 评测结论：`suite`、`runId`、`packVersion`、`passed`、`passRate`、`failures`。 |

## 来源

来源是 `{ name, read(signal) }`。`registerSource(source)` 返回其撤销函数，名称重复时抛出 `CAPABILITY_SOURCE_DUPLICATE`，并为一批注册排队一次后台刷新。`read` 返回 `{ entries, rejected }`，每个被拒绝项带 `item` 与 `reason`；来源整体无法读取时，以带来源失败代码的 `CapabilityError` 拒绝。信号在来源超时与释放时触发。

| 来源名 | 读取内容 | 失败代码 |
|---|---|---|
| `plugin-market` | `ctx.pluginMarket` 的每个索引，每个插件的默认版本 | 全部已配置索引都失败时为 `UNREACHABLE`；单个失败的索引记为一个被拒绝项 |
| `mcp-registry` | `/v0/servers?version=latest` 各页，只取白名单内的名称；白名单中从未列出的名称是一个被驳回项；标为密钥的远程 `headers` 成为凭据名称 | `UNREACHABLE`（网络或非 2xx）、`INVALID`（不是 JSON、不是服务器列表、超过大小限制）、`INCOMPLETE`（达到页数上限） |
| `skills` | `ctx.skills.snapshot()` | 发现未完成时为 `INCOMPLETE` |
| `environment-images` | `ctx.environmentImages.list()` | 无 |
| `packs` | 每个已配置目录的 `package.json` 与 `eval/manifest.json`，以及 bench 评测结论 | 无；无效目录记为一个被拒绝项 |

## 快照与报告

`snapshot()` 返回 `generation`、`builtAt`、按 id 排序的 `entries`，以及按注册顺序排列的每个来源一份 `SourceReport`：`status`（`ok`、`failed`、`pending`）、`entries`、`rejected`、`failure`（`code` 与中英文 `message`）、`stale`（条目来自早于最近一次尝试的读取）以及 `readAt`。两个来源产生同一个 id 时，先注册的来源保留它，后者的报告列出一个被拒绝的重复项。读取失败时，该来源上一次成功的条目留在快照中。

## 刷新

`refresh()` 并行读取所有来源；运行期间的调用返回同一个 promise，运行期间注册的来源由该运行内的后续一轮读取。快照整体替换，因此读取方看到的要么是旧索引，要么是新索引。超过 `sourceTimeoutSeconds` 的来源读取被中止，并报告为 `CAPABILITY_SOURCE_TIMEOUT`。插件拥有一个间隔定时器；释放时清除它、中止未完成的读取、等待运行结束，并让之后的调用以 `CAPABILITY_CLOSED` 拒绝。

## 排序

`find({ text, kind, limit })` 把每个条目的得分计为 `ranking.relevance` × 相关度，加 `ranking.evaluator` × 评测结论，再加 `ranking.trust` × 发布者信任等级的权重，条目的 `publisherEvidence` 为 `none` 时该等级为 `unknown`。查询的每个词元取它命中的最佳字段在 `ranking.fields` 中的权重：`nameToken`（名称中的词，默认 1）、`nameSubstring`（名称内部，0.8）、`description`（描述或费用说明，0.5）、`publisher`（0.4）；相关度是各不同词元的平均值，一个词元都未命中的条目被丢弃。评测结论对通过的运行取通过率，对失败的运行取其与 1 的差值的负数，没有运行则为 0。得分四舍五入到九位小数；得分相同按 id 升序。

## 工具与安装

`capability_find(query, kind?)` 最多返回 `find.maxResults` 个已排序条目，含条目表中的字段、发布者的信任等级与得分；它不改变任何内容。`capability_request(entry, scope?, reason)` 安装一个条目，属于敏感的 `capability-install` 操作：`tools/pre-execute` 监听器为请求制定计划，以类型化失败拒绝无法安装的请求，否则通过审批服务带着准确的差异发起询问（类型、名称、版本、带证据的发布者、智能体、预设、环境、范围、理由、权限、网络域名、凭据、内容固定值、费用说明与每项变更）。该询问需要全新审批，因此权限放宽事件、策略变更和对匹配询问的批量批准都不能通过它。审批应答方决定前台请求；自治插件把常驻智能体的请求变成人类收件箱的续接；两者都没有时，请求在安装任何内容之前被拒绝。

`ctx.capabilityInstalls` 持有安装器，每种条目类型一个。`plan` 解析条目与范围，并拒绝未知条目、未设置 `install.allowDeploymentScope` 的 `deployment` 范围，以及没有安装器的类型。`install` 要求审批账本中有针对该次调用的人类决定；账本按会话与调用建键，忽略来源为策略、许可或自治等级的决定，并在调用返回或回合结束时释放条目。它会对照获批计划再次确认条目摘要与安装目标，在 `install.timeoutSeconds` 内让安装器与守卫竞速，超时、调用方中止和拆除都会触发该守卫，随后追加 `capability/installed` 会话事件（条目、类型、名称、版本、摘要、发布者、范围、预设、环境、包、已安装版本、审批 id、批准人、理由），并向人类收件箱审计流追加一条 `capability-install` 记录。该事件是可忽略的审计条目，恢复时不会重放。`plugin` 安装器把 `git:<commit>` 摘要作为内容固定值交给 `ctx.pluginManager`，安装后以及复用已安装组合包之前再次校验，任何差异都以 `CAPABILITY_DIGEST_MISMATCH` 失败且不启用任何内容；它把包放入配置（`agent` 范围下为禁用），中止时取消包管理器，并把各行挂载为请求方智能体预设叠加层的 `capabilities` 层，该层触发 `tools/change`；智能体在下一步看到这些工具。拒绝、驳回、取消、失败的安装或超时都不改变配置与工具集。Web 客户端用通用工具卡片渲染两个工具：审批询问已以文本给出完整差异，专用卡片暂时没有可补充的内容。

## 错误

失败抛出 `CapabilityError`（`HarnessError` 的子类）。消息与报告不含主机路径与凭据值。

| 代码 | 含义 |
|---|---|
| `CAPABILITY_NOT_FOUND` | `require(id)` 没有找到条目。 |
| `CAPABILITY_SOURCE_DUPLICATE` | 已注册同名来源。 |
| `CAPABILITY_SOURCE_UNREACHABLE` | 来源的服务或注册表没有给出可用的回答。 |
| `CAPABILITY_SOURCE_TIMEOUT` | 读取超过 `sourceTimeoutSeconds`。 |
| `CAPABILITY_SOURCE_INVALID` | 来源的文档整体无法读取。 |
| `CAPABILITY_SOURCE_INCOMPLETE` | 来源无法列出其全部内容。 |
| `CAPABILITY_SOURCE_FAILED` | 来源抛出了不带代码的失败。 |
| `CAPABILITY_CLOSED` | 目录已释放。 |
| `CAPABILITY_SCOPE_DENIED` | 请求指定了 `deployment` 范围，但未开启 `install.allowDeploymentScope`。 |
| `CAPABILITY_INSTALL_UNSUPPORTED` | 该条目的类型没有已注册的安装器。 |
| `CAPABILITY_APPROVAL_REQUIRED` | 安装步骤运行时没有该次调用的审批记录。 |
| `CAPABILITY_DIGEST_MISMATCH` | 条目的摘要或安装目标，或已安装包的内容或版本，与获批内容不同；不启用任何内容。 |
| `CAPABILITY_ALREADY_INSTALLED` | 该能力已对该智能体可用。 |
| `CAPABILITY_INSTALL_FAILED` | 安装未完成、超时或无法挂载；未做任何更改。 |

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxcapabilities--capabilitycatalogservice"></a>

### `ctx.capabilities` — `CapabilityCatalogService`

Service mounted on `ctx.capabilities`.

```ts cordis-catalog
/**
 * Register a source and schedule a refresh that reads it.
 * @param source - source to add.
 * @returns the disposer; it removes the source and its entries from the snapshot at once.
 * @throws CapabilityError `CAPABILITY_SOURCE_DUPLICATE` when the name is registered, `CAPABILITY_CLOSED` after disposal.
 */
registerSource(source: CapabilitySource): () => void

/**
 * Read the current snapshot without waiting for a refresh.
 * @returns the last good index; a refresh that is running does not change it until it finishes.
 */
snapshot(): CapabilitySnapshot

/**
 * Re-read every source. Calls made while a refresh runs share that run.
 * @returns the snapshot the run built. A failing source never rejects the run; see {@link SourceReport}.
 * @throws CapabilityError `CAPABILITY_CLOSED` when the catalog is disposed before or during the run.
 */
refresh(): Promise<CapabilitySnapshot>

/**
 * Search the current snapshot.
 * @param query - text, kind, and limit.
 * @returns matches ordered by descending score, then ascending id.
 */
find(query: CapabilityQuery): readonly RankedCapability[]

/**
 * Read one entry.
 * @param id - entry id.
 * @returns the entry, or `undefined`.
 */
get(id: CapabilityEntryId): CapabilityEntry | undefined

/**
 * Read one entry that must exist.
 * @param id - entry id.
 * @returns the entry.
 * @throws CapabilityError `CAPABILITY_NOT_FOUND`.
 */
require(id: CapabilityEntryId): CapabilityEntry
```

Source: [`packages/experimental/capability-catalog/src/types.ts`](../../packages/experimental/capability-catalog/src/types.ts)

<a id="ctxcapabilityinstalls--capabilityinstallservice"></a>

### `ctx.capabilityInstalls` — `CapabilityInstallService`

Service mounted on `ctx.capabilityInstalls`.

```ts cordis-catalog
/**
 * Register the installer of one kind.
 * @param installer - installer to add.
 * @returns the disposer that removes it.
 * @throws Error when an installer of that kind is registered.
 */
registerInstaller(installer: CapabilityInstaller): () => void

/**
 * Resolve a request into the exact change a person approves, without changing anything.
 * @param request - entry id, scope, the requesting Agent, and the model's reason.
 * @returns the plan.
 * @throws CapabilityError `CAPABILITY_NOT_FOUND`, `CAPABILITY_SCOPE_DENIED`, or `CAPABILITY_INSTALL_UNSUPPORTED`.
 */
plan(request: PlanRequest): InstallPlan

/**
 * Install an approved plan and log `capability/installed` to the requesting Agent's Session.
 * @param plan - the plan that was approved.
 * @param agent - the requesting Agent.
 * @param approval - the recorded human approval of this call and its exact plan; absent or stale fails closed.
 * @param signal - cancellation of the call.
 * @returns the logged record.
 * @throws CapabilityError `CAPABILITY_APPROVAL_REQUIRED`, `CAPABILITY_NOT_FOUND`, `CAPABILITY_DIGEST_MISMATCH`,
 *   `CAPABILITY_ALREADY_INSTALLED`, or `CAPABILITY_INSTALL_FAILED`. Rollback failures report unconfirmed state.
 */
install(plan: InstallPlan, agent: Agent, approval: InstallApproval | undefined, signal: AbortSignal): Promise<CapabilityInstalledData>
```

Types: [Agent](core.zh.md)

Source: [`packages/experimental/capability-catalog/src/install-types.ts`](../../packages/experimental/capability-catalog/src/install-types.ts)
<!-- END GENERATED cordis-surface -->
