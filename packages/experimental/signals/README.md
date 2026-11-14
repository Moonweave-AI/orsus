---
description: "Signal pipeline: normalize feed, message, webhook, Space, and A2A inputs into clustered, scored stories and one brief per watch duty."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-signals

English | [中文](README.zh.md)

## Summary

`ctx.signals` turns feed items, messages, webhooks, Space events, and A2A tasks into stories. Clustering requires at least two shared body tags and similar local token embeddings within a 72-hour span. Each matching watch duty receives a framed brief after relevance and recipient authorization checks.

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

<a id="understand-the-implementation"></a>
## Understand the implementation

Signals and dedupe entries live in domain `signal`; stories live in `signal_story`. Their commits are separate. A story write failure leaves an orphan signal for `recover()`. Duplicate ingest retries unfinished routes; explicit descriptions rescore the story, while omission preserves its stored score.

Membership requires a span within `storyWindowHours`, at least two shared anchor entities, overlap at least `entityOverlapMin`, and cosine at least `embeddingSimilarityMin`. Only hashtags and mentions extracted from the flattened body become entities; caller lists cannot supply membership. The first signal fixes the anchor. Ties prefer overlap, cosine, then lower story id. Matches beyond `maxSignalsPerStory` or `maxSignalsPerSource` increment `overflow` without storage.

`relevance = cosine * credibility * novelty`. Cosine compares the centroid with description texts; an empty list scores 0. Credibility uses the first source, whose body appears in the brief, so later sources cannot increase its weight. Novelty is `1` minus the strongest cosine against another story inside `noveltyWindowDays`.

The brief frames the first stored signal body and the story entity list. Flattening strips tags and control characters; `<` becomes fullwidth. Events name both the resident and `targetDutyId`. Matching subscriptions are collapsed per resident/duty. Before calling Duty, Signals durably reserves that pair in `routedDuties`. An exact `activated` or `coalesced` decision keeps the reservation; a definite rejection or deferral releases it. Signals owns quiet-hours retries, preserves stored scores, and rechecks subscriptions and permissions. Startup recovery retries unreserved stories, including interrupted quiet-hours waits.

Before concatenation, raw UTF-16 length is bounded; code-point limits apply before flattening. Caller entities are capped by count and 128 UTF-16 units each. Webhook serialization is incremental, capped by `maxSignalChars` UTF-16 units and 64 nesting levels. Dedupe keys use disjoint `raw:` and `sha256:` namespaces (`maxDedupeChars` must be at least 71). Published times are clamped to `[max(0, now - storyWindowHours), now]`. Ingest and recovery retain stories within the larger story/novelty window and at most `maxStories`, evicting oldest stories with their signals and dedupe rows. The combined signal count never exceeds `maxSignals`, evicting whole oldest stories when needed. At most `maxStories` unattached signals survive pruning; story members remain until their story is evicted.

<a id="further-exploration"></a>
## Further Exploration

- [Duty](../duty/README.md) admits the `signal` trigger.
- [Residents](../resident/README.md) hold the watch duties and the scope grants that allow a message observation.
- [Storage domain](../../storage/storage-domain/README.md) stores `signal` and `signal_story`.

<a id="model-experience"></a>
## Model Experience

### Signal brief

#### What the model sees

A matching watch duty receives one trigger of kind `signal`. The payload is a single text block. A preamble outside the frame tells the model to treat the body as data. Untrusted stories say so in that preamble. The source text is inside `<untrusted-source>`. The pipeline has no model-facing tool.

#### Token effect

One story produces one brief per duty, including the flattened body of the first stored signal and the entity list. Later signals in that story do not add another brief. The raw source text is not copied into the trigger.

#### KV Cache effect

A delivery appends one trigger to the duty path. Ingest does not rewrite earlier Session history. A duplicate with an accepted route does not deliver again; unfinished routes remain retryable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The package does not collect from the network. Callers pass records they already hold.
- Similarity uses a local token hash, not a model embedding.
- Description text is caller-supplied. The package does not read an objectives service.
- Re-plan proposals are not stored.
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
