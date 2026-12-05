# 能力

[English](capabilities.md) | 中文

能力目录（`ctx.capabilities`，由 [`@moonweaveai/dsh-experimental-capability-catalog`](../../packages/experimental/capability-catalog/README.zh.md) 提供）索引智能体可以安装或启用的内容。包 README 记录配置与限制；本页记录条目字段、来源约定、报告与失败代码。

## 条目

| 字段 | 含义 |
|---|---|
| `id` | `CapabilityEntryId`，`<kind>:<name>@<version>`。 |
| `kind` | `plugin`、`mcp-server`、`skill`、`environment-image` 或 `pack`。 |
| `name`、`description`、`publisher`、`version` | 来源所述的身份与文本；来源未给出时 `description` 为空。 |
| `digest` | `sha256:<hex>` 或 `git:<commit>`；来源没有固定内容时为 `undefined`。 |
| `permissions` | 标签：`effect:read`、`effect:write`、`secrets`、`data:<destination>`、`tool:<pattern>`、`transport:<type>`、`runs-in-environment`、`unverified`（已声明但未通过签名验证）、`undeclared`。 |
| `network`、`credentials` | 声明的主机名与凭据名称，从不包含值。 |
| `costNotes` | 来源声明的费用说明；没有则为空。 |
| `evaluator` | 领域包最近一次 bench 评测结论：`suite`、`runId`、`packVersion`、`passed`、`passRate`、`failures`。 |

## 来源

来源是 `{ name, read(signal) }`。`registerSource(source)` 返回其撤销函数，名称重复时抛出 `CAPABILITY_SOURCE_DUPLICATE`，并为一批注册排队一次后台刷新。`read` 返回 `{ entries, rejected }`，每个被拒绝项带 `item` 与 `reason`；来源整体无法读取时，以带来源失败代码的 `CapabilityError` 拒绝。信号在来源超时与释放时触发。

| 来源名 | 读取内容 | 失败代码 |
|---|---|---|
| `plugin-market` | `ctx.pluginMarket` 的每个索引，每个插件的默认版本 | 全部已配置索引都失败时为 `UNREACHABLE`；单个失败的索引记为一个被拒绝项 |
| `mcp-registry` | `/v0/servers?version=latest` 各页，仅白名单内名称 | `UNREACHABLE`（网络或非 2xx）、`INVALID`（不是 JSON、不是服务器列表、超出大小限制）、`INCOMPLETE`（达到页数上限） |
| `skills` | `ctx.skills.snapshot()` | 发现未完成时为 `INCOMPLETE` |
| `environment-images` | `ctx.environmentImages.list()` | 无 |
| `packs` | 每个已配置目录的 `package.json` 与 `eval/manifest.json`，以及 bench 评测结论 | 无；无效目录记为一个被拒绝项 |

## 快照与报告

`snapshot()` 返回 `generation`、`builtAt`、按 id 排序的 `entries`，以及按注册顺序排列的每个来源一份 `SourceReport`：`status`（`ok`、`failed`、`pending`）、`entries`、`rejected`、`failure`（`code` 与中英文 `message`）、`stale`（条目来自早于最近一次尝试的读取）以及 `readAt`。两个来源产生同一个 id 时，先注册的来源保留它，后者的报告列出一个被拒绝的重复项。读取失败时，该来源上一次成功的条目留在快照中。

## 刷新

`refresh()` 并行读取所有来源；运行期间的调用返回同一个 promise，运行期间注册的来源由该运行内的后续一轮读取。快照整体替换，因此读取方看到的要么是旧索引，要么是新索引。超过 `sourceTimeoutSeconds` 的来源读取被中止，并报告为 `CAPABILITY_SOURCE_TIMEOUT`。插件拥有一个间隔定时器；释放时清除它、中止未完成的读取、等待运行结束，并让之后的调用以 `CAPABILITY_CLOSED` 拒绝。

## 排序

`find({ text, kind, limit })` 把每个条目的得分计为 `ranking.relevance` × 相关度 + `ranking.evaluator` × 评测结论 + `ranking.trust` × 发布者信任等级的权重。查询词元作为名称中的一个词得 1，位于名称内部得 0.8，位于描述或费用说明得 0.5，位于发布者名得 0.4；相关度是各不同词元的平均值，一个词元都未命中的条目被丢弃。评测结论对通过的运行取通过率，对失败的运行取其与 1 之差的负数，没有运行则为 0。得分四舍五入到九位小数；得分相同按 id 升序。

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
<!-- END GENERATED cordis-surface -->
