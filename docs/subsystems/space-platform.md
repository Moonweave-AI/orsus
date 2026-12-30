# Space platform

English | [中文](space-platform.zh.md)

Space chat stores channels and messages for people and resident agents. `ctx.spaceChat` is the service. The [package reference](../../packages/experimental/space-chat/README.md) records methods and limits. Channels and messages are stored in separate domains, `chat_channel` and `chat_message`.

## Identities

`ChannelId` and `ChatMessageId` are string [brands](core.md#branded-ids). A channel `scope` has `kind` `space`, `list`, `project`, `dm`, or `group`, and a `ref`. Members are `MemberRef` values from the [resident](resident.md) package. Optional `projectionOf` is a [CircleId](agent-bus.md).

## Channels and messages

`createChannel` stores a channel with at least one member. `postMessage` stores a message in that channel. `refs` name a `task`, `page`, `signal`, or `message`. Optional `envelopeId` marks a row that mirrors a bus envelope. Optional `editedAt` is set when convert-to-task adds a task ref.

<a id="chat-message"></a>
## Chat message

A mention `@agent:<residentId>` or a `respond` duty whose `chat` trigger matches the channel becomes a `TriggerEvent` of kind `chat`. The service calls `ctx.duties.deliver` when duties are mounted. It also opens topic `chat:` plus the channel id and queues a framed `user/message` whose source kind is `chat` with `messageId`, `channelId`, and `author`. A running agent receives `steer`. An idle agent receives `followup`. Historical readers keep unknown source kinds.

## Bus projection and card actions

A channel with `projectionOf` set mirrors an envelope when every thread participant belongs to the channel. The mirrored row stores `envelopeId`. `reassign` sends `handoff` on that thread as the human actor and, when a task ref is present, changes the agent assignee. `freeze` and `escalate` call the corresponding bus operations. A human task owner is `ctx.spaceRegistry.saveTask(pageId, expectedRevision, { ownerPrincipalId })`. This package does not call it.

## Convert to task

`convertToTask` creates a Space task page whose body includes `chat_message:` plus the message id. The default store is `ctx.spaceRegistry.createPage` with `kind: task`. It does not write project-graph records.

## Automations

`ctx.automations` stores rules and runs for a Space page. Data actions go through Space, `ask-resident` goes through duty admission with the action's autonomy and budget caps, and `mcp-call`, `http`, and `a2a-call` run only after `ctx.autonomy` allows them and the authorizer approves. The engine rechecks write access immediately before each action. An approved `a2a-call` passes its resident into `ctx.a2aPeers` as `actor`. The [package reference](../../packages/experimental/automations/README.md) records triggers, conditions, and limits. Rules and runs are stored in `automation_rule` and `automation_run`.

## Connected apps and code review

`ctx.integrations` holds the apps a member can connect, the stored connections, and every call to them. A call that changes something is prepared first, with a preview, and follows the permission level the member chose for it. The [connected apps package](../../packages/experimental/integrations/README.md) records sign-in, limits, and events; the [app definitions](../../packages/experimental/integration-apps/README.md) list what each app offers.

`ctx.codeReview` merges reviews of connected code servers and of local branches into one list. Comments, verdicts, and merges are stored at the source of the review. The [package reference](../../packages/experimental/code-review/README.md) records the providers.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxautomations--automationsservice"></a>

### `ctx.automations` — `AutomationsService`

Space automation engine Service Definition. Providers store rules and runs and dispatch actions; consumers edit rules, feed events, and read run history.

```ts cordis-catalog
/**
 * Let rules read the records of another owner.
 * @param source - the owner.
 * @returns a disposer that detaches it.
 */
attachRecords(source: RecordSource): () => void

/**
 * Create the secret with which programs outside Orsus start the webhook rules of a Space.
 * @param space - Space id.
 * @param editor - the member who asks. Only a manager of the Space may replace a secret.
 * @param renew - replace an existing secret; its callers lose access.
 * @returns the secret when this call created it, otherwise nothing. It is never shown again.
 */
webhookSecret(space: string, editor: AutomationEditor, renew?: boolean): Promise<string | undefined>

/**
 * Show what a rule would do without storing it. App calls are prepared, never made.
 * @param rule - the rule as it would be created.
 * @param editor - the editing principal; it must be the authorizer.
 * @param event - sample event; without it no match or condition is tested.
 * @returns the effect of every action.
 * @throws AutomationInvalid when a field violates the rule limits.
 * @throws AutomationForbidden when the editor is not the authorizer or lacks write access to the scope page.
 */
dryRun(rule: NewAutomationRule, editor: AutomationEditor, event?: AutomationEvent): Promise<AutomationDryRun>

/**
 * Create a rule. A new rule is disabled unless `enabled` is true.
 * @param input - rule fields.
 * @param editor - the editing principal; it must be the authorizer.
 * @param proposalId - optional logged proposal to resolve atomically with the creation.
 * @returns the new rule, or the current rule previously created for the same proposal and reviewer.
 * @throws AutomationInvalid when a field violates the rule limits.
 * @throws AutomationServiceUnavailable when a required service is unavailable. `a2a-call` needs `a2aPeers`
 * and `mcp-call` needs `tools`. Nothing is written.
 * @throws AutomationForbidden when the editor is not the authorizer or lacks write access to the scope page.
 * @throws AutomationLimitExceeded when a configured count is reached.
 */
create(input: NewAutomationRule, editor: AutomationEditor, proposalId?: AutomationProposalId): Promise<AutomationRule>

/**
 * Read a proposal decision for one reviewer.
 * @param proposalId - identity of the logged proposal.
 * @param principal - authenticated reviewer.
 * @returns the committed decision, or undefined while undecided.
 */
proposalDecision(proposalId: AutomationProposalId, principal: PrincipalId): AutomationProposalDecision | undefined

/**
 * Find the authority behind an open external-action approval, so a decision surface can recheck it.
 * @param itemId - Inbox approval item.
 * @returns the rule's current authorizer and scope page; undefined when the item is not a pending approval of this
 * service, its rule is gone, or the rule was reassigned after the request.
 */
approvalAuthority(itemId: string): AutomationApprovalAuthority | undefined

/**
 * Discard an undecided proposal for one reviewer.
 * @param proposalId - identity of the logged proposal.
 * @param principal - authenticated reviewer.
 * @returns the first committed decision, including one made by a concurrent request.
 */
discardProposal(proposalId: AutomationProposalId, principal: PrincipalId): Promise<AutomationProposalDecision>

/**
 * Replace fields of a stored rule. Changing an external action voids the stored approval.
 * @param id - stored rule id.
 * @param patch - fields to replace.
 * @param editor - the editing principal; it must be the authorizer.
 * @param expectedRevision - revision the caller read before editing. Defaults to the revision observed at call time.
 * @returns the stored rule at its next revision.
 * @throws AutomationNotFound when no stored rule has the id, including a legacy id.
 * @throws AutomationInvalid when a field violates the rule limits.
 * @throws AutomationServiceUnavailable when a resulting action requires an unavailable service. `a2a-call`
 * needs `a2aPeers` and `mcp-call` needs `tools`. Nothing is written.
 * @throws AutomationRevisionConflict when the stored rule revision differs.
 * @throws AutomationForbidden when the editor is not the authorizer or lacks write access to the scope page.
 */
update(id: AutomationId, patch: AutomationRulePatch, editor: AutomationEditor, expectedRevision?: number): Promise<AutomationRule>

/**
 * Delete a stored rule. Its runs stay.
 * @param id - stored rule id.
 * @param editor - the editing principal; it must be the authorizer.
 * @param expectedRevision - revision the caller approved for deletion. Defaults to the revision observed when deletion starts.
 * @throws AutomationNotFound when no stored rule has the id.
 * @throws AutomationRevisionConflict when the stored revision differs from the expected revision.
 * @throws AutomationForbidden when the editor is not the authorizer or lacks write access to the scope page.
 */
remove(id: AutomationId, editor: AutomationEditor, expectedRevision?: number): Promise<void>

/**
 * Read one rule, stored or adapted.
 * @param id - rule id, including `legacy:` ids.
 * @returns the rule, or undefined.
 */
get(id: AutomationId): AutomationRuleView | undefined

/**
 * Read the facts about a rule's runs that survive pruning.
 * @param id - rule id.
 * @returns the last run and the count of the last 30 days.
 */
stats(id: AutomationId): AutomationRuleStats

/** Read native revisions, newest first.
 * @param id - stored rule identity.
 * @returns durable rule snapshots with their editing principal.
 */
revisions(id: AutomationId): readonly { rule: AutomationRule; savedBy: string }[]

/**
 * List rules and adapted Space triggers.
 * @param scopePage - only the rules of this page or Space.
 * @param filter - only the rules of an agent window.
 * @returns the matching rules, oldest first.
 */
list(scopePage?: string, filter?: RuleListFilter): readonly AutomationRuleView[]

/**
 * Dispatch an event to every matching enabled stored rule. Legacy rules are skipped because Space runs them.
 * @param event - the occurrence.
 * @param only - when present, only these rule ids are considered.
 * @param authorize - when present, called with each matching rule id before it runs; false skips the rule.
 * @returns the runs started or recorded for it.
 * @throws AutomationInvalid when the event is malformed.
 * @throws AutomationClosed after the service closes.
 */
ingest( event: AutomationEvent, only?: readonly AutomationId[], authorize?: (ruleId: AutomationId) => boolean, ): Promise<readonly AutomationRun[]>

/**
 * Describe what {@link AutomationsService.runNow} would do, for the confirmation a member sees first.
 * @param id - stored rule id.
 * @returns the preview.
 * @throws AutomationNotFound when no stored rule has the id.
 */
previewRunNow(id: AutomationId): RunNowPreview

/**
 * Start one run of a stored rule now, with no trigger match and no conditions. The run goes through the same
 * authorization, overlap policy, receipts, and approvals as an event run, and records the editor as `manualBy`.
 * @param id - stored rule id.
 * @param editor - the starting principal; it must be the authorizer.
 * @param confirmedRevision - revision the member confirmed in the preview.
 * @param pageId - record the run is about, for rules whose actions read one.
 * @returns the stored run.
 * @throws AutomationNotFound when no stored rule has the id.
 * @throws AutomationRevisionConflict when the rule changed since the preview.
 * @throws AutomationForbidden when the editor is not the authorizer or lacks write access to the scope page.
 */
runNow(id: AutomationId, editor: AutomationEditor, confirmedRevision: number, pageId?: string): Promise<AutomationRun>

/**
 * Find the rule run that created a record.
 * @param pageId - record page id.
 * @returns the newest creating run, or undefined when no run created the record.
 */
creatingRun(pageId: string): AutomationCreatingRun | undefined

/**
 * Check what a rule would do for a sample event without writing, delivering, or sending anything.
 * @param id - rule id, stored or legacy.
 * @param event - sample occurrence.
 * @returns the dry-run result.
 * @throws AutomationNotFound when no rule has the id.
 */
test(id: AutomationId, event: AutomationEvent): AutomationTestResult

/**
 * Read run history, newest first.
 * @param query - optional rule filter and limit.
 * @returns matching runs.
 */
runs(query?: RunQuery): readonly AutomationRun[]

/**
 * Register the executor of one external action kind.
 * @param kind - `mcp-call`, `http`, or `a2a-call`. The plugin registers `a2a-call` itself.
 * @param executor - the provider.
 * @returns disposer that removes the executor.
 * @throws AutomationInvalid when the kind already has an executor.
 */
registerExecutor(kind: (typeof EXTERNAL_ACTION_KINDS)[number], executor: ExternalExecutor): () => void

/**
 * Observe stored run changes.
 * @param listener - receives each change after it is stored. A throwing listener is reported and skipped.
 * @returns disposer that removes the listener.
 */
onRun(listener: AutomationRunListener): () => void
```

Types: [PrincipalId](resident.md)

Source: [`packages/experimental/automations/src/types.ts`](../../packages/experimental/automations/src/types.ts)

<a id="ctxcodereview--codereviewservice"></a>

### `ctx.codeReview` — `CodeReviewService`

The `ctx.codeReview` service.

```ts cordis-catalog
/**
 * Add a provider. An effect: pass the disposer to `ctx.effect`.
 * @param provider - the provider.
 * @returns a disposer that removes it.
 */
registerProvider(provider: ReviewProvider): () => void

/**
 * List the reviews of every source the actor may use.
 * @param actor - who asks.
 * @param request - filter and page.
 * @param signal - cancels the call.
 * @returns one page of the merged list; a failing source adds a notice.
 */
list(actor: ReviewActor, request: ReviewListRequest, signal: AbortSignal): Promise<ReviewList>

/**
 * Find a source.
 * @param actor - who asks.
 * @param provider - provider part of a review key.
 * @returns the source of a key.
 * @throws CodeReviewError `CODE_REVIEW_UNKNOWN` when the actor has no such source.
 */
source(actor: ReviewActor, provider: string): ReviewSource

/**
 * Find the review behind a pasted address.
 * @param actor - who asks.
 * @param url - the address.
 * @param provider - restrict matching to the account selected in the source filter.
 * @returns the review it points at, or undefined.
 */
resolveLink(actor: ReviewActor, url: string, provider?: string): ReviewKey | undefined

/**
 * Read one review.
 * @param actor - who asks.
 * @param key - the review.
 * @param signal - cancels the call.
 * @returns the review with what the actor can do.
 */
detail(actor: ReviewActor, key: ReviewKey, signal: AbortSignal): Promise<ReviewDetail>

/**
 * Read the changes of a review.
 * @param actor - who asks.
 * @param key - the review.
 * @param signal - cancels the call.
 * @returns differences and line threads.
 */
files(actor: ReviewActor, key: ReviewKey, signal: AbortSignal): Promise<ReviewFiles>

/**
 * Add a comment.
 * @param actor - who asks.
 * @param input - text and, for a line comment, its place.
 * @param signal - cancels the call.
 */
comment(actor: ReviewActor, input: CommentRequest, signal: AbortSignal): Promise<void>

/**
 * Answer a thread.
 * @param actor - who asks.
 * @param input - thread and text.
 * @param signal - cancels the call.
 */
reply(actor: ReviewActor, input: ReplyRequest, signal: AbortSignal): Promise<void>

/**
 * Resolve or reopen a thread.
 * @param actor - who asks.
 * @param input - thread and new state.
 * @param signal - cancels the call.
 */
resolve(actor: ReviewActor, input: ResolveRequest, signal: AbortSignal): Promise<void>

/**
 * Give a verdict.
 * @param actor - who asks.
 * @param input - verdict, text, and the head commit it was formed on.
 * @param signal - cancels the call.
 */
submit(actor: ReviewActor, input: SubmitRequest, signal: AbortSignal): Promise<void>

/**
 * Merge the change.
 * @param actor - who asks.
 * @param input - method and the head commit on screen.
 * @param signal - cancels the call.
 * @returns the merge commit.
 */
merge(actor: ReviewActor, input: MergeRequest, signal: AbortSignal): Promise<MergeResult>

/**
 * Replace the labels.
 * @param actor - who asks.
 * @param key - the review.
 * @param labels - every label the review has afterwards.
 * @param signal - cancels the call.
 */
setLabels(actor: ReviewActor, key: ReviewKey, labels: readonly string[], signal: AbortSignal): Promise<void>

/**
 * Replace the requested reviewers.
 * @param actor - who asks.
 * @param key - the review.
 * @param reviewers - every person asked afterwards.
 * @param signal - cancels the call.
 */
setReviewers(actor: ReviewActor, key: ReviewKey, reviewers: readonly string[], signal: AbortSignal): Promise<void>
```

Source: [`packages/experimental/code-review/src/types.ts`](../../packages/experimental/code-review/src/types.ts)

<a id="ctxcodereviewcontroller--codereviewcontroller"></a>

### `ctx.codeReviewController` — `CodeReviewController`

Controller of the `codeReview` namespace.

```ts cordis-catalog
/**
 * List the reviews a member may see.
 * @param request - filter and page.
 * @param signal - cancels the call.
 * @returns one page of the list; without a Session start the abilities say so in `detail`.
 */
@Remote('list') async list(request: ReviewListRequest, signal: AbortSignal): Promise<ReviewList>

/**
 * Find the review behind a pasted address.
 * @param request - a pasted address.
 * @param signal - cancels the call.
 * @returns the review it points at, or null.
 */
@Remote('resolveLink') async resolveLink(request: { readonly url: string; readonly provider?: string }, signal: AbortSignal): Promise<ReviewKey | null>

/**
 * Read one review.
 * @param request - review.
 * @param signal - cancels the call.
 * @returns the review with what the member can do.
 */
@Remote('detail') async detail(request: { readonly key: ReviewKey }, signal: AbortSignal): Promise<ReviewDetail>

/**
 * Read the changes of a review with their line comments.
 * @param request - review.
 * @param signal - cancels the call.
 * @returns differences and line threads.
 */
@Remote('files') async files(request: { readonly key: ReviewKey }, signal: AbortSignal): Promise<ReviewFiles>

/**
 * Comment on a review or on lines of its changes.
 * @param request - comment.
 * @param signal - cancels the call.
 * @returns null once stored.
 */
@Remote('comment') async comment(request: CommentRequest, signal: AbortSignal): Promise<null>

/**
 * Reply in a thread.
 * @param request - reply.
 * @param signal - cancels the call.
 * @returns null once stored.
 */
@Remote('reply') async reply(request: ReplyRequest, signal: AbortSignal): Promise<null>

/**
 * Mark a thread as settled or open again.
 * @param request - thread and new state.
 * @param signal - cancels the call.
 * @returns null once changed.
 */
@Remote('resolve') async resolve(request: ResolveRequest, signal: AbortSignal): Promise<null>

/**
 * Give a verdict on a review.
 * @param request - verdict.
 * @param signal - cancels the call.
 * @returns null once stored.
 */
@Remote('submit') async submit(request: SubmitRequest, signal: AbortSignal): Promise<null>

/**
 * Merge the change of a review.
 * @param request - method and head commit.
 * @param signal - cancels the call.
 * @returns the merge commit.
 */
@Remote('merge') async merge(request: MergeRequest, signal: AbortSignal): Promise<MergeResult>

/**
 * Replace the labels of a review.
 * @param request - review and its labels.
 * @param signal - cancels the call.
 * @returns null once changed.
 */
@Remote('setLabels') async setLabels(request: { readonly key: ReviewKey; readonly labels: readonly string[] }, signal: AbortSignal): Promise<null>

/**
 * Replace the people asked to review.
 * @param request - review and the people asked.
 * @param signal - cancels the call.
 * @returns null once changed.
 */
@Remote('setReviewers') async setReviewers(request: { readonly key: ReviewKey; readonly reviewers: readonly string[] }, signal: AbortSignal): Promise<null>

/**
 * Start a Session of an agent about a review.
 * @param request - review and intent.
 * @param signal - cancels the call.
 * @returns the started Session.
 */
@Remote('askAgent') async askAgent(request: AskAgentRequest, signal: AbortSignal): Promise<{ readonly sessionId: string }>

/**
 * Fetch the private first answer from a review started by the caller.
 * @param request - review address and Session returned by askAgent.
 * @param signal - cancels the read.
 * @returns progress or the completed review draft.
 */
@Remote('reviewDraft') async reviewDraft(request: { readonly key: ReviewKey; readonly sessionId: string }, signal: AbortSignal): Promise<ReviewDraftResult>
```

Source: [`packages/experimental/code-review/src/controller.ts`](../../packages/experimental/code-review/src/controller.ts)

<a id="ctxexecutionenvelope--executionenvelopeservice"></a>

### `ctx.executionEnvelope` — `ExecutionEnvelopeService`

Resolves the authoritative ExecutionEnvelope for any main agent, delegated subagent, or host call. Indexes parent-child session lineage as agents spawn so subagents automatically inherit their parent's Space, Resident identity, and canonical Space root directory.

```ts cordis-catalog
/**
 * Subscribe to session and agent creation events to maintain parent-child lineage.
 * @returns disposer removing all event listeners.
 */
start(): () => void

/**
 * Record or update delegation lineage metadata for a session.
 * @param sessionId - child or root session identifier.
 * @param entry - lineage fields to merge.
 */
recordLineage(sessionId: string, entry: SessionLineageEntry): void

/**
 * Normalize a raw Space identifier, expanding `$local` / `local` aliases to the active default Space UUID.
 * @param rawSpaceId - candidate Space identifier.
 * @returns canonical Space identifier, or undefined when blank or literal null.
 */
normalizeSpaceId(rawSpaceId: string | undefined): string | undefined

/**
 * Resolve the default active Space identifier from `ctx.spaceRegistry`.
 * When an authenticated peer principal, explicit preferred principal, or signed-in account is known,
 * prefers an active Space where that principal is an active member before falling back to the first active Space.
 * @param preferredPrincipalId - optional principal id whose active Space membership takes priority.
 * @returns active non-archived Space identifier, or undefined when no Spaces exist.
 */
defaultSpaceId(preferredPrincipalId?: string): string | undefined

/**
 * Resolve the full {@link ExecutionEnvelope} for a tool call, agent prompt, or session.
 * @param options - agent handle, session id, and optional explicit Space id override.
 * @returns canonical execution envelope.
 */
resolve(options: ResolveEnvelopeOptions = {}): ExecutionEnvelope

/**
 * Build a compact anchor prompt for delegated subagents so they inherit Space context without duplicating
 * the parent session's full goal/project/task snapshot.
 * @param envelope - resolved subagent execution envelope.
 * @returns compact anchor context string, or empty string if the Space is archived or missing.
 */
formatSubagentAnchor(envelope: ExecutionEnvelope): string

/**
 * Name the member an agent's write is for, only where a record says so: the member who started the Session or a
 * parent of it, the member who authorised its work set, or the only person of the Space.
 * @param spaceId - Space the write runs in.
 * @param agent - writing agent; without one nothing is named.
 * @returns that member's principal id, or undefined when no record names one.
 */
memberBehind(spaceId: string, agent: ToolRunContext['agent'] | undefined): string | undefined
```

Source: [`packages/experimental/workspace-domain/src/execution-envelope.ts`](../../packages/experimental/workspace-domain/src/execution-envelope.ts)

<a id="ctxintegrations--integrationsservice"></a>

### `ctx.integrations` — `IntegrationsService`

The `ctx.integrations` service.

```ts cordis-catalog
/**
 * Add an app. An effect: pass the disposer to `ctx.effect`.
 * @param definition - the app.
 * @returns a disposer that removes it; its connections stay stored and offer nothing until it returns.
 * @throws IntegrationError `INTEGRATION_APP_INVALID` when the id exists or a non-read operation has no preview.
 */
registerApp(definition: AppDefinition): () => void

/**
 * List the registered apps.
 * @returns every registered app in name order.
 */
apps(): readonly AppDefinition[]

/**
 * List the product catalogue.
 * @returns the products; `app` is set where a registered app connects the product.
 */
catalogue(): readonly CatalogueEntry[]

/**
 * List the connections an actor may use: their own and those of the Space. An agent sees what the member it works
 * for may use; a signed-out connection is listed and offers no operation.
 * @param actor - viewer.
 * @param sessionId - Session an agent asks from; it names the member the agent works for and the connections chosen for it.
 * @returns connections in app and label order.
 */
connections(actor: WorkspaceActor, sessionId?: string): readonly ConnectionView[]

/**
 * Check the sign-in and store the account. Only a member connects; an agent asks for it.
 * @param actor - the member.
 * @param input - address, method, and values.
 * @param signal - cancels the check.
 * @returns the stored connection.
 * @throws IntegrationError with the problem when the check fails; nothing is stored then.
 */
connect(actor: WorkspaceActor, input: ConnectInput, signal: AbortSignal): Promise<ConnectionView>

/**
 * Check a connection again, with new sign-in values when given.
 * @param actor - a member who may edit it.
 * @param id - connection.
 * @param values - new values; the stored ones are used when absent.
 * @param signal - cancels the check.
 * @returns the updated connection.
 */
check(actor: WorkspaceActor, id: ConnectionId, values: AuthValues | undefined, signal: AbortSignal): Promise<ConnectionView>

/**
 * Change the name, who may use it, or the rules.
 * @param actor - a member who may edit it.
 * @param id - connection.
 * @param change - fields to change.
 * @returns the updated connection.
 */
update(actor: WorkspaceActor, id: ConnectionId, change: ConnectionChange): Promise<ConnectionView>

/**
 * Remove a connection, its secrets, its cursor, and its pending deliveries. The token is revoked when the app can.
 * Receipts stay.
 * @param actor - a member who may edit it.
 * @param id - connection.
 * @returns resolution once nothing of it remains.
 */
disconnect(actor: WorkspaceActor, id: ConnectionId): Promise<void>

/**
 * Say what a call would do and which rule applies, without contacting the server.
 * @param request - actor, connection, operation, and input.
 * @returns the prepared call.
 * @throws IntegrationError when the actor may not use the connection, or the input is invalid.
 */
prepare(request: Pick<CallRequest, 'actor' | 'connection' | 'operation' | 'input' | 'sessionId'>): PreparedCall

/**
 * Run one operation. A write stores its receipt before the request leaves.
 * @param request - the call.
 * @returns the result.
 * @throws IntegrationError `INTEGRATION_NOT_ALLOWED` when the rule is `block`, or `ask` without a matching approval.
 */
call(request: CallRequest): Promise<CallOutcome>

/**
 * Open a connection for another Host service that brings its own requests, such as code review. The caller applies
 * the rules of the operations it stands for.
 * @param actor - who acts.
 * @param id - connection.
 * @param signal - ends the context.
 * @param use - the agent use this context is for. Without it an agent is refused while parts are chosen.
 * @returns the context.
 */
open(actor: WorkspaceActor, id: ConnectionId, signal: AbortSignal, use?: OpenUse): Promise<AppContext>

/**
 * Read which connections an agent window uses. Without a choice it uses every connection its member may use.
 * @param target - one Session, or one resident agent for all of its Sessions; a Session's own choice comes first.
 * @returns the chosen connections, or `undefined` without a choice.
 */
selection(target: SelectionTarget): readonly ConnectionId[] | undefined

/**
 * Choose which connections an agent window uses. Only a member who may steer the agent or Session chooses.
 * @param actor - the member.
 * @param target - Session or agent.
 * @param connections - chosen connections; an empty list turns all apps off, `null` removes the choice.
 */
select(actor: WorkspaceActor, target: SelectionTarget, connections: readonly ConnectionId[] | null): Promise<void>

/**
 * List calls that changed something.
 * @param actor - viewer.
 * @param filter - connection and page size.
 * @returns newest first.
 */
receipts(actor: WorkspaceActor, filter: { readonly connection?: ConnectionId; readonly limit: number }): readonly ReceiptView[]

/**
 * Listen for delivered changes. A rejection leaves the delivery stored, and it is offered again.
 * @param listener - receives each change once.
 * @returns a disposer.
 */
onEvent(listener: (event: IntegrationEvent) => Promise<void>): () => void

/**
 * Take part in watching: while at least one watcher of a connection exists, Orsus asks the server for changes.
 * @param id - connection.
 * @returns a disposer.
 */
watch(id: ConnectionId): () => void
```

Source: [`packages/experimental/integrations/src/types.ts`](../../packages/experimental/integrations/src/types.ts)

<a id="ctxspacechat--spacechatservice"></a>

### `ctx.spaceChat` — `SpaceChatService`

Space-chat Service Definition.

```ts cordis-catalog
/**
 * Queue the original channel request for another channel resident through its matching duty.
 * @param messageId - stored channel request.
 * @param resident - recipient of the handoff.
 * @param actor - human channel member operating the run.
 * @returns the actual admission result for the recipient.
 */
handoffRun(messageId: ChatMessageId, resident: ResidentId, actor: MemberRef): Promise<ChatDelivery>

/**
 * Store a channel.
 * @param request - scope, members, and optional circle projection.
 * @returns the stored channel.
 * @throws SpaceChatError `scope-invalid` when `scope.ref` is blank.
 * @throws SpaceChatError `members-invalid` when `members` is empty.
 * @throws SpaceChatError `stopped` when the service has stopped.
 */
createChannel(request: CreateChannelRequest): Promise<ChatChannel>

/**
 * Read the configured group limits.
 * @returns the recipient cap, the handoff hop cap, and the days a deleted group stays restorable.
 */
groupLimits(): { readonly maxGroupRecipients: number readonly maxHandoffHops: number readonly defaultHandoffHops: number readonly groupRetentionDays: number }

/**
 * Create a group: a `group` scope channel whose reply rules are {@link ChatGroup}.
 * @param creator - verified human who becomes the first member.
 * @param request - name, outcome, lead agent, and the other members.
 * @returns the stored group channel.
 * @throws SpaceChatError `members-invalid` when the recipients are fewer than 2, more than the configured cap,
 *   include the creator, or the lead is not an agent among them.
 * @throws SpaceChatError `group-invalid` when the name or outcome is blank or too long.
 * @throws SpaceChatError `actor-not-human` when `creator` is not a human.
 */
createGroup(creator: MemberRef, request: CreateGroupRequest): Promise<ChatChannel>

/**
 * Change a group's name, outcome, or lead.
 * @param channelId - group channel.
 * @param patch - fields to replace.
 * @param actor - verified channel member.
 * @returns the stored channel.
 * @throws SpaceChatError `not-group` when the channel has no group rules.
 * @throws SpaceChatError `group-invalid` for a blank or long field or a lead that is not an agent member.
 */
updateGroup(channelId: ChannelId, patch: UpdateGroupRequest, actor: MemberRef): Promise<ChatChannel>

/**
 * Add a member to a group. Earlier messages stay readable to the new member.
 * @param channelId - group channel.
 * @param member - member to add.
 * @param actor - verified channel member.
 * @returns the stored channel.
 * @throws SpaceChatError `members-invalid` when the group is at the configured recipient cap.
 */
addMember(channelId: ChannelId, member: MemberRef, actor: MemberRef): Promise<ChatChannel>

/**
 * Remove a member from a group and freeze the open handoff threads that involve them.
 * @param channelId - group channel.
 * @param member - member to remove.
 * @param actor - verified channel member.
 * @returns the stored channel and the handoffs that were cancelled.
 * @throws SpaceChatError `members-invalid` when the member leads the group, is absent, or removal leaves fewer
 *   than three members.
 */
removeMember(channelId: ChannelId, member: MemberRef, actor: MemberRef): Promise<RemoveMemberResult>

/**
 * Leave a group. The actor keeps read-only access to its history, is not a recipient of anything new, and
 * their open handoffs are frozen. The creator may leave; deleting stays with the creator.
 * @param channelId - group channel.
 * @param actor - verified human member.
 * @returns the stored channel and the handoffs that were cancelled.
 * @throws SpaceChatError `actor-not-human` when `actor` is not a human.
 * @throws SpaceChatError `members-invalid` when the actor is the last human member or leaving leaves fewer than three members.
 */
leaveGroup(channelId: ChannelId, actor: MemberRef): Promise<LeaveGroupResult>

/**
 * Delete a group. It leaves every list and refuses new messages, and stays restorable until `retentionDays` pass.
 * @param channelId - group channel.
 * @param actor - a member of the group, human or agent.
 * @returns the deleted group with its deletion time and the end of its retention.
 * @throws SpaceChatError `not-member` when `actor` is not a member of the group.
 * @throws SpaceChatError `group-deleted` when it is already deleted.
 */
deleteGroup(channelId: ChannelId, actor: MemberRef): Promise<DeletedGroup>

/**
 * Restore a deleted group inside its retention.
 * @param channelId - deleted group.
 * @param actor - a member of the group, human or agent.
 * @returns the restored channel.
 * @throws SpaceChatError `not-member` when `actor` is not a member of the group.
 * @throws SpaceChatError `channel-not-found` when the group is unknown, was not deleted, or its retention ended.
 */
restoreGroup(channelId: ChannelId, actor: MemberRef): Promise<ChatChannel>

/**
 * List the groups the actor created that were deleted and can still be restored.
 * @param actor - verified caller.
 * @returns deleted groups, newest deletion first.
 */
deletedGroups(actor: MemberRef): readonly DeletedGroup[]

/**
 * Move every archived agent out of the groups it belongs to. The agent keeps read-only access to the history
 * like a member who left, receives nothing new, and its open handoffs freeze. A group's lead record stays.
 * @returns the number of group memberships moved.
 */
retireArchivedAgents(): Promise<number>

/**
 * Permanently remove groups whose retention ended, with their messages, read positions, preferences, and links.
 * @returns the number of groups removed.
 */
purgeExpiredGroups(): Promise<number>

/**
 * Replace the text of the actor's own message. The previous text stays in `edits`.
 * @param messageId - message to edit.
 * @param content - new text; blank only when the message has files or content references.
 * @param actor - verified author.
 * @returns the edited message.
 * @throws SpaceChatError `message-forbidden` when `actor` is not the author or the message mirrors a bus envelope.
 * @throws SpaceChatError `message-deleted` when the message is deleted.
 * @throws SpaceChatError `content-invalid` when the new text is blank and nothing else remains.
 */
editMessage(messageId: ChatMessageId, content: string, actor: MemberRef): Promise<ChatMessage>

/**
 * Delete a message. Reads return a tombstone without content until {@link restoreMessage}. Agents that already
 * received the text keep it in their Session; the message is not retracted from them.
 * @param messageId - message to delete.
 * @param actor - the author, or the creator of the group.
 * @returns the stored message.
 * @throws SpaceChatError `message-forbidden` when `actor` may not delete it or it mirrors a bus envelope.
 */
deleteMessage(messageId: ChatMessageId, actor: MemberRef): Promise<ChatMessage>

/**
 * Undo {@link deleteMessage}.
 * @param messageId - deleted message.
 * @param actor - the member who deleted it, or the creator of the group.
 * @returns the restored message.
 * @throws SpaceChatError `message-forbidden` when `actor` may not restore it.
 */
restoreMessage(messageId: ChatMessageId, actor: MemberRef): Promise<ChatMessage>

/**
 * Remove a message its author has just posted, leaving no trace in the channel, so that a post to several channels
 * can be taken back when one of them fails. Agents that already received the text keep it in their Session.
 * @param messageId - message to remove; an id that is already gone changes nothing.
 * @param actor - the author.
 * @throws SpaceChatError `message-forbidden` when `actor` is not the author or it mirrors a bus envelope.
 */
withdrawMessage(messageId: ChatMessageId, actor: MemberRef): Promise<void>

/**
 * Add the actor's reaction, or remove it when it exists. A message holds at most eight distinct emoji.
 * @param messageId - message in a channel the actor belongs to.
 * @param emoji - one emoji of at most 16 characters.
 * @param actor - member or agent reacting.
 * @returns the stored message.
 * @throws SpaceChatError `reaction-invalid` when `emoji` is blank, longer than 16 characters, or the ninth distinct one.
 */
toggleReaction(messageId: ChatMessageId, emoji: string, actor: MemberRef): Promise<ChatMessage>

/**
 * Pin or unpin a message for the whole channel.
 * @param messageId - message in a channel the actor belongs to.
 * @param pinned - target state; pinning a pinned message keeps the first pin.
 * @param actor - member or agent.
 * @returns the stored message.
 */
setPinned(messageId: ChatMessageId, pinned: boolean, actor: MemberRef): Promise<ChatMessage>

/**
 * Record that the actor started a work Session from a conversation.
 * @param channelId - conversation the actor belongs to.
 * @param sessionId - the new Session; linking the same id again keeps the first record.
 * @param actor - verified human.
 * @returns the stored link.
 * @throws SpaceChatError `not-member` when the actor is not in the conversation.
 */
linkSession(channelId: ChannelId, sessionId: string, actor: Extract<MemberRef, { kind: 'human' }>): Promise<ChatSessionLink>

/**
 * List the work Sessions linked to a conversation.
 * @param channelId - conversation the actor belongs to.
 * @param actor - a member of the conversation.
 * @returns links oldest first.
 * @throws SpaceChatError `not-member` when the actor is not in the conversation.
 */
sessionLinks(channelId: ChannelId, actor: MemberRef): readonly ChatSessionLink[]

/**
 * Whether a Session belongs to a group conversation of `member`: one linked to it, or the thread in which one of
 * its agents answers. Permission checks use it to keep a shared conversation usable for everyone in it.
 * @param sessionId - Session to look for.
 * @param member - person who must be in the group.
 * @returns whether such a group exists.
 */
groupHoldsSession(sessionId: string, member: Extract<MemberRef, { kind: 'human' }>): boolean

/**
 * Read the actor's list preferences for every channel they changed.
 * @param actor - verified human.
 * @returns preferences by channel; channels without an entry are unpinned and visible.
 */
preferences(actor: Extract<MemberRef, { kind: 'human' }>): ReadonlyMap<ChannelId, ChatPreference>

/**
 * Pin, unpin, hide, or unhide a channel for the actor only.
 * @param channelId - channel the actor belongs to.
 * @param patch - fields to change.
 * @param actor - verified human.
 * @returns the stored preference.
 */
setPreference(channelId: ChannelId, patch: Partial<ChatPreference>, actor: Extract<MemberRef, { kind: 'human' }>): Promise<ChatPreference>

/**
 * List the visible agent-to-agent handoffs between members of a group.
 * @param channelId - group channel.
 * @param actor - verified channel member.
 * @returns handoffs derived from bus threads whose participants all belong to the group.
 */
handoffs(channelId: ChannelId, actor: MemberRef): readonly ChatHandoff[]

/**
 * Freeze one handoff thread.
 * @param channelId - group channel.
 * @param threadId - thread listed by {@link handoffs}.
 * @param actor - verified human channel member.
 * @returns the frozen thread.
 */
stopHandoff(channelId: ChannelId, threadId: string, actor: MemberRef): Promise<BusThread>

/**
 * Add up to two handoffs to one capped thread and open it again, recording who allowed them and when.
 * The deployment's hop limit stays the upper bound.
 * @param channelId - group channel.
 * @param threadId - thread listed by {@link handoffs} as capped.
 * @param actor - verified human channel member.
 * @returns the thread as listed afterwards.
 * @throws SpaceChatError `actor-not-human` for an agent.
 * @throws SpaceChatError `group-invalid` when the thread is not capped or no further handoff fits under the deployment limit.
 */
allowHandoffs(channelId: ChannelId, threadId: string, actor: MemberRef): Promise<ChatHandoff>

/**
 * Cancel the running turns of group agents in this channel. Queued work of those turns is cleared.
 * @param channelId - group or direct channel.
 * @param actor - verified human channel member.
 * @param resident - stop only this agent; omit to stop every agent member.
 * @returns the agents whose turn was running and is now cancelled.
 */
stopAgents(channelId: ChannelId, actor: MemberRef, resident?: ResidentId): Promise<readonly ResidentId[]>

/**
 * Find or create the direct message between two members. The pair is unordered, and concurrent calls
 * for one pair share one result. When several direct messages already exist for the pair, the one
 * with the newest message is returned (then the greatest channel id); none is deleted. A new
 * channel has scope kind `dm`; its ref is the agent's resident id when exactly one side is an
 * agent, and otherwise the first of the two ids in member-key order.
 * @param caller - verified caller. The service does not check who may message whom.
 * @param peer - the other member.
 * @returns the existing or new channel.
 * @throws SpaceChatError `members-invalid` when both sides are the same member.
 * @throws SpaceChatError `stopped` when the service has stopped.
 */
openDirect(caller: MemberRef, peer: MemberRef): Promise<ChatChannel>

/**
 * List the channel {@link openDirect} returns for each peer `actor` already has a direct message with.
 * @param actor - verified caller.
 * @returns one entry per peer, in no particular order.
 * @throws SpaceChatError `stopped` when the service has stopped.
 */
directs(actor: MemberRef): readonly ChatDirect[]

/**
 * Read one channel.
 * @param channelId - channel to read.
 * @param actor - verified caller. Only channel members can read.
 * @returns the channel, or `undefined` when none has that id or `actor` is not a member.
 */
channel(channelId: ChannelId, actor: MemberRef): ChatChannel | undefined

/**
 * List the channels `actor` belongs to, by id.
 * @param actor - verified caller.
 * @returns channels where `actor` is a member.
 */
channels(actor: MemberRef): readonly ChatChannel[]

/**
 * Store a message, then deliver to mentioned residents and residents whose `respond` duty covers
 * the channel. A human's message in a two-member `dm` channel also targets the agent on the other
 * side as if it were mentioned; each resident is targeted once, through one admission.
 * The message is stored before any delivery, and delivery never throws: each target's
 * outcome is in `deliveries`.
 *
 * With `ctx.duties` mounted, a human's message to the agent of a two-member `dm`, or a human's
 * mention of an agent member that has no `respond` duty covering the channel, goes through
 * `deliverDirectMessage`, which applies its own quiet-hours, daily-limit and repeat rules. Every
 * other target, including every target of an agent's message, goes through duty admission as its
 * own `chat` TriggerEvent. A target receives the message only when admitted (the duty pipeline
 * writes that delivery; this package writes none). Every dropped or deferred target is skipped,
 * including agent-authored mentions with no route. Without `ctx.duties`, direct mentions receive a `chat` message;
 * duty-only targets are skipped with `duties-unavailable` because admission cannot run.
 * @param author - verified caller. Stored as the author and the only identity trusted: nothing in
 *   `request` can set or override it. Must be a channel member.
 * @param request - channel, optional references and files, and text. At least one of text, file, or content reference is required.
 * @returns the stored message, the aggregate TriggerEvent, and per-resident results.
 * @throws SpaceChatError `channel-not-found` when the channel is unknown.
 * @throws SpaceChatError `not-member` when the author is not in the channel.
 * @throws SpaceChatError `content-invalid` when text, files, and content references are all absent.
 * @throws SpaceChatError `members-invalid` when `request.route` names an agent that is not an active channel member.
 * @throws SpaceChatError `group-deleted` when the channel is a deleted group.
 * @throws SpaceChatError `refs-invalid` when a reference id is blank or a `task` or `signal` ref is supplied.
 */
postMessage(author: MemberRef, request: PostMessageRequest): Promise<PostedChat>

/**
 * Read one message.
 * @param messageId - message to read.
 * @param actor - verified caller.
 * @returns the message, redacted when deleted, or undefined when it is unknown, its channel is deleted, or `actor`
 * may not read it (not a member, or the message is newer than the member's departure).
 */
message(messageId: ChatMessageId, actor: MemberRef): ChatMessage | undefined

/**
 * List messages in a channel, oldest first.
 * @param channelId - channel to read.
 * @param actor - verified caller. Must be a channel member.
 * @returns stored messages.
 * @throws SpaceChatError `channel-not-found` when the channel is unknown.
 * @throws SpaceChatError `not-member` when `actor` is not in the channel.
 */
messages(channelId: ChannelId, actor: MemberRef): readonly ChatMessage[]

/**
 * Count messages by other authors after the caller's read position in each of their channels.
 * @param actor - verified human whose own counts are read.
 * @returns current unread counts by accessible channel.
 */
unreadCounts(actor: Extract<MemberRef, { kind: 'human' }>): ReadonlyMap<ChannelId, number>

/**
 * Read the newest message of every channel the caller belongs to, for list previews.
 * @param actor - verified caller.
 * @returns the newest message by channel; channels with no message are absent.
 */
latestMessages(actor: MemberRef): ReadonlyMap<ChannelId, ChatMessage>

/**
 * Advance the caller's position through a message in their channel, including that message.
 * @param channelId - channel the caller has read.
 * @param through - message in that channel, ordered as in the timeline.
 * @param actor - verified human whose position can advance.
 * @param authorize - optional live authorization recheck at publication.
 * @returns remaining unread count in the acknowledged channel.
 */
markRead(channelId: ChannelId, through: ChatMessageId, actor: Extract<MemberRef, { kind: 'human' }>, authorize?: () => void): Promise<number>

/**
 * Create a task with a backlink to the message. This is the RPC entry. A message that already
 * has a task ref returns that task without creating another. If its backlink write fails, the
 * result is retained until this service stops; after restart, reconcile the task before retrying.
 * @param messageId - message to convert.
 * @param actor - human who commanded the conversion. Must be a member of the message's channel.
 * @param spaceId - Space that owns the new task page. Must equal the channel's space scope.
 * @param title - task title; defaults to a prefix of the message content.
 * @returns the task, the message, and whether the backlink write succeeded.
 * @throws SpaceChatError `actor-not-human` when `actor` is not a human.
 * @throws SpaceChatError `task-store-required` when no task store is mounted.
 * @throws SpaceChatError `space-invalid` when `spaceId` is blank.
 * @throws SpaceChatError `space-mismatch` when the channel scope is not `space` with `ref` equal to `spaceId`.
 * @throws SpaceChatError `message-not-found` when the message is unknown.
 * @throws SpaceChatError `not-member` when `actor` is not in the channel.
 */
convertToTask(messageId: ChatMessageId, actor: MemberRef, spaceId: string, title?: string): Promise<ConvertToTaskResult>

/**
 * Reassign from a projected envelope card: send `handoff` on the bus as the
 * human actor and change the linked task owner. The task write follows the send; when it fails the
 * handoff stays sent and the result reports `taskWrite: 'failed'` with a typed `taskError`.
 * The task write outcome is unknown; inspect the owner before retrying.
 * @param messageId - projected chat message with `envelopeId`.
 * @param owner - new owner.
 * @param actor - human actor passed to the bus. Must be a member of the message's channel.
 * @returns the bus send receipt, thread, task id when a task ref exists, and the task write outcome.
 * @throws SpaceChatError `actor-not-human` when `actor` is not a human.
 * @throws SpaceChatError `not-member` when `actor` is not in the channel.
 * @throws SpaceChatError `not-projection` when the message has no envelope.
 * @throws SpaceChatError `task-store-required` when a task ref exists and no store is mounted.
 * @throws SpaceChatError `task-owner-seam` when the new owner is a human principal.
 */
reassign(messageId: ChatMessageId, owner: MemberRef, actor: MemberRef): Promise<ReassignResult>

/**
 * Freeze the bus thread of a projected envelope card.
 * @param messageId - projected chat message with `envelopeId`.
 * @param reason - freeze reason stored on the thread.
 * @param actor - human actor passed to the bus. Must be a member of the message's channel.
 * @returns the frozen thread.
 * @throws SpaceChatError `not-member` when `actor` is not in the channel.
 */
freeze(messageId: ChatMessageId, reason: string, actor: MemberRef): Promise<BusThread>

/**
 * Send an `escalate` envelope on the bus thread of a projected envelope card.
 * @param messageId - projected chat message with `envelopeId`.
 * @param actor - human actor passed to the bus. Must be a member of the message's channel.
 * @returns the bus send receipt.
 * @throws SpaceChatError `not-member` when `actor` is not in the channel.
 */
escalate(messageId: ChatMessageId, actor: MemberRef): Promise<SendReceipt>

/**
 * Mirror a stored bus envelope into projecting channels.
 * The plugin registers this on `agentBus.onEnvelope`.
 * @param envelope - stored envelope after delivery records are written.
 */
projectEnvelope(envelope: BusEnvelope): Promise<void>

/**
 * Stop accepting calls.
 */
stop(): void
```

Types: [BusEnvelope](agent-bus.md) · [BusThread](agent-bus.md) · [MemberRef](resident.md) · [ResidentId](resident.md) · [SendReceipt](agent-bus.md)

Source: [`packages/experimental/space-chat/src/types.ts`](../../packages/experimental/space-chat/src/types.ts)

<a id="ctxswarmhistory--swarmhistoryservice"></a>

### `ctx.swarmHistory` — `SwarmHistoryService`

Service interface provided on `ctx.swarmHistory` for durable Swarm telemetry indexing and LOD queries.

```ts cordis-catalog
/**
 * Durably record or update a mixed human-agent collaboration wave and its step spans/handoffs.
 * Completed waves are retained permanently in durable history.
 * @param wave - collaboration wave snapshot.
 */
recordCollabWave(wave: CollabWaveSnapshot): void

/**
 * Durably record one `agent-team` session event (`team/wave`, `team/span`, `team/handoff`, `team/state`, `team/task`, `team/insight`).
 * @param input - space-scoped team event envelope.
 */
recordTeamEvent(input: SwarmTeamEventInput): void

/**
 * Durably record one `HarnessScheduler` fleet run (and its fan-out group wave when applicable).
 * @param spaceId - owning Space id.
 * @param run - normalized harness run snapshot.
 */
recordHarnessRun(spaceId: string, run: SwarmHarnessRunInput): void

/**
 * Durably record one `agent-bus` envelope as a handoff and bus span.
 * @param spaceId - owning Space id.
 * @param envelope - delivered bus envelope.
 * @param resolveName - optional person name resolver.
 */
recordBusEnvelope(spaceId: string, envelope: BusEnvelope | SwarmBusEnvelopeInput, resolveName?: (id: string) => string): void

/**
 * Record one workspace `run` entity as a span.
 * @param spaceId - owning Space id.
 * @param entity - the run's entity.
 * @param observedAt - time of this change, used as the end of a run that ended without recording one.
 * @returns when the run ended, only for the record that ends it.
 */
recordWorkRun(spaceId: string, entity: WorkspaceEntity, observedAt?: number): number | undefined

/**
 * Idempotently backfill historical records from existing session projection caches, comms sessions,
 * chat message runs, bus envelopes, and workspace work runs without duplicating already-indexed entries.
 * @param sources - structured historical records and resolvers.
 * @returns counts of newly added records per table.
 */
backfillFromRecords(sources: SwarmBackfillSources): SwarmBackfillStats

/**
 * List durable collaboration wave snapshots in reverse chronological order.
 * @param spaceId - optional Space filter; omits foreign Spaces when provided.
 * @returns stored collaboration wave snapshots.
 */
listCollabWaves(spaceId?: string): CollabWaveSnapshot[]

/**
 * Query historical bounds, downsampled LOD activity histogram buckets, and cursor-paginated
 * Swarm waves/spans/handoffs/transitions within `[fromMs, toMs]` for one Space.
 * @param query - time-window and pagination query parameters.
 * @returns bounded, downsampled, paginated timeline payload.
 */
querySwarmTimeline(query: SwarmTimelineQuery): SwarmTimelineResult

/**
 * Flush all pending batched durable writes to the backing storage domain.
 * @returns after every prior recorded item has been committed.
 */
flush(): Promise<void>
```

Types: [BusEnvelope](agent-bus.md)

Source: [`packages/experimental/workspace-comms/src/swarm-history.ts`](../../packages/experimental/workspace-comms/src/swarm-history.ts)

<a id="ctxworkspace--workspacecontroller"></a>

### `ctx.workspace` — `WorkspaceController`

Controller of the `workspace` namespace.

```ts cordis-catalog
/**
 * List the entities of one kind that the caller may read.
 * @param request - kind and optional filter.
 * @param signal - cancels the call.
 * @returns one page.
 */
@Remote('query') async query(request: WorkspaceQueryRequest, signal: AbortSignal): Promise<EntityPage>

/**
 * Read one entity.
 * @param request - kind and id.
 * @param signal - cancels the call.
 * @returns the entity, or null when it does not exist or the caller may not read it.
 */
@Remote('get') async get(request: WorkspaceGetRequest, signal: AbortSignal): Promise<WorkspaceEntity | null>

/**
 * Run one action as the caller.
 * @param request - action name, input, and `force`.
 * @param signal - cancels the call before the action starts.
 * @returns the result; its `patches` also arrive on the stream.
 */
@Remote('act') async act(request: WorkspaceActRequest, signal: AbortSignal): Promise<ActResult>

/**
 * Undo one activity entry as the caller.
 * @param request - the entry returned in an `undo` handle.
 * @param signal - cancels the call before the undo starts.
 * @returns the result; `undo.changed-since` when a touched entity moved on.
 */
@Remote('undo') async undo(request: WorkspaceUndoRequest, signal: AbortSignal): Promise<ActResult<null>>

/**
 * Read the Space's workspace activity, newest first.
 * @param request - selection and page.
 * @param signal - cancels the call.
 * @returns one page.
 */
@Remote('activity') async activity(request: ActivityFilter, signal: AbortSignal): Promise<ActivityPage>

/**
 * Read inbound backlinks pointing at one target entity in the caller's Space.
 * @param request - target entity kind and id.
 * @param signal - cancels the call.
 * @returns inbound backlink entries visible to the caller.
 */
@Remote('backlinks') async backlinks(request: WorkspaceBacklinksRequest, signal: AbortSignal): Promise<readonly BacklinkEntry[]>

/**
 * Stream the Space's changes while the call stays open. The first frame has `seq: 0` and confirms that the Host is
 * subscribed. A `beat` frame follows whenever `heartbeatMs` passed without a frame, so a Client notices a connection that
 * died without an error. A `put` carries the entity as this caller may read it. A patch for an unreadable entity is left out, unless
 * the change also changed who may read it: then the caller receives a `drop`.
 * @param signal - ends the stream.
 * @returns the subscription confirmation followed by batches in commit order.
 */
@Remote({ mode: 'stream' }) async *watch(signal: AbortSignal): AsyncIterable<WorkspaceChange>
```

Source: [`packages/experimental/workspace-domain/src/controller.ts`](../../packages/experimental/workspace-domain/src/controller.ts)

<a id="ctxworkspacecomms--workspacecommsservice"></a>

### `ctx.workspaceComms` — `WorkspaceCommsService`

Host lookup of Work Session to Resident bindings owned by `workspace-comms`.

```ts cordis-catalog
/**
 * Read the Resident bound to a product Work Session, if any.
 * @param sessionId - product Session id.
 * @returns the bound Resident id, or undefined when the Session has no Work Session binding.
 */
boundResidentId(sessionId: SessionId): ResidentId | undefined
```

Types: [ResidentId](resident.md) · [SessionId](core.md)

Source: [`packages/experimental/workspace-comms/src/index.ts`](../../packages/experimental/workspace-comms/src/index.ts)

<a id="ctxworkspacedomain--workspacedomainservice"></a>

### `ctx.workspaceDomain` — `WorkspaceDomainService`

The workspace domain service.

```ts cordis-catalog
/**
 * Register the owner of one entity kind. An effect: pass the disposer to `ctx.effect`.
 * @param kind - kind name, unique across the Host.
 * @param adapter - reads the kind for a viewer.
 * @returns a disposer that removes the registration.
 * @throws Error when the kind is already registered.
 */
registerKind(kind: string, adapter: KindAdapter): () => void

/**
 * Register one action. An effect: pass the disposer to `ctx.effect`.
 * @param name - action name, unique across the Host, for example `label.rename`.
 * @param definition - authority, validator, and planner.
 * @returns a disposer that removes the registration.
 * @throws Error when the name is already registered.
 */
registerAction<I, R>(name: string, definition: ActionDefinition<I, R>): () => void

/**
 * Run an action as `actor`: validate, plan, check authority and bindings, apply, write the activity row with its
 * inverse, and publish the patches. Failures that belong to the request come back as a result.
 * @param name - registered action.
 * @param input - untrusted input.
 * @param actor - the acting member or agent.
 * @param options - `force`.
 * @returns the result.
 * @throws WorkspaceActivityLost when the change applied but its activity row could not be written.
 */
act(name: string, input: unknown, actor: WorkspaceActor, options?: ActOptions): Promise<ActResult>

/**
 * Reverse one applied activity entry by running its stored inverse as `actor`. A target that changed after the
 * entry refuses.
 * @param activityId - entry returned in the `undo` handle.
 * @param actor - the undoing member.
 * @param requestId - makes a retry return the first outcome.
 * @returns the result; `refused` with `undo.changed-since` when a touched entity moved on.
 */
undo(activityId: string, actor: WorkspaceActor, requestId?: string): Promise<ActResult<null>>

/**
 * List entities of a kind that `actor` may read.
 * @param kind - registered kind.
 * @param filter - selection and page.
 * @param actor - viewer.
 * @returns one page.
 * @throws WorkspaceKindUnknown when no owner registered the kind.
 */
query(kind: string, filter: EntityFilter, actor: WorkspaceActor): EntityPage

/**
 * Read one entity.
 * @param kind - registered kind.
 * @param id - entity id.
 * @param actor - viewer.
 * @returns the entity, or undefined when missing or hidden.
 * @throws WorkspaceKindUnknown when no owner registered the kind.
 */
get(kind: string, id: EntityId, actor: WorkspaceActor): WorkspaceEntity | undefined

/**
 * Read workspace activity of the actor's Space, newest first. Rows other packages wrote are not included.
 * @param filter - selection and page.
 * @param actor - viewer; must be a Space member.
 * @returns one page.
 */
activity(filter: ActivityFilter, actor: WorkspaceActor): ActivityPage

/**
 * Publish patches for entities that changed outside an action, such as an agent's chat message or a decision made
 * in the Inbox. The batch joins the Space's stream with the next sequence number.
 * @param spaceId - Space whose members observe the change.
 * @param patches - changed entities with the revision each has afterwards.
 */
announce(spaceId: string, patches: readonly EntityPatch[]): void

/**
 * Observe settled approvals of replayable actions. Observers run before the action replays, so a stored allowance
 * exists by the time the replay asks for one.
 * @param listener - receives each settlement; a rejection is logged and does not stop the replay.
 * @returns a function that stops the observation.
 */
onSettled(listener: (settled: SettledApproval) => Promise<void>): () => void

/**
 * Observe the change stream.
 * @param listener - receives every batch of every Space, after the change committed.
 * @returns a function that stops the observation.
 */
watch(listener: (change: WorkspaceChange) => void): () => void

/**
 * Resolve when every approval replay in flight has finished.
 * @returns a promise that never rejects.
 */
flush(): Promise<void>

/**
 * Run or await the pending replay of a settled approval item idempotently.
 * @param itemId - inbox item id of the approval.
 * @param actor - member settling the approval.
 * @returns the replayed action result, or undefined when the item is not a pending workspace action or was denied.
 */
settlePending(itemId: string, actor: WorkspaceActor): Promise<ActResult | undefined>

/**
 * Names of the currently registered entity kinds without the internal ones, sorted alphabetically.
 * @returns registered kind names.
 */
listKinds(): readonly string[]

/**
 * Names of all currently registered actions, sorted alphabetically.
 * @returns registered action names.
 */
listActions(): readonly string[]

/**
 * Dry-run authority check for an agent action: returns approval metadata when the call would pend human
 * approval, or undefined when it can proceed, fail validation/authority, or is already preapproved/full.
 * @param name - registered action name.
 * @param input - untrusted input object.
 * @param actor - acting member or agent.
 * @param options - optional `force`, `sessionId`, and `approvedBy`.
 * @returns approval details when interactive confirmation is needed, otherwise undefined.
 */
inspectApproval?( name: string, input: unknown, actor: WorkspaceActor, options?: ActOptions, ): Promise<WorkspaceApprovalRequirement | undefined>

/**
 * Describe one registered action (or alias) including its fields, aliases, enum options, and JSON example.
 * @param name - action name or alias.
 * @returns schema metadata, or undefined when unknown.
 */
describeAction(name: string): ActionSchemaInfo | undefined

/**
 * Describe one registered entity kind including its searchable fields and associated actions.
 * @param kind - entity kind name.
 * @returns kind schema metadata, or undefined when unknown.
 */
describeKind(kind: string): KindSchemaInfo | undefined

/**
 * Project one entity into a normalized human-readable {@link EntitySummary} via its kind descriptor.
 * @param kind - registered entity kind.
 * @param id - entity identifier.
 * @param actor - viewer.
 * @returns summary, or undefined when the entity is missing or hidden.
 */
summarizeEntity(kind: string, id: EntityId, actor: WorkspaceActor): EntitySummary | undefined

/**
 * Resolve a user or model reference query (id, key, or title) within one kind.
 * @param kind - registered entity kind.
 * @param query - raw query string.
 * @param actor - viewer.
 * @returns exact match, ambiguous candidates, or none.
 */
resolveEntityRef(kind: string, query: string, actor: WorkspaceActor): EntityRefResolution

/**
 * Execute an ordered batch of operations atomically with `$ops.<step>.<path>` substitution and reverse-order rollback.
 * @param operations - ordered batch steps.
 * @param actor - acting human or agent.
 * @param options - optional force/session/approval context.
 * @returns committed step results or rollback summary.
 */
actBatch(operations: readonly BatchOperationInput[], actor: WorkspaceActor, options?: ActOptions): Promise<BatchActResult>

/**
 * Serialize an async critical section over one or more entity lock keys using the domain's keyed mutex.
 * @param keys - single lock key or array of lock keys.
 * @param fn - critical section.
 * @returns result of `fn`.
 */
withEntityLock<T>(keys: string | readonly string[], fn: () => Promise<T>): Promise<T>

/**
 * Extract and persist outbound entity references from one entity's text fields to keep the backlink graph fresh.
 * @param spaceId - Space identifier.
 * @param from - source entity identity and optional title.
 * @param texts - prose/Markdown fields to scan.
 */
indexEntityRefs( spaceId: string, from: { readonly kind: string; readonly id: string; readonly title?: string }, texts: readonly string[], ): Promise<void>

/**
 * Read inbound backlinks pointing at one target entity visible to `actor`.
 * @param target - referenced entity kind and id.
 * @param actor - viewer whose Space scopes the query.
 * @returns inbound backlink entries sorted newest first.
 */
backlinksOf(target: { readonly kind: string; readonly id: EntityId }, actor: WorkspaceActor): readonly BacklinkEntry[]
```

Source: [`packages/experimental/workspace-domain/src/definition.ts`](../../packages/experimental/workspace-domain/src/definition.ts)
<!-- END GENERATED cordis-surface -->
