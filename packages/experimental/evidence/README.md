---
description: "Claim ledger with content-addressed claims and sources, run reproducibility tuples that gate result claims, and PROV-O, RO-Crate 1.2, BibTeX, and CSL JSON exports."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-evidence

English | [中文](README.zh.md)

## Summary

Records where every claim came from. Claims and sources are content-addressed, so recording the same content twice stores it once. A `result` claim is refused unless it cites an `experiment-run` source whose run holds the full reproducibility tuple. The ledger exports PROV-O JSON-LD, an RO-Crate 1.2 metadata document, BibTeX, and CSL JSON from one stored state. Four model tools, `evidence_add`, `evidence_link`, `evidence_verify`, and `evidence_query`, let an agent record claims, link sources, check them again, and withdraw them. Choose it when agents report numbers, citations, or experiment results that a reader must be able to trace and reproduce.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Choose this package when claims need a durable record of their sources: a literature claim with its page and figure, a measured number with its data, or a result with the run that produced it. Mount `@moonweaveai/orsus-storage-domain` before loading the plugin. When `ctx.tools` is mounted, the plugin also registers the four evidence tools described under [Model tools and verification](#model-tools-and-verification).

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-evidence'
  config:
    maxClaimTextChars: 2000
    maxExcerptChars: 4000
    maxLocatorChars: 2048
    maxFieldChars: 2000
    agentPathPrefixes: ['/workspace']
```

| Field | Default | Meaning |
|---|---|---|
| `maxClaimTextChars` | `2000` | Longest accepted claim text, in UTF-16 code units. |
| `maxExcerptChars` | `4000` | Longest accepted source excerpt, in UTF-16 code units. |
| `maxLocatorChars` | `2048` | Longest accepted source locator, in UTF-16 code units. |
| `maxFieldChars` | `2000` | Longest accepted `section`, `figure`, `seed`, or `command` text, in UTF-16 code units. |
| `agentPathPrefixes` | `['/workspace']` | Absolute POSIX path prefixes that a `file` or `dataset` locator may start with because they name paths inside an agent environment. Any other absolute path is refused as a Host path. |
| `sensitiveParams` | `access_token`, `api_key`, `apikey`, `auth`, `authorization`, `client_secret`, `id_token`, `key`, `passwd`, `password`, `refresh_token`, `secret`, `sig`, `signature`, `token`, `x-amz-credential`, `x-amz-security-token`, `x-amz-signature` | URL query and fragment parameter names, compared case-insensitively, whose presence refuses a locator. The same names mark `NAME=value` assignments and `--name value` arguments of a run command, whose values are replaced with `[REDACTED]`. |
| `defaultQueryLimit` | `20` | Claims `evidence_query` lists when the call omits `limit`. |
| `maxQueryLimit` | `50` | Most claims one `evidence_query` may list. It must not be below `defaultQueryLimit`. |
| `queryTextChars` | `300` | Characters of claim text `evidence_query` shows per listed claim. |
| `maxToolSources` | `8` | Most sources one `evidence_add` may cite and one `evidence_verify` may check. |
| `verifyTimeoutMs` | `600000` | Cooperative time budget of one `evidence_verify`, in milliseconds. |
| `maxVerifyBytes` | `4000000` | Largest file `evidence_verify` reads, in bytes. |
| `maxVerifyChars` | `400000` | Most characters `evidence_verify` converts from one fetched page. |

The [configuration catalog](../../../docs/config-catalog.md#moonweaveaiorsus-experimental-evidence) lists every accepted field. A non-positive or fractional limit, a `defaultQueryLimit` above `maxQueryLimit`, an `agentPathPrefixes` entry that is not an absolute path or holds a `..` segment, and an unknown key fail at load before `ctx.evidence` mounts.

### Recording a result and exporting it

```ts
import type { Context } from '@moonweaveai/cordis'
import { SessionId } from '@moonweaveai/orsus-session'
import { EvidenceActorId, hashContent } from '@moonweaveai/orsus-experimental-evidence'
import type {} from '@moonweaveai/orsus-experimental-evidence'

declare const ctx: Context

const run = await ctx.evidence.recordRun({ command: 'python train.py --seed 7', seed: '7' })
await ctx.evidence.updateRun(run.id, {
  commit: 'a'.repeat(40),
  imageDigest: `sha256:${'b'.repeat(64)}`,
  lockfileHash: hashContent('uv.lock'),
  datasetHash: hashContent('dataset'),
  metricsHash: hashContent('metrics.json'),
  startedAt: 1_700_000_000_000,
  endedAt: 1_700_000_060_000,
})
const runSource = await ctx.evidence.addSource({ kind: 'experiment-run', locator: run.id, contentHash: hashContent('metrics.json') })
const claim = await ctx.evidence.addClaim({
  text: 'Accuracy is 90.8 on the held-out set.',
  kind: 'result',
  confidence: 0.95,
  createdBy: { kind: 'resident', id: EvidenceActorId('researcher-1') },
  session: SessionId('session-1'),
  seq: 12,
  sources: [{ sourceId: runSource.id }],
})

const prov = ctx.evidence.exportProvJsonLd({ claimIds: [claim.id] })
const crate = ctx.evidence.exportRoCrate({
  name: 'Held-out accuracy',
  description: 'The run behind one reported number.',
  license: { id: 'https://creativecommons.org/licenses/by/4.0/', name: 'CC BY 4.0' },
})
```

`addClaim` and `linkSource` fail with `EVIDENCE_RUN_TUPLE_INCOMPLETE` while a supporting run lacks any tuple field, and the error lists them in `missingFields`. `linkSource` takes `{ claimId, sourceId, actor }` and records `actor` as the link's `linkedBy`; `setStatus(claimId, status, { actor, verifier?, confidence?, note? })` appends one entry to `statusHistory(claimId)`.

<a id="model-tools-and-verification"></a>
### Model tools and verification

| Tool | Effect |
|---|---|
| `evidence_add` | Records a claim with up to `maxToolSources` sources. A `file` or `url` source carries the verbatim excerpt that `evidence_verify` later checks. An `experiment-run` source names a recorded run or describes one with `run`. |
| `evidence_link` | Links a stored or new source to a claim as `supports` or `contradicts`. |
| `evidence_verify` | Checks a claim against its sources and records the verdict, or with `retract` and `reason` withdraws the claim. |
| `evidence_query` | Lists claims by text, kind, status, or Session, or returns one claim with its sources, runs, and status history. |

Every tool acts for a principal: the resident that owns the calling Session when `ctx.residentMemory` is mounted, otherwise the Session itself. The principal is stored as the claim's creator, each link's `linkedBy`, and each status change's `changedBy`. A claim made by a tool cites the logged `tool/call` event that produced it.

`evidence_verify` fetches again every linked `url` source through `ctx.web` and every `file` source through `ctx.fs` and the Session working directory, and checks that the stored excerpt is still present, ignoring whitespace differences; a source with only a content hash is compared by hash. It reruns an `experiment-run` source through `ctx.evidenceRerunner` and compares the rerun's metrics hash with the stored one. The verdict follows from the checks. A confirmed `contradicts` source or a rerun with a different metrics hash marks the claim `contradicted`. Otherwise a `supports` source whose excerpt is gone marks it `unverified`, and a confirmed `supports` source marks it `supported`. Sources that could not be retrieved are reported as `unchecked` and decide nothing; when nothing decides, no status change is recorded. Each recorded change stores the verifier (`evidence_verify:` and the methods used), the confidence, the principal, the time, and the previous status. Nothing is deleted: a contradicted or retracted claim keeps its sources and history, and a retracted claim is not verified again.

When a service a source needs is not mounted, the call fails with `EVIDENCE_VERIFY_UNAVAILABLE` and the `service` field names `web`, `fs`, or `evidenceRerunner`. No package in this repository provides `ctx.evidenceRerunner` yet, because branch environments are not available, so an `experiment-run` source cannot be checked until a provider supplies one. A run whose stored command was redacted fails with `EVIDENCE_VERIFY_COMMAND_REDACTED` instead of repeating a different command.

**Command redaction.** The ledger stores a run `command` with credential-like values replaced by `[REDACTED]`, so exports, queries, and tool results never carry them. It replaces URL user information, `Bearer` and `Basic` credentials, published token formats (`sk-`, `ghp_`, `github_pat_`, `xox`, `AKIA` prefixes), `NAME=value` assignments, and `--name value` arguments whose name matches `sensitiveParams`. Pass secrets to a run through the environment, not its command line, because a redacted command cannot be rerun. A located `excerpt` is not redacted; it is the text a reader checks, so the agent must not copy a secret into it.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

**Content addressing.** A claim id is the SHA-256 of `(kind, trimmed text)` and a source id is the SHA-256 of `(kind, normalized locator, contentHash, excerpt, page, section, figure)`; `retrievedAt` is not part of it. `addClaim` and `addSource` return the stored record when the address exists, and `addClaim` still adds the new links. A claim's status, confidence, creator, and producing event never change the id. `url` locators become absolute `http` or `https` URLs without credentials or credential-like query or fragment parameters, `doi` locators lose a `doi:` or `doi.org` prefix and are lowercased, and `arxiv` locators lose an `arXiv:` prefix. `file` locators and path-like `dataset` locators are workspace-relative or start with an `agentPathPrefixes` entry; they use `/` separators and are refused when they are Host paths (`/Users/...`, `C:\...`, `~`, `file:`) or hold `..` segments. A `dataset` locator written as a URI keeps its form, minus credentials.

**Runs and the tuple rule.** A run is an event, so its id is minted when `recordRun` stores it. Its fields arrive as the experiment progresses: `updateRun` fills absent fields, repeats equal values, and refuses a different value with `EVIDENCE_RUN_FIELD_SET`. The tuple is `commit`, `imageDigest`, `lockfileHash`, `seed`, `command`, `datasetHash`, `metricsHash`, `startedAt`, and `endedAt`; `patchHash` is optional. Every `supports` link from an `experiment-run` source to a `result` claim is checked in the transaction that writes it, by `addClaim` (new or stored claim) and by `linkSource`. A new `result` claim also needs at least one such link and otherwise fails with `EVIDENCE_RUN_SOURCE_REQUIRED`. An incomplete cited run fails with `EVIDENCE_RUN_TUPLE_INCOMPLETE` and that run's `missingFields`; `contradicts` links are not restricted. A run is never deleted and its fields are only filled, so a complete run stays complete.

**Storage and durability.** The `evidence` storage domain (version 1) holds the tables `claims`, `sources`, `claim_sources` (key `<claim id>|<source id>|<relation>`), `claim_status_changes` (key `<claim id>|<index>`), and `runs`. A link row stores `linkedBy`. `addClaim` writes the first history entry with status `unverified`, and `setStatus` writes the claim update and the next history entry in one transaction. Multi-record writes use one atomic domain transaction. Disposal refuses later calls with `EVIDENCE_CLOSED` and closes the domain last. Every record is parsed with its table's durable schema before it is written, so a blank `verifier`, creator id, or `session` fails the call with `EVIDENCE_INPUT_INVALID` instead of making the domain unreadable at the next load. A stored source or link whose run or source row is missing fails the operation that reads it with `EVIDENCE_RUN_NOT_FOUND` or `EVIDENCE_SOURCE_NOT_FOUND`.

**Exports.** Every export reads one snapshot of the claims in scope (all, or `claimIds`), their links, the cited sources, and the runs those sources name, each sorted by id, so equal ledgers export equal documents.

| Export | Result |
|---|---|
| `exportProvJsonLd` | PROV-O in JSON-LD with an inline context: claims and sources are entities, runs are activities, creators are agents. A supporting link is `wasDerivedFrom` and a contradicting link is `ev:contradictedBy`. The context names no remote document. |
| `exportRoCrate` | `ro-crate-metadata.json` for RO-Crate 1.2: descriptor, root dataset (name, description, `datePublished`, license), claims as `CreativeWork` entities that cite their supporting sources, runs as `CreateAction`, creators as `Person` (humans) or `Thing`, and `PropertyValue` entities for status, confidence, and tuple fields. Entity names carry locators and run commands as stored. |
| `exportBibTeX`, `exportCslJson` | One `@misc` entry or CSL item per `doi`, `arxiv`, `url`, or `dataset` source, keyed by the source id prefix. The title falls back to the locator because the ledger stores no bibliographic metadata. |

| Source | Role |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.evidence`: records, tuple rule, links, status, snapshots |
| [`src/ids.ts`](src/ids.ts) | Branded ids, content addresses, kind vocabularies |
| [`src/locator.ts`](src/locator.ts) | Locator syntax per source kind |
| [`src/run-tuple.ts`](src/run-tuple.ts) | Missing-field check of a run |
| [`src/prov.ts`](src/prov.ts), [`src/ro-crate.ts`](src/ro-crate.ts), [`src/bibliography.ts`](src/bibliography.ts) | The export projections |
| [`src/schema.ts`](src/schema.ts) | Durable schemas and the `evidence` domain |
| [`src/verify-routine.ts`](src/verify-routine.ts), [`src/redact.ts`](src/redact.ts) | Source checks and verdict, command redaction |
| [`src/tools.ts`](src/tools.ts), [`src/tool-plugin.ts`](src/tool-plugin.ts), [`src/presentation.ts`](src/presentation.ts) | The four tools, their registration and actor, and their UI presentation |
| [`src/claim-reports.ts`](src/claim-reports.ts) | `ctx.claimReports` for the `present` tool |
| [`src/read-only-http.ts`](src/read-only-http.ts) | `ReadOnlyHttpClient`, the read-only HTTP client with size limits, rate limits, and retries that the finance and science connectors share |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Evidence subsystem](../../../docs/subsystems/evidence.md): record types, the tuple rule, the exports, the verify routine, and the generated `ctx.evidence` Cordis API reference.
- [Tool package present](../../deliverables/tool-present/README.md): shows claims with a delivered report.

<a id="model-experience"></a>
## Model Experience

### Evidence tools

#### What the model sees

The [tool catalog](../../../docs/tool-catalog.md#moonweaveaiorsus-experimental-evidence) defines `evidence_add`, `evidence_link`, `evidence_verify`, and `evidence_query`. The schemas tell the model to copy the supporting passage verbatim into `excerpt`, that a measured result needs a supporting `experiment-run` source with a complete run, that `evidence_verify` fetches sources again and marks a claim `contradicted` or `unverified` without deleting anything, and that `retract` withdraws a claim. Results are JSON text: `evidence_add` returns the claim id, status, and linked sources with their ids; `evidence_verify` returns the previous and new status and one check per source with its outcome and a short detail; `evidence_query` returns claim summaries or one claim with sources, runs, and status history. A refused call returns the structured error: a stable `code` such as `EVIDENCE_RUN_TUPLE_INCOMPLETE` or `EVIDENCE_VERIFY_UNAVAILABLE`, a message that names fields and the missing service without Host paths or locators, and `missingFields` for an incomplete run. Run commands appear with credential-like values replaced by `[REDACTED]`.

#### Token effect

The four schemas add about 8,500 characters, roughly 2,100 tokens, to every request while the tools are mounted. A call adds its arguments and one JSON result; `evidence_query` shows at most `maxQueryLimit` claims of `queryTextChars` characters each, and `evidence_verify` checks at most `maxToolSources` sources.

#### KV Cache effect

The schemas are static for the mount lifetime and append no system prompt text, so existing prefixes stay reusable. Results append after earlier history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No branch environment to rerun in.** No package provides `ctx.evidenceRerunner`, because no branch or fork facility exists yet. `evidence_verify` therefore fails closed with `EVIDENCE_VERIFY_UNAVAILABLE` for an `experiment-run` source, and a result claim cannot be re-verified until a provider repeats the run in a fresh branch and returns the metrics hash.
- **Verification is mechanical.** It checks that the stored excerpt is still present and that a rerun reproduces the metrics hash. It does not judge whether the excerpt supports the claim, so a changed meaning around an intact excerpt passes. Rendered web pages and parsed documents can split or reformat an excerpt, which reports `changed` for text that a reader would still find; the excerpt should be one short sentence.
- **A redacted command cannot be rerun.** Redaction is pattern based. It misses a secret that has no matching name or token format, so keep secrets out of command lines.
- **Excerpts are stored as given.** The ledger redacts run commands but not a located `excerpt`.
- **No bibliographic metadata.** A source stores its locator, hashes, and located passage, not a title or authors. BibTeX and CSL entries use the locator as the title until a scholarly metadata source fills it in.
- **RO-Crate output is the metadata document only.** The export lists sources and runs as contextual entities with web or fragment identifiers and writes no data files.
- **RO-Crate validation covers the REQUIRED severity.** Keyless tests expand the export over the pinned published 1.2 context. The opt-in e2e `tests/ro-crate-validator.e2e.ts` runs `roc-validator` 0.14.0 (`rocrate-validator`, profile `ro-crate-1.2`) through `uvx` and skips when `uvx` is absent; the validator needs network access on first use. RECOMMENDED findings (a root `publisher`, a license description, an ORCID `@id` for a `Person`) are not addressed.
- **A claim keeps its first writer.** The claim id is the content address of kind and text, so a second resident or Session that records the same text gets the first claim and adds only links. Each link and status change records its own principal, so the other writers stay visible in the history.
- **Records are append-only.** The ledger deletes no claim, source, link, run, or status change; withdrawal is the `retracted` status.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
