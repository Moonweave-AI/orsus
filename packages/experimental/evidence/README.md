---
description: "Claim ledger with content-addressed claims and sources, run reproducibility tuples that gate result claims, and PROV-O, RO-Crate 1.2, BibTeX, and CSL JSON exports."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-evidence

English | [中文](README.zh.md)

## Summary

Records where every claim came from. Claims and sources are content-addressed, so recording the same content twice stores it once. A `result` claim is refused unless it cites an `experiment-run` source whose run holds the full reproducibility tuple. The ledger exports PROV-O JSON-LD, an RO-Crate 1.2 metadata document, BibTeX, and CSL JSON from one stored state. Choose it when agents report numbers, citations, or experiment results that a reader must be able to trace and reproduce.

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

Choose this package when claims need a durable record of their sources: a literature claim with its page and figure, a measured number with its data, or a result with the run that produced it. Mount `@moonweaveai/dsh-storage-domain` before loading the plugin. The package registers no model tools; later work packages add tools that call `ctx.evidence`.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-evidence'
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
| `sensitiveParams` | `access_token`, `api_key`, `apikey`, `auth`, `authorization`, `client_secret`, `id_token`, `key`, `passwd`, `password`, `refresh_token`, `secret`, `sig`, `signature`, `token`, `x-amz-credential`, `x-amz-security-token`, `x-amz-signature` | URL query and fragment parameter names, compared case-insensitively, whose presence refuses a locator. |

The [configuration catalog](../../../docs/config-catalog.md#moonweaveaidsh-experimental-evidence) lists every accepted field. A non-positive or fractional limit, an `agentPathPrefixes` entry that is not an absolute path or holds a `..` segment, and an unknown key fail at load before `ctx.evidence` mounts.

### Recording a result and exporting it

```ts
import type { Context } from '@moonweaveai/cordis'
import { SessionId } from '@moonweaveai/dsh-session'
import { hashContent } from '@moonweaveai/dsh-experimental-evidence'
import type {} from '@moonweaveai/dsh-experimental-evidence'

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
  createdBy: { kind: 'resident', id: 'researcher-1' },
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

`addClaim` and `linkSource` fail with `EVIDENCE_RUN_TUPLE_INCOMPLETE` while a supporting run lacks any tuple field, and the error lists them in `missingFields`.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

**Content addressing.** A claim id is the SHA-256 of `(kind, trimmed text)` and a source id is the SHA-256 of `(kind, normalized locator, contentHash, excerpt, page, section, figure)`; `retrievedAt` is not part of it. `addClaim` and `addSource` return the stored record when the address exists, and `addClaim` still adds the new links. A claim's status, confidence, creator, and producing event never change the id. `url` locators become absolute `http` or `https` URLs without credentials or credential-like query or fragment parameters, `doi` locators lose a `doi:` or `doi.org` prefix and are lowercased, and `arxiv` locators lose an `arXiv:` prefix. `file` locators and path-like `dataset` locators are workspace-relative or start with an `agentPathPrefixes` entry; they use `/` separators and are refused when they are Host paths (`/Users/...`, `C:\...`, `~`, `file:`) or hold `..` segments. A `dataset` locator written as a URI keeps its form, minus credentials.

**Runs and the tuple rule.** A run is an event, so its id is minted when `recordRun` stores it. Its fields arrive as the experiment progresses: `updateRun` fills absent fields, repeats equal values, and refuses a different value with `EVIDENCE_RUN_FIELD_SET`. The tuple is `commit`, `imageDigest`, `lockfileHash`, `seed`, `command`, `datasetHash`, `metricsHash`, `startedAt`, and `endedAt`; `patchHash` is optional. Every `supports` link from an `experiment-run` source to a `result` claim is checked in the transaction that writes it, by `addClaim` (new or stored claim) and by `linkSource`. A new `result` claim also needs at least one such link and otherwise fails with `EVIDENCE_RUN_SOURCE_REQUIRED`. An incomplete cited run fails with `EVIDENCE_RUN_TUPLE_INCOMPLETE` and that run's `missingFields`; `contradicts` links are not restricted. A run is never deleted and its fields are only filled, so a complete run stays complete.

**Storage and durability.** The `evidence` storage domain (version 1) holds the tables `claims`, `sources`, `claim_sources` (key `<claim id>|<source id>|<relation>`), and `runs`. Multi-record writes use one atomic domain transaction. Disposal refuses later calls with `EVIDENCE_CLOSED` and closes the domain last. Every record is parsed with its table's durable schema before it is written, so a blank `verifier`, creator id, or `session` fails the call with `EVIDENCE_INPUT_INVALID` instead of making the domain unreadable at the next load. A stored source or link whose run or source row is missing fails the operation that reads it with `EVIDENCE_RUN_NOT_FOUND` or `EVIDENCE_SOURCE_NOT_FOUND`.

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

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Evidence subsystem](../../../docs/subsystems/evidence.md): record types, the tuple rule, the exports, and the generated `ctx.evidence` Cordis API reference.

<a id="model-experience"></a>
## Model Experience

### Evidence ledger

#### What the model sees

This package registers no prompt text and no model tools. A caller that surfaces a ledger refusal to the model uses the structured error: a stable `code` such as `EVIDENCE_RUN_TUPLE_INCOMPLETE`, a message that names fields and ids without Host paths or locators, and, for an incomplete run, the `missingFields` list.

#### Token effect

Zero direct token effect on prompts or tool schemas. A refusal adds only its error text to the failing tool result.

#### KV Cache effect

This package appends or modifies no system prompt or prior Session messages, so existing prompt prefixes remain reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No model tools yet.** `evidence_add`, `evidence_link`, `evidence_verify`, and `evidence_query` are separate work. Until they land, only same-process callers write to the ledger, and nothing logs a ledger write to the Session; the producing event is referenced by `session` and `seq`.
- **No bibliographic metadata.** A source stores its locator, hashes, and located passage, not a title or authors. BibTeX and CSL entries use the locator as the title until a scholarly metadata source fills it in.
- **RO-Crate output is the metadata document only.** The export lists sources and runs as contextual entities with web or fragment identifiers and writes no data files.
- **RO-Crate validation covers the REQUIRED severity.** Keyless tests expand the export over the pinned published 1.2 context. The opt-in e2e `tests/ro-crate-validator.e2e.ts` runs `roc-validator` 0.14.0 (`rocrate-validator`, profile `ro-crate-1.2`) through `uvx` and skips when `uvx` is absent; the validator needs network access on first use. RECOMMENDED findings (a root `publisher`, a license description, an ORCID `@id` for a `Person`) are not addressed.
- **A claim keeps its first writer.** The claim id is the content address of kind and text, so a second resident or Session that records the same text gets the first claim and adds only links; its own producing event is not stored, and links carry no actor. `setStatus` keeps no history and drops the previous verifier when none is given. The Session log is the history until the evidence tools (S4-4) add per-link actors or resident scoping.
- **Run commands are exported as stored.** The ledger refuses Host paths and credential-like parameters in locators but does not scan a run's `command` or a located `excerpt`; tools that accept them must redact secrets before calling the ledger.
- **Records are append-only.** The ledger deletes no claim, source, link, or run; withdrawal is the `retracted` status.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
