# 证据账本

[English](evidence.md) | 中文

证据子系统（`ctx.evidence`，由 [`@moonweaveai/dsh-experimental-evidence`](../../packages/experimental/evidence/README.zh.md) 提供）记录每条主张的来历。主张引用来源，来源记录读了什么、在哪里读到，`result` 主张还需要一个持有完整可复现元组的运行。账本背后的决策记录在[研究引擎 Agent Note](../../.agents/notes/proposed/feature/2026-12-03-research-engines-evidence-and-domain-packs.zh.md)中。

<a id="records-and-storage-domain"></a>
## 记录与存储域

`evidence` 存储域（版本 1）包含四张表。所有标识符都是字符串[品牌类型](core.zh.md#branded-ids)。

| 表 | 键 | 记录 |
|---|---|---|
| `claims` | `ClaimId` | `ClaimRecord`：`text`、`kind`（`fact`、`number`、`citation`、`result`、`hypothesis`）、`status`（`supported`、`contradicted`、`unverified`、`retracted`）、可选的 `verifier`、取值 `[0, 1]` 的 `confidence`、`createdBy`（`human`、`resident`、`session` 或 `system` 加 id）、产生它的 `session` 与 `seq`，以及 `createdAt`。 |
| `sources` | `SourceId` | `SourceRecord`：`kind`（`url`、`doi`、`arxiv`、`file`、`session-event`、`experiment-run`、`dataset`）、`locator`、`contentHash`、`retrievedAt`，以及可选的定位段落字段 `excerpt`、`page`、`section` 与 `figure`。 |
| `claim_sources` | `<claim id>\|<source id>\|<relation>` | `ClaimSourceRecord`：关联本身、其 `relation`（`supports` 或 `contradicts`）与 `linkedAt`。 |
| `runs` | `RunId` | `RunRecord`：`commit`、`patchHash`、`imageDigest`、`lockfileHash`、`seed`、`command`、`datasetHash`、`metricsHash`、`startedAt` 与 `endedAt`，记录前均可缺失。 |

## 内容寻址

`ClaimId` 是主张类型与去除首尾空白后文本的 SHA-256，`SourceId` 是来源类型、规范化定位符、`contentHash` 与定位段落字段的 SHA-256；`retrievedAt` 不参与计算。再次记录相同的主张或来源会返回已存储的记录，新的主张调用仍会添加其关联。内容不同或定位段落不同则得到不同的 id。定位符在寻址前按类型规范化：`url` 变为不含凭据的绝对 `http` 或 `https` URL，`doi` 去掉 `doi:` 或 `doi.org` 前缀并转为小写，`arxiv` 去掉 `arXiv:` 前缀。`RunId` 在记录运行时生成，因为运行是一次事件而不是内容。

## 结果主张与运行元组

可复现元组为 `commit`、`imageDigest`、`lockfileHash`、`seed`、`command`、`datasetHash`、`metricsHash`、`startedAt` 与 `endedAt`；`patchHash` 可选。`recordRun` 存储已知内容，`updateRun` 填充缺失字段，因此运行可以随实验结束而补全。只有当 `result` 主张引用了一个支持它的 `experiment-run` 来源，且该运行持有全部元组字段时，主张才会被创建。检查与主张写入共享同一个事务。失败以 `EvidenceError` 表示：未引用支持性运行来源时为 `EVIDENCE_RUN_SOURCE_REQUIRED`，所引用的运行缺少字段时为 `EVIDENCE_RUN_TUPLE_INCOMPLETE`，缺失字段名在 `missingFields` 中。

<a id="exports"></a>
## 导出

每次导出都由同一份快照提供数据，内容包括范围内的主张、它们的关联、被引用的来源以及这些来源指向的运行，均按 id 排序：

- **PROV-O JSON-LD。** 主张与来源是 `prov:Entity`，运行是 `prov:Activity`，创建者是 `prov:Agent`。支持关联为 `prov:wasDerivedFrom`，反驳关联为 `ev:contradictedBy`，运行来源由其运行 `prov:wasGeneratedBy`。上下文内联。
- **RO-Crate 1.2。** `ro-crate-metadata.json` 文档：描述符、带名称、描述、`datePublished` 与许可的根数据集、引用其支持来源的 `CreativeWork` 主张实体、作为 `CreateAction` 的运行，以及承载状态、置信度与元组字段的 `PropertyValue` 实体。
- **BibTeX 与 CSL JSON。** 每个 `doi`、`arxiv`、`url` 或 `dataset` 来源对应一条 `@misc` 条目或 CSL 项。在学术元数据来源提供标题之前，标题为定位符。

## 错误码

账本失败会抛出 `EvidenceError`（`HarnessError` 的子类），错误码为 `EVIDENCE_INPUT_INVALID`、`EVIDENCE_CLAIM_NOT_FOUND`、`EVIDENCE_SOURCE_NOT_FOUND`、`EVIDENCE_RUN_NOT_FOUND`、`EVIDENCE_RUN_SOURCE_REQUIRED`、`EVIDENCE_RUN_TUPLE_INCOMPLETE`、`EVIDENCE_RUN_FIELD_SET` 或 `EVIDENCE_CLOSED`。消息只包含 id 与字段名，不含定位符或宿主机路径。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxevidence--evidenceservice"></a>

### `ctx.evidence` — `EvidenceService`

The `ctx.evidence` claim ledger.

```ts cordis-catalog
/**
 * Record a source, or return the stored one with the same content address.
 * @param input - source fields.
 * @returns the stored source.
 * @throws EvidenceError `EVIDENCE_INPUT_INVALID` for malformed fields, `EVIDENCE_RUN_NOT_FOUND` when an
 * `experiment-run` locator names no run, or `EVIDENCE_CLOSED`.
 */
addSource(input: SourceInput): Promise<SourceRecord>

/**
 * Record a run with the tuple fields known so far.
 * @param input - tuple fields; any may be absent.
 * @returns the stored run with its minted id.
 * @throws EvidenceError `EVIDENCE_INPUT_INVALID` or `EVIDENCE_CLOSED`.
 */
recordRun(input: RunInput): Promise<RunRecord>

/**
 * Fill tuple fields that a run does not hold yet.
 * @param id - run to extend.
 * @param input - fields to set; a field already holding a different value is refused.
 * @returns the stored run.
 * @throws EvidenceError `EVIDENCE_RUN_NOT_FOUND`, `EVIDENCE_RUN_FIELD_SET`, `EVIDENCE_INPUT_INVALID`, or `EVIDENCE_CLOSED`.
 */
updateRun(id: RunId, input: RunInput): Promise<RunRecord>

/**
 * Record a claim with its sources, or return the stored claim with the same kind and text after adding the new links.
 * Everything commits in one transaction.
 * @param input - claim fields and cited sources.
 * @returns the stored claim.
 * @throws EvidenceError `EVIDENCE_RUN_SOURCE_REQUIRED` when a `result` claim cites no supporting run source,
 * `EVIDENCE_RUN_TUPLE_INCOMPLETE` when each cited run lacks tuple fields, `EVIDENCE_SOURCE_NOT_FOUND`,
 * `EVIDENCE_INPUT_INVALID`, or `EVIDENCE_CLOSED`.
 */
addClaim(input: ClaimInput): Promise<ClaimRecord>

/**
 * Link a source to a claim; repeating a link changes nothing.
 * @param claimId - claim to extend.
 * @param sourceId - source to cite.
 * @param relation - defaults to `supports`.
 * @returns the stored link.
 * @throws EvidenceError `EVIDENCE_CLAIM_NOT_FOUND`, `EVIDENCE_SOURCE_NOT_FOUND`, or `EVIDENCE_CLOSED`.
 */
linkSource(claimId: ClaimId, sourceId: SourceId, relation?: LinkRelation): Promise<ClaimSourceRecord>

/**
 * Change a claim's status, for example to `contradicted` or `retracted`.
 * @param claimId - claim to update.
 * @param status - new status.
 * @param update - verifier and confidence recorded with the change.
 * @returns the stored claim.
 * @throws EvidenceError `EVIDENCE_CLAIM_NOT_FOUND`, `EVIDENCE_INPUT_INVALID`, or `EVIDENCE_CLOSED`.
 */
setStatus(claimId: ClaimId, status: ClaimStatus, update?: StatusUpdate): Promise<ClaimRecord>

/**
 * Read one claim.
 * @param id - claim id.
 * @returns the claim, or `undefined` when absent.
 */
getClaim(id: ClaimId): ClaimRecord | undefined

/**
 * Read one source.
 * @param id - source id.
 * @returns the source, or `undefined` when absent.
 */
getSource(id: SourceId): SourceRecord | undefined

/**
 * Read one run.
 * @param id - run id.
 * @returns the run, or `undefined` when absent.
 */
getRun(id: RunId): RunRecord | undefined

/**
 * List claims in creation order.
 * @param filter - optional kind, status, and Session filter.
 * @returns matching claims.
 */
listClaims(filter?: ClaimFilter): readonly ClaimRecord[]

/**
 * List the links of one claim.
 * @param claimId - claim id.
 * @returns the claim's links in recording order.
 */
linksOf(claimId: ClaimId): readonly ClaimSourceRecord[]

/**
 * Export claims, sources, and runs as PROV-O JSON-LD.
 * @param scope - optional claim subset.
 * @returns a JSON-LD document that carries its own context.
 * @throws EvidenceError `EVIDENCE_CLAIM_NOT_FOUND` when a scoped claim is absent.
 */
exportProvJsonLd(scope?: ExportScope): ProvJsonLdDocument

/**
 * Export claims, sources, and runs as an RO-Crate 1.2 metadata document.
 * @param options - crate name, description, license, and optional claim subset.
 * @returns the `ro-crate-metadata.json` content, dated by the service clock.
 * @throws EvidenceError `EVIDENCE_CLAIM_NOT_FOUND` or `EVIDENCE_INPUT_INVALID`.
 */
exportRoCrate(options: RoCrateOptions): RoCrateDocument

/**
 * Export bibliographic sources (`doi`, `arxiv`, `url`, `dataset`) as BibTeX.
 * @param scope - optional claim subset.
 * @returns BibTeX text, one entry per source, in source id order.
 * @throws EvidenceError `EVIDENCE_CLAIM_NOT_FOUND` when a scoped claim is absent.
 */
exportBibTeX(scope?: ExportScope): string

/**
 * Export bibliographic sources as CSL JSON items.
 * @param scope - optional claim subset.
 * @returns CSL JSON items, one per source, in source id order.
 * @throws EvidenceError `EVIDENCE_CLAIM_NOT_FOUND` when a scoped claim is absent.
 */
exportCslJson(scope?: ExportScope): readonly CslItem[]
```

Types: [ClaimFilter](evidence.zh.md#records-and-storage-domain) · [ClaimId](evidence.zh.md#records-and-storage-domain) · [ClaimInput](evidence.zh.md#records-and-storage-domain) · [ClaimRecord](evidence.zh.md#records-and-storage-domain) · [ClaimSourceRecord](evidence.zh.md#records-and-storage-domain) · [ClaimStatus](evidence.zh.md#records-and-storage-domain) · [CslItem](evidence.zh.md#exports) · [ExportScope](evidence.zh.md#exports) · [LinkRelation](evidence.zh.md#records-and-storage-domain) · [ProvJsonLdDocument](evidence.zh.md#exports) · [RoCrateDocument](evidence.zh.md#exports) · [RoCrateOptions](evidence.zh.md#exports) · [RunId](evidence.zh.md#records-and-storage-domain) · [RunInput](evidence.zh.md#records-and-storage-domain) · [RunRecord](workspace.zh.md) · [SourceId](evidence.zh.md#records-and-storage-domain) · [SourceInput](evidence.zh.md#records-and-storage-domain) · [SourceRecord](evidence.zh.md#records-and-storage-domain) · [StatusUpdate](evidence.zh.md#records-and-storage-domain)

Source: [`packages/experimental/evidence/src/types.ts`](../../packages/experimental/evidence/src/types.ts)
<!-- END GENERATED cordis-surface -->
