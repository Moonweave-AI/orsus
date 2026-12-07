# Evidence ledger

English | [中文](evidence.zh.md)

The evidence subsystem (`ctx.evidence`, provided by [`@moonweaveai/cantilune-experimental-evidence`](../../packages/experimental/evidence/README.md)) records where each claim came from. A claim cites sources, a source records what was read and where, and a `result` claim also needs a run that holds the full reproducibility tuple. The [research engines Agent Note](../../.agents/notes/proposed/feature/2026-12-03-research-engines-evidence-and-domain-packs.md) records the decision behind the ledger.

<a id="records-and-storage-domain"></a>
## Records and storage domain

The `evidence` storage domain (version 1) holds five tables. All identifiers are string [brands](core.md#branded-ids).

| Table | Key | Record |
|---|---|---|
| `claims` | `ClaimId` | `ClaimRecord`: `text`, `kind` (`fact`, `number`, `citation`, `result`, `hypothesis`), `status` (`supported`, `contradicted`, `unverified`, `retracted`), optional `verifier`, `confidence` in `[0, 1]`, `createdBy` (`human`, `resident`, `session`, or `system` with an id), the producing `session` and `seq`, and `createdAt`. |
| `sources` | `SourceId` | `SourceRecord`: `kind` (`url`, `doi`, `arxiv`, `file`, `session-event`, `experiment-run`, `dataset`), `locator`, `contentHash`, `retrievedAt`, and the optional located passage fields `excerpt`, `page`, `section`, and `figure`. |
| `claim_sources` | `<claim id>\|<source id>\|<relation>` | `ClaimSourceRecord`: the link, its `relation` (`supports` or `contradicts`), `linkedAt`, and `linkedBy`, the principal that linked it. |
| `claim_status_changes` | `<claim id>\|<index>` | `StatusChangeRecord`: one entry per status, starting with `unverified` when the claim is created, with `previousStatus`, `verifier`, `confidence`, `changedBy`, `changedAt`, and an optional `note`. `statusHistory` returns them in order, so a verifier survives later changes. |
| `runs` | `RunId` | `EvidenceRunRecord`: `commit`, `patchHash`, `imageDigest`, `lockfileHash`, `seed`, `command`, `datasetHash`, `metricsHash`, `startedAt`, and `endedAt`, each optional until recorded. |

## Content addressing

A `ClaimId` is the SHA-256 of the claim kind and trimmed text, and a `SourceId` is the SHA-256 of the source kind, normalized locator, `contentHash`, and located passage fields; `retrievedAt` is not part of it. Recording the same claim or source again returns the stored record, and a new claim call still adds its links. Different content or a different located passage yields a different id. Locators are normalized per kind before addressing: `url` becomes an absolute `http` or `https` URL without credentials or credential-like query or fragment parameters (see `sensitiveParams`), `file` and path-like `dataset` locators must be workspace-relative or start with an `agentPathPrefixes` entry and are refused when they are Host paths or hold `..` segments, `doi` loses a `doi:` or `doi.org` prefix and is lowercased, and `arxiv` loses an `arXiv:` prefix. A `RunId` is minted when the run is recorded, because a run is an event and not content.

## Result claims and the run tuple

The reproducibility tuple is `commit`, `imageDigest`, `lockfileHash`, `seed`, `command`, `datasetHash`, `metricsHash`, `startedAt`, and `endedAt`; `patchHash` is optional. `recordRun` stores whatever is known and `updateRun` fills absent fields, so a run can complete as the experiment finishes. A `result` claim is created only when it cites a supporting `experiment-run` source, and every supporting run it cites, whether at creation, in a later `addClaim`, or through `linkSource`, must hold every tuple field. Each check shares the transaction that writes the claim or link; `contradicts` links are not restricted. Failures are `EvidenceError`s: `EVIDENCE_RUN_SOURCE_REQUIRED` when a new claim cites no supporting run source, and `EVIDENCE_RUN_TUPLE_INCOMPLETE` with the missing field names in `missingFields` when a cited run lacks any.

<a id="exports"></a>
## Exports

One snapshot of the claims in scope, their links, the cited sources, and the runs those sources name feeds every export, sorted by id:

- **PROV-O JSON-LD.** Claims and sources are `prov:Entity`, runs are `prov:Activity`, creators are `prov:Agent`. Supporting links are `prov:wasDerivedFrom`, contradicting links are `ev:contradictedBy`, and run sources are `prov:wasGeneratedBy` their run. The context is inline.
- **RO-Crate 1.2.** The `ro-crate-metadata.json` document: descriptor, root dataset with name, description, `datePublished`, and license, claims as `CreativeWork` entities citing their supporting sources, runs as `CreateAction`, creators as `Person` (humans) or `Thing`, and `PropertyValue` entities for status, confidence, and tuple fields. The export passes the REQUIRED severity of the `roc-validator` `ro-crate-1.2` profile and expands against the published 1.2 context; entity names carry locators and run commands as stored.
- **BibTeX and CSL JSON.** One `@misc` entry or CSL item per `doi`, `arxiv`, `url`, or `dataset` source. The title is the locator until a scholarly metadata source supplies one.

## Error codes

Ledger failures raise `EvidenceError` (subclass of `HarnessError`) with `EVIDENCE_INPUT_INVALID`, `EVIDENCE_CLAIM_NOT_FOUND`, `EVIDENCE_SOURCE_NOT_FOUND`, `EVIDENCE_RUN_NOT_FOUND`, `EVIDENCE_RUN_SOURCE_REQUIRED`, `EVIDENCE_RUN_TUPLE_INCOMPLETE`, `EVIDENCE_RUN_FIELD_SET`, `EVIDENCE_CLOSED`, `EVIDENCE_VERIFY_UNAVAILABLE`, `EVIDENCE_VERIFY_RETRACTED`, `EVIDENCE_VERIFY_COMMAND_REDACTED`, `EVIDENCE_VERIFY_RERUN_FAILED`, `EVIDENCE_TOOL_NO_AGENT`, or `EVIDENCE_TOOL_NO_SOURCE_EVENT`. Messages name fields and codes and never carry ids, locators, or Host paths; the error's `claimId`, `sourceId`, `runId`, and `missingFields` hold the ids.

<a id="verify-routine"></a>
## Verify routine

`verifyClaim` re-checks each source linked to a claim, up to the caller's limit, and records one status change. A `url` source is fetched again through `ctx.web` and a `file` source is read again through `ctx.fs`; the stored excerpt must still be present once whitespace is collapsed, or, for a source without an excerpt, the content hash must be unchanged. An `experiment-run` source is repeated through `ctx.evidenceRerunner` (`RunRerunner`) and its metrics hash is compared with the stored one. Other source kinds are reported as not re-checked. A source that cannot be retrieved is `unchecked` and decides nothing.

The verdict is `contradicted` when a `contradicts` source is confirmed or a rerun produces a different metrics hash, `unverified` when a `supports` source lost its excerpt, and `supported` when a `supports` source is confirmed. With no deciding check nothing is recorded. The change carries the verifier name `evidence_verify:` followed by the methods used, a confidence, the principal, and the time. A needed service that is not mounted raises `EVIDENCE_VERIFY_UNAVAILABLE` before anything is recorded, and the same code covers the rerunner: no package provides `ctx.evidenceRerunner` yet, because branch environments do not exist, so an `experiment-run` source fails closed. A retracted claim raises `EVIDENCE_VERIFY_RETRACTED`, and a run whose stored command was redacted raises `EVIDENCE_VERIFY_COMMAND_REDACTED`.

<a id="model-tools"></a>
## Model tools

`evidence_add`, `evidence_link`, `evidence_verify`, and `evidence_query` are defined in the [tool catalog](../tool-catalog.md#moonweaveaidsh-experimental-evidence). Each call acts for the resident that owns the calling Session when one exists, otherwise for the Session, and a claim added by a tool cites the logged `tool/call` event. `evidence_verify` with `retract` records the `retracted` status with the reason as the note; the claim, its sources, and its history stay. Run commands are stored with credential-like values (URL user information, `Bearer` and `Basic` credentials, published token formats, and `NAME=value` or `--name value` pairs whose name matches `sensitiveParams`) replaced by `[REDACTED]`, so exports and tool results never show them. Result sizes are bounded by `defaultQueryLimit`, `maxQueryLimit`, `queryTextChars`, `maxToolSources`, `maxVerifyBytes`, and `maxVerifyChars`, and a verification stops after `verifyTimeoutMs`.

<a id="showing-claims-with-present"></a>
## Showing claims with present

The evidence plugin provides `ctx.claimReports`, which the [`present`](../../packages/deliverables/tool-present/README.md) tool reads when a call lists `claims`. Each `PresentedClaim` carries the claim text, its status, and its sources with kind, locator, relation, and the page, section, or figure, so a delivered report shows the evidence behind it.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxclaimreports--claimreports"></a>

### `ctx.claimReports` — `ClaimReports`

Describes ledger claims for `present`; provided by the evidence ledger when it is mounted.

```ts cordis-catalog
/**
 * Describe claims for display with a delivery.
 * @param claimIds - ids of the claims the delivered files report.
 * @returns one entry per id, in order.
 * @throws Error when an id names no claim.
 */
describe(claimIds: readonly string[]): readonly PresentedClaim[]
```

Types: [PresentedClaim](evidence.md#showing-claims-with-present)

Source: [`packages/deliverables/tool-present/src/types.ts`](../../packages/deliverables/tool-present/src/types.ts)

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
recordRun(input: RunInput): Promise<EvidenceRunRecord>

/**
 * Fill tuple fields that a run does not hold yet.
 * @param id - run to extend.
 * @param input - fields to set; a field already holding a different value is refused.
 * @returns the stored run.
 * @throws EvidenceError `EVIDENCE_RUN_NOT_FOUND`, `EVIDENCE_RUN_FIELD_SET`, `EVIDENCE_INPUT_INVALID`, or `EVIDENCE_CLOSED`.
 */
updateRun(id: RunId, input: RunInput): Promise<EvidenceRunRecord>

/**
 * Record a claim with its sources, or return the stored claim with the same kind and text after adding the new links.
 * Everything commits in one transaction.
 * @param input - claim fields and cited sources.
 * @returns the stored claim.
 * @throws EvidenceError `EVIDENCE_RUN_SOURCE_REQUIRED` when a `result` claim cites no supporting run source,
 * `EVIDENCE_RUN_TUPLE_INCOMPLETE` when any cited supporting run of a `result` claim lacks tuple fields (also
 * when the claim is already stored), `EVIDENCE_SOURCE_NOT_FOUND`, `EVIDENCE_RUN_NOT_FOUND` when a stored
 * run source names a missing run, `EVIDENCE_INPUT_INVALID` (including a blank `verifier`, creator id, or
 * `session`), or `EVIDENCE_CLOSED`.
 */
addClaim(input: ClaimInput): Promise<ClaimRecord>

/**
 * Link a source to a claim; repeating a link changes nothing and keeps the first recorder. A `supports` link
 * from an incomplete `experiment-run` source to a `result` claim is refused.
 * @param input - claim, source, relation, and the principal recording the link.
 * @returns the stored link.
 * @throws EvidenceError `EVIDENCE_CLAIM_NOT_FOUND`, `EVIDENCE_SOURCE_NOT_FOUND`, `EVIDENCE_RUN_TUPLE_INCOMPLETE`
 * for an incomplete supporting run of a `result` claim, `EVIDENCE_RUN_NOT_FOUND` when the run row is missing,
 * `EVIDENCE_INPUT_INVALID` (including a blank actor id), or `EVIDENCE_CLOSED`.
 */
linkSource(input: LinkInput): Promise<ClaimSourceRecord>

/**
 * Change a claim's status, for example to `contradicted` or `retracted`, and append the change to the
 * claim's status history. Retraction is a status; the claim and its links stay.
 * @param claimId - claim to update.
 * @param status - new status.
 * @param update - principal, verifier, confidence, and note recorded with the change.
 * @returns the stored claim.
 * @throws EvidenceError `EVIDENCE_CLAIM_NOT_FOUND`, `EVIDENCE_INPUT_INVALID` (including a blank `verifier`
 * or actor id), or `EVIDENCE_CLOSED`.
 */
setStatus(claimId: ClaimId, status: ClaimStatus, update: StatusUpdate): Promise<ClaimRecord>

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
getRun(id: RunId): EvidenceRunRecord | undefined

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
 * List a claim's status changes, oldest first.
 * @param claimId - claim id.
 * @returns the status history; empty for an unknown claim.
 */
statusHistory(claimId: ClaimId): readonly StatusChangeRecord[]

/**
 * Export claims, sources, and runs as PROV-O JSON-LD.
 * @param scope - optional claim subset.
 * @returns a JSON-LD document that carries its own context.
 * @throws EvidenceError `EVIDENCE_CLAIM_NOT_FOUND` when a scoped claim is absent, `EVIDENCE_SOURCE_NOT_FOUND`
 * or `EVIDENCE_RUN_NOT_FOUND` when a stored link or run source names a missing row, or `EVIDENCE_CLOSED`.
 */
exportProvJsonLd(scope?: ExportScope): ProvJsonLdDocument

/**
 * Export claims, sources, and runs as an RO-Crate 1.2 metadata document.
 * @param options - crate name, description, license, and optional claim subset.
 * @returns the `ro-crate-metadata.json` content, dated by the service clock.
 * @throws EvidenceError `EVIDENCE_CLAIM_NOT_FOUND`, `EVIDENCE_INPUT_INVALID`, `EVIDENCE_SOURCE_NOT_FOUND`
 * or `EVIDENCE_RUN_NOT_FOUND` when a stored row is missing, or `EVIDENCE_CLOSED`.
 */
exportRoCrate(options: RoCrateOptions): RoCrateDocument

/**
 * Export bibliographic sources (`doi`, `arxiv`, `url`, `dataset`) as BibTeX.
 * @param scope - optional claim subset.
 * @returns BibTeX text, one entry per source, in source id order.
 * @throws EvidenceError `EVIDENCE_CLAIM_NOT_FOUND` when a scoped claim is absent, `EVIDENCE_SOURCE_NOT_FOUND`
 * when a stored link names a missing source, or `EVIDENCE_CLOSED`.
 */
exportBibTeX(scope?: ExportScope): string

/**
 * Export bibliographic sources as CSL JSON items.
 * @param scope - optional claim subset.
 * @returns CSL JSON items, one per source, in source id order.
 * @throws EvidenceError `EVIDENCE_CLAIM_NOT_FOUND` when a scoped claim is absent, `EVIDENCE_SOURCE_NOT_FOUND`
 * when a stored link names a missing source, or `EVIDENCE_CLOSED`.
 */
exportCslJson(scope?: ExportScope): readonly CslItem[]
```

Types: [ClaimFilter](evidence.md#records-and-storage-domain) · [ClaimId](evidence.md#records-and-storage-domain) · [ClaimInput](evidence.md#records-and-storage-domain) · [ClaimRecord](evidence.md#records-and-storage-domain) · [ClaimSourceRecord](evidence.md#records-and-storage-domain) · [ClaimStatus](evidence.md#records-and-storage-domain) · [CslItem](evidence.md#exports) · [EvidenceRunRecord](evidence.md#records-and-storage-domain) · [ExportScope](evidence.md#exports) · [LinkInput](evidence.md#records-and-storage-domain) · [ProvJsonLdDocument](evidence.md#exports) · [RoCrateDocument](evidence.md#exports) · [RoCrateOptions](evidence.md#exports) · [RunId](evidence.md#records-and-storage-domain) · [RunInput](evidence.md#records-and-storage-domain) · [SourceId](evidence.md#records-and-storage-domain) · [SourceInput](evidence.md#records-and-storage-domain) · [SourceRecord](evidence.md#records-and-storage-domain) · [StatusChangeRecord](evidence.md#records-and-storage-domain) · [StatusUpdate](evidence.md#records-and-storage-domain)

Source: [`packages/experimental/evidence/src/types.ts`](../../packages/experimental/evidence/src/types.ts)

<a id="ctxevidencecomparator--excerptcomparator"></a>

### `ctx.evidenceComparator` — `ExcerptComparator`

Judges whether a verified excerpt supports, contradicts, or is inconclusive with respect to a claim. Provided as `ctx.evidenceComparator`; when absent from VerifyReaders, assessExcerptSupport provides a deterministic check.

```ts cordis-catalog
/**
 * Assess whether the cited excerpt supports, contradicts, or is inconclusive for the claim text.
 * @param input - claim text, stored excerpt, link relation, and retrieved source text.
 * @param signal - aborts comparison.
 * @returns the excerpt stance relative to the claim.
 */
compare(input: ExcerptComparisonInput, signal: AbortSignal): Promise<ExcerptStance> | ExcerptStance
```

Source: [`packages/experimental/evidence/src/verify-routine.ts`](../../packages/experimental/evidence/src/verify-routine.ts)

<a id="ctxevidencererunner--runrerunner"></a>

### `ctx.evidenceRerunner` — `RunRerunner`

Re-executes a recorded run in a branch environment. Provided by `ctx.evidenceRerunner` or derived from `ctx.environments`; `evidence_verify` fails closed with `EVIDENCE_VERIFY_UNAVAILABLE` while neither is mounted.

```ts cordis-catalog
/**
 * Run the command of a complete run in a fresh branch of its environment and hash the metrics it produces.
 * @param run - complete run to repeat; its `command` holds no redacted values.
 * @param signal - aborts the rerun and releases the branch environment.
 * @returns the metrics hash of the rerun.
 * @throws Error when the branch cannot be created or the command cannot run; the verdict is then unknown.
 */
rerun(run: Run, signal: AbortSignal): Promise<RerunOutcome>
```

Types: [RerunOutcome](evidence.md#verify-routine) · [Run](evidence.md#verify-routine)

Source: [`packages/experimental/evidence/src/verify-routine.ts`](../../packages/experimental/evidence/src/verify-routine.ts)
<!-- END GENERATED cordis-surface -->
