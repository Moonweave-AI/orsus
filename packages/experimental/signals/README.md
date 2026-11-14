---
description: "Signal pipeline: normalize feed, message, webhook, Space, and A2A inputs into clustered, scored stories and one brief per watch duty, plus re-plan proposals routed by impact."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-signals

English | [中文](README.zh.md)

## Summary

`ctx.signals` turns feed items, messages, webhooks, Space events, and A2A tasks into stories. Clustering requires at least two shared body tags and similar local token embeddings within a 72-hour span. Each matching watch duty receives a framed brief after relevance and recipient authorization checks. `ctx.replans` turns a story into a stored proposal to change the project graph: low-impact proposals wait for the circle coordinator and the rest go to the owner's inbox.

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

Choose it when several source items describe one event and a resident should see one brief instead of one trigger per item. Other packages call `ctx.signals`. This package does not fetch feeds, read inboxes, or receive webhooks. The caller passes the records it already has.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-signals'
  config:
    storyWindowHours: 72
    relevanceThreshold: 0.25
```

The plugin needs `storageDomain`, `duties`, and `residents`. Every tunable has a package-owned default:

| Field | Default |
|---|---|
| `storyWindowHours` | 72 |
| `noveltyWindowDays` | 30 |
| `relevanceThreshold` | 0.25 |
| `entityOverlapMin` | 1 |
| `embeddingSimilarityMin` | 0.55 |
| `embeddingDimensions` | 64 |
| `maxBodyChars` | 4000 |
| `maxTitleChars` | 200 |
| `maxSignalChars` | 100000 |
| `maxUrlChars` | 2000 |
| `maxDedupeChars` | 512 |
| `maxEntities` | 32 |
| `maxSignalsPerStory` | 10000 |
| `maxSignalsPerSource` | 20 |
| `maxStories` | 1000 |
| `maxSignals` | 10000 |
| `maxSourceChars` | 200 |
| `defaultCredibility` | 0.4 |
| `sourceCredibility` | `[]` |

`entityOverlapMin` of `1` means the smaller entity set is contained in the larger one. `sourceCredibility` rows match the stored source string exactly, such as `feed:alpha`. An unknown config key or a repeated source throws `SignalsInvalid` before either domain opens.

### Using the service

| Member | Purpose |
|---|---|
| `ingestFeed` / `ingestMessage` / `ingestWebhook` / `ingestSpace` / `ingestA2a` | Normalize one record, store it, cluster it, score the story, and deliver a trigger when the story is new to a matching watch duty. |
| `signal` / `signals` / `story` / `stories` | Read stored rows. Signals are ordered by `publishedAt`, then id. Stories are ordered by `firstSeen`, then id. |
| `route(id, descriptions)` | Rescore one story and deliver it to matching watch duties that have not yet received it. |
| `recover()` | Prune expired rows, attach orphan signals, and retry unfinished routes using stored scores. |
| `close()` | Reject later calls. The caller then closes the domains. |

Message storage requires a live charter grant with `read` or `write` access to its account or conversation. Every delivery rechecks that grant for the recipient; private scopes never cluster with public input or another private scope. Conversation ids are not entities. Feed, message, webhook, and A2A trust is always `untrusted`; Space trust is `internal`.

Pass descriptions on ingest or `route` when relevance should compare the story with an objective, a key result, or a project. A watch duty subscribes with a trigger of kind `signal` and config `{ entities?: string[], objectives?: string[] }`. An unknown key or a non-string list is logged and that trigger is skipped.

<a id="re-plan-proposals"></a>
### Re-plan proposals

A second plugin, `createReplanPlugin` (name `signals-replans`, default instance `replanPlugin`), provides `ctx.replans`. It needs `storageDomain`, `signals`, `residents`, `org`, and `humanInbox`, and one required field, `ownerPrincipal`. It is not part of the `signals` plugin, so a deployment that does not load it is unchanged. A resident proposes changes to the project graph that follow from a story:

```text
const proposal = await ctx.replans.submit({
  storyId, author: residentId, circleId,
  impact: { keyResults: [], projects: ['project-page-id'], scheduleDeltaDays: 1 },
  changes: [{ op: 'update', target: { kind: 'task', id: 'task-page-id' }, patch: { title: 'Renamed' } }],
  evidence: { signals: [signalId], summary: 'Why the plan should change.' },
})
```

| Member | Purpose |
|---|---|
| `submit` | Validate, store, and route a proposal. The owner route posts an inbox item of kind `proposal`. |
| `apply` / `reject` | The circle coordinator decides a `coordinator`-route proposal. |
| `settle` | Follow the owner's inbox decision on an `owner`-route proposal. The plugin calls it when the inbox reports a decision. |
| `proposal` / `proposals` / `metrics` | Read stored rows and the acceptance and latency metrics recorded for gate G5. |
| `registerApplier` | Register a project-graph writer, queue recovery of pending owner approvals, and return its disposer. |
| `recover()` | Expire overdue proposals, fail interrupted applies, retry unposted owner items, and settle owner decisions. The plugin publishes the service before queuing recovery. |

Routing is `coordinator` only for understood task updates within the configured limits. The first matching owner reason is stored as `routeReason`: declared key results (`key-result`), milestone targets (`milestone`), patch fields naming key results or milestones (`key-result` or `milestone`), a patch or declared schedule delta above `lowImpactMaxScheduleDeltaDays`, or absolute date/duration edits whose delta cannot be verified (`schedule`), more than `lowImpactMaxChanges` changes (`size`), unsupported operations, targets, fields or field values (`unverifiable`), untrusted evidence when `untrustedRequiresOwner` is true (`untrusted`), or no independent coordinator (`no-coordinator`). Recognized task fields are string `title`, `description`, and `ownerPrincipalId`, positive integer `expectedRevision`, and finite numeric `scheduleDeltaDays`. Author declarations can raise the route and never lower it.

The author needs `task` autonomy of at least 1. An agent coordinator needs `task` autonomy of at least 3 and cannot decide its own proposal; a human coordinator has no level check. Both levels are policy constants. Owner decisions run through the inbox: approval applies the proposal with the approving human as `approvedBy`.

| Field | Default |
|---|---|
| `ownerPrincipal` | required |
| `lowImpactMaxScheduleDeltaDays` | 2 |
| `lowImpactMaxChanges` | 5 |
| `untrustedRequiresOwner` | true |
| `maxChanges` | 50 |
| `maxPatchChars` | 8192 |
| `maxSummaryChars` | 2000 |
| `maxEvidenceSignals` | 32 |
| `maxImpactEntries` | 64 |
| `maxIdChars` | 200 |
| `proposalTtlHours` | 168 |
| `maxOpenProposals` | 200 |
| `maxDiffChars` | 20000 |

An unknown key, a blank owner, or `lowImpactMaxChanges` above `maxChanges` throws `ReplanInvalid` before the domain opens.

<a id="understand-the-implementation"></a>
## Understand the implementation

Signals and dedupe entries live in domain `signal`; stories live in `signal_story`. Their commits are separate. A story write failure leaves an orphan signal for `recover()`. Duplicate ingest retries unfinished routes; explicit descriptions rescore the story, while omission preserves its stored score.

Membership requires a span within `storyWindowHours`, at least two shared anchor entities, overlap at least `entityOverlapMin`, and cosine at least `embeddingSimilarityMin`. Only hashtags and mentions extracted from the flattened body become entities; caller lists cannot supply membership. The first signal fixes the anchor. Ties prefer overlap, cosine, then lower story id. Matches beyond `maxSignalsPerStory` or `maxSignalsPerSource` increment `overflow` without storage.

`relevance = cosine * credibility * novelty`. Cosine compares the centroid with description texts; an empty list scores 0. Credibility uses the first source, whose body appears in the brief, so later sources cannot increase its weight. Novelty is `1` minus the strongest cosine against another story inside `noveltyWindowDays`.

The brief frames the first stored signal body and the story entity list. Flattening strips tags and control characters; `<` becomes fullwidth. Events name both the resident and `targetDutyId`. Matching subscriptions are collapsed per resident/duty. Before calling Duty, Signals durably reserves that pair in `routedDuties`. An exact `activated` or `coalesced` decision keeps the reservation; a definite rejection or deferral releases it. Signals owns quiet-hours retries, preserves stored scores, and rechecks subscriptions and permissions. Startup recovery retries unreserved stories, including interrupted quiet-hours waits.

Before concatenation, raw UTF-16 length is bounded; code-point limits apply before flattening. Caller entities are capped by count and 128 UTF-16 units each. Webhook serialization is incremental, capped by `maxSignalChars` UTF-16 units and 64 nesting levels. Dedupe keys use disjoint `raw:` and `sha256:` namespaces (`maxDedupeChars` must be at least 71). Published times are clamped to `[max(0, now - storyWindowHours), now]`. Ingest and recovery retain stories within the larger story/novelty window and at most `maxStories`, evicting oldest stories with their signals and dedupe rows. The combined signal count never exceeds `maxSignals`, evicting whole oldest stories when needed. At most `maxStories` unattached signals survive pruning; story members remain until their story is evicted.

### Proposal storage and application

Proposals live in domain `replan_proposal`, one `records` table keyed by proposal id. A proposal is `proposed`, then `applying`, then `applied`, `rejected`, `expired`, or `failed`. The service writes `applying` before it calls the applier, so a crash between the call and the result leaves a visible reservation; `recover()` turns it into `failed` and does not retry. An applier that throws also produces `failed`. Both mean the outcome is unknown: look for revisions that carry the proposal id. The applier receives `proposalId`, the changes, and `approvedBy`, must write them into each revision's metadata, and must treat `proposalId` as an idempotency key.

Submission synchronously captures a deep copy with `structuredClone` and recursively freezes it before validation is queued. Returned proposals and read results are isolated and deeply frozen. Routing derives schedule, key-result, and milestone effects from the structured changes; unknown effects require owner review. Evidence signals must exist and, when `storyId` is set, belong to that story; the proposal's trust is the weakest trust among them. `latencyMs` runs from the earliest evidence signal's receipt to the proposal. `acceptanceRate` is `applied / (applied + rejected + expired)`; `failed` is excluded.

An owner item shows the flattened summary and a change listing in `basis.diff`, cut at `maxDiffChars`. After saving `inboxItemId`, delivery reads the current inbox decision so an approval or rejection during posting is settled. An approval without an applier stays pending; each applier registration queues another recovery pass. The inbox post is not idempotent: when its outcome is unknown, a retry can create a second item.

<a id="further-exploration"></a>
## Further Exploration

- [Duty](../duty/README.md) admits the `signal` trigger.
- [Residents](../resident/README.md) hold the watch duties and the scope grants that allow a message observation.
- [Storage domain](../../storage/storage-domain/README.md) stores `signal`, `signal_story`, and `replan_proposal`.
- [Human inbox](../human-inbox/README.md) carries owner-route proposals.
- [Org](../org/README.md) names the circle coordinator.

<a id="model-experience"></a>
## Model Experience

### Signal brief

#### What the model sees

A matching watch duty receives one trigger of kind `signal`. The payload is a single text block. A preamble outside the frame tells the model to treat the body as data. Untrusted stories say so in that preamble. The source text is inside `<untrusted-source>`. The pipeline has no model-facing tool.

#### Token effect

One story produces one brief per duty, including the flattened body of the first stored signal and the entity list. Later signals in that story do not add another brief. The raw source text is not copied into the trigger.

#### KV Cache effect

A delivery appends one trigger to the duty path. Ingest does not rewrite earlier Session history. A duplicate with an accepted route does not deliver again; unfinished routes remain retryable.

### Re-plan proposal item

#### What the model sees

The proposal service has no model-facing tool and adds nothing to a model request. The owner sees an inbox item of kind `proposal` from the proposing resident: a one-line title naming the route reason, the author's summary flattened to one line, and the change listing. Resident text that came from untrusted sources is shown as data and never as an instruction.

#### Token effect

None for models. Each owner item holds one summary and one change listing, both capped by config.

#### KV Cache effect

None. Proposals do not append to a Session.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The package does not collect from the network. Callers pass records they already hold.
- Similarity uses a local token hash, not a model embedding.
- Description text is caller-supplied. The package does not read an objectives service.
- Re-plan proposals are stored by the separate `signals-replans` plugin; the `signals` plugin does not load it, and no profile loads it yet.
- The default applier is available as a fallback only when `ctx.get` finds both `spaceRegistry` and `projectGraph` at startup. It supports only task `update` patches containing `ownerPrincipalId` and `expectedRevision`, with a human approver and a task nested beneath a project. It calls the real `setTaskOwner` compare-and-set API and checks all edits before writing; other changes require a full provider through `registerApplier`. An explicit `registerApplier` provider takes precedence; disposing it restores the fallback. Each application calls only the selected writer. Without either service, no fallback is available and approved proposals stay `proposed` with `ReplanApplierMissing`.
- Accepted deviation: task agreements expose no revision metadata or immutable revision ids. The default applier returns `revisions: []`; it cannot persist proposal ids in revision metadata or provide proposal-id idempotency. The proposal retains its id, changes, and approval. Full appliers must record `proposalId` and `approvedBy` in revision metadata and use the proposal id as an idempotency key. Multi-task writes are sequential and can partially commit; inspect task agreements after a failure or interruption.
- Absolute dates and unknown graph edits require owner review because the package has no authoritative prior-record resolver.
- A coordinator-route proposal is not announced to the coordinator; the coordinator finds it through `proposals()`.
- No model-facing tool submits proposals yet.
- An apply with an unknown outcome is never retried. Check revisions for the proposal id, or inspect task agreements for the default adapter, before submitting again.
- Message permission matches a charter scope id to the account id or the conversation id.
- Space and A2A inputs are normalized records, not protocol clients.
- The signal commit and the story commit are separate. `recover()` attaches a signal whose story write did not finish.
- The model brief is the first stored signal's flattened body plus the entity list, not a synthesis of every source.
- Online clustering does not merge two stories that already exist.
- Past `maxSignalsPerStory`, a further match increments `overflow` and is not stored.
- Reservations provide at-most-once delivery while a story is retained. A crash or exception after reservation can lose a brief; unknown outcomes stay reserved and return a route failure rather than retrying automatically. Inspect the duty ledger and work Session before deciding on manual recovery. Evicted stories and their dedupe records are no longer remembered.
- The reduction fixture is a small curated release-watch feed of recorded public excerpts with editorial body tags, not a general-feed accuracy estimate.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
