# Signal pipeline

English | [中文](signals.zh.md)

`ctx.signals` turns feed items, message observations, webhook deliveries, Space events, and A2A tasks into normalized signals and clusters them into stories. A story at or above the relevance threshold is delivered once to each matching watch duty as one framed brief. The [package contract](../../packages/experimental/signals/README.md) records configuration, scoring, and limits. Signals are stored in domain `signal` and stories in domain `signal_story`.

## Adapters

Each adapter produces source text, body-derived entity tags, a local embedding, timestamps, and a dedupe key. Messages also retain `messageScope` with `accountId` and `conversationId`; delivery requires a current read/write grant for that recipient. Legacy message records lacking this scope cannot route. Feed, message, webhook, and A2A text is untrusted; Space text is internal.

Flattening removes control characters and HTML tags, then decodes a small set of HTML entities, so an encoded `<` stays text. `frameUntrusted` replaces every remaining `<` with a fullwidth less-than, so source text cannot close the `<untrusted-source>` frame. The preamble sits outside the frame and names untrusted text when the story trust is `untrusted`.

## Stories

Story membership requires at least two shared body tags, anchor overlap and centroid cosine above their configured floors, and a bounded published-time span. Private scopes stay separate. The [package reference](../../packages/experimental/signals/README.md#understand-the-implementation) owns tie-breaking, source caps, timestamp clamping, and retention.

## Score and routing

`relevance = cosine * credibility * novelty`. Credibility belongs to the primary source whose body is briefed; later sources cannot raise its weight. The stored score retains its components and matched description ids.

Watch duties subscribe to `signal` with `{ entities?: string[], objectives?: string[] }`. Invalid subscriptions are reported and skipped. Events name one resident and `targetDutyId`. Multiple matching subscriptions of one duty cause one attempt. `routedDuties` stores reservations committed before admission; definite rejection or deferral releases them, while exceptions keep them to suppress uncertain retries. Signals owns quiet-hours timers; startup recovery retries unreserved routes with stored scores. See the [delivery guarantees](../../packages/experimental/signals/README.md#known-limitations-and-deferred-work).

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
 * Prune expired records, attach orphan signals, and retry unfinished duty routes.
 * Signal and story writes commit separately. Orphans are scored with no descriptions;
 * existing stories keep their stored scores during routing recovery. Reserved duties are never retried.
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
