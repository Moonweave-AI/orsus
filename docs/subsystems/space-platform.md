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

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxautomations--automationsservice"></a>

### `ctx.automations` — `AutomationsService`

Space automation engine Service Definition. Providers store rules and runs and dispatch actions; consumers edit rules, feed events, and read run history.

```ts cordis-catalog
/**
 * Create a rule. A new rule is disabled unless `enabled` is true.
 * @param input - rule fields.
 * @param editor - the editing principal; it must be the authorizer.
 * @param proposalId - optional logged proposal to resolve atomically with the creation.
 * @returns the new rule, or the current rule previously created for the same proposal and reviewer.
 * @throws AutomationInvalid when a field violates the rule limits.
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

/** Read native revisions, newest first.
 * @param id - stored rule identity.
 * @returns durable rule snapshots with their editing principal.
 */
revisions(id: AutomationId): readonly { rule: AutomationRule; savedBy: string }[]

/**
 * List rules of a scope page or Space: stored rules and adapted Space triggers, ordered by creation time.
 * When `scopePage` is a Space id, returns both Space-level rules and rules scoped to pages in that Space.
 * @param scopePage - owning page id or Space id, or undefined for every rule.
 * @returns the matching rules.
 */
list(scopePage?: string): readonly AutomationRuleView[]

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
 * @returns active non-archived Space identifier, or undefined when no Spaces exist.
 */
defaultSpaceId(): string | undefined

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
```

Source: [`packages/experimental/workspace-domain/src/execution-envelope.ts`](../../packages/experimental/workspace-domain/src/execution-envelope.ts)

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
groupLimits(): { readonly maxGroupRecipients: number; readonly maxHandoffHops: number; readonly groupRetentionDays: number }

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
 * Durably record one workspace `run` entity as a work-run span.
 * @param spaceId - owning Space id.
 * @param entity - projected `run` entity from `workspaceDomain`.
 */
recordWorkRun(spaceId: string, entity: WorkspaceEntity): void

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
 * Stream the Space's changes while the call stays open. A `put` carries the entity as this caller may read it, and a
 * patch for an entity the caller may not read is dropped. On a new `epoch`, a gap in `seq`, or a reconnect the client
 * reloads with `query`.
 * @param signal - ends the stream.
 * @returns batches in commit order.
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
 * Names of all currently registered entity kinds, sorted alphabetically.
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
