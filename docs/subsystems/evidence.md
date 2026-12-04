# Evidence ledger

English | [中文](evidence.zh.md)

The evidence subsystem (`ctx.evidence`, provided by [`@moonweaveai/dsh-experimental-evidence`](../../packages/experimental/evidence/README.md)) records where each claim came from. A claim cites sources, a source records what was read and where, and a `result` claim also needs a run that holds the full reproducibility tuple. The [research engines Agent Note](../../.agents/notes/proposed/feature/2026-12-03-research-engines-evidence-and-domain-packs.md) records the decision behind the ledger.

<a id="records-and-storage-domain"></a>
## Records and storage domain

The `evidence` storage domain (version 1) holds four tables. All identifiers are string [brands](core.md#branded-ids).

| Table | Key | Record |
|---|---|---|
| `claims` | `ClaimId` | `ClaimRecord`: `text`, `kind` (`fact`, `number`, `citation`, `result`, `hypothesis`), `status` (`supported`, `contradicted`, `unverified`, `retracted`), optional `verifier`, `confidence` in `[0, 1]`, `createdBy` (`human`, `resident`, `session`, or `system` with an id), the producing `session` and `seq`, and `createdAt`. |
| `sources` | `SourceId` | `SourceRecord`: `kind` (`url`, `doi`, `arxiv`, `file`, `session-event`, `experiment-run`, `dataset`), `locator`, `contentHash`, `retrievedAt`, and the optional located passage fields `excerpt`, `page`, `section`, and `figure`. |
| `claim_sources` | `<claim id>\|<source id>\|<relation>` | `ClaimSourceRecord`: the link, its `relation` (`supports` or `contradicts`), and `linkedAt`. |
| `runs` | `RunId` | `RunRecord`: `commit`, `patchHash`, `imageDigest`, `lockfileHash`, `seed`, `command`, `datasetHash`, `metricsHash`, `startedAt`, and `endedAt`, each optional until recorded. |

## Content addressing

A `ClaimId` is the SHA-256 of the claim kind and trimmed text, and a `SourceId` is the SHA-256 of the source kind, normalized locator, `contentHash`, and located passage fields; `retrievedAt` is not part of it. Recording the same claim or source again returns the stored record, and a new claim call still adds its links. Different content or a different located passage yields a different id. Locators are normalized per kind before addressing: `url` becomes an absolute `http` or `https` URL without credentials, `doi` loses a `doi:` or `doi.org` prefix and is lowercased, and `arxiv` loses an `arXiv:` prefix. A `RunId` is minted when the run is recorded, because a run is an event and not content.

## Result claims and the run tuple

The reproducibility tuple is `commit`, `imageDigest`, `lockfileHash`, `seed`, `command`, `datasetHash`, `metricsHash`, `startedAt`, and `endedAt`; `patchHash` is optional. `recordRun` stores whatever is known and `updateRun` fills absent fields, so a run can complete as the experiment finishes. A `result` claim is created only when it cites a supporting `experiment-run` source whose run holds every tuple field. The check and the claim write share one transaction. Failures are `EvidenceError`s: `EVIDENCE_RUN_SOURCE_REQUIRED` when no supporting run source is cited, and `EVIDENCE_RUN_TUPLE_INCOMPLETE` with the missing field names in `missingFields` when the cited run lacks any.

<a id="exports"></a>
## Exports

One snapshot of the claims in scope, their links, the cited sources, and the runs those sources name feeds every export, sorted by id:

- **PROV-O JSON-LD.** Claims and sources are `prov:Entity`, runs are `prov:Activity`, creators are `prov:Agent`. Supporting links are `prov:wasDerivedFrom`, contradicting links are `ev:contradictedBy`, and run sources are `prov:wasGeneratedBy` their run. The context is inline.
- **RO-Crate 1.2.** The `ro-crate-metadata.json` document: descriptor, root dataset with name, description, `datePublished`, and license, claims as `CreativeWork` entities citing their supporting sources, runs as `CreateAction`, and `PropertyValue` entities for status, confidence, and tuple fields.
- **BibTeX and CSL JSON.** One `@misc` entry or CSL item per `doi`, `arxiv`, `url`, or `dataset` source. The title is the locator until a scholarly metadata source supplies one.

## Error codes

Ledger failures raise `EvidenceError` (subclass of `HarnessError`) with `EVIDENCE_INPUT_INVALID`, `EVIDENCE_CLAIM_NOT_FOUND`, `EVIDENCE_SOURCE_NOT_FOUND`, `EVIDENCE_RUN_NOT_FOUND`, `EVIDENCE_RUN_SOURCE_REQUIRED`, `EVIDENCE_RUN_TUPLE_INCOMPLETE`, `EVIDENCE_RUN_FIELD_SET`, or `EVIDENCE_CLOSED`. Messages name ids and fields and never carry locators or Host paths.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [ClaimFilter](evidence.md#records-and-storage-domain) · [ClaimId](evidence.md#records-and-storage-domain) · [ClaimInput](evidence.md#records-and-storage-domain) · [ClaimRecord](evidence.md#records-and-storage-domain) · [ClaimSourceRecord](evidence.md#records-and-storage-domain) · [ClaimStatus](evidence.md#records-and-storage-domain) · [CslItem](evidence.md#exports) · [ExportScope](evidence.md#exports) · [LinkRelation](evidence.md#records-and-storage-domain) · [ProvJsonLdDocument](evidence.md#exports) · [RoCrateDocument](evidence.md#exports) · [RoCrateOptions](evidence.md#exports) · [RunId](evidence.md#records-and-storage-domain) · [RunInput](evidence.md#records-and-storage-domain) · [RunRecord](workspace.md) · [SourceId](evidence.md#records-and-storage-domain) · [SourceInput](evidence.md#records-and-storage-domain) · [SourceRecord](evidence.md#records-and-storage-domain) · [StatusUpdate](evidence.md#records-and-storage-domain)

Source: [`packages/experimental/evidence/src/types.ts`](../../packages/experimental/evidence/src/types.ts)
<!-- END GENERATED cordis-surface -->
