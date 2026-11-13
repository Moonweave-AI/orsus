---
description: "Signal pipeline: normalize feed, message, webhook, Space, and A2A inputs into clustered, scored stories and one brief per watch duty."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-signals

English | [中文](README.zh.md)

## Summary

`ctx.signals` turns feed items, message observations, webhook deliveries, Space events, and A2A tasks into normalized signals. Signals that share anchor entities, or whose local token embeddings are similar, join one story while their published times stay inside a 72-hour window. A story at or above the relevance threshold is delivered once to each matching watch duty as a single framed brief.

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
| `recover()` | Attach every stored signal that no story lists. |
| `close()` | Reject later calls. The caller then closes the domains. |

A message is stored only when a non-archived resident has a scope grant whose id equals the account id or the conversation id. `read` and `write` both allow it. Feed trust defaults to `untrusted`; Space trust is `internal`; message, webhook, and A2A trust are `untrusted`.

Pass descriptions on ingest or `route` when relevance should compare the story with an objective, a key result, or a project. A watch duty subscribes with a trigger of kind `signal` and config `{ entities?: string[], objectives?: string[] }`. An unknown key or a non-string list is logged and that trigger is skipped.

<a id="understand-the-implementation"></a>
## Understand the implementation

Signals live in domain `signal` (tables `records` and `dedupe`). Stories live in domain `signal_story` (table `records`). The two domains commit separately. The signal row is written first. If the story write fails, the call throws `SignalsAttachFailed` and `recover()` attaches the stored signal. An exact `dedupeKey` returns the existing signal and does not rescore or deliver again.

A signal joins the best story whose published-time span would still be within `storyWindowHours` and whose anchor overlap is at least `entityOverlapMin` or whose centroid cosine is at least `embeddingSimilarityMin`. The anchor is the first signal's entities and does not grow. Ties prefer higher overlap, then higher cosine, then the lower story id. A story that already holds `maxSignalsPerStory` signals increments `overflow` and stores nothing. Two existing stories are not merged.

`relevance = cosine * credibility * novelty`. Cosine is the maximum against the caller-supplied description texts; an empty list scores 0. Credibility is the maximum `sourceCredibility` weight among the story's sources, or `defaultCredibility`. Novelty is `1` minus the strongest cosine against another story whose `lastSeen` is within `noveltyWindowDays` of the pipeline clock. The stored score keeps every component.

The trigger payload is one framed text block from the earliest signal in the story, plus the story's entity list. Flattening strips tags and control characters. Every `<` in the source then becomes a fullwidth less-than, so the source cannot close the frame. The duty is recorded on `routedDuties` before `duties.deliver`. A rejection is not retried. Relevance below `relevanceThreshold` delivers nothing.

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

One story produces one brief per duty, including the flattened body of the earliest signal and the entity list. Later signals in that story do not add another brief. The raw source text is not copied into the trigger.

#### KV Cache effect

A delivery appends one trigger to the duty path. Ingest does not rewrite earlier Session history. A duplicate dedupe key does not deliver again.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The package does not collect from the network. Callers pass records they already hold.
- Similarity uses a local token hash, not a model embedding.
- Description text is caller-supplied. The package does not read an objectives service.
- Re-plan proposals are not stored.
- Message permission matches a charter scope id to the account id or the conversation id.
- Space and A2A inputs are normalized records, not protocol clients.
- The signal commit and the story commit are separate. `recover()` attaches a signal whose story write did not finish.
- The model brief is the earliest signal's flattened body plus the entity list, not a synthesis of every source.
- Online clustering does not merge two stories that already exist.
- Past `maxSignalsPerStory`, a further match increments `overflow` and is not stored.
- A resolved or rejected delivery is not retried. `routedDuties` is written before `deliver`.
- A duplicate ingest does not rescore the story. Call `route()` to rescore.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
