# Signal pipeline

English | [中文](signals.zh.md)

`ctx.signals` turns feed items, message observations, webhook deliveries, Space events, and A2A tasks into normalized signals and clusters them into stories. A story at or above the relevance threshold is delivered once to each matching watch duty as one framed brief. The [package contract](../../packages/experimental/signals/README.md) records configuration, scoring, and limits. Signals are stored in domain `signal` and stories in domain `signal_story`.

## Adapters

Each adapter writes a draft with `source`, optional `url`, `title`, `body`, `publishedAt`, `trust`, `dedupeKey`, `entities`, and a local token embedding. Feed trust is the caller value or `untrusted`. Message, webhook, and A2A trust are `untrusted`. Space trust is `internal`. A message is stored only when a non-archived resident has a scope grant whose id equals the account id or the conversation id. `read` and `write` both allow it.

Flattening removes control characters and HTML tags, then decodes a small set of HTML entities, so an encoded `<` stays text. `frameUntrusted` replaces every remaining `<` with a fullwidth less-than, so source text cannot close the `<untrusted-source>` frame. The preamble sits outside the frame and names untrusted text when the story trust is `untrusted`.

## Stories

A signal joins the best existing story whose published-time span would still be within `storyWindowHours` and whose anchor overlap is at least `entityOverlapMin` or whose centroid cosine is at least `embeddingSimilarityMin`. The anchor is the first signal's entities and does not grow. Ties prefer higher overlap, then higher cosine, then the lower story id. A story that already holds `maxSignalsPerStory` signals increments `overflow` and stores nothing. Two existing stories are not merged.

## Score and routing

`relevance = cosine * credibility * novelty`. Cosine is the maximum against the caller-supplied description texts; an empty list scores 0. Credibility is the maximum `sourceCredibility` weight among the story's sources, or `defaultCredibility`. Novelty is `1` minus the strongest cosine against another story whose `lastSeen` is within `noveltyWindowDays` of the pipeline clock. The stored score keeps every component.

A watch duty subscribes with a trigger of kind `signal` and config `{ entities?: string[], objectives?: string[] }`. An unknown key or a non-string list is reported and that trigger is skipped. Stories at or above `relevanceThreshold` are delivered once per matching duty. The duty key is written on `routedDuties` before `duties.deliver`. A rejection is not retried.

## Failures

`SignalsError` carries a `code`. `invalid` rejects a field the pipeline will not store. `payload-too-large` rejects text over `maxSignalChars`. `not-permitted` rejects a message no charter allows. `not-found` is a missing story. `attach-failed` means the signal row is stored and the story write did not finish; `recover()` attaches those signals. `closed` rejects calls after shutdown. No new signal or story row is written for `invalid`, `payload-too-large`, or `not-permitted`.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxsignals--signalsservice"></a>

### `ctx.signals` — `SignalsService`

Signal pipeline provided at `ctx.signals`. Feed, message, webhook, Space, and A2A inputs are normalized, clustered, scored, and optionally delivered as one `signal` trigger per matching watch duty.

```ts cordis-catalog
/**
 * Normalize and store one feed item, or return the row for its dedupe key.
 * @param input - a fetched feed item.
 * @param context - descriptions for the relevance cosine. Omission uses an empty set.
 * @returns the signal and the story it belongs to.
 */
ingestFeed(input: FeedSignalInput, context?: ScoreContext): Promise<IngestResult>

/**
 * Normalize and store one message observation when a charter grant allows it.
 * @param input - a read-only message observation.
 * @param context - descriptions for the relevance cosine.
 * @returns the signal and the story it belongs to.
 */
ingestMessage(input: MessageSignalInput, context?: ScoreContext): Promise<IngestResult>

/**
 * Normalize and store one webhook delivery.
 * @param input - an authenticated delivery.
 * @param context - descriptions for the relevance cosine.
 * @returns the signal and the story it belongs to.
 */
ingestWebhook(input: WebhookSignalInput, context?: ScoreContext): Promise<IngestResult>

/**
 * Normalize and store one Space event as an internal signal.
 * @param input - a Space change reduced to text.
 * @param context - descriptions for the relevance cosine.
 * @returns the signal and the story it belongs to.
 */
ingestSpace(input: SpaceSignalInput, context?: ScoreContext): Promise<IngestResult>

/**
 * Normalize and store one A2A task as an untrusted signal.
 * @param input - an external task reduced to text.
 * @param context - descriptions for the relevance cosine.
 * @returns the signal and the story it belongs to.
 */
ingestA2a(input: A2aSignalInput, context?: ScoreContext): Promise<IngestResult>

/**
 * Read one stored signal.
 * @param id - signal id.
 * @returns the signal, or `undefined` when none has that id.
 */
signal(id: SignalId): SignalRecord | undefined

/**
 * Read every stored signal.
 * @returns signals ordered by `publishedAt`, then id.
 */
signals(): readonly SignalRecord[]

/**
 * Read one story.
 * @param id - story id.
 * @returns the story, or `undefined` when none has that id.
 */
story(id: StoryId): SignalStory | undefined

/**
 * Read every story.
 * @returns stories ordered by `firstSeen`, then id.
 */
stories(): readonly SignalStory[]

/**
 * Rescore a story and deliver a `signal` trigger to each matching watch duty
 * that has not yet received one for this story.
 * @param id - story to route.
 * @param descriptions - description texts. Omission uses an empty set and a cosine of 0.
 * @returns the stored score and the deliveries attempted on this call.
 */
route(id: StoryId, descriptions?: readonly ScoreDescription[]): Promise<RouteResult>

/**
 * Attach every stored signal that no story lists.
 * A story write can fail after the signal write because the two domains
 * commit separately. This call scores those signals with no descriptions.
 * @returns how many signals were attached.
 */
recover(): Promise<number>

/**
 * Reject later calls. The caller closes the domains after this resolves.
 * @returns when queued work has finished.
 */
close(): Promise<void>
```

Source: [`packages/experimental/signals/src/types.ts`](../../packages/experimental/signals/src/types.ts)
<!-- END GENERATED cordis-surface -->
